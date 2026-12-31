var { Op } = require("sequelize");
var crypto = require("crypto");
var path = require("path");
var { sequelize, Organizacao, Utilizador, Colaborador, Perfil, PedidoDemonstracao, Plano, Subscricao, DispositivoConfiavel } = require("../models");
var { guardarFicheiro, urlDoFicheiro, apagarFicheiroDeUrl } = require("../helpers/ficheiros");
var { registar } = require("../middlewars/auditoria");
var email = require("../helpers/email");
var emailVerificacao = require("../helpers/emailVerificacao");
var { MODULOS_SISTEMA } = require("../protect/rbac");
var { validarForcaSenha } = require("../helpers/password");

// ==================== PLATAFORMA (SUPER-ADMIN) ====================
// Contas com super_admin = true gerem a lista de organizacoes. Nao pertencem
// a nenhuma organizacao e nunca recebem dados de nenhuma delas - so contagens.

var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

var camposOrganizacao = ["nome", "nome_curto", "nif", "email", "telefone", "endereco", "cidade", "provincia", "pais", "website", "dominio"];
var LIMITES_CAMPOS = {
  nome: 200, nome_curto: 50, nif: 20, email: 150, telefone: 20,
  endereco: 500, cidade: 100, provincia: 100, pais: 50, website: 200, dominio: 100,
};

var textoLimpo = function (valor, max) {
  if (valor === null || valor === undefined) return "";
  return String(valor).trim().slice(0, max || 200);
};

var limparCampos = function (corpo) {
  var dados = {};
  camposOrganizacao.forEach(function (campo) {
    if (corpo[campo] !== undefined) {
      var valor = corpo[campo];
      if (valor === null || valor === undefined) {
        dados[campo] = null;
        return;
      }
      var texto = textoLimpo(valor, LIMITES_CAMPOS[campo] || 200);
      dados[campo] = texto === "" ? null : texto;
    }
  });
  return dados;
};

var validarCamposOrganizacao = function (dados) {
  if (dados.email !== undefined && dados.email !== null && !EMAIL_RE.test(dados.email)) {
    return "Email da organização inválido";
  }
  if (dados.website !== undefined && dados.website !== null && !/^https?:\/\/[^\s]+$/i.test(dados.website)) {
    return "O website deve começar por http:// ou https://";
  }
  return null;
};

var validarSenha = function (senha) {
  return validarForcaSenha(senha);
};

var validarUnicos = async function (dados, ignorarId, transaction) {
  var extra = transaction ? { transaction: transaction } : {};
  if (dados.nif) {
    var whereNif = { nif: dados.nif };
    if (ignorarId) whereNif.id = { [Op.ne]: ignorarId };
    var porNif = await Organizacao.findOne(Object.assign({ where: whereNif }, extra));
    if (porNif) return "NIF já está registado";
  }
  if (dados.dominio) {
    var whereDominio = { dominio: dados.dominio };
    if (ignorarId) whereDominio.id = { [Op.ne]: ignorarId };
    var porDominio = await Organizacao.findOne(Object.assign({ where: whereDominio }, extra));
    if (porDominio) return "Domínio já está em uso";
  }
  return null;
};

var gerarUsername = async function (emailAdmin, transaction) {
  var extra = transaction ? { transaction: transaction } : {};
  var base = String(emailAdmin || "").toLowerCase().split("@")[0].replace(/[^a-z0-9._-]/g, "");
  if (!base) base = "admin";
  var tentativa = base;
  var n = 0;
  while (await Utilizador.findOne(Object.assign({ where: { username: tentativa } }, extra))) {
    n++;
    tentativa = base + n;
    if (n > 50) tentativa = base + Date.now().toString(36);
  }
  return tentativa;
};

var perfilAdministrador = async function (transaction) {
  var extra = transaction ? { transaction: transaction } : {};
  var perfil = await Perfil.findOne(Object.assign({ where: { nome: "Administrador Geral" } }, extra));
  if (perfil) return perfil;
  perfil = await Perfil.findOne(Object.assign({ where: { nivel: { [Op.gte]: 4 } } }, extra));
  if (perfil) return perfil;
  return await Perfil.create({
    nome: "Administrador Geral",
    descricao: "Administrador da organização",
    nivel: 4,
    permissoes: {},
    activo: true,
  }, extra);
};

var ehErroUnico = function (e) {
  return !!(e && (e.name === "SequelizeUniqueConstraintError" || e.name === "UniqueConstraintError"));
};

// ==================== VALIDACAO DE FICHEIROS ====================

var TIPOS_IMAGEM = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
var TIPOS_CONTRATO = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

var bufferDoFicheiro = function (ficheiro) {
  if (!ficheiro || !ficheiro.data) return null;
  if (Buffer.isBuffer(ficheiro.data)) return ficheiro.data;
  return Buffer.from(ficheiro.data);
};

var extensaoSegura = function (ficheiro) {
  return path.extname(String((ficheiro && ficheiro.name) || "")).toLowerCase();
};

var parecePng = function (b) {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
};
var pareceJpeg = function (b) {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
};
var pareceWebp = function (b) {
  return b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP";
};
var parecePdf = function (b) {
  return b.length > 4 && b.toString("ascii", 0, 4) === "%PDF";
};
var pareceOle = function (b) {
  return b.length > 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
};
var pareceZip = function (b) {
  return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
};

// ==================== LISTAGEM ====================

