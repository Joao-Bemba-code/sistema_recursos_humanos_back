var jwt = require("jsonwebtoken");
var crypto = require("crypto");
var QRCode = require("qrcode");
var { Op } = require("sequelize");
var { sequelize, Utilizador, Perfil, Organizacao, Colaborador, DispositivoConfiavel } = require("../models");
var { prepararUtilizador, fundirPermissoes, normalizarPermissoesSistema } = require("../protect/rbac");
var { modulosDoPlano } = require("../protect/planoModulos");
var doisFatores = require("../helpers/twoFactor");
var emailVerificacao = require("../helpers/emailVerificacao");

var { validarForcaSenha } = require("../helpers/password");
var { verificarLimitePlano } = require("../helpers/limitePlano");
var { validarPerfis, exigir2fa } = require("../helpers/perfis");
var subscricaoHelper = require("../helpers/subscricao");

// Tentativas falhadas seguidas antes de um bloqueio TEMPORARIO. O bloqueio
// permanente fica reservado ao administrador (campo "bloqueado").
var MAX_TENTATIVAS = 5;
var MINUTOS_BLOQUEIO = 15;

// Contas criadas a partir de demonstracoes tem uma subscricao de Teste.
// Quando a data fim passa, a conta fica bloqueada ate o suporte a reactivar,
// mesmo que a subscricao ja tenha sido marcada como Expirada num login anterior.
// O teste e ignorado se a tabela ainda nao existir (bases antigas).
var testeExpirado = async function (utilizador) {
  if (!utilizador || !utilizador.organizacao_id || utilizador.super_admin) return false;
  try {
    return await subscricaoHelper.testeExpirado(utilizador.organizacao_id);
  } catch (e) {
    return false;
  }
};

// O login precisa de perfil, perfis extra e organizacao. Em bases migradas ou
// restauradas pode faltar alguma dessas tabelas/relacoes; nesse caso a consulta
// completa falharia com 500. Tentamos primeiro o conjunto completo e, se a
// falha for apenas de esquema (tabela/coluna inexistente), repetimos com menos
// includes ate conseguir carregar o utilizador.
var includesLogin = [
  { model: Perfil, as: "perfil" },
  { model: Perfil, as: "perfis_extra" },
  { model: Organizacao, as: "organizacao" },
];

var ehErroDeLigacao = function (mensagem) {
  return /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|Unknown database|Access denied|SSL|handshake|connect|login failed/i.test(mensagem);
};

var encontrarUtilizadorLogin = async function (where) {
  var variantes = [
    includesLogin,
    [{ model: Perfil, as: "perfil" }, { model: Organizacao, as: "organizacao" }],
    [{ model: Perfil, as: "perfil" }],
    [],
  ];

  var ultimoErro = null;
  for (var i = 0; i < variantes.length; i++) {
    try {
      return await Utilizador.findOne({ where: where, include: variantes[i] });
    } catch (e) {
      ultimoErro = e;
      var msg = String(e.message || e);
      console.log(" Aviso: consulta de login (variante " + i + ") falhou: " + msg);
      // Falha de ligacao/credenciais da BD: nao adianta repetir com outros includes.
      if (ehErroDeLigacao(msg)) break;
    }
  }
  throw ultimoErro || new Error("Não foi possível consultar a base de dados");
};

// Conta uma tentativa falhada. Ao chegar ao limite, bloqueia so por alguns
// minutos, para que ninguem consiga bloquear a conta de outra pessoa para sempre.
var registarTentativaFalhada = async function (utilizador) {
  var tentativas = (Number(utilizador.tentativas_login) || 0) + 1;
  var dados = { tentativas_login: tentativas };
  if (tentativas >= MAX_TENTATIVAS) {
    dados.tentativas_login = 0;
    dados.bloqueado_ate = new Date(Date.now() + MINUTOS_BLOQUEIO * 60 * 1000);
  }
  await atualizarDadosLogin(utilizador, dados);
};

var bloqueadoAgora = function (utilizador) {
  if (!utilizador || !utilizador.bloqueado_ate) return false;
  return new Date(utilizador.bloqueado_ate).getTime() > Date.now();
};

var atualizarDadosLogin = async function (utilizador, dados) {
  try {
    await utilizador.update(dados);
  } catch (e) {
    // Estatisticas de login nao podem impedir um login valido.
    console.log(" Aviso: não foi possível actualizar dados de login:", e.message);
  }
};

var generateToken = function (utilizador) {
  return jwt.sign(
    {
      id: utilizador.id,
      email: utilizador.email,
      organizacao_id: utilizador.organizacao_id,
      sv: Number(utilizador.sessao_versao) || 0,
    },
    process.env.SECRET,
    { algorithm: "HS256", expiresIn: "24h" }
  );
};

// Emite um desafio 2FA opaco (sem id/uid): guarda apenas o hash na BD.
var emitirDesafio2fa = async function (utilizador, ambito) {
  var token = doisFatores.gerarDesafio2fa(utilizador, ambito);
  await atualizarDadosLogin(utilizador, {
    dois_fatores_desafio_hash: utilizador.dois_fatores_desafio_hash,
    dois_fatores_desafio_ambito: utilizador.dois_fatores_desafio_ambito,
    dois_fatores_desafio_expira: utilizador.dois_fatores_desafio_expira,
  });
  return token;
};

var limparCamposDesafio = function (dados) {
  dados.dois_fatores_desafio_hash = null;
  dados.dois_fatores_desafio_ambito = null;
  dados.dois_fatores_desafio_expira = null;
  return dados;
};

// Proxima versao de sessao: usada quando a palavra-passe ou o 2FA mudam, para
// invalidar tokens de sessao antigos.
var proximaVersaoSessao = function (utilizador) {
  return (Number(utilizador && utilizador.sessao_versao) || 0) + 1;
};

var serializarUtilizador = async function (utilizador) {
  prepararUtilizador(utilizador);

  var perfisTodos = [];
  if (utilizador.perfil) perfisTodos.push(utilizador.perfil);
  (utilizador.perfis_extra || []).forEach(function (p) {
    if (p && !perfisTodos.some(function (x) { return x.id === p.id; })) perfisTodos.push(p);
  });

  var perfisJson = perfisTodos.map(function (p) {
    // Normalizacao do sistema: mantem apenas os modulos marcados na matriz
    // (descarta "_all" e chaves antigas) e acrescenta "read" quando ha
    // operacoes. O frontend usa estes perfis para decidir o que mostrar.
    var permissoes = normalizarPermissoesSistema(p.permissoes);
    return {
      id: p.id,
      nome: p.nome,
      descricao: p.descricao,
      nivel: p.nivel,
      activo: p.activo,
      permissoes: permissoes,
    };
  });

  var fundido = fundirPermissoes(perfisJson);

  var json = utilizador.toJSON();
  delete json.password;
  delete json.token_reset;
  delete json.token_reset_expira;
  delete json.token_verificacao_email;
  delete json.token_verificacao_expira;
  delete json.perfis_extra;
  // Nunca expor segredos de 2FA na API.
  delete json.dois_fatores_segredo;
  delete json.dois_fatores_pendente;
  delete json.dois_fatores_pendente_em;
  delete json.dois_fatores_codigos;
  delete json.dois_fatores_email_codigo;
  delete json.dois_fatores_desafio_hash;
  delete json.dois_fatores_desafio_ambito;
  delete json.dois_fatores_desafio_expira;
  delete json.token_recuperacao_hash;
  delete json.token_recuperacao_expira;
  delete json.sessao_versao;
  json.dois_fatores_activo = !!utilizador.dois_fatores_activo;
  json.dois_fatores_codigos_restantes = doisFatores.contarCodigosRecuperacao(utilizador.dois_fatores_codigos);
  json.email_verificado = !!utilizador.email_verificado;
  json.email_verificacao_obrigatoria = !!utilizador.email_verificacao_obrigatoria;

  if (json.perfil) {
    json.perfil.permissoes = fundido.permissoes;
    json.perfil.nivel = fundido.nivel;
  }
  json.perfis = perfisJson;
  json.multiPerfil = perfisJson.length > 1;
  // Conta de plataforma (sem organizacao) - o frontend decide o painel por aqui.
  json.super_admin = !!utilizador.super_admin;
  // Administrador da organizacao ou da plataforma: o 2FA e obrigatorio e o
  // frontend mostra o ecra de configuracao enquanto nao estiver activo.
  json.exigir_2fa = exigir2fa(utilizador);
  json.organizacao_id = utilizador.organizacao_id || null;
  // Modulos do plano activo da organizacao. null = sem restricao (todos).
  if (!utilizador.super_admin && utilizador.organizacao_id) {
    json.modulos_plano = await modulosDoPlano(utilizador.organizacao_id);
  } else {
    json.modulos_plano = null;
  }

  // O frontend usa utilizador.colaborador para filtrar as tarefas proprias.
  var colaborador = await Colaborador.findOne({
    where: { utilizador_id: utilizador.id, organizacao_id: utilizador.organizacao_id },
    attributes: ["id", "numero_colaborador", "nome_completo"],
  }).catch(function () { return null; });
  if (colaborador) json.colaborador = colaborador.toJSON();

  return json;
};

