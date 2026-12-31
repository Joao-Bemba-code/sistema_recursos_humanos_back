var { Op } = require("sequelize");
var { validarForcaSenha } = require("../helpers/password");
var { sequelize, Utilizador, Perfil, Organizacao, Colaborador, DispositivoConfiavel } = require("../models");
var { verificarLimitePlano } = require("../helpers/limitePlano");
var { nivelEfetivo, validarPerfis } = require("../helpers/perfis");
var emailVerificacao = require("../helpers/emailVerificacao");

var EXCLUIR_SEGREDOS = ["password", "token_reset", "token_reset_expira", "token_verificacao_email", "token_verificacao_expira",
  "dois_fatores_segredo", "dois_fatores_pendente", "dois_fatores_pendente_em", "dois_fatores_codigos",
  "dois_fatores_email_codigo", "dois_fatores_email_expira", "dois_fatores_email_envio_em",
  "dois_fatores_desafio_hash", "dois_fatores_desafio_ambito", "dois_fatores_desafio_expira",
  "token_recuperacao_hash", "token_recuperacao_expira", "sessao_versao"];

var limparSegurancaPendente = function (dados) {
  dados.token_recuperacao_hash = null;
  dados.token_recuperacao_expira = null;
  dados.dois_fatores_email_codigo = null;
  dados.dois_fatores_email_expira = null;
  dados.dois_fatores_email_tentativas = 0;
  dados.dois_fatores_email_envio_em = null;
  dados.dois_fatores_desafio_hash = null;
  dados.dois_fatores_desafio_ambito = null;
  dados.dois_fatores_desafio_expira = null;
  return dados;
};

var proximaVersaoSessao = function (utilizador) {
  return (Number(utilizador && utilizador.sessao_versao) || 0) + 1;
};

var montarPerfis = function (utilizador) {
  var lista = [];
  if (utilizador.perfil) lista.push(utilizador.perfil);
  (utilizador.perfis_extra || []).forEach(function (p) {
    if (p && !lista.some(function (x) { return x.id === p.id; })) lista.push(p);
  });
  return lista;
};

var ORG_INEXISTENTE = "00000000-0000-0000-0000-000000000000";

// Super-admin da plataforma pode gerir qualquer conta; os restantes so contas
// da propria organizacao. Sem organizacao na sessao nao encontra nada.
var escopoUtilizador = function (req, id) {
  var where = { id: id };
  if (!(req.utilizador && req.utilizador.super_admin)) {
    where.organizacao_id = req.organizacao_id || ORG_INEXISTENTE;
  }
  return where;
};

// Inclui os perfis do alvo para comparar o nivel efetivo com o de quem gere.
var incluirPerfisAlvo = [
  { model: Perfil, as: "perfil" },
  { model: Perfil, as: "perfis_extra" },
];

// Um gestor de organizacao nunca pode alterar/bloquear/remover uma conta de
// nivel superior ao seu (ex.: um gestor de RH nao pode mexer no administrador).
var podeGerirAlvo = function (req, alvo) {
  if (req.utilizador && req.utilizador.super_admin) return true;
  return nivelEfetivo(alvo) <= nivelEfetivo(req.utilizador);
};