var listar = async function (req, res) {
  try {
    var orgs = await Organizacao.findAll({ order: [["nome", "ASC"]] });

    var saida = [];
    for (var i = 0; i < orgs.length; i++) {
      var org = orgs[i];
      var utilizadores = await Utilizador.count({ where: { organizacao_id: org.id, super_admin: false } });
      var colaboradores = await Colaborador.count({ where: { organizacao_id: org.id } });
      saida.push({
        id: org.id,
        nome: org.nome,
        nome_curto: org.nome_curto,
        nif: org.nif,
        email: org.email,
        telefone: org.telefone,
        cidade: org.cidade,
        provincia: org.provincia,
        pais: org.pais,
        website: org.website,
        dominio: org.dominio,
        logo_url: org.logo_url,
        modelo_contrato_url: org.modelo_contrato_url,
        modelo_contrato_nome: org.modelo_contrato_nome,
        activo: org.activo !== false,
        utilizadores: utilizadores,
        colaboradores: colaboradores,
        createdAt: org.createdAt,
      });
    }

    return res.status(200).json({ dados: saida });
  } catch (e) {
    console.log("Erro ao listar organizacoes da plataforma:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var resumo = async function (req, res) {
  try {
    var contagens = await Promise.all([
      Organizacao.count(),
      Organizacao.count({ where: { activo: true } }),
      Utilizador.count({ where: { super_admin: false } }),
      Colaborador.count(),
    ]);
    return res.status(200).json({
      dados: {
        organizacoes: contagens[0],
        organizacoes_activas: contagens[1],
        utilizadores: contagens[2],
        colaboradores: contagens[3],
      },
    });
  } catch (e) {
    console.log("Erro ao obter resumo da plataforma:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== CRIAR ====================

var criar = async function (req, res) {
  var t = await sequelize.transaction();
  try {
    var corpo = req.body || {};
    var dados = limparCampos(corpo);

    if (!dados.nome || !String(dados.nome).trim()) {
      await t.rollback();
      return res.status(400).json({ error: "O nome da organização é obrigatório" });
    }
    dados.nome = String(dados.nome).trim();
    dados.pais = dados.pais || "Angola";

    var erroCampos = validarCamposOrganizacao(dados);
    if (erroCampos) {
      await t.rollback();
      return res.status(400).json({ error: erroCampos });
    }

    var erroUnico = await validarUnicos(dados, null, t);
    if (erroUnico) {
      await t.rollback();
      return res.status(409).json({ error: erroUnico });
    }

    // Primeiro administrador (opcional, mas recomendado). Sem ele a
    // organizacao fica sem ninguem que consiga entrar.
    var adminNome = textoLimpo(corpo.admin_nome, 200);
    var adminEmail = textoLimpo(corpo.admin_email, 150).toLowerCase();
    var adminPassword = corpo.admin_password ? String(corpo.admin_password) : "";

    if (adminNome || adminEmail || adminPassword) {
      if (!adminNome || !adminEmail || !adminPassword) {
        await t.rollback();
        return res.status(400).json({ error: "Para criar o primeiro administrador indique nome, email e palavra-passe" });
      }
      if (!EMAIL_RE.test(adminEmail)) {
        await t.rollback();
        return res.status(400).json({ error: "Email do administrador inválido" });
      }
      var erroSenha = validarSenha(adminPassword);
      if (erroSenha) {
        await t.rollback();
        return res.status(400).json({ error: erroSenha });
      }
      var existeEmail = await Utilizador.findOne({ where: { email: adminEmail }, transaction: t });
      if (existeEmail) {
        await t.rollback();
        return res.status(409).json({ error: "Email do administrador já está em uso" });
      }
    }

    var organizacao = await Organizacao.create(
      Object.assign({}, dados, { activo: true }),
      { transaction: t }
    );

    var adminCriado = null;
    if (adminNome) {
      var perfil = await perfilAdministrador(t);
      var username = await gerarUsername(adminEmail, t);
      adminCriado = await Utilizador.create({
        nome_completo: adminNome,
        email: adminEmail,
        username: username,
        password: adminPassword,
        organizacao_id: organizacao.id,
        perfil_id: perfil ? perfil.id : null,
        activo: true,
        must_change_password: true,
        super_admin: false,
        email_verificado: false,
        email_verificacao_obrigatoria: true,
      }, { transaction: t });
    }

    await t.commit();

    if (adminCriado) emailVerificacao.emitirEmSegundoPlano(adminCriado);

    await registar(req, "Criar", "plataforma/organizacoes", "organizacao", organizacao.id,
      { nome: organizacao.nome, admin: adminCriado ? adminCriado.email : null },
      "Organização '" + organizacao.nome + "' criada" + (adminCriado ? " com administrador " + adminCriado.email : ""));

    return res.status(201).json({
      mensagem: adminCriado
        ? "Organização criada com o primeiro administrador"
        : "Organização criada. Crie um administrador para que possa entrar.",
      dados: {
        id: organizacao.id,
        nome: organizacao.nome,
        nome_curto: organizacao.nome_curto,
        activo: true,
        admin: adminCriado ? { id: adminCriado.id, nome: adminCriado.nome_completo, email: adminCriado.email, username: adminCriado.username } : null,
      },
    });
  } catch (e) {
    try { await t.rollback(); } catch (eRollback) { /* transacao ja fechada */ }
    if (ehErroUnico(e)) {
      return res.status(409).json({ error: "Já existe uma organização ou conta com estes dados (NIF, domínio, email ou utilizador)." });
    }
    console.log("Erro ao criar organizacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== EDITAR ====================

var actualizar = async function (req, res) {
  try {
    var organizacao = await Organizacao.findByPk(req.params.id);
    if (!organizacao) {
      return res.status(404).json({ error: "Organização não encontrada" });
    }

    var dados = limparCampos(req.body || {});
    if (dados.nome !== undefined && !String(dados.nome || "").trim()) {
      return res.status(400).json({ error: "O nome da organização não pode ficar vazio" });
    }

    var erroCampos = validarCamposOrganizacao(dados);
    if (erroCampos) {
      return res.status(400).json({ error: erroCampos });
    }

    var erroUnico = await validarUnicos(dados, organizacao.id);
    if (erroUnico) {
      return res.status(409).json({ error: erroUnico });
    }

    await organizacao.update(dados);

    return res.status(200).json({
      mensagem: "Organização actualizada",
      dados: organizacao,
    });
  } catch (e) {
    if (ehErroUnico(e)) {
      return res.status(409).json({ error: "Já existe outra organização com este NIF ou domínio." });
    }
    console.log("Erro ao actualizar organizacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== ACTIVAR / DESACTIVAR ====================

var alterarEstado = async function (req, res) {
  try {
    var corpo = req.body || {};
    if (typeof corpo.activo !== "boolean") {
      return res.status(400).json({ error: "Indique o estado pretendido (activo: true ou false)" });
    }
    var activo = corpo.activo;

    var organizacao = await Organizacao.findByPk(req.params.id);
    if (!organizacao) {
      return res.status(404).json({ error: "Organização não encontrada" });
    }

    await organizacao.update({ activo: activo });

    await registar(req, "Actualizar", "plataforma/organizacoes", "organizacao", organizacao.id,
      { activo: activo }, "Organização '" + organizacao.nome + "' " + (activo ? "activada" : "desactivada"));

    return res.status(200).json({
      mensagem: activo ? "Organização activada" : "Organização desactivada",
      dados: { id: organizacao.id, activo: activo },
    });
  } catch (e) {
    console.log("Erro ao alterar estado da organizacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== REPOR PALAVRA-PASSE ====================

// Lista minima dos utilizadores de uma organizacao, apenas para o suporte
// escolher a conta a repor. Nao devolve palavras-passe nem dados internos.
var listarUtilizadores = async function (req, res) {
  try {
    var organizacao = await Organizacao.findByPk(req.params.id, { attributes: ["id", "nome"] });
    if (!organizacao) {
      return res.status(404).json({ error: "Organização não encontrada" });
    }

    var utilizadores = await Utilizador.findAll({
      where: { organizacao_id: organizacao.id, super_admin: false },
      attributes: ["id", "nome_completo", "email", "username", "activo", "bloqueado", "must_change_password",
        "email_verificado", "email_verificado_em", "email_verificacao_obrigatoria", "dois_fatores_activo", "ultimo_login"],
      include: [{ model: Perfil, as: "perfil", attributes: ["id", "nome"] }],
      order: [["nome_completo", "ASC"]],
    });

    return res.status(200).json({
      dados: {
        organizacao: { id: organizacao.id, nome: organizacao.nome },
        utilizadores: utilizadores,
      },
    });
  } catch (e) {
    console.log("Erro ao listar utilizadores da organizacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Define uma nova palavra-passe para uma conta da organizacao. O utilizador
// e obrigado a troca-la no proximo acesso e os bloqueios por tentativas sao
// limpos, para o suporte conseguir desbloquear o acesso.
var reporSenha = async function (req, res) {
  try {
    var nova = req.body && typeof req.body.password === "string" ? req.body.password : "";
    var erroSenha = validarSenha(nova);
    if (erroSenha) {
      return res.status(400).json({ error: erroSenha });
    }

    var utilizador = await Utilizador.findOne({
      where: {
        id: req.params.utilizadorId,
        organizacao_id: req.params.id,
        super_admin: false,
      },
    });
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado nesta organização" });
    }

    await utilizador.update({
      password: nova,
      must_change_password: true,
      tentativas_login: 0,
      bloqueado: false,
      bloqueado_ate: null,
      token_reset: null,
      token_reset_expira: null,
      // Invalida sessoes antigas, links de recuperacao e codigos pendentes.
      token_recuperacao_hash: null,
      token_recuperacao_expira: null,
      dois_fatores_email_codigo: null,
      dois_fatores_email_expira: null,
      dois_fatores_email_tentativas: 0,
      dois_fatores_email_envio_em: null,
      dois_fatores_desafio_hash: null,
      dois_fatores_desafio_ambito: null,
      dois_fatores_desafio_expira: null,
      sessao_versao: (Number(utilizador.sessao_versao) || 0) + 1,
    });

    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    await registar(req, "Actualizar", "plataforma/utilizadores", "senha", utilizador.id,
      { organizacao_id: req.params.id, utilizador_id: utilizador.id },
      "Palavra-passe reposta para " + (utilizador.email || utilizador.username) + " (organização " + req.params.id + ")");

    return res.status(200).json({
      mensagem: "Palavra-passe reposta. O utilizador deve alterá-la no próximo acesso.",
      dados: {
        id: utilizador.id,
        nome_completo: utilizador.nome_completo,
        email: utilizador.email,
        username: utilizador.username,
      },
    });
  } catch (e) {
    console.log("Erro ao repor palavra-passe:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== LOGO ====================

var carregarLogo = async function (req, res) {
  try {
    var org = await Organizacao.findByPk(req.params.id);
    if (!org) return res.status(404).json({ error: "Organização não encontrada" });

    var ficheiro = req.files && req.files.logo;
    if (!ficheiro) {
      return res.status(400).json({ error: "Nenhum ficheiro enviado" });
    }

    var ext = extensaoSegura(ficheiro);
    var tipo = TIPOS_IMAGEM[ext];
    if (!tipo) {
      return res.status(400).json({ error: "Formato inválido. Use PNG, JPG ou WEBP." });
    }
    var dados = bufferDoFicheiro(ficheiro);
    if (!dados) {
      return res.status(400).json({ error: "Ficheiro vazio ou inválido." });
    }
    var valido = (ext === ".png" && parecePng(dados)) ||
      ((ext === ".jpg" || ext === ".jpeg") && pareceJpeg(dados)) ||
      (ext === ".webp" && pareceWebp(dados));
    if (!valido) {
      return res.status(400).json({ error: "O conteúdo do ficheiro não corresponde a uma imagem PNG, JPG ou WEBP válida." });
    }

    var guardado = await guardarFicheiro({
      file: ficheiro,
      nome: "logo" + ext,
      tipo: tipo,
      pasta: "logos",
      organizacao_id: org.id,
      carregado_por: req.utilizador.id,
    });

    var logoAnterior = org.logo_url;
    var logoUrl = urlDoFicheiro(guardado) + "?v=" + Date.now();
    await org.update({ logo_url: logoUrl });
    if (logoAnterior) {
      await apagarFicheiroDeUrl(logoAnterior);
    }

    await registar(req, "Actualizar", "plataforma/organizacoes", "logo", org.id,
      { organizacao_id: org.id }, "Logo actualizado para '" + org.nome + "'");

    return res.status(200).json({ mensagem: "Logo actualizado", dados: { logo_url: logoUrl } });
  } catch (e) {
    var limite = /demasiado grande/i.test(e.message);
    console.log("Erro ao carregar logo da organizacao:", e.message);
    return res.status(limite ? 413 : 500).json({ error: limite ? e.message : "Erro ao carregar o logo" });
  }
};

var carregarModeloContrato = async function (req, res) {
  try {
    var org = await Organizacao.findByPk(req.params.id);
    if (!org) return res.status(404).json({ error: "Organizacao nao encontrada" });

    var ficheiro = (req.files && (req.files.modelo || req.files.ficheiro || req.files.documento)) || null;
    if (!ficheiro) {
      return res.status(400).json({ error: "Nenhum ficheiro enviado" });
    }

    var ext = extensaoSegura(ficheiro);
    var tipo = TIPOS_CONTRATO[ext];
    if (!tipo) {
      return res.status(400).json({ error: "Formato inválido. Use PDF, DOC ou DOCX." });
    }
    var dados = bufferDoFicheiro(ficheiro);
    if (!dados) {
      return res.status(400).json({ error: "Ficheiro vazio ou inválido." });
    }
    var valido = (ext === ".pdf" && parecePdf(dados)) ||
      (ext === ".doc" && pareceOle(dados)) ||
      (ext === ".docx" && pareceZip(dados));
    if (!valido) {
      return res.status(400).json({ error: "O conteúdo do ficheiro não corresponde a um PDF, DOC ou DOCX válido." });
    }

    var guardado = await guardarFicheiro({
      file: ficheiro,
      nome: "modelo_contrato" + ext,
      tipo: tipo,
      pasta: "contratos_modelos",
      organizacao_id: org.id,
      carregado_por: req.utilizador.id,
    });

    var modeloAnterior = org.modelo_contrato_url;
    var modeloUrl = urlDoFicheiro(guardado);
    var modeloNome = textoLimpo(guardado.nome || ficheiro.name || "modelo_contrato", 255);
    await org.update({ modelo_contrato_url: modeloUrl, modelo_contrato_nome: modeloNome });
    if (modeloAnterior) {
      await apagarFicheiroDeUrl(modeloAnterior);
    }

    return res.status(200).json({
      mensagem: "Modelo de contrato actualizado",
      dados: { modelo_contrato_url: modeloUrl, modelo_contrato_nome: modeloNome },
    });
  } catch (e) {
    var limite = /demasiado grande/i.test(e.message);
    console.log("Erro ao carregar modelo de contrato:", e.message);
    return res.status(limite ? 413 : 500).json({ error: limite ? e.message : "Erro ao carregar o modelo de contrato" });
  }
};

var removerModeloContrato = async function (req, res) {
  try {
    var org = await Organizacao.findByPk(req.params.id);
    if (!org) return res.status(404).json({ error: "Organizacao nao encontrada" });

    var anterior = org.modelo_contrato_url;
    await org.update({ modelo_contrato_url: null, modelo_contrato_nome: null });
    if (anterior) {
      await apagarFicheiroDeUrl(anterior);
    }

    return res.status(200).json({ mensagem: "Modelo de contrato removido com sucesso" });
  } catch (e) {
    console.log("Erro ao remover modelo de contrato:", e.message);
    return res.status(500).json({ error: "Erro ao remover o modelo de contrato" });
  }
};

// ==================== PEDIDOS DE DEMONSTRACAO ====================
// Pedidos enviados pelo formulario publico da landing page. Visiveis apenas
// ao super-admin da plataforma.

var ESTADOS_PEDIDO = ["Novo", "Contactado", "Fechado", "Convertido"];

var listarDemonstracoes = async function (req, res) {
  try {
    var pedidos = await PedidoDemonstracao.findAll({ order: [["createdAt", "DESC"]] });
    return res.status(200).json({ dados: pedidos });
  } catch (e) {
    console.log("Erro ao listar pedidos de demonstracao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var actualizarDemonstracao = async function (req, res) {
  var t = null;
  try {
    var estado = req.body && req.body.estado;
    if (ESTADOS_PEDIDO.indexOf(estado) === -1) {
      return res.status(400).json({ error: "Estado inválido" });
    }
    if (estado === "Convertido") {
      return res.status(400).json({ error: "O estado 'Convertido' é definido automaticamente ao criar a conta de teste." });
    }

    t = await sequelize.transaction();
    var pedido = await PedidoDemonstracao.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Pedido não encontrado" });
    }
    if (pedido.estado === "Convertido") {
      await t.rollback();
      t = null;
      return res.status(409).json({ error: "Este pedido já foi convertido em conta e não pode mudar de estado." });
    }

    await pedido.update({ estado: estado }, { transaction: t });
    await t.commit();
    t = null;

    return res.status(200).json({ mensagem: "Estado actualizado", dados: pedido });
  } catch (e) {
    if (t) await t.rollback().catch(function () {});
    console.log("Erro ao actualizar pedido de demonstracao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== DEMO -> CONTA DE TESTE (7 DIAS) ====================

var gerarSenhaTemporaria = function () {
  return "Dm" + crypto.randomBytes(9).toString("hex") + "!A1";
};

// Formata a data no fuso local (YYYY-MM-DD). toISOString() convertia para UTC
// e, em fusos como UTC+1, a data final ficava 1 dia antes do prazo exacto.
var dataLocal = function (d) {
  var mm = String(d.getMonth() + 1).padStart(2, "0");
  var dd = String(d.getDate()).padStart(2, "0");
  return d.getFullYear() + "-" + mm + "-" + dd;
};

var dataAjuizada = function (dias) {
  var d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + dias);
  return dataLocal(d);
};

// Cria organizacao + administrador a partir de um pedido de demonstracao,
// com subscricao de teste e envio das credenciais por email ao endereco
// informado no formulario publico. A palavra-passe so e devolvida uma vez,
// nesta resposta (e enviada por email); nunca fica em texto simples na BD.
var converterDemonstracao = async function (req, res) {
  var t = null;
  try {
    var corpo = req.body || {};
    var diasPedido = parseInt(corpo.dias, 10);

    t = await sequelize.transaction();

    // Bloqueia a linha do pedido: dois pedidos de conversao em simultaneo
    // ficam em fila e o segundo ve o estado "Convertido" do primeiro.
    var pedido = await PedidoDemonstracao.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Pedido não encontrado" });
    }
    if (pedido.estado === "Convertido") {
      await t.rollback();
      t = null;
      return res.status(409).json({ error: "Este pedido já foi convertido em conta. Use 'Reenviar credenciais'." });
    }
    if (pedido.estado === "Fechado") {
      await t.rollback();
      t = null;
      return res.status(400).json({ error: "Este pedido está fechado. Reabra-o antes de criar a conta de teste." });
    }

    var subscricaoExistente = await Subscricao.findOne({
      where: { pedido_demonstracao_id: pedido.id },
      transaction: t,
    });
    if (subscricaoExistente) {
      await t.rollback();
      t = null;
      return res.status(409).json({ error: "Este pedido já foi convertido em conta. Use 'Reenviar credenciais'." });
    }

    var planoId = corpo.plano_id || null;
    var plano = null;
    if (planoId) {
      plano = await Plano.findOne({ where: { id: planoId, activo: true }, transaction: t });
      if (!plano) {
        await t.rollback();
        t = null;
        return res.status(400).json({ error: "Plano inválido ou indisponível." });
      }
    } else {
      plano = await Plano.findOne({ where: { nome: "Teste (7 dias)", activo: true }, transaction: t });
      // Sem plano escolhido e sem o plano padrao de teste activo, nao se cria
      // uma subscricao sem plano (que ficaria sem limite de utilizadores e sem
      // restricao de modulos). O suporte tem de escolher um plano activo.
      if (!plano) {
        await t.rollback();
        t = null;
        return res.status(400).json({ error: "O plano de teste padrão não está disponível. Seleccione um plano activo para converter o pedido." });
      }
    }

    // Duracao manual (corpo.dias) so conta quando enviada; caso contrario
    // vale a duracao exacta do plano escolhido.
    var dias = (isFinite(diasPedido) && diasPedido > 0)
      ? diasPedido
      : (parseInt(plano.duracao_dias, 10) || 7);
    dias = Math.max(1, Math.min(dias, 365));

    var emailAdmin = textoLimpo(corpo.email_admin || pedido.email || "", 150).toLowerCase();
    if (!EMAIL_RE.test(emailAdmin)) {
      await t.rollback();
      t = null;
      return res.status(400).json({ error: "O pedido não tem um email válido para a conta." });
    }

    var empresa = textoLimpo(pedido.empresa, 200) || ("Organização " + pedido.nome);
    if (await Utilizador.findOne({ where: { email: emailAdmin }, transaction: t })) {
      await t.rollback();
      t = null;
      return res.status(409).json({ error: "Já existe uma conta com este email. Não foi possível criar a conta de teste." });
    }
    if (await Organizacao.findOne({ where: { nome: empresa }, transaction: t })) {
      await t.rollback();
      t = null;
      return res.status(409).json({ error: "Já existe uma organização com este nome. Não foi possível criar a conta de teste." });
    }

    var nomeAdmin = textoLimpo(corpo.nome_admin || pedido.nome || "Administrador", 150) || "Administrador";
    var senha = typeof corpo.password === "string" && corpo.password.trim() ? corpo.password.trim() : gerarSenhaTemporaria();
    var erroSenha = validarSenha(senha);
    if (erroSenha) {
      await t.rollback();
      t = null;
      return res.status(400).json({ error: erroSenha });
    }

    var inicio = dataLocal(new Date());
    var fim = dataAjuizada(dias);

    var organizacao = await Organizacao.create({
      nome: empresa,
      nome_curto: textoLimpo(empresa, 30),
      email: emailAdmin,
      telefone: textoLimpo(pedido.telefone, 20) || null,
      activo: true,
    }, { transaction: t });

    var perfil = await perfilAdministrador(t);
    var username = await gerarUsername(emailAdmin, t);
    var admin = await Utilizador.create({
      nome_completo: nomeAdmin,
      email: emailAdmin,
      username: username,
      password: senha,
      organizacao_id: organizacao.id,
      perfil_id: perfil ? perfil.id : null,
      activo: true,
      must_change_password: true,
      tentativas_login: 0,
      bloqueado: false,
    }, { transaction: t });

    var subscricao = await Subscricao.create({
      organizacao_id: organizacao.id,
      plano_id: plano ? plano.id : null,
      pedido_demonstracao_id: pedido.id,
      tipo: "Teste",
      data_inicio: inicio,
      data_fim: fim,
      estado: "Activa",
      observacoes: "Conta criada a partir de pedido de demonstração.",
    }, { transaction: t });

    await pedido.update({ estado: "Convertido" }, { transaction: t });
    await t.commit();
    t = null;

    var envio = await email.enviarCredenciaisDemo({
      nome: nomeAdmin,
      empresa: empresa,
      email: emailAdmin,
      password: senha,
      dias: dias,
      data_fim: fim,
    });

    await registar(req, "Converter", "plataforma/demonstracoes", "pedido", pedido.id,
      { organizacao_id: organizacao.id, utilizador_id: admin.id, dias: dias, plano: plano ? plano.nome : null },
      "Pedido de " + pedido.nome + " convertido em conta de teste (" + dias + " dias) para " + emailAdmin);

    return res.status(201).json({
      mensagem: "Conta de teste criada com sucesso.",
      dados: {
        pedido_id: pedido.id,
        organizacao: { id: organizacao.id, nome: organizacao.nome },
        administrador: { id: admin.id, nome: admin.nome_completo, email: admin.email, username: admin.username },
        subscricao: { id: subscricao.id, tipo: subscricao.tipo, data_inicio: inicio, data_fim: fim, estado: subscricao.estado },
        // Devolvida uma unica vez para o administrador poder entregar se o email falhar.
        password_temporaria: senha,
        email: envio,
      },
    });
  } catch (e) {
    if (t) await t.rollback().catch(function () {});
    if (ehErroUnico(e)) {
      return res.status(409).json({ error: "Já existe uma organização ou conta com estes dados. Não foi possível criar a conta de teste." });
    }
    console.log(" Erro ao converter demonstracao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Gera uma nova palavra-passe temporaria e reenvia as credenciais (a anterior
// deixa de funcionar). Util quando o email nao tinha sido configurado.
var reenviarCredenciais = async function (req, res) {
  var t = null;
  try {
    t = await sequelize.transaction();

    var pedido = await PedidoDemonstracao.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Pedido não encontrado" });
    }
    var sub = await Subscricao.findOne({ where: { pedido_demonstracao_id: pedido.id }, transaction: t });
    if (!sub) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Este pedido ainda não tem uma conta criada." });
    }

    // O administrador da conta de teste e a primeira conta criada na
    // organizacao (a conversao cria-a antes de qualquer outra).
    var admin = await Utilizador.findOne({
      where: { organizacao_id: sub.organizacao_id, super_admin: false },
      order: [["createdAt", "ASC"]],
      transaction: t,
    });
    if (!admin) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Administrador da conta não encontrado." });
    }

    var senha = gerarSenhaTemporaria();
    await admin.update({
      password: senha,
      must_change_password: true,
      tentativas_login: 0,
      bloqueado: false,
      token_reset: null,
      token_reset_expira: null,
    }, { transaction: t });

    await t.commit();
    t = null;

    // Dias reais da subscricao (data_inicio -> data_fim), em vez de 7 fixo.
    var diasSub = 7;
    var inicioSub = new Date(sub.data_inicio);
    var fimSub = new Date(sub.data_fim);
    var diffDias = Math.round((fimSub.getTime() - inicioSub.getTime()) / 86400000);
    if (isFinite(diffDias) && diffDias > 0) diasSub = diffDias;

    var envio = await email.enviarCredenciaisDemo({
      nome: admin.nome_completo,
      empresa: pedido.empresa,
      email: admin.email,
      password: senha,
      dias: diasSub,
      data_fim: sub.data_fim,
    });

    await registar(req, "Reenviar", "plataforma/demonstracoes", "credenciais", pedido.id, null,
      "Credenciais reenviadas para " + admin.email);

    return res.status(200).json({
      mensagem: "Credenciais actualizadas.",
      dados: { email: admin.email, password_temporaria: senha, envio: envio },
    });
  } catch (e) {
    if (t) await t.rollback().catch(function () {});
    console.log(" Erro ao reenviar credenciais:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Reactiva/redefine o periodo de teste de uma conta ja convertida.
var reactivarTeste = async function (req, res) {
  var t = null;
  try {
    t = await sequelize.transaction();

    var pedido = await PedidoDemonstracao.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Pedido não encontrado" });
    }
    var sub = await Subscricao.findOne({ where: { pedido_demonstracao_id: pedido.id }, transaction: t });
    if (!sub) {
      await t.rollback();
      t = null;
      return res.status(404).json({ error: "Este pedido ainda não tem uma conta criada." });
    }
    if (sub.tipo !== "Teste") {
      await t.rollback();
      t = null;
      return res.status(400).json({ error: "Apenas contas de teste podem ser reactivadas aqui." });
    }

    // Sem duracao manual, usa a duracao exacta do plano da subscricao.
    var diasPlano = 0;
    if (sub.plano_id) {
      var planoSub = await Plano.findByPk(sub.plano_id, { transaction: t });
      if (planoSub) diasPlano = parseInt(planoSub.duracao_dias, 10) || 0;
    }
    var dias = parseInt(req.body && req.body.dias, 10) || diasPlano || 7;
    dias = Math.max(1, Math.min(dias, 365));
    var hoje = dataLocal(new Date());
    var fim = dataAjuizada(dias);

    await sub.update({ estado: "Activa", data_inicio: hoje, data_fim: fim }, { transaction: t });
    await Organizacao.update({ activo: true }, { where: { id: sub.organizacao_id }, transaction: t });

    // Desbloqueia apenas o administrador da conta de teste; nao mexe em
    // contas que o administrador da organizacao tenha desactivado de proposito.
    var admin = await Utilizador.findOne({
      where: { organizacao_id: sub.organizacao_id, super_admin: false },
      order: [["createdAt", "ASC"]],
      transaction: t,
    });
    if (admin) {
      await admin.update({ activo: true, bloqueado: false, tentativas_login: 0 }, { transaction: t });
    }

    await t.commit();
    t = null;

    await registar(req, "Reactivar", "plataforma/demonstracoes", "subscricao", sub.id, { dias: dias },
      "Período de teste reactivado por " + dias + " dias para " + pedido.empresa);

    return res.status(200).json({ mensagem: "Conta reactivada.", dados: { data_fim: sub.data_fim, estado: sub.estado, dias: dias } });
  } catch (e) {
    if (t) await t.rollback().catch(function () {});
    console.log(" Erro ao reactivar teste:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== METRICAS / GRAFICOS ====================

var metricas = async function (req, res) {
  try {
    var contagem = await Promise.all([
      Organizacao.count(),
      Organizacao.count({ where: { activo: true } }),
      Utilizador.count({ where: { super_admin: false } }),
      Colaborador.count(),
      PedidoDemonstracao.count(),
      PedidoDemonstracao.count({ where: { estado: "Novo" } }),
      Plano.count({ where: { activo: true } }),
      Subscricao.count({ where: { estado: "Activa", tipo: "Teste" } }),
    ]);

    var meses = [];
    var hoje = new Date();
    for (var i = 5; i >= 0; i--) {
      var d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1);
      meses.push(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"));
    }

    var porMes = {};
    meses.forEach(function (m) { porMes[m] = { organizacoes: 0, utilizadores: 0, demonstracoes: 0 }; });

    try {
      var consultas = await Promise.all([
        sequelize.query("SELECT DATE_FORMAT(createdAt, '%Y-%m') AS mes, COUNT(*) AS total FROM organizacoes WHERE createdAt >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH) GROUP BY mes", { type: sequelize.QueryTypes.SELECT }),
        sequelize.query("SELECT DATE_FORMAT(createdAt, '%Y-%m') AS mes, COUNT(*) AS total FROM utilizadores WHERE super_admin = 0 AND createdAt >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH) GROUP BY mes", { type: sequelize.QueryTypes.SELECT }),
        sequelize.query("SELECT DATE_FORMAT(createdAt, '%Y-%m') AS mes, COUNT(*) AS total FROM pedidos_demonstracao WHERE createdAt >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH) GROUP BY mes", { type: sequelize.QueryTypes.SELECT }),
      ]);
      var chaves = ["organizacoes", "utilizadores", "demonstracoes"];
      consultas.forEach(function (linhas, idx) {
        linhas.forEach(function (linha) {
          if (porMes[linha.mes]) porMes[linha.mes][chaves[idx]] = parseInt(linha.total, 10);
        });
      });
    } catch (e) {
      console.log(" Aviso: nao foi possivel calcular evolucao mensal:", e.message);
    }

    return res.status(200).json({
      dados: {
        totais: {
          organizacoes: contagem[0],
          organizacoes_activas: contagem[1],
          utilizadores: contagem[2],
          colaboradores: contagem[3],
          pedidos_demonstracao: contagem[4],
          pedidos_novos: contagem[5],
          planos_activos: contagem[6],
          testes_activos: contagem[7],
        },
        evolucao: meses.map(function (m) { return Object.assign({ mes: m }, porMes[m]); }),
      },
    });
  } catch (e) {
    console.log(" Erro nas metricas:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== SEGURANCA DAS CONTAS (SUPER-ADMIN) ====================

// Lista contas de todas as organizacoes para o dono da plataforma ver quem
// tem email por confirmar e quem ainda nao tem 2FA.
var listarContasSeguranca = async function (req, res) {
  try {
    var filtro = String((req.query && req.query.filtro) || "email_nao_verificado");
    var search = String((req.query && req.query.search) || "").trim();
    var where = {};
    if (filtro === "email_nao_verificado") {
      where.email_verificado = false;
      where.super_admin = false;
    } else if (filtro === "sem_2fa") {
      where.dois_fatores_activo = false;
      where.super_admin = false;
    }
    if (search) {
      where[Op.or] = [
        { nome_completo: { [Op.like]: "%" + search + "%" } },
        { email: { [Op.like]: "%" + search + "%" } },
        { username: { [Op.like]: "%" + search + "%" } },
      ];
    }

    var rows = await Utilizador.findAll({
      where: where,
      attributes: ["id", "nome_completo", "email", "username", "activo", "bloqueado", "super_admin",
        "organizacao_id", "email_verificado", "email_verificado_em", "email_verificacao_obrigatoria",
        "dois_fatores_activo", "must_change_password", "ultimo_login"],
      include: [
        { model: Organizacao, as: "organizacao", attributes: ["id", "nome"], required: false },
        { model: Perfil, as: "perfil", attributes: ["id", "nome"], required: false },
      ],
      order: [["email_verificado", "ASC"], ["nome_completo", "ASC"]],
      limit: 1000,
    });

    // Contagens globais (independentes do filtro actual).
    var total = await Utilizador.count({ where: { super_admin: false } });
    var semEmail = await Utilizador.count({ where: { super_admin: false, email_verificado: false } });
    var sem2fa = await Utilizador.count({ where: { super_admin: false, dois_fatores_activo: false } });

    var dados = rows.map(function (u) {
      var j = u.toJSON();
      var org = j.organizacao || null;
      var perfil = j.perfil || null;
      delete j.organizacao;
      delete j.perfil;
      j.organizacao_nome = org ? org.nome : null;
      j.perfil_nome = perfil ? perfil.nome : null;
      j.email_verificado = !!j.email_verificado;
      j.email_verificacao_obrigatoria = !!j.email_verificacao_obrigatoria;
      j.dois_fatores_activo = !!j.dois_fatores_activo;
      j.super_admin = !!j.super_admin;
      return j;
    });

    return res.status(200).json({
      dados: dados,
      resumo: { total_contas: total, email_nao_verificado: semEmail, sem_2fa: sem2fa },
    });
  } catch (e) {
    console.log("Erro ao listar contas (seguranca):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var verificarEmailConta = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.params.utilizadorId);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    var corpo = req.body || {};
    var verificado = !(corpo.verificado === false || corpo.verificado === "false" || corpo.verificado === 0);
    var dados;
    if (verificado) {
      dados = {
        email_verificado: true,
        email_verificado_em: new Date(),
        email_verificacao_obrigatoria: false,
        token_verificacao_email: null,
        token_verificacao_expira: null,
      };
    } else {
      dados = {
        email_verificado: false,
        email_verificado_em: null,
        email_verificacao_obrigatoria: true,
        token_verificacao_email: null,
        token_verificacao_expira: null,
      };
    }
    await utilizador.update(dados);

    await registar(req, "Actualizar", "plataforma/seguranca", "email", utilizador.id,
      { utilizador_id: utilizador.id, email_verificado: verificado },
      (verificado ? "Email marcado como confirmado: " : "Email marcado como nao confirmado: ") + (utilizador.email || utilizador.id));

    return res.status(200).json({
      mensagem: verificado
        ? "E-mail marcado como confirmado."
        : "E-mail marcado como não confirmado. A conta terá de confirmar o e-mail no próximo acesso.",
      dados: {
        id: utilizador.id,
        email: utilizador.email,
        email_verificado: !!utilizador.email_verificado,
        email_verificacao_obrigatoria: !!utilizador.email_verificacao_obrigatoria,
      },
    });
  } catch (e) {
    console.log("Erro ao verificar email (plataforma):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var repor2faConta = async function (req, res) {
  try {
    var utilizador = await Utilizador.findByPk(req.params.utilizadorId);
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    await utilizador.update({
      dois_fatores_activo: false,
      dois_fatores_segredo: null,
      dois_fatores_pendente: null,
      dois_fatores_pendente_em: null,
      dois_fatores_codigos: null,
      dois_fatores_activado_em: null,
      dois_fatores_email_codigo: null,
      dois_fatores_email_expira: null,
      dois_fatores_email_tentativas: 0,
      dois_fatores_email_envio_em: null,
      dois_fatores_desafio_hash: null,
      dois_fatores_desafio_ambito: null,
      dois_fatores_desafio_expira: null,
      // Encerra as sessoes abertas do utilizador.
      sessao_versao: (Number(utilizador.sessao_versao) || 0) + 1,
    });
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    await registar(req, "Actualizar", "plataforma/seguranca", "2fa", utilizador.id,
      { utilizador_id: utilizador.id },
      "Verificacao em dois passos reposta para " + (utilizador.email || utilizador.id));

    return res.status(200).json({
      mensagem: "Verificação em dois passos reposta. O utilizador pode configurar novamente.",
      dados: { id: utilizador.id, dois_fatores_activo: false },
    });
  } catch (e) {
    console.log("Erro ao repor 2FA (plataforma):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== MODULOS DISPONIVEIS ====================

var modulos = function (req, res) {
  return res.status(200).json({ dados: MODULOS_SISTEMA });
};

module.exports = {
  listar, resumo, criar, actualizar, alterarEstado, carregarLogo,
  carregarModeloContrato, removerModeloContrato, listarUtilizadores, reporSenha,
  listarDemonstracoes, actualizarDemonstracao, converterDemonstracao,
  reenviarCredenciais, reactivarTeste, metricas, modulos,
  listarContasSeguranca, verificarEmailConta, repor2faConta,
};