// O login aceita tambem o BI ou o numero de colaborador (ex.: "020421296LA054"
// ou "COL-00006"). O sistema encontra o colaborador e entra pela conta dele.
var encontrarUtilizadorPorBi = async function (identificador) {
  try {
    var termo = String(identificador || "").trim();
    if (!termo) return null;
    var colaborador = await Colaborador.findOne({
      where: {
        utilizador_id: { [Op.ne]: null },
        [Op.or]: [
          { bi: termo },
          { numero_colaborador: termo },
        ],
      },
    });
    if (!colaborador || !colaborador.utilizador_id) return null;
    return await encontrarUtilizadorLogin({ id: colaborador.utilizador_id });
  } catch (e) {
    return null;
  }
};

// ==================== 2FA: DISPOSITIVOS CONFIAVEIS ====================

var DIAS_DISPOSITIVO = doisFatores.VALIDADE_DISPOSITIVO_DIAS;

var nomeDispositivoDe = function (req) {
  var corpo = (req && req.body) || {};
  var nome = String(corpo.nome_dispositivo || "").trim();
  if (!nome) {
    var ua = String((req && req.headers && req.headers["user-agent"]) || "").trim();
    if (/android/i.test(ua)) nome = "Android";
    else if (/iphone|ipad|ipod/i.test(ua)) nome = "iPhone/iPad";
    else if (/windows/i.test(ua)) nome = "Windows";
    else if (/macintosh|mac os/i.test(ua)) nome = "Mac";
    else if (/linux/i.test(ua)) nome = "Linux";
    else nome = "Dispositivo";
    var navegador = ua.match(/(Chrome|Firefox|Safari|Edg|Edge)\/[\d.]+/i);
    if (navegador) nome += " - " + navegador[0];
  }
  return nome.slice(0, 160);
};

var criarDispositivoConfiavel = async function (utilizador, req) {
  try {
    if (!DispositivoConfiavel) return null;
    var gerado = doisFatores.gerarTokenDispositivo();
    var agora = new Date();
    var expira = new Date(agora.getTime() + DIAS_DISPOSITIVO * 24 * 60 * 60 * 1000);
    try {
      await DispositivoConfiavel.destroy({
        where: { utilizador_id: utilizador.id, expira_em: { [Op.lt]: agora } },
      });
    } catch (eLimpeza) { /* ignorar */ }
    await DispositivoConfiavel.create({
      utilizador_id: utilizador.id,
      nome: nomeDispositivoDe(req),
      hash_token: gerado.hash,
      expira_em: expira,
    });
    return { token: gerado.token, expira_em: expira };
  } catch (e) {
    console.log(" Aviso: nao foi possivel guardar o dispositivo confiavel:", e.message);
    return null;
  }
};

var dispositivoConfiavel = async function (utilizador, token) {
  try {
    var valor = String(token || "").trim();
    if (!valor || !DispositivoConfiavel) return null;
    var registo = await DispositivoConfiavel.findOne({
      where: {
        utilizador_id: utilizador.id,
        hash_token: doisFatores.hashTokenDispositivo(valor),
        expira_em: { [Op.gt]: new Date() },
      },
    });
    if (!registo) return null;
    try {
      Promise.resolve(registo.update({ ultima_utilizacao_em: new Date() })).catch(function () {});
    } catch (eUpdate) { /* nunca bloquear o login */ }
    return registo;
  } catch (e) {
    return null;
  }
};

var querLembrarDispositivo = function (valor) {
  return valor === true || valor === "true" || valor === 1 || valor === "1";
};

var codigoDoCorpo = function (req) {
  var corpo = (req && req.body) || {};
  return String(corpo.codigo || corpo.code || "").trim();
};

// Mostra apenas o inicio do email (ex.: "an***@empresa.ao") para confirmar
// para onde foi enviado o codigo sem expor o endereco completo.
var mascararEmail = function (endereco) {
  var texto = String(endereco || "").trim();
  var partes = texto.split("@");
  if (partes.length !== 2 || !partes[0]) return "";
  var nome = partes[0];
  var visivel = nome.length <= 2 ? nome.charAt(0) : nome.slice(0, 2);
  return visivel + "***@" + partes[1];
};

var dadosDesafioEmail = function (utilizador) {
  return {
    email_verificado: !!(utilizador && utilizador.email_verificado && utilizador.email),
    email_mascarado: utilizador && utilizador.email ? mascararEmail(utilizador.email) : "",
  };
};

// Verifica o codigo OTP enviado por email. Limite de 5 tentativas por codigo;
// depois disso o codigo e apagado e e preciso pedir outro.
var verificarCodigoEmailOtp = function (utilizador, codigo) {
  var hash = utilizador && utilizador.dois_fatores_email_codigo;
  var expira = utilizador && utilizador.dois_fatores_email_expira
    ? new Date(utilizador.dois_fatores_email_expira).getTime()
    : 0;
  if (!hash || !expira || expira < Date.now()) return { valido: false };
  var tentativas = Number(utilizador.dois_fatores_email_tentativas) || 0;
  if (tentativas >= doisFatores.MAX_TENTATIVAS_OTP_EMAIL) return { valido: false };
  if (doisFatores.verificarCodigoEmailOtp(codigo, utilizador.id, hash)) return { valido: true };
  return { valido: false, tentativas: tentativas + 1 };
};

var limparCamposOtpEmail = function (dados) {
  dados.dois_fatores_email_codigo = null;
  dados.dois_fatores_email_expira = null;
  dados.dois_fatores_email_tentativas = 0;
  return dados;
};

// Envia um codigo OTP de 6 digitos para o email confirmado do utilizador.
// Usado no login (2FA por email) e nas accoes da conta (activar/desactivar 2FA).
// Respeita 60 segundos entre envios. Devolve { enviado, motivo, aguarde_segundos }.
var enviarOtpEmailUtilizador = async function (utilizador) {
  if (!utilizador || !utilizador.email_verificado || !utilizador.email) {
    return { enviado: false, motivo: "email_nao_confirmado" };
  }
  var ultimoEnvio = utilizador.dois_fatores_email_envio_em
    ? new Date(utilizador.dois_fatores_email_envio_em).getTime()
    : 0;
  var espera = 60 * 1000 - (Date.now() - ultimoEnvio);
  if (ultimoEnvio && espera > 0) {
    return { enviado: false, motivo: "aguarde", aguarde_segundos: Math.ceil(espera / 1000) };
  }
  var codigo = doisFatores.gerarCodigoEmailOtp();
  var expira = new Date(Date.now() + doisFatores.VALIDADE_OTP_EMAIL_MINUTOS * 60 * 1000);
  await utilizador.update({
    dois_fatores_email_codigo: doisFatores.hashCodigoEmailOtp(codigo, utilizador.id),
    dois_fatores_email_expira: expira,
    dois_fatores_email_tentativas: 0,
    dois_fatores_email_envio_em: new Date(),
  });
  var resultado = await emailVerificacao.enviarCodigoOtp(utilizador, codigo);
  return { enviado: !!(resultado && resultado.enviado), motivo: resultado && resultado.enviado ? null : "smtp" };
};