var list = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 20;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var estado = req.query.estado;
    var perfil_id = req.query.perfil_id;

    var where = {};
    // Sem organizacao na sessao (ex.: conta da plataforma) nao lista contas
    // de nenhuma organizacao: o painel da plataforma so mostra agregados.
    where.organizacao_id = req.organizacao_id || ORG_INEXISTENTE;

    if (search) {
      where[Op.or] = [
        { nome_completo: { [Op.like]: "%" + search + "%" } },
        { email: { [Op.like]: "%" + search + "%" } },
        { username: { [Op.like]: "%" + search + "%" } },
      ];
    }

    if (estado !== undefined) {
      where.activo = estado === "true" || estado === "1";
    }

    // Filtro "Bloqueados": contas travadas por tentativas falhadas de login.
    // Uma conta bloqueada continua activa (activo=true), por isso o filtro de
    // estado enviado pelo frontend ("estado=false") nao deve ser aplicado aqui.
    var filtrarBloqueados = req.query.bloqueados;
    if (filtrarBloqueados === "1" || filtrarBloqueados === "true") {
      where.bloqueado = true;
      if (where.activo === false) delete where.activo;
    }

    var rows = await Utilizador.findAll({
      where: where,
      include: [
        { model: Perfil, as: "perfil", attributes: ["id", "nome", "nivel"] },
        { model: Perfil, as: "perfis_extra", attributes: ["id", "nome", "nivel"] },
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador"] },
      ],
      attributes: { exclude: EXCLUIR_SEGREDOS },
      order: [["nome_completo", "ASC"]],
    });

    var lista = [];
    rows.forEach(function (u) {
      var perfis = montarPerfis(u).map(function (p) {
        return { id: p.id, nome: p.nome, nivel: p.nivel };
      });
      lista.push({
        id: u.id,
        nome_completo: u.nome_completo,
        email: u.email,
        username: u.username,
        telefone: u.telefone,
        activo: u.activo,
        bloqueado: u.bloqueado,
        tentativas_login: u.tentativas_login || 0,
        ultimo_login: u.ultimo_login,
        email_verificado: !!u.email_verificado,
        email_verificacao_obrigatoria: !!u.email_verificacao_obrigatoria,
        dois_fatores_activo: !!u.dois_fatores_activo,
        perfil_id: u.perfil_id,
        perfil: u.perfil || null,
        perfis: perfis,
        colaborador_id: u.colaborador ? u.colaborador.id : null,
        colaborador: u.colaborador ? { id: u.colaborador.id, nome_completo: u.colaborador.nome_completo, numero_colaborador: u.colaborador.numero_colaborador } : null,
      });
    });

    // Colaboradores ainda sem conta de acesso
    var semConta = await Colaborador.findAll({
      where: {
        utilizador_id: null,
        organizacao_id: req.organizacao_id || ORG_INEXISTENTE,
      },
      attributes: ["id", "numero_colaborador", "nome_completo", "email_institucional", "email_pessoal", "telefone"],
      order: [["nome_completo", "ASC"]],
    });
    // Se o colaborador já tiver uma conta com o mesmo email nesta organização
    // (ex.: um admin que também é colaborador), mostramos essa conta para ser
    // ligada em vez de tentar criar uma duplicada.
    var emailsColaboradores = [];
    semConta.forEach(function (c) {
      var e = String(c.email_institucional || c.email_pessoal || "").trim().toLowerCase();
      if (e && emailsColaboradores.indexOf(e) === -1) emailsColaboradores.push(e);
    });
    var contasPorEmail = {};
    if (emailsColaboradores.length > 0) {
      var contasExistentes = await Utilizador.findAll({
        where: { email: { [Op.in]: emailsColaboradores } },
        attributes: ["id", "nome_completo", "email", "username", "organizacao_id", "activo"],
      });
      contasExistentes.forEach(function (u) {
        if (String(u.organizacao_id) === String(req.organizacao_id)) {
          contasPorEmail[String(u.email || "").trim().toLowerCase()] = u;
        }
      });
    }

    semConta.forEach(function (c) {
      var email = c.email_institucional || c.email_pessoal || "";
      var conta = contasPorEmail[String(email).trim().toLowerCase()] || null;
      lista.push({
        id: "colab_" + c.id,
        colaborador_id: c.id,
        numero_colaborador: c.numero_colaborador,
        nome_completo: c.nome_completo || "",
        email: email,
        username: conta ? conta.username : null,
        telefone: c.telefone || null,
        activo: null,
        perfil: null,
        perfil_id: null,
        sem_conta: true,
        conta_existente: conta ? {
          id: conta.id,
          nome_completo: conta.nome_completo,
          username: conta.username,
          activo: conta.activo,
        } : null,
      });
    });

    // Filtro de perfil: perfil principal OU qualquer perfil adicional
    if (perfil_id) {
      lista = lista.filter(function (x) {
        if (x.sem_conta) return false;
        if (x.perfil_id && String(x.perfil_id) === String(perfil_id)) return true;
        return (x.perfis || []).some(function (p) { return String(p.id) === String(perfil_id); });
      });
    }

    // Filtro de estado: sem contas nao entram quando ha filtro de estado
    if (estado !== undefined) {
      lista = lista.filter(function (x) { return !x.sem_conta; });
    }

    // Pesquisa sobre o conjunto unificado
    if (search) {
      var s = search.toLowerCase();
      lista = lista.filter(function (x) {
        return (x.nome_completo && String(x.nome_completo).toLowerCase().indexOf(s) !== -1) ||
               (x.email && String(x.email).toLowerCase().indexOf(s) !== -1) ||
               (x.username && String(x.username).toLowerCase().indexOf(s) !== -1);
      });
    }

    lista.sort(function (a, b) {
      return String(a.nome_completo || "").localeCompare(String(b.nome_completo || ""));
    });

    var total = lista.length;
    var dados = lista.slice(offset, offset + limit);

    return res.status(200).json({
      dados: dados,
      paginacao: {
        total: total,
        pagina: page,
        limite: limit,
        total_paginas: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (e) {
    console.log("Erro ao listar utilizadores:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getById = async function (req, res) {
  try {
    var { id } = req.params;

    var utilizador = await Utilizador.findOne({
      where: escopoUtilizador(req, id),
      include: [
        { model: Perfil, as: "perfil" },
        { model: Perfil, as: "perfis_extra" },
        { model: Organizacao, as: "organizacao", attributes: ["id", "nome"] },
        { model: Colaborador, as: "colaborador", attributes: ["id", "numero_colaborador", "nome_completo"] },
      ],
      attributes: { exclude: EXCLUIR_SEGREDOS },
    });

    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }

    var json = utilizador.toJSON();
    json.email_verificado = !!utilizador.email_verificado;
    json.email_verificacao_obrigatoria = !!utilizador.email_verificacao_obrigatoria;
    json.dois_fatores_activo = !!utilizador.dois_fatores_activo;
    json.perfis = montarPerfis(utilizador).map(function (p) {
      return { id: p.id, nome: p.nome, descricao: p.descricao, nivel: p.nivel, activo: p.activo };
    });
    delete json.perfis_extra;

    return res.status(200).json({ dados: json });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var create = async function (req, res) {
  var transacao = null;
  try {
    var { nome_completo, email, username, password, telefone, perfil_id, perfil_ids, activo, colaborador_id } = req.body;

    if (!nome_completo || !email || !username || !password) {
      return res.status(400).json({ error: "Campos obrigatórios: nome_completo, email, username, password" });
    }

    var erroSenha = validarForcaSenha(password);
    if (erroSenha) {
      return res.status(400).json({ error: erroSenha });
    }

    var existente = await Utilizador.findOne({ where: { email: email.toLowerCase() } });
    if (existente) {
      var superAdmin = !!(req.utilizador && req.utilizador.super_admin);
      var mesmaOrganizacao = superAdmin ||
        (!!existente.organizacao_id && String(existente.organizacao_id) === String(req.organizacao_id));

      // Um administrador/gestor também pode ser colaborador. Quando o email
      // já tem conta nesta organização e o formulário indica o colaborador,
      // ligamos a conta existente em vez de falhar com "Email já está em uso".
      if (colaborador_id && mesmaOrganizacao) {
        var whereOrg = superAdmin ? {} : { organizacao_id: req.organizacao_id || ORG_INEXISTENTE };
        var whereColab = Object.assign({ id: colaborador_id }, whereOrg);

        var colaborador = await Colaborador.findOne({ where: whereColab });
        if (!colaborador) {
          return res.status(404).json({ error: "Colaborador não encontrado" });
        }

        // O colaborador fica ligado a esta conta; a conta deixa de estar
        // ligada a outro colaborador, se estava.
        await Colaborador.update(
          { utilizador_id: null },
          { where: Object.assign({ utilizador_id: existente.id }, whereOrg) }
        );
        await Colaborador.update({ utilizador_id: null }, { where: whereColab });
        await Colaborador.update({ utilizador_id: existente.id }, { where: whereColab });

        // Se a conta estava inactiva, a criação de acesso volta a activá-la.
        if (existente.activo === false && activo !== false) {
          await existente.update({ activo: true });
        }

        var contaLigada = await Utilizador.findByPk(existente.id, {
          include: [{ model: Perfil, as: "perfil" }],
          attributes: { exclude: ["password", "token_reset", "token_reset_expira"] },
        });

        return res.status(200).json({
          mensagem: "Este email já tinha conta. A conta existente foi ligada ao colaborador.",
          dados: contaLigada,
        });
      }

      return res.status(409).json({
        error: mesmaOrganizacao
          ? "Email já está em uso. Edite a conta existente para a associar a este colaborador."
          : "Email já está em uso",
      });
    }

    existente = await Utilizador.findOne({ where: { username: username.toLowerCase() } });
    if (existente) {
      return res.status(409).json({ error: "Username já está em uso" });
    }

    var perfisSelecionados = Array.isArray(perfil_ids) ? perfil_ids.filter(Boolean) : [];
    if (perfil_id && perfisSelecionados.indexOf(String(perfil_id)) === -1) {
      perfisSelecionados.unshift(String(perfil_id));
    }
    var perfilPrincipal = perfisSelecionados.length > 0 ? perfisSelecionados[0] : null;
    var perfisExtras = perfisSelecionados.slice(1);

    // Os perfis tem de existir e nao podem ter nivel superior ao de quem cria.
    var validacaoPerfis = await validarPerfis(req.utilizador, perfisSelecionados);
    if (validacaoPerfis.erro) {
      return res.status(validacaoPerfis.status || 400).json({ error: validacaoPerfis.erro });
    }

    // Bloqueia a organizacao durante a verificacao do limite do plano e a
    // criacao da conta, para dois pedidos em simultaneo nao ultrapassarem o limite.
    if (req.organizacao_id && !(req.utilizador && req.utilizador.super_admin)) {
      transacao = await sequelize.transaction();
      await Organizacao.findByPk(req.organizacao_id, { transaction: transacao, lock: transacao.LOCK.UPDATE });
      var erroLimite = await verificarLimitePlano(req.organizacao_id, transacao);
      if (erroLimite) {
        await transacao.rollback();
        transacao = null;
        return res.status(403).json({ error: erroLimite });
      }
    }
    var opcoesTx = transacao ? { transaction: transacao } : {};

    var novoUtilizador = await Utilizador.create({
      nome_completo: nome_completo,
      email: email.toLowerCase(),
      username: username.toLowerCase(),
      password: password,
      telefone: telefone || null,
      perfil_id: perfilPrincipal,
      organizacao_id: req.organizacao_id,
      activo: activo !== undefined ? activo : true,
      must_change_password: true,
      email_verificado: false,
      email_verificacao_obrigatoria: true,
    }, opcoesTx);

    if (perfisExtras.length > 0) {
      await novoUtilizador.setPerfis_extra(perfisExtras, opcoesTx);
    }

    if (colaborador_id) {
      var whereColab = { id: colaborador_id };
      if (!(req.utilizador && req.utilizador.super_admin)) {
        whereColab.organizacao_id = req.organizacao_id || ORG_INEXISTENTE;
      }
      // Garante que o colaborador nao fica ligado a outra conta, e liga a esta.
      await Colaborador.update({ utilizador_id: null }, { where: whereColab, ...(transacao ? { transaction: transacao } : {}) });
      await Colaborador.update({ utilizador_id: novoUtilizador.id }, { where: whereColab, ...(transacao ? { transaction: transacao } : {}) });
    }

    if (transacao) {
      await transacao.commit();
      transacao = null;
    }

    // Envia o link de confirmacao para o email indicado (em segundo plano).
    emailVerificacao.emitirEmSegundoPlano(novoUtilizador);

    var completo = await Utilizador.findByPk(novoUtilizador.id, {
      include: [{ model: Perfil, as: "perfil" }],
      attributes: { exclude: ["password"] },
    });

    return res.status(201).json({
      mensagem: "Utilizador criado com sucesso",
      dados: completo,
    });
  } catch (e) {
    if (transacao) await transacao.rollback().catch(function () {});
    console.log("Erro ao criar utilizador:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Bloquear / desbloquear a conta de um utilizador.
// Desbloquear reinicia tambem as tentativas de login, para o colaborador
// voltar a entrar sem a contagem recomecar no proximo erro.
var bloqueio = async function (req, res) {
  try {
    var { id } = req.params;
    var pedido = req.body || {};
    var bloquear = pedido.bloqueado === true || pedido.bloqueado === "true" || pedido.bloqueado === 1;

    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id), include: incluirPerfisAlvo });
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!podeGerirAlvo(req, utilizador)) {
      return res.status(403).json({ error: "Não pode gerir uma conta de nível superior ao seu." });
    }

    var dados = { bloqueado: bloquear };
    if (!bloquear) dados.tentativas_login = 0;

    await utilizador.update(dados);

    console.log("Conta " + (bloquear ? "BLOQUEADA" : "DESBLOQUEADA") + " por " + (req.utilizador ? (req.utilizador.email || req.utilizador.id) : "sistema") + ": " + utilizador.email);

    return res.status(200).json({
      mensagem: bloquear
        ? "Conta bloqueada. O utilizador não consegue entrar."
        : "Conta desbloqueada e tentativas de login reiniciadas.",
      dados: {
        id: utilizador.id,
        bloqueado: bloquear,
        tentativas_login: bloquear ? (utilizador.tentativas_login || 0) : 0,
      },
    });
  } catch (e) {
    console.log("Erro ao alterar bloqueio da conta:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var update = async function (req, res) {
  try {
    var { id } = req.params;
    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id), include: incluirPerfisAlvo });

    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!podeGerirAlvo(req, utilizador)) {
      return res.status(403).json({ error: "Não pode gerir uma conta de nível superior ao seu." });
    }

    var camposPermitidos = ["nome_completo", "email", "username", "telefone", "perfil_id", "activo", "bloqueado"];
    var dadosActualizar = {};
    var emailAlterado = false;

    for (var i = 0; i < camposPermitidos.length; i++) {
      var campo = camposPermitidos[i];
      if (req.body[campo] !== undefined) {
        dadosActualizar[campo] = req.body[campo];
      }
    }

    if (dadosActualizar.email) {
      dadosActualizar.email = String(dadosActualizar.email).trim().toLowerCase();
      var existente = await Utilizador.findOne({
        where: { email: dadosActualizar.email, id: { [Op.ne]: id } },
      });
      if (existente) {
        return res.status(409).json({ error: "Email já está em uso" });
      }
      // Mudar o email obriga a nova confirmacao (o anterior pode nao ser real).
      if (String(utilizador.email || "").toLowerCase() !== dadosActualizar.email) {
        dadosActualizar.email_verificado = false;
        dadosActualizar.email_verificado_em = null;
        dadosActualizar.token_verificacao_email = null;
        dadosActualizar.token_verificacao_expira = null;
        limparSegurancaPendente(dadosActualizar);
        emailAlterado = true;
      }
    }

    if (dadosActualizar.username) {
      dadosActualizar.username = dadosActualizar.username.toLowerCase();
      var existente = await Utilizador.findOne({
        where: { username: dadosActualizar.username, id: { [Op.ne]: id } },
      });
      if (existente) {
        return res.status(409).json({ error: "Username já está em uso" });
      }
    }

    // Perfis (principal + adicionais)
    var perfisParaValidar = null;
    var perfisSelecionados = null;
    if (Array.isArray(req.body.perfil_ids)) {
      perfisSelecionados = req.body.perfil_ids.filter(Boolean).map(String);
      var corpoPerfilId = req.body.perfil_id;
      if (corpoPerfilId && perfisSelecionados.indexOf(String(corpoPerfilId)) === -1) {
        perfisSelecionados.unshift(String(corpoPerfilId));
      }
      perfisParaValidar = perfisSelecionados;
    } else if (req.body.perfil_id !== undefined) {
      perfisParaValidar = req.body.perfil_id ? [String(req.body.perfil_id)] : [];
    }
    if (perfisParaValidar !== null) {
      var validacaoPerfis = await validarPerfis(req.utilizador, perfisParaValidar);
      if (validacaoPerfis.erro) {
        return res.status(validacaoPerfis.status || 400).json({ error: validacaoPerfis.erro });
      }
    }
    if (perfisSelecionados !== null) {
      if (perfisSelecionados.length === 0) {
        dadosActualizar.perfil_id = null;
        await utilizador.setPerfis_extra([]);
      } else {
        dadosActualizar.perfil_id = perfisSelecionados[0];
        await utilizador.setPerfis_extra(perfisSelecionados.slice(1));
      }
    }

    await utilizador.update(dadosActualizar);

    // Email alterado: envia link de confirmacao para o novo endereco.
    if (emailAlterado) emailVerificacao.emitirEmSegundoPlano(utilizador);

    // Vincular / desvincular colaborador (permite que um admin/gestor tambem
    // seja colaborador e receba/atribua tarefas a si mesmo).
    if (Object.prototype.hasOwnProperty.call(req.body, "colaborador_id")) {
      var novoColabId = req.body.colaborador_id || null;
      var whereOrg = (!(req.utilizador && req.utilizador.super_admin))
        ? { organizacao_id: req.organizacao_id || ORG_INEXISTENTE }
        : {};

      // Remove ligacao anterior deste utilizador (se houver).
      await Colaborador.update({ utilizador_id: null }, { where: Object.assign({ utilizador_id: id }, whereOrg) });

      if (novoColabId) {
        var whereColabLink = Object.assign({ id: novoColabId }, whereOrg);
        // Garante que o colaborador nao fica ligado a outra conta.
        await Colaborador.update({ utilizador_id: null }, { where: whereColabLink });
        await Colaborador.update({ utilizador_id: id }, { where: whereColabLink });
      }
    }

    var actualizado = await Utilizador.findByPk(id, {
      include: [
        { model: Perfil, as: "perfil" },
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador"] },
      ],
      attributes: { exclude: EXCLUIR_SEGREDOS },
    });

    return res.status(200).json({
      mensagem: "Utilizador actualizado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var remove = async function (req, res) {
  try {
    var { id } = req.params;
    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id), include: incluirPerfisAlvo });

    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!podeGerirAlvo(req, utilizador)) {
      return res.status(403).json({ error: "Não pode gerir uma conta de nível superior ao seu." });
    }

    if (utilizador.id === req.utilizador.id) {
      return res.status(400).json({ error: "Não pode eliminar a sua própria conta" });
    }

    await utilizador.update({ activo: false });

    return res.status(200).json({ mensagem: "Utilizador desactivado com sucesso" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var changePassword = async function (req, res) {
  try {
    var { id } = req.params;
    var { current_password, new_password } = req.body;

    if (!current_password || !new_password) {
      return res.status(400).json({ error: "Senha actual e nova senha sao obrigatorias" });
    }

    var erroSenha = validarForcaSenha(new_password);
    if (erroSenha) {
      return res.status(400).json({ error: erroSenha });
    }

    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id) });
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador nao encontrado" });
    }

    var valido = await utilizador.verificarPassword(current_password);
    if (!valido) {
      return res.status(401).json({ error: "Senha actual incorreta" });
    }

    await utilizador.update(limparSegurancaPendente({
      password: new_password,
      sessao_versao: proximaVersaoSessao(utilizador),
    }));

    // Repor a senha invalida os dispositivos confiaveis antigos.
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    return res.status(200).json({ mensagem: "Senha alterada com sucesso" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var changeEmail = async function (req, res) {
  try {
    var { id } = req.params;
    var { new_email, current_password } = req.body;

    if (!new_email || !current_password) {
      return res.status(400).json({ error: "Novo email e senha sao obrigatorios" });
    }

    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id) });
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador nao encontrado" });
    }

    var valido = await utilizador.verificarPassword(current_password);
    if (!valido) {
      return res.status(401).json({ error: "Senha incorreta" });
    }

    var existente = await Utilizador.findOne({ where: { email: new_email.toLowerCase(), id: { [Op.ne]: id } } });
    if (existente) {
      return res.status(409).json({ error: "Email ja esta em uso" });
    }

    await utilizador.update(limparSegurancaPendente({
      email: new_email.toLowerCase(),
      email_verificado: false,
      email_verificado_em: null,
      email_verificacao_obrigatoria: false,
      token_verificacao_email: null,
      token_verificacao_expira: null,
    }));

    var actualizado = await Utilizador.findByPk(id, {
      include: [{ model: Perfil, as: "perfil" }],
    });

    return res.status(200).json({ mensagem: "Email actualizado com sucesso", dados: actualizado });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Marca o email como confirmado (ou por confirmar). Ao marcar como nao
// confirmado, a conta passa a exigir confirmacao no proximo login.
var verificarEmail = async function (req, res) {
  try {
    var { id } = req.params;
    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id), include: incluirPerfisAlvo });
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!podeGerirAlvo(req, utilizador)) {
      return res.status(403).json({ error: "Não pode gerir uma conta de nível superior ao seu." });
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
      dados = limparSegurancaPendente({
        email_verificado: false,
        email_verificado_em: null,
        email_verificacao_obrigatoria: true,
        token_verificacao_email: null,
        token_verificacao_expira: null,
      });
    }
    await utilizador.update(dados);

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
    console.log("Erro ao alterar verificacao de email:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Repor 2FA de um utilizador da organizacao (ex.: perdeu o telemovel).
var repor2fa = async function (req, res) {
  try {
    var { id } = req.params;
    var utilizador = await Utilizador.findOne({ where: escopoUtilizador(req, id), include: incluirPerfisAlvo });
    if (!utilizador) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!podeGerirAlvo(req, utilizador)) {
      return res.status(403).json({ error: "Não pode gerir uma conta de nível superior ao seu." });
    }

    await utilizador.update(limparSegurancaPendente({
      dois_fatores_activo: false,
      dois_fatores_segredo: null,
      dois_fatores_pendente: null,
      dois_fatores_pendente_em: null,
      dois_fatores_codigos: null,
      dois_fatores_activado_em: null,
      // Encerra as sessoes abertas antes de repor o 2FA.
      sessao_versao: proximaVersaoSessao(utilizador),
    }));
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (eDisp) { /* ignorar */ }

    return res.status(200).json({
      mensagem: "Verificação em dois passos reposta. O utilizador pode configurar novamente.",
      dados: { id: utilizador.id, dois_fatores_activo: false },
    });
  } catch (e) {
    console.log("Erro ao repor 2FA:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { list, getById, create, update, bloqueio, remove, changePassword, changeEmail, verificarEmail, repor2fa };
