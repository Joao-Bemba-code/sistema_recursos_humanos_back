var { Op } = require("sequelize");
var { Organizacao } = require("../models");

// So o super-admin da plataforma ve/edita varias organizacoes. Qualquer outra
// conta fica limitada a organizacao a que pertence (isolamento multi-org).
var eSuperAdmin = function (req) {
  return !!(req.utilizador && req.utilizador.super_admin);
};

var orgDaSessao = function (req) {
  return req.utilizador ? req.utilizador.organizacao_id : null;
};

var podeVer = function (req, organizacao) {
  if (eSuperAdmin(req)) return true;
  return !!organizacao && String(organizacao.id) === String(orgDaSessao(req));
};

var list = async function (req, res) {
  try {
    var where = {};
    if (!eSuperAdmin(req)) {
      // Sem organizacao nao ha nada para listar (fail-closed).
      if (!orgDaSessao(req)) return res.status(200).json({ dados: [] });
      where.id = orgDaSessao(req);
    }
    if (req.query.search) {
      where[Op.or] = [
        { nome: { [Op.like]: "%" + req.query.search + "%" } },
        { nif: { [Op.like]: "%" + req.query.search + "%" } },
      ];
    }

    var organizacoes = await Organizacao.findAll({
      where: where,
      order: [["nome", "ASC"]],
    });

    return res.status(200).json({ dados: organizacoes });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getById = async function (req, res) {
  try {
    var organizacao = await Organizacao.findByPk(req.params.id);
    if (!organizacao || !podeVer(req, organizacao)) {
      return res.status(404).json({ error: "Organização não encontrada" });
    }
    return res.status(200).json({ dados: organizacao });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var create = async function (req, res) {
  try {
    var { nome, nif, email, telefone, endereco, cidade, provincia, pais, dominio } = req.body;

    if (!nome) {
      return res.status(400).json({ error: "Nome da organização é obrigatório" });
    }

    if (nif) {
      var existente = await Organizacao.findOne({ where: { nif: nif } });
      if (existente) {
        return res.status(409).json({ error: "NIF já está registado" });
      }
    }

    if (dominio) {
      var existente = await Organizacao.findOne({ where: { dominio: dominio } });
      if (existente) {
        return res.status(409).json({ error: "Domínio já está em uso" });
      }
    }

    var organizacao = await Organizacao.create({
      nome: nome,
      nif: nif || null,
      email: email || null,
      telefone: telefone || null,
      endereco: endereco || null,
      cidade: cidade || null,
      provincia: provincia || null,
      pais: pais || "Angola",
      dominio: dominio || null,
    });

    return res.status(201).json({
      mensagem: "Organização criada com sucesso",
      dados: organizacao,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var update = async function (req, res) {
  try {
    var organizacao = await Organizacao.findByPk(req.params.id);
    if (!organizacao || !podeVer(req, organizacao)) {
      return res.status(404).json({ error: "Organização não encontrada" });
    }

    var camposPermitidos = ["nome", "nome_curto", "nif", "email", "telefone", "endereco", "cidade", "provincia", "pais", "logo", "website", "dominio", "template_contrato", "modelo_contrato_url", "modelo_contrato_nome", "logo_url"];
    // Activar/desactivar e um acto da plataforma, nao do admin da organizacao.
    if (eSuperAdmin(req)) camposPermitidos.push("activo");
    var dadosActualizar = {};

    for (var i = 0; i < camposPermitidos.length; i++) {
      var campo = camposPermitidos[i];
      if (req.body[campo] !== undefined) {
        dadosActualizar[campo] = req.body[campo];
      }
    }

    if (dadosActualizar.nif) {
      var existente = await Organizacao.findOne({
        where: { nif: dadosActualizar.nif, id: { [Op.ne]: req.params.id } },
      });
      if (existente) {
        return res.status(409).json({ error: "NIF já está registado" });
      }
    }

    await organizacao.update(dadosActualizar);

    return res.status(200).json({
      mensagem: "Organização actualizada com sucesso",
      dados: organizacao,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var remove = async function (req, res) {
  try {
    var organizacao = await Organizacao.findByPk(req.params.id);
    if (!organizacao || !podeVer(req, organizacao)) {
      return res.status(404).json({ error: "Organização não encontrada" });
    }

    await organizacao.update({ activo: false });

    return res.status(200).json({ mensagem: "Organização desactivada com sucesso" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { list, getById, create, update, remove };
