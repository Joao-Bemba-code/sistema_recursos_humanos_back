var jwt = require("jsonwebtoken");
var { Op } = require("sequelize");
var { sequelize, Utilizador, Perfil, Organizacao, Colaborador } = require("../models");
var { prepararUtilizador, fundirPermissoes, normalizarPermissoesSistema } = require("../protect/rbac");
var { modulosDoPlano } = require("../protect/planoModulos");

var { validarForcaSenha } = require("../helpers/password");
var { verificarLimitePlano } = require("../helpers/limitePlano");
var { validarPerfis } = require("../helpers/perfis");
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
    },
    process.env.SECRET,
    { algorithm: "HS256", expiresIn: "24h" }
  );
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
  delete json.perfis_extra;

  if (json.perfil) {
    json.perfil.permissoes = fundido.permissoes;
    json.perfil.nivel = fundido.nivel;
  }
  json.perfis = perfisJson;
  json.multiPerfil = perfisJson.length > 1;
  // Conta de plataforma (sem organizacao) - o frontend decide o painel por aqui.
  json.super_admin = !!utilizador.super_admin;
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
    }, t ? { transaction: t } : {});

    if (t) {
      await t.commit();
      t = null;
    }

    var completo = await encontrarUtilizadorLogin({ id: novoUtilizador.id });

    var token = generateToken(completo);

    return res.status(201).json({
      mensagem: "Utilizador criado com sucesso",
      token: token,
      utilizador: await serializarUtilizador(completo),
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

    await utilizador.update({
      password: password_nova,
      must_change_password: false,
    });

    return res.status(200).json({ mensagem: "Password alterada com sucesso" });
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

module.exports = { login, loginPlataforma, register, getProfile, changePassword, generateToken };
