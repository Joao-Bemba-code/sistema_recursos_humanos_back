var jwt = require("jsonwebtoken");
var { Utilizador, Perfil, Organizacao, Colaborador, Subscricao } = require("../models");
var { prepararUtilizador, fundirPermissoes, normalizarPermissoesSistema } = require("../protect/rbac");
var { modulosDoPlano } = require("../protect/planoModulos");

var SENHA_PADRAO = "colaborador123";

// Contas criadas a partir de demonstracoes tem uma subscricao de Teste.
// Quando a data fim passa, a conta fica bloqueada ate o suporte a reactivar.
// O teste e ignorado se a tabela ainda nao existir (bases antigas).
var testeExpirado = async function (utilizador) {
  if (!utilizador || !utilizador.organizacao_id || utilizador.super_admin) return false;
  try {
    var sub = await Subscricao.findOne({
      where: { organizacao_id: utilizador.organizacao_id, tipo: "Teste", estado: "Activa" },
      order: [["data_fim", "DESC"]],
    });
    if (!sub) return false;
    var hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    if (new Date(sub.data_fim) < hoje) {
      await sub.update({ estado: "Expirada" });
      return true;
    }
  } catch (e) {
    return false;
  }
  return false;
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

var generateRefreshToken = function (utilizador) {
  return jwt.sign(
    { id: utilizador.id, type: "refresh" },
    process.env.SECRET,
    { algorithm: "HS256", expiresIn: "7d" }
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

    // Auto-criar conta para colaborador que ja existe na BD mas nao tem login
    if (!utilizador && email) {
      var colaborador = await Colaborador.findOne({
        where: { email_institucional: email.toLowerCase() },
      }).catch(function () { return null; });

      if (!colaborador) {
        colaborador = await Colaborador.findOne({
          where: { email_pessoal: email.toLowerCase() },
        }).catch(function () { return null; });
      }

      if (colaborador && password === SENHA_PADRAO) {
        var perfilColab = await Perfil.findOne({ where: { nome: "Colaborador" } });

        var usernameGerado = email.toLowerCase().split("@")[0];

        var existeUsername = await Utilizador.findOne({ where: { username: usernameGerado } });
        if (existeUsername) {
          usernameGerado = usernameGerado + "_" + Date.now().toString(36);
        }

        utilizador = await Utilizador.create({
          nome_completo: colaborador.nome_completo,
          email: email.toLowerCase(),
          username: usernameGerado,
          password: SENHA_PADRAO,
          telefone: colaborador.telefone || null,
          organizacao_id: colaborador.organizacao_id,
          perfil_id: perfilColab ? perfilColab.id : null,
          activo: true,
          must_change_password: true,
        });

        await colaborador.update({ utilizador_id: utilizador.id }).catch(function () {});

        utilizador = await encontrarUtilizadorLogin({ id: utilizador.id });

        console.log(" Conta criada automaticamente para: " + email);
      }
    }

    if (!utilizador) {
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

    var passwordValida = await utilizador.verificarPassword(password);
    if (!passwordValida) {
      var tentativas = (utilizador.tentativas_login || 0) + 1;
      var updateData = { tentativas_login: tentativas };
      if (tentativas >= 5) {
        updateData.bloqueado = true;
      }
      await atualizarDadosLogin(utilizador, updateData);

      var msgExtra = tentativas >= 5
        ? " Conta bloqueada por segurança."
        : " Tentativa " + tentativas + " de 5.";
      return res.status(401).json({ error: "Credenciais inválidas." + msgExtra });
    }

    // A conta da plataforma tem um acesso proprio e nao entra pelo login das
    // organizacoes (nem o login das organizacoes aceita esta conta).
    if (utilizador.super_admin) {
      return res.status(403).json({
        error: "Conta da plataforma. Use o acesso da plataforma em /plataforma/login.",
        acesso_plataforma: true,
      });
    }

    await atualizarDadosLogin(utilizador, { ultimo_login: new Date(), tentativas_login: 0, bloqueado: false });

    var token = generateToken(utilizador);
    var refreshToken = generateRefreshToken(utilizador);

    return res.status(200).json({
      mensagem: "Login realizado com sucesso",
      token: token,
      refreshToken: refreshToken,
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
  try {
    var { nome_completo, email, username, password, telefone, organizacao_id, perfil_id } = req.body;

    if (!nome_completo || !email || !username || !password) {
      return res.status(400).json({ error: "Campos obrigatórios: nome_completo, email, username, password" });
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
    var orgDestino = await Organizacao.findByPk(orgId);
    if (!orgDestino || orgDestino.activo === false) {
      return res.status(404).json({ error: "Organização não encontrada ou desactivada" });
    }

    var perfil = null;
    if (perfil_id) {
      perfil = await Perfil.findByPk(perfil_id);
    } else {
      perfil = await Perfil.findOne({ where: { nome: "Colaborador" } });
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
    });

    var completo = await encontrarUtilizadorLogin({ id: novoUtilizador.id });

    var token = generateToken(completo);

    return res.status(201).json({
      mensagem: "Utilizador criado com sucesso",
      token: token,
      utilizador: await serializarUtilizador(completo),
    });
  } catch (e) {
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

    if (password_nova.length < 6) {
      return res.status(400).json({ error: "Nova password deve ter pelo menos 6 caracteres" });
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

    var passwordValida = await utilizador.verificarPassword(password);
    if (!passwordValida) {
      var tentativas = (utilizador.tentativas_login || 0) + 1;
      var updateData = { tentativas_login: tentativas };
      if (tentativas >= 5) updateData.bloqueado = true;
      await atualizarDadosLogin(utilizador, updateData);

      var msgExtra = tentativas >= 5
        ? " Conta bloqueada por segurança."
        : " Tentativa " + tentativas + " de 5.";
      return res.status(401).json({ error: "Credenciais inválidas." + msgExtra });
    }

    await atualizarDadosLogin(utilizador, { ultimo_login: new Date(), tentativas_login: 0, bloqueado: false });

    return res.status(200).json({
      mensagem: "Sessão da plataforma iniciada",
      token: generateToken(utilizador),
      refreshToken: generateRefreshToken(utilizador),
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