var verificarCodigoDoUtilizador = function (utilizador, codigo) {
  var segredo = doisFatores.desencriptarSegredo(utilizador.dois_fatores_segredo);
  var texto = String(codigo || "").trim();
  if (segredo && /^\d{6}$/.test(texto.replace(/\s/g, "")) && doisFatores.verificarCodigo(segredo, texto)) {
    return { valido: true, recuperacao: false };
  }
  var rec = doisFatores.usarCodigoRecuperacao(utilizador.dois_fatores_codigos, texto);
  if (rec.valido) return { valido: true, recuperacao: true, restantes: rec.restantes };
  return { valido: false };
};

var login = async function (req, res) {
  try {
    var { email, username, password } = req.body;

    if (!email && !username) {
      return res.status(400).json({ error: "Email ou username é obrigatório" });
    }
    if (!password) {
      return res.status(400).json({ error: "Password é obrigatória" });
    }

    var where = email ? { email: email.toLowerCase() } : { username: username.toLowerCase() };

    var utilizador = await encontrarUtilizadorLogin(where);

    // Sem conta com esse email/username: tenta o BI ou o numero de colaborador.
    if (!utilizador && String(email || username || "").indexOf("@") === -1) {
      utilizador = await encontrarUtilizadorPorBi(email || username);
    }

    // Nao se cria conta no login. As contas de colaborador sao criadas por um
    // administrador (ecra de Utilizadores) ou pelo suporte da plataforma.
    if (!utilizador) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    if (bloqueadoAgora(utilizador)) {
      return res.status(429).json({ error: "Demasiadas tentativas. Tente novamente mais tarde." });
    }

    // A palavra-passe e verificada antes de qualquer mensagem sobre o estado da
    // conta, para nao revelar a existencia do email a quem nao a conhece.
    var passwordValida = await utilizador.verificarPassword(password);
    if (!passwordValida) {
      await registarTentativaFalhada(utilizador);
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    if (!utilizador.activo) {
      return res.status(403).json({ error: "Conta desactivada. Contacte o administrador." });
    }

    if (utilizador.bloqueado) {
      return res.status(403).json({ error: "Conta bloqueada. Contacte o administrador." });
    }

    if (utilizador.organizacao && utilizador.organizacao.activo === false) {
      return res.status(403).json({ error: "Organização desactivada. Contacte o suporte." });
    }

    if (await testeExpirado(utilizador)) {
      return res.status(403).json({
        error: "O período de teste terminou. Contacte o suporte para reactivar a conta.",
        teste_expirado: true,
      });
    }

    // A conta da plataforma tem um acesso proprio e nao entra pelo login das
    // organizacoes (nem o login das organizacoes aceita esta conta).
    if (utilizador.super_admin) {
      return res.status(403).json({
        error: "Conta da plataforma. Use o acesso da plataforma em /plataforma/login.",
        acesso_plataforma: true,
      });
    }

    // Contas novas (ou marcadas para tal) so entram depois de confirmar o
    // email. Contas antigas mantem o acesso e sao avisadas na interface.
    if (!utilizador.super_admin && !utilizador.email_verificado && utilizador.email_verificacao_obrigatoria) {
      return res.status(403).json({
        error: "Confirme o seu e-mail antes de entrar. Abra o link enviado para o seu e-mail ou peça ao administrador para confirmar a conta.",
        email_nao_verificado: true,
      });
    }

    // 2FA activo: se este dispositivo nao estiver confiado (14 dias), pede um
    // codigo. O metodo principal e por e-mail: o codigo e enviado de imediato
    // para o email confirmado da conta (se o envio falhar, o ecra permite pedir
    // de novo; o codigo da aplicacao autenticadora continua a ser aceite).
    if (utilizador.dois_fatores_activo) {
      var dispositivo = await dispositivoConfiavel(utilizador, (req.body || {}).dispositivo_token);
      if (!dispositivo) {
        var otpLogin = await enviarOtpEmailUtilizador(utilizador);
        var desafioLogin = await emitirDesafio2fa(utilizador, "org");
        var mensagemOtp = otpLogin.enviado
          ? "Enviámos um código de 6 dígitos para " + mascararEmail(utilizador.email) + ". Introduza-o para entrar."
          : (utilizador.email_verificado && utilizador.email
            ? "Introduza o código de 6 dígitos enviado para " + mascararEmail(utilizador.email) + ". Se não o recebeu, peça um novo código."
            : "Introduza o código de 6 dígitos da sua aplicação autenticadora.");
        return res.status(200).json(Object.assign({
          requer_2fa: true,
          desafio: desafioLogin,
          mensagem: mensagemOtp,
          codigo_enviado: !!otpLogin.enviado,
          codigo_aguarde_segundos: otpLogin.aguarde_segundos || 0,
        }, dadosDesafioEmail(utilizador)));
      }
    }

    await atualizarDadosLogin(utilizador, { ultimo_login: new Date(), tentativas_login: 0, bloqueado_ate: null });

    var token = generateToken(utilizador);

    return res.status(200).json({
      mensagem: "Login realizado com sucesso",
      token: token,
      utilizador: await serializarUtilizador(utilizador),
    });
  } catch (e) {
    console.log("Erro no login:", e.stack || e);
    return res.status(500).json({
      error: "Erro interno do servidor",
      detalhes: process.env.DEBUG_ERRORS === "true" ? String(e.message || e) : undefined,
    });
  }
};

var register = async function (req, res) {
  var t = null;
  try {
    var { nome_completo, email, username, password, telefone, organizacao_id, perfil_id } = req.body;

    if (!nome_completo || !email || !username || !password) {
      return res.status(400).json({ error: "Campos obrigatórios: nome_completo, email, username, password" });
    }

    var erroSenha = validarForcaSenha(password);
    if (erroSenha) {
      return res.status(400).json({ error: erroSenha });
    }

    var existente = await Utilizador.findOne({
      where: { email: email.toLowerCase() },
    });
    if (existente) {
      return res.status(409).json({ error: "Email já está em uso" });
    }

    existente = await Utilizador.findOne({
      where: { username: username.toLowerCase() },
    });
    if (existente) {
      return res.status(409).json({ error: "Username já está em uso" });
    }

    // Isolamento: quem tem organizacao so cria contas na propria. So o
    // super-admin da plataforma pode escolher a organizacao de destino.
    var souSuperAdmin = !!(req.utilizador && req.utilizador.super_admin);
    var orgId = souSuperAdmin ? (organizacao_id || null) : (req.utilizador && req.utilizador.organizacao_id);

    if (!orgId) {
      return res.status(400).json({ error: "Indique a organização do novo utilizador" });
    }

    // O perfil escolhido tem de existir e nao pode ter nivel superior ao de
    // quem cria a conta (evita promocao a administrador por gestores de RH).
    var perfil = null;
    if (perfil_id) {
      var validacaoPerfil = await validarPerfis(req.utilizador, [perfil_id]);
      if (validacaoPerfil.erro) {
        return res.status(validacaoPerfil.status || 400).json({ error: validacaoPerfil.erro });
      }
      perfil = validacaoPerfil.perfis[0];
    } else {
      perfil = await Perfil.findOne({ where: { nome: "Colaborador" } });
      if (perfil) {
        var validacaoPadrao = await validarPerfis(req.utilizador, [perfil.id]);
        if (validacaoPadrao.erro) {
          return res.status(validacaoPadrao.status || 403).json({ error: validacaoPadrao.erro });
        }
      }
    }

    // O registo tambem respeita o limite de utilizadores do plano da organizacao
    // (o super-admin da plataforma nao e limitado, tal como na gestao de utilizadores).
    // A organizacao fica bloqueada durante a verificacao e a criacao para dois
    // registos em simultaneo nao ultrapassarem o limite.
    var orgDestino = null;
    if (!souSuperAdmin) {
      t = await sequelize.transaction();
      orgDestino = await Organizacao.findByPk(orgId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!orgDestino || orgDestino.activo === false) {
        await t.rollback();
        t = null;
        return res.status(404).json({ error: "Organização não encontrada ou desactivada" });
      }
      var erroLimite = await verificarLimitePlano(orgId, t);
      if (erroLimite) {
        await t.rollback();
        t = null;
        return res.status(403).json({ error: erroLimite });
      }
    } else {
      orgDestino = await Organizacao.findByPk(orgId);
      if (!orgDestino || orgDestino.activo === false) {
        return res.status(404).json({ error: "Organização não encontrada ou desactivada" });
      }
    }

    var novoUtilizador = await Utilizador.create({
      nome_completo: nome_completo,
      email: email.toLowerCase(),
      username: username.toLowerCase(),
      password: password,
      telefone: telefone || null,
      organizacao_id: orgId,
      perfil_id: perfil ? perfil.id : null,
      must_change_password: true,
      email_verificado: false,
      email_verificacao_obrigatoria: true,
    }, t ? { transaction: t } : {});

    if (t) {
      await t.commit();
      t = null;
    }

    // Envia o link de confirmacao para o email indicado (em segundo plano).
    emailVerificacao.emitirEmSegundoPlano(novoUtilizador);

    var completo = await encontrarUtilizadorLogin({ id: novoUtilizador.id });

    var token = generateToken(completo);

    return res.status(201).json({
      mensagem: "Utilizador criado com sucesso. É necessário confirmar o e-mail antes do primeiro acesso.",
      token: token,
      utilizador: await serializarUtilizador(completo),
      email_verificacao_obrigatoria: true,
    });
  } catch (e) {
    if (t) await t.rollback().catch(function () {});
    console.log("Erro no register:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getProfile = async function (req, res) {
  try {
    return res.status(200).json({
      utilizador: await serializarUtilizador(req.utilizador),
    });
  } catch (e) {
    console.log("Erro no perfil:", e.stack || e);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var changePassword = async function (req, res) {
  try {
    var { password_atual, password_nova } = req.body;

    if (!password_atual || !password_nova) {
      return res.status(400).json({ error: "Password actual e nova password são obrigatórias" });
    }

    var erroSenha = validarForcaSenha(password_nova);
    if (erroSenha) {
      return res.status(400).json({ error: erroSenha });
    }

    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    var valid = await utilizador.verificarPassword(password_atual);

    if (!valid) {
      return res.status(401).json({ error: "Password actual incorreta" });
    }

    await utilizador.update(limparCamposOtpEmail(limparCamposDesafio({
      password: password_nova,
      must_change_password: false,
      // Invalida sessoes antigas e links de recuperacao pendentes.
      sessao_versao: proximaVersaoSessao(utilizador),
      token_recuperacao_hash: null,
      token_recuperacao_expira: null,
    })));

    // Trocar a palavra-passe invalida os dispositivos confiaveis antigos.
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* nao impedir a troca de senha */ }

    return res.status(200).json({
      mensagem: "Password alterada com sucesso",
      token: generateToken(utilizador),
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Login exclusivo do painel da plataforma. Nao cria contas, nao revela se um
// email pertence a uma organizacao e recusa tudo o que nao seja super-admin.
var loginPlataforma = async function (req, res) {
  try {
    var { email, username, password } = req.body || {};

    if (!email && !username) {
      return res.status(400).json({ error: "Email ou username é obrigatório" });
    }
    if (!password) {
      return res.status(400).json({ error: "Password é obrigatória" });
    }

    var where = email
      ? { email: String(email).toLowerCase() }
      : { username: String(username).toLowerCase() };

    var utilizador = await encontrarUtilizadorLogin(where);

    if (!utilizador || !utilizador.super_admin) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    if (!utilizador.activo) {
      return res.status(403).json({ error: "Conta desactivada. Contacte o suporte." });
    }

    if (utilizador.bloqueado) {
      return res.status(403).json({ error: "Conta bloqueada. Contacte o suporte." });
    }

    if (bloqueadoAgora(utilizador)) {
      return res.status(429).json({ error: "Demasiadas tentativas. Tente novamente mais tarde." });
    }

    var passwordValida = await utilizador.verificarPassword(password);
    if (!passwordValida) {
      await registarTentativaFalhada(utilizador);
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    // 2FA activo: se este dispositivo nao estiver confiado (14 dias), pede codigo
    // enviado por e-mail (metodo principal).
    if (utilizador.dois_fatores_activo) {
      var dispositivoPlat = await dispositivoConfiavel(utilizador, (req.body || {}).dispositivo_token);
      if (!dispositivoPlat) {
        var otpPlat = await enviarOtpEmailUtilizador(utilizador);
        var desafioPlat = await emitirDesafio2fa(utilizador, "plataforma");
        var mensagemOtpPlat = otpPlat.enviado
          ? "Enviámos um código de 6 dígitos para " + mascararEmail(utilizador.email) + ". Introduza-o para entrar."
          : (utilizador.email_verificado && utilizador.email
            ? "Introduza o código de 6 dígitos enviado para " + mascararEmail(utilizador.email) + ". Se não o recebeu, peça um novo código."
            : "Introduza o código de 6 dígitos da sua aplicação autenticadora.");
        return res.status(200).json(Object.assign({
          requer_2fa: true,
          desafio: desafioPlat,
          mensagem: mensagemOtpPlat,
          codigo_enviado: !!otpPlat.enviado,
          codigo_aguarde_segundos: otpPlat.aguarde_segundos || 0,
        }, dadosDesafioEmail(utilizador)));
      }
    }

    await atualizarDadosLogin(utilizador, { ultimo_login: new Date(), tentativas_login: 0, bloqueado_ate: null });

    return res.status(200).json({
      mensagem: "Sessão da plataforma iniciada",
      token: generateToken(utilizador),
      utilizador: await serializarUtilizador(utilizador),
    });
  } catch (e) {
    console.log("Erro no login da plataforma:", e.stack || e);
    return res.status(500).json({
      error: "Erro interno do servidor",
      detalhes: process.env.DEBUG_ERRORS === "true" ? String(e.message || e) : undefined,
    });
  }
};

// ==================== 2FA: VERIFICAR DESAFIO (LOGIN) ====================

var verificar2fa = async function (req, res) {
  try {
    var corpo = req.body || {};
    var desafio = String(corpo.desafio || "").trim();
    var codigo = codigoDoCorpo(req);

    if (!desafio) {
      return res.status(400).json({ error: "Desafio em falta. Inicie sessão novamente." });
    }
    if (!codigo) {
      return res.status(400).json({ error: "Introduza o código de 6 dígitos." });
    }

    // O desafio e um token aleatorio opaco (sem id/uid). Procuramos a conta
    // pelo hash guardado na BD e confirmamos expiracao/ambito.
    if (!/^[a-f0-9]{64}$/i.test(desafio)) {
      return res.status(400).json({ error: "O pedido expirou. Inicie sessão novamente." });
    }
    var hashDesafio = doisFatores.hashTokenDesafio(desafio);
    var utilizador = await encontrarUtilizadorLogin({ dois_fatores_desafio_hash: hashDesafio });
    if (!utilizador) {
      return res.status(400).json({ error: "O pedido expirou. Inicie sessão novamente." });
    }
    var ambito = utilizador.dois_fatores_desafio_ambito === "plataforma" ? "plataforma" : "org";
    if (!doisFatores.desafioValido(utilizador, desafio, ambito)) {
      return res.status(400).json({ error: "O pedido expirou. Inicie sessão novamente." });
    }
    if (!utilizador.activo) {
      return res.status(403).json({ error: "Conta desactivada. Contacte o administrador." });
    }
    if (utilizador.bloqueado) {
      return res.status(403).json({ error: "Conta bloqueada. Contacte o administrador." });
    }
    if (bloqueadoAgora(utilizador)) {
      return res.status(429).json({ error: "Demasiadas tentativas. Tente novamente mais tarde." });
    }
    // O ambito do desafio tem de coincidir com o tipo de conta.
    if (ambito === "plataforma" && !utilizador.super_admin) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }
    if (ambito === "org" && utilizador.super_admin) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }
    if (ambito === "org" && utilizador.organizacao && utilizador.organizacao.activo === false) {
      return res.status(403).json({ error: "Organização desactivada. Contacte o suporte." });
    }
    if (ambito === "org" && await testeExpirado(utilizador)) {
      return res.status(403).json({
        error: "O período de teste terminou. Contacte o suporte para reactivar a conta.",
        teste_expirado: true,
      });
    }
    if (!utilizador.dois_fatores_activo) {
      return res.status(400).json({ error: "A verificação em dois passos não está activa nesta conta." });
    }

    var resultado = verificarCodigoDoUtilizador(utilizador, codigo);
    if (!resultado.valido) {
      // Alternativa: codigo OTP enviado por email (valido 10 min, uso unico,
      // maximo 5 tentativas). O codigo e apagado ao acertar ou ao esgotar.
      var otpEmail = verificarCodigoEmailOtp(utilizador, codigo);
      if (otpEmail.valido) {
        resultado = { valido: true, recuperacao: false, otp_email: true };
      } else {
        if (utilizador.dois_fatores_email_codigo) {
          var expirado = !utilizador.dois_fatores_email_expira ||
            new Date(utilizador.dois_fatores_email_expira).getTime() < Date.now();
          if (expirado || otpEmail.tentativas >= doisFatores.MAX_TENTATIVAS_OTP_EMAIL) {
            await atualizarDadosLogin(utilizador, limparCamposOtpEmail({}));
          } else if (otpEmail.tentativas) {
            await atualizarDadosLogin(utilizador, { dois_fatores_email_tentativas: otpEmail.tentativas });
          }
        }
        await registarTentativaFalhada(utilizador);
        return res.status(400).json({ error: "Código inválido. Tente novamente." });
      }
    }

    var dadosActualizar = limparCamposDesafio({ ultimo_login: new Date(), tentativas_login: 0, bloqueado_ate: null });
    if (resultado.recuperacao) dadosActualizar.dois_fatores_codigos = resultado.restantes;
    if (resultado.otp_email) limparCamposOtpEmail(dadosActualizar);
    await atualizarDadosLogin(utilizador, dadosActualizar);

    var resposta = {
      mensagem: "Login realizado com sucesso",
      token: generateToken(utilizador),
      utilizador: await serializarUtilizador(utilizador),
    };

    if (querLembrarDispositivo(corpo.lembrar_dispositivo)) {
      var dispositivo = await criarDispositivoConfiavel(utilizador, req);
      if (dispositivo) {
        resposta.dispositivo_token = dispositivo.token;
        resposta.dispositivo_expira_em = dispositivo.expira_em;
      }
    }

    return res.status(200).json(resposta);
  } catch (e) {
    console.log("Erro ao verificar 2FA:", e.stack || e);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Envia um codigo OTP de 6 digitos para o email confirmado da conta, como
// alternativa ao codigo da aplicacao autenticadora. So funciona depois de a
// palavra-passe ter sido validada (desafio assinado, 5 min) e o email estar
// confirmado. Limites: 60s entre envios + rate limit + codigo expira em 10 min
// + maximo 5 tentativas. Resposta nunca revela se o email existe.
var enviarCodigo2faEmail = async function (req, res) {
  var mensagemGenerica = "Se o e-mail estiver confirmado, enviámos um código de verificação. Verifique a caixa de entrada e o lixo eletrónico.";
  try {
    var desafio = String((req.body || {}).desafio || "").trim();
    if (!desafio) {
      return res.status(400).json({ error: "Desafio em falta. Inicie sessão novamente." });
    }
    if (!/^[a-f0-9]{64}$/i.test(desafio)) {
      return res.status(400).json({ error: "O pedido expirou. Inicie sessão novamente." });
    }
    var hashDesafio = doisFatores.hashTokenDesafio(desafio);
    var utilizador = await Utilizador.findOne({ where: { dois_fatores_desafio_hash: hashDesafio } });
    if (!utilizador) {
      return res.status(400).json({ error: "O pedido expirou. Inicie sessão novamente." });
    }
    var ambito = utilizador.dois_fatores_desafio_ambito === "plataforma" ? "plataforma" : "org";
    if (!doisFatores.desafioValido(utilizador, desafio, ambito)) {
      return res.status(400).json({ error: "O pedido expirou. Inicie sessão novamente." });
    }
    if (!utilizador.activo || utilizador.bloqueado || bloqueadoAgora(utilizador)) {
      return res.status(200).json({ mensagem: mensagemGenerica });
    }
    // O desafio so serve para o tipo de conta certo (org ou plataforma).
    if (ambito === "plataforma" && !utilizador.super_admin) {
      return res.status(200).json({ mensagem: mensagemGenerica });
    }
    if (ambito === "org" && utilizador.super_admin) {
      return res.status(200).json({ mensagem: mensagemGenerica });
    }
    if (!utilizador.dois_fatores_activo || !utilizador.email_verificado || !utilizador.email) {
      return res.status(200).json({
        mensagem: mensagemGenerica,
        enviado: false,
        email_confirmado: false,
      });
    }

    var ultimoEnvio = utilizador.dois_fatores_email_envio_em
      ? new Date(utilizador.dois_fatores_email_envio_em).getTime()
      : 0;
    var espera = 60 * 1000 - (Date.now() - ultimoEnvio);
    if (ultimoEnvio && espera > 0) {
      return res.status(200).json({
        mensagem: "Aguarde " + Math.ceil(espera / 1000) + " segundos antes de pedir um novo código.",
        enviado: false,
        aguarde_segundos: Math.ceil(espera / 1000),
      });
    }

    var codigo = doisFatores.gerarCodigoEmailOtp();
    var expira = new Date(Date.now() + doisFatores.VALIDADE_OTP_EMAIL_MINUTOS * 60 * 1000);
    await utilizador.update({
      dois_fatores_email_codigo: doisFatores.hashCodigoEmailOtp(codigo, utilizador.id),
      dois_fatores_email_expira: expira,
      dois_fatores_email_tentativas: 0,
      dois_fatores_email_envio_em: new Date(),
    });

    var resultado = await emailVerificacao.enviarCodigoOtp(utilizador, codigo);
    return res.status(200).json({
      mensagem: resultado && resultado.enviado
        ? "Código enviado para " + mascararEmail(utilizador.email) + ". Válido durante " + doisFatores.VALIDADE_OTP_EMAIL_MINUTOS + " minutos."
        : "Não foi possível enviar o e-mail agora. Use o código da aplicação autenticadora ou tente mais tarde.",
      enviado: !!(resultado && resultado.enviado),
      smtp_configurado: !!(resultado && resultado.smtp_configurado),
      email_mascarado: mascararEmail(utilizador.email),
    });
  } catch (e) {
    console.log("Erro ao enviar codigo 2FA por email:", e.message);
    return res.status(200).json({ mensagem: mensagemGenerica });
  }
};

// ==================== 2FA: CONFIGURAR / ACTIVAR / DESACTIVAR ====================

var MINUTOS_PENDENTE = 15;

var configurar2fa = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (utilizador.dois_fatores_activo) {
      return res.status(409).json({ error: "A verificação em dois passos já está activa nesta conta." });
    }

    var segredo = doisFatores.gerarSegredo();
    await utilizador.update({
      dois_fatores_pendente: doisFatores.encriptarSegredo(segredo),
      dois_fatores_pendente_em: new Date(),
    });

    var conta = utilizador.email || utilizador.username || "conta";
    var uri = doisFatores.uriOtpauth(segredo, conta, doisFatores.EMISSOR);
    var qr = null;
    try {
      qr = await QRCode.toDataURL(uri, { margin: 1, width: 260 });
    } catch (eQr) {
      console.log(" Aviso: não foi possível gerar o QR code:", eQr.message);
    }

    return res.status(200).json({
      mensagem: "Leia o código QR com a sua aplicação autenticadora e introduza o código de 6 dígitos.",
      segredo: segredo,
      otpauth: uri,
      qr: qr,
      emissor: doisFatores.EMISSOR,
      conta: conta,
      validade_minutos: MINUTOS_PENDENTE,
    });
  } catch (e) {
    console.log("Erro ao configurar 2FA:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var activar2fa = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (utilizador.dois_fatores_activo) {
      return res.status(409).json({ error: "A verificação em dois passos já está activa nesta conta." });
    }

    var segredo = doisFatores.desencriptarSegredo(utilizador.dois_fatores_pendente);
    var pendenteEm = utilizador.dois_fatores_pendente_em ? new Date(utilizador.dois_fatores_pendente_em).getTime() : 0;
    if (!segredo || !pendenteEm || Date.now() - pendenteEm > MINUTOS_PENDENTE * 60 * 1000) {
      return res.status(400).json({ error: "A configuração expirou. Peça um novo código QR." });
    }

    var codigo = codigoDoCorpo(req);
    if (!doisFatores.verificarCodigo(segredo, codigo)) {
      return res.status(400).json({ error: "Código inválido. Confirme o código que aparece na aplicação." });
    }

    var codigos = doisFatores.gerarCodigosRecuperacao();
    await utilizador.update(limparCamposOtpEmail(limparCamposDesafio({
      dois_fatores_activo: true,
      dois_fatores_segredo: doisFatores.encriptarSegredo(segredo),
      dois_fatores_codigos: doisFatores.hashesDeCodigos(codigos),
      dois_fatores_activado_em: new Date(),
      dois_fatores_pendente: null,
      dois_fatores_pendente_em: null,
      // Activar o 2FA encerra as outras sessoes antigas.
      sessao_versao: proximaVersaoSessao(utilizador),
    })));

    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    return res.status(200).json({
      mensagem: "Verificação em dois passos activada. Guarde os códigos de recuperação num local seguro.",
      codigos_recuperacao: codigos,
      dois_fatores_activo: true,
      token: generateToken(utilizador),
    });
  } catch (e) {
    console.log("Erro ao activar 2FA:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var desativar2fa = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (exigir2fa(utilizador)) {
      return res.status(403).json({ error: "A verificação em dois passos é obrigatória nas contas de administração." });
    }
    if (!utilizador.dois_fatores_activo) {
      return res.status(400).json({ error: "A verificação em dois passos não está activa." });
    }

    var corpo = req.body || {};
    var senha = String(corpo.password || corpo.palavra_passe || "").trim();
    if (!senha) {
      return res.status(400).json({ error: "Introduza a sua palavra-passe." });
    }
    var passwordValida = await utilizador.verificarPassword(senha);
    if (!passwordValida) {
      return res.status(400).json({ error: "Palavra-passe incorreta." });
    }

    var codigoIntroduzido = codigoDoCorpo(req);
    var resultado = verificarCodigoDoUtilizador(utilizador, codigoIntroduzido);
    if (!resultado.valido) {
      // Alternativa por email: codigo OTP pedido na pagina de seguranca.
      var otpSessao = verificarCodigoEmailOtp(utilizador, codigoIntroduzido);
      if (otpSessao.valido) resultado = { valido: true, recuperacao: false, otp_email: true };
    }
    if (!resultado.valido) {
      return res.status(400).json({ error: "Código de verificação inválido." });
    }

    await utilizador.update(limparCamposOtpEmail(limparCamposDesafio({
      dois_fatores_activo: false,
      dois_fatores_segredo: null,
      dois_fatores_pendente: null,
      dois_fatores_pendente_em: null,
      dois_fatores_codigos: null,
      dois_fatores_activado_em: null,
      // Desactivar o 2FA encerra as outras sessoes antigas.
      sessao_versao: proximaVersaoSessao(utilizador),
    })));
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    return res.status(200).json({
      mensagem: "Verificação em dois passos desactivada.",
      dois_fatores_activo: false,
      token: generateToken(utilizador),
    });
  } catch (e) {
    console.log("Erro ao desactivar 2FA:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var regenerarCodigosRecuperacao = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!utilizador.dois_fatores_activo) {
      return res.status(400).json({ error: "A verificação em dois passos não está activa." });
    }

    var senha = String((req.body || {}).password || (req.body || {}).palavra_passe || "").trim();
    if (!senha || !(await utilizador.verificarPassword(senha))) {
      return res.status(400).json({ error: "Palavra-passe incorreta." });
    }
    var codigoIntroduzido = codigoDoCorpo(req);
    var resultado = verificarCodigoDoUtilizador(utilizador, codigoIntroduzido);
    if (!resultado.valido) {
      // Alternativa por email: codigo OTP pedido na pagina de seguranca.
      var otpSessao = verificarCodigoEmailOtp(utilizador, codigoIntroduzido);
      if (otpSessao.valido) resultado = { valido: true, recuperacao: false, otp_email: true };
    }
    if (!resultado.valido) {
      return res.status(400).json({ error: "Código de verificação inválido." });
    }

    var codigos = doisFatores.gerarCodigosRecuperacao();
    await utilizador.update({ dois_fatores_codigos: doisFatores.hashesDeCodigos(codigos) });
    return res.status(200).json({
      mensagem: "Novos códigos de recuperação gerados. Guarde-os num local seguro.",
      codigos_recuperacao: codigos,
    });
  } catch (e) {
    console.log("Erro ao gerar códigos de recuperação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== 2FA: DISPOSITIVOS CONFIAVEIS ====================

var listarDispositivos = async function (req, res) {
  try {
    var lista = await DispositivoConfiavel.findAll({
      where: { utilizador_id: req.utilizador.id, expira_em: { [Op.gt]: new Date() } },
      order: [["createdAt", "DESC"]],
    });
    var dados = (lista || []).map(function (d) {
      var j = d.toJSON ? d.toJSON() : d;
      return {
        id: j.id,
        nome: j.nome || "Dispositivo",
        expira_em: j.expira_em,
        ultima_utilizacao_em: j.ultima_utilizacao_em,
        criado_em: j.createdAt,
      };
    });
    return res.status(200).json({ dados: dados, dias_lembranca: DIAS_DISPOSITIVO });
  } catch (e) {
    console.log("Erro ao listar dispositivos:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var revogarDispositivo = async function (req, res) {
  try {
    var apagados = await DispositivoConfiavel.destroy({
      where: { id: req.params.id, utilizador_id: req.utilizador.id },
    });
    if (!apagados) {
      return res.status(404).json({ error: "Dispositivo não encontrado." });
    }
    return res.status(200).json({ mensagem: "Dispositivo removido. Será pedido código no próximo acesso." });
  } catch (e) {
    console.log("Erro ao revogar dispositivo:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var revogarTodosDispositivos = async function (req, res) {
  try {
    var apagados = await DispositivoConfiavel.destroy({ where: { utilizador_id: req.utilizador.id } });
    return res.status(200).json({
      mensagem: "Todos os dispositivos confiáveis foram removidos.",
      removidos: apagados || 0,
    });
  } catch (e) {
    console.log("Erro ao revogar dispositivos:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== VERIFICACAO DE EMAIL ====================

var prepararTokenVerificacao = async function (utilizador) {
  var gerado = emailVerificacao.gerarToken();
  var expira = new Date(Date.now() + emailVerificacao.VALIDADE_HORAS * 60 * 60 * 1000);
  await utilizador.update({
    token_verificacao_email: gerado.hash,
    token_verificacao_expira: expira,
  });
  return gerado.token;
};

// Preparar token + enviar email. Devolve o resultado de email.enviar.
var enviarVerificacaoPara = async function (utilizador) {
  var token = await prepararTokenVerificacao(utilizador);
  return await emailVerificacao.enviarVerificacao(utilizador, token);
};

// Publico: reenvia o link de confirmacao. Responde sempre de forma generica
// para nao revelar se o email existe na base de dados.
var reenviarVerificacao = async function (req, res) {
  var mensagemGenerica = "Se o e-mail indicado existir e ainda não estiver confirmado, enviámos um link de confirmação.";
  try {
    var email = String((req.body || {}).email || "").trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "Indique o seu e-mail." });
    }
    var utilizador = await Utilizador.findOne({ where: { email: email } });
    if (utilizador && !utilizador.email_verificado) {
      var resultado = await enviarVerificacaoPara(utilizador);
      console.log(" Verificacao de email para " + email + ": " + (resultado && resultado.mensagem || "sem detalhes"));
    }
    return res.status(200).json({ mensagem: mensagemGenerica });
  } catch (e) {
    console.log("Erro ao reenviar verificacao de email:", e.message);
    return res.status(200).json({ mensagem: mensagemGenerica });
  }
};

// Autenticado: reenvia para o email da propria conta.
var reenviarVerificacaoAutenticado = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (utilizador.email_verificado) {
      return res.status(400).json({ error: "O seu e-mail já está confirmado." });
    }
    var resultado = await enviarVerificacaoPara(utilizador);
    var enviado = !!(resultado && resultado.enviado);
    return res.status(200).json({
      enviado: enviado,
      smtp_configurado: !!(resultado && resultado.smtp_configurado),
      mensagem: enviado
        ? "Enviámos um link de confirmação para " + utilizador.email + ". Verifique a caixa de entrada e o lixo eletrónico."
        : "Não foi possível enviar o e-mail agora. Peça ao administrador para confirmar a conta ou tente mais tarde.",
    });
  } catch (e) {
    console.log("Erro ao reenviar verificacao (autenticado):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Publico: confirma o email a partir do token recebido por email.
var confirmarEmail = async function (req, res) {
  try {
    var token = String((req.body || {}).token || "").trim();
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ error: "Link inválido ou expirado. Peça um novo e-mail de confirmação." });
    }
    var hash = emailVerificacao.hashToken(token);
    var utilizador = await Utilizador.findOne({ where: { token_verificacao_email: hash } });
    if (!utilizador) {
      return res.status(400).json({ error: "Link inválido ou expirado. Peça um novo e-mail de confirmação." });
    }
    var expira = utilizador.token_verificacao_expira ? new Date(utilizador.token_verificacao_expira).getTime() : 0;
    if (!expira || expira < Date.now()) {
      return res.status(400).json({ error: "O link expirou. Peça um novo e-mail de confirmação." });
    }

    await utilizador.update({
      email_verificado: true,
      email_verificado_em: new Date(),
      email_verificacao_obrigatoria: false,
      token_verificacao_email: null,
      token_verificacao_expira: null,
    });

    return res.status(200).json({ mensagem: "E-mail confirmado com sucesso. Já pode iniciar sessão." });
  } catch (e) {
    console.log("Erro ao confirmar email:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== RECUPERAR PALAVRA-PASSE POR EMAIL ====================
// Pedido publico. So envia link para contas activas com email CONFIRMADO.
// Resposta e sempre a mesma (nao revela se o email existe). Token aleatorio
// de 32 bytes (64 hex), guardado apenas como hash, expira em 30 min, uso unico.
var recuperarSenha = async function (req, res) {
  var mensagem = "Se o e-mail pertencer a uma conta com e-mail confirmado, enviámos um link para criar uma nova palavra-passe. Verifique a caixa de entrada e o lixo eletrónico.";
  try {
    var emailPedido = String((req.body || {}).email || "").trim().toLowerCase();
    if (!emailPedido) {
      return res.status(400).json({ error: "Indique o seu e-mail." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailPedido) || emailPedido.length > 190) {
      return res.status(400).json({ error: "Indique um endereço de e-mail válido." });
    }
    var utilizador = await Utilizador.findOne({ where: { email: emailPedido } });
    if (utilizador && utilizador.activo && !utilizador.bloqueado && utilizador.email_verificado && utilizador.email) {
      // Um pedido novo substitui o link anterior. Para evitar bombardeamento
      // do email da vitima, so se gera/envia outro passado 60 segundos.
      var expiraAtual = utilizador.token_recuperacao_expira
        ? new Date(utilizador.token_recuperacao_expira).getTime()
        : 0;
      var emitidoEm = expiraAtual
        ? expiraAtual - emailVerificacao.VALIDADE_RECUPERACAO_MINUTOS * 60 * 1000
        : 0;
      var podePedir = !expiraAtual || expiraAtual < Date.now() || (Date.now() - emitidoEm >= 60 * 1000);
      if (podePedir) {
        var gerado = emailVerificacao.gerarTokenRecuperacao();
        var expira = new Date(Date.now() + emailVerificacao.VALIDADE_RECUPERACAO_MINUTOS * 60 * 1000);
        await utilizador.update({
          token_recuperacao_hash: gerado.hash,
          token_recuperacao_expira: expira,
        });
        var resultado = await emailVerificacao.enviarRecuperacaoSenha(utilizador, gerado.token);
        console.log(" Recuperacao de senha para " + emailPedido + ": " + (resultado && resultado.mensagem || "sem detalhes"));
      }
    }
    return res.status(200).json({ mensagem: mensagem });
  } catch (e) {
    console.log("Erro ao pedir recuperacao de senha:", e.message);
    return res.status(200).json({ mensagem: mensagem });
  }
};

// Define a nova palavra-passe a partir do link recebido por email.
// O token identifica so a conta dona do link; nao aceita id de utilizador.
var redefinirSenha = async function (req, res) {
  try {
    var corpo = req.body || {};
    var token = String(corpo.token || "").trim();
    var password = String(corpo.password || corpo.nova_password || corpo.novaPalavraPasse || "");
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ error: "Link inválido ou expirado. Peça um novo link de recuperação." });
    }
    var erroSenha = validarForcaSenha(password);
    if (erroSenha) {
      return res.status(400).json({ error: erroSenha });
    }
    var hash = emailVerificacao.hashTokenRecuperacao(token);
    var utilizador = await Utilizador.findOne({ where: { token_recuperacao_hash: hash } });
    if (!utilizador) {
      return res.status(400).json({ error: "Link inválido ou expirado. Peça um novo link de recuperação." });
    }
    var expira = utilizador.token_recuperacao_expira ? new Date(utilizador.token_recuperacao_expira).getTime() : 0;
    if (!expira || expira < Date.now()) {
      await utilizador.update({ token_recuperacao_hash: null, token_recuperacao_expira: null });
      return res.status(400).json({ error: "O link expirou. Peça um novo link de recuperação." });
    }
    if (!utilizador.activo || utilizador.bloqueado) {
      return res.status(400).json({ error: "Não foi possível alterar a palavra-passe. Contacte o administrador." });
    }

    await utilizador.update(limparCamposOtpEmail(limparCamposDesafio({
      password: password,
      token_recuperacao_hash: null,
      token_recuperacao_expira: null,
      must_change_password: false,
      tentativas_login: 0,
      bloqueado_ate: null,
      // Invalida todas as sessoes antigas (mesmo antes de o token expirar).
      sessao_versao: proximaVersaoSessao(utilizador),
    })));
    // A nova palavra-passe invalida os dispositivos confiaveis antigos.
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    return res.status(200).json({ mensagem: "Palavra-passe alterada com sucesso. Já pode iniciar sessão com a nova palavra-passe." });
  } catch (e) {
    console.log("Erro ao redefinir senha:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== 2FA POR EMAIL (METODO PRINCIPAL) ====================
// Activacao em dois passos, para utilizador autenticado:
//   1) iniciar2faEmail -> envia codigo de 6 digitos para o email confirmado
//   2) confirmar2faEmail -> valida o codigo e liga o 2FA
// O estado e guardado nos campos dois_fatores_email_* (hash, nunca o codigo).

var iniciar2faEmail = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (utilizador.dois_fatores_activo) {
      return res.status(409).json({ error: "A verificação em dois passos já está activa nesta conta." });
    }
    if (!utilizador.email || !utilizador.email_verificado) {
      return res.status(400).json({
        error: "Confirme o seu e-mail antes de activar a verificação em dois passos.",
        email_nao_confirmado: true,
      });
    }

    var envio = await enviarOtpEmailUtilizador(utilizador);
    if (envio.enviado) {
      return res.status(200).json({
        mensagem: "Enviámos um código de 6 dígitos para " + mascararEmail(utilizador.email) + ". Válido durante " + doisFatores.VALIDADE_OTP_EMAIL_MINUTOS + " minutos.",
        enviado: true,
        email_mascarado: mascararEmail(utilizador.email),
      });
    }
    if (envio.motivo === "aguarde") {
      return res.status(200).json({
        mensagem: "Aguarde " + envio.aguarde_segundos + " segundos antes de pedir um novo código. Se já recebeu um, introduza-o abaixo.",
        enviado: false,
        aguarde_segundos: envio.aguarde_segundos,
        email_mascarado: mascararEmail(utilizador.email),
      });
    }
    return res.status(502).json({ error: "Não foi possível enviar o código por e-mail agora. Tente novamente." });
  } catch (e) {
    console.log("Erro ao iniciar 2FA por email:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var confirmar2faEmail = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (utilizador.dois_fatores_activo) {
      return res.status(409).json({ error: "A verificação em dois passos já está activa nesta conta." });
    }
    var codigo = codigoDoCorpo(req);
    if (!/^\d{6}$/.test(codigo.replace(/\s/g, ""))) {
      return res.status(400).json({ error: "Introduza o código de 6 dígitos enviado por e-mail." });
    }

    var otp = verificarCodigoEmailOtp(utilizador, codigo);
    if (!otp.valido) {
      if (utilizador.dois_fatores_email_codigo) {
        var expirado = !utilizador.dois_fatores_email_expira ||
          new Date(utilizador.dois_fatores_email_expira).getTime() < Date.now();
        if (expirado || otp.tentativas >= doisFatores.MAX_TENTATIVAS_OTP_EMAIL) {
          await atualizarDadosLogin(utilizador, limparCamposOtpEmail({}));
          return res.status(400).json({ error: "O código expirou. Peça um novo código por e-mail." });
        }
        if (otp.tentativas) {
          await atualizarDadosLogin(utilizador, { dois_fatores_email_tentativas: otp.tentativas });
        }
      }
      return res.status(400).json({ error: "Código inválido. Confirme o código recebido no e-mail." });
    }

    await utilizador.update(limparCamposOtpEmail(limparCamposDesafio({
      dois_fatores_activo: true,
      dois_fatores_activado_em: new Date(),
      dois_fatores_pendente: null,
      dois_fatores_pendente_em: null,
      // Activar o 2FA encerra as outras sessoes antigas.
      sessao_versao: proximaVersaoSessao(utilizador),
    })));

    return res.status(200).json({
      mensagem: "Verificação em dois passos activada. Ao entrar, será enviado um código de 6 dígitos para o seu e-mail.",
      dois_fatores_activo: true,
      token: generateToken(utilizador),
    });
  } catch (e) {
    console.log("Erro ao confirmar 2FA por email:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Pedir um codigo por e-mail com a sessao aberta (para desactivar o 2FA ou
// confirmar uma accao sensivel).
var enviarCodigo2faSessao = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!utilizador.dois_fatores_activo) {
      return res.status(400).json({ error: "A verificação em dois passos não está activa nesta conta." });
    }
    if (!utilizador.email || !utilizador.email_verificado) {
      return res.status(400).json({ error: "O e-mail da conta ainda não está confirmado." });
    }
    var envio = await enviarOtpEmailUtilizador(utilizador);
    if (envio.enviado) {
      return res.status(200).json({
        mensagem: "Código enviado para " + mascararEmail(utilizador.email) + ". Válido durante " + doisFatores.VALIDADE_OTP_EMAIL_MINUTOS + " minutos.",
        enviado: true,
        email_mascarado: mascararEmail(utilizador.email),
      });
    }
    if (envio.motivo === "aguarde") {
      return res.status(200).json({
        mensagem: "Aguarde " + envio.aguarde_segundos + " segundos antes de pedir um novo código.",
        enviado: false,
        aguarde_segundos: envio.aguarde_segundos,
      });
    }
    return res.status(502).json({ error: "Não foi possível enviar o código por e-mail agora. Tente novamente." });
  } catch (e) {
    console.log("Erro ao enviar codigo 2FA por email (sessao):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== ALTERAR O PROPRIO EMAIL ====================
// Utilizador autenticado (painel) altera o email da propria conta. Pede a
// palavra-passe actual, verifica que o endereco nao esta em uso e envia um
// link de confirmacao para o novo endereco.
var alterarMeuEmail = async function (req, res) {
  try {
    var corpo = req.body || {};
    var novoEmail = String(corpo.new_email || corpo.novo_email || corpo.email || "").trim().toLowerCase();
    var senha = String(corpo.current_password || corpo.password || corpo.palavra_passe || "");
    if (!novoEmail || !senha) {
      return res.status(400).json({ error: "Indique o novo e-mail e a palavra-passe actual." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(novoEmail) || novoEmail.length > 190) {
      return res.status(400).json({ error: "Introduza um endereço de e-mail válido." });
    }

    var utilizador = await Utilizador.findByPk(req.utilizador.id);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!(await utilizador.verificarPassword(senha))) {
      return res.status(400).json({ error: "Palavra-passe incorrecta." });
    }
    if (String(utilizador.email || "").trim().toLowerCase() === novoEmail) {
      return res.status(400).json({ error: "O novo e-mail tem de ser diferente do actual." });
    }
    var existente = await Utilizador.findOne({ where: { email: novoEmail, id: { [Op.ne]: utilizador.id } } });
    if (existente) {
      return res.status(409).json({ error: "Este e-mail já está em uso por outra conta." });
    }

    await utilizador.update(limparCamposOtpEmail({
      email: novoEmail,
      email_verificado: false,
      email_verificado_em: null,
      token_verificacao_email: null,
      token_verificacao_expira: null,
      // Um link de recuperacao pendente para o email antigo deixa de valer.
      token_recuperacao_hash: null,
      token_recuperacao_expira: null,
    }));

    var resultado = await enviarVerificacaoPara(utilizador);
    var enviado = !!(resultado && resultado.enviado);
    return res.status(200).json({
      mensagem: enviado
        ? "E-mail alterado. Enviámos um link de confirmação para " + novoEmail + ". Abra o link para confirmar o novo endereço."
        : "E-mail alterado. Não foi possível enviar o link de confirmação agora; use \"Reenviar e-mail de confirmação\".",
      email: novoEmail,
      enviado: enviado,
      email_verificado: false,
    });
  } catch (e) {
    console.log("Erro ao alterar o proprio email:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== VALIDAR TOKEN DE RECUPERACAO ====================
// Publico: dice se o token do link de recuperacao ainda e valido, antes de
// mostrar o formulario de nova palavra-passe. Nao altera a conta.
var validarTokenRecuperacao = async function (req, res) {
  try {
    var token = String((req.body || {}).token || "").trim();
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(200).json({ valido: false, motivo: "invalido" });
    }
    var hash = emailVerificacao.hashTokenRecuperacao(token);
    var utilizador = await Utilizador.findOne({ where: { token_recuperacao_hash: hash } });
    if (!utilizador) {
      return res.status(200).json({ valido: false, motivo: "invalido" });
    }
    var expira = utilizador.token_recuperacao_expira ? new Date(utilizador.token_recuperacao_expira).getTime() : 0;
    if (!expira || expira < Date.now()) {
      await utilizador.update({ token_recuperacao_hash: null, token_recuperacao_expira: null });
      return res.status(200).json({ valido: false, motivo: "expirado" });
    }
    if (!utilizador.activo || utilizador.bloqueado) {
      return res.status(200).json({ valido: false, motivo: "indisponivel" });
    }
    var partes = String(utilizador.email || "").split("@");
    var mascarado = partes.length === 2 && partes[0]
      ? (partes[0].slice(0, 2) + "***@" + partes[1])
      : "";
    return res.status(200).json({ valido: true, email_mascarado: mascarado });
  } catch (e) {
    console.log("Erro ao validar token de recuperacao:", e.message);
    return res.status(200).json({ valido: false, motivo: "erro" });
  }
};

module.exports = {
  login,
  loginPlataforma,
  register,
  getProfile,
  changePassword,
  generateToken,
  verificar2fa,
  enviarCodigo2faEmail,
  iniciar2faEmail,
  confirmar2faEmail,
  enviarCodigo2faSessao,
  alterarMeuEmail,
  validarTokenRecuperacao,
  recuperarSenha,
  redefinirSenha,
  configurar2fa,
  activar2fa,
  desativar2fa,
  regenerarCodigosRecuperacao,
  listarDispositivos,
  revogarDispositivo,
  revogarTodosDispositivos,
  reenviarVerificacao,
  reenviarVerificacaoAutenticado,
  confirmarEmail,
  enviarVerificacaoPara,
};
