var { Op } = require("sequelize");
var { Plano } = require("../models");
var { registar } = require("../middlewars/auditoria");
var { MODULOS_SISTEMA } = require("../protect/rbac");

var CHAVES_MODULOS = MODULOS_SISTEMA.map(function (m) { return m.chave; });

var texto = function (valor, max) {
  if (valor === null || valor === undefined) return "";
  return String(valor).trim().slice(0, max || 200);
};

var numero = function (valor, omissao) {
  var n = Number(valor);
  if (!isFinite(n) || n < 0) return omissao;
  return Math.round(n * 100) / 100;
};

// Aceita apenas inteiros positivos reais (numero inteiro ou texto so com
// digitos). "abc", "12abc", "2.5" ou "1e3" sao rejeitados em vez de virarem
// silenciosamente um limite diferente (ou sem limite).
var inteiroPositivo = function (valor) {
  if (typeof valor === "number") {
    if (!isFinite(valor) || Math.floor(valor) !== valor || valor < 1) return null;
    return valor;
  }
  if (typeof valor !== "string") return null;
  var s = valor.trim();
  if (!/^\d+$/.test(s)) return null;
  var n = parseInt(s, 10);
  if (!isFinite(n) || n < 1) return null;
  return n;
};

var vazioOuNulo = function (valor) {
  return valor === null || valor === undefined || (typeof valor === "string" && valor.trim() === "");
};

// Mantem apenas os modulos conhecidos do sistema, sem duplicados.
var normalizarModulos = function (valor) {
  if (!Array.isArray(valor)) return [];
  var out = [];
  valor.forEach(function (m) {
    var chave = String(m || "").trim();
    if (CHAVES_MODULOS.indexOf(chave) !== -1 && out.indexOf(chave) === -1) out.push(chave);
  });
  return out;
};

// Lista de itens mostrados na landing page ("O que inclui").
var normalizarFuncionalidades = function (valor) {
  if (!Array.isArray(valor)) return [];
  var out = [];
  valor.forEach(function (item) {
    var t = texto(item, 160);
    if (t && out.length < 12 && out.indexOf(t) === -1) out.push(t);
  });
  return out;
};

var validar = function (corpo, parcial) {
  var erros = [];
  if (!parcial || corpo.nome !== undefined) {
    if (texto(corpo.nome, 120).length < 2) erros.push("Indique o nome do plano.");
  }
  if (corpo.preco_mensal !== undefined && (!isFinite(Number(corpo.preco_mensal)) || Number(corpo.preco_mensal) < 0)) {
    erros.push("O preço não pode ser negativo.");
  }
  if (corpo.duracao_dias !== undefined && inteiroPositivo(corpo.duracao_dias) === null) {
    erros.push("A duração deve ser pelo menos 1 dia.");
  }
  if (corpo.max_utilizadores !== undefined && !vazioOuNulo(corpo.max_utilizadores) && inteiroPositivo(corpo.max_utilizadores) === null) {
    erros.push("O máximo de utilizadores deve ser pelo menos 1 (ou vazio para sem limite).");
  }
  return erros;
};

var erro = function (res, e) {
  console.log(" Erro nos planos:", e.message);
  return res.status(500).json({ error: "Erro interno do servidor" });
};

var dadosDoPlano = function (corpo) {
  var dados = {};
  if (corpo.nome !== undefined) dados.nome = texto(corpo.nome, 120);
  if (corpo.subtitulo !== undefined) dados.subtitulo = corpo.subtitulo ? texto(corpo.subtitulo, 150) : null;
  if (corpo.descricao !== undefined) dados.descricao = corpo.descricao ? texto(corpo.descricao, 4000) : null;
  if (corpo.preco_mensal !== undefined) dados.preco_mensal = numero(corpo.preco_mensal, 0);
  if (corpo.duracao_dias !== undefined) dados.duracao_dias = Math.min(inteiroPositivo(corpo.duracao_dias) || 30, 3650);
  if (corpo.max_utilizadores !== undefined) {
    dados.max_utilizadores = vazioOuNulo(corpo.max_utilizadores)
      ? null
      : inteiroPositivo(corpo.max_utilizadores);
  }
  if (corpo.modulos !== undefined) dados.modulos = normalizarModulos(corpo.modulos);
  if (corpo.funcionalidades !== undefined) dados.funcionalidades = normalizarFuncionalidades(corpo.funcionalidades);
  if (corpo.destaque !== undefined) dados.destaque = corpo.destaque === true || corpo.destaque === "true" || corpo.destaque === 1;
  if (corpo.activo !== undefined) dados.activo = corpo.activo === true || corpo.activo === "true" || corpo.activo === 1;
  return dados;
};

// So um plano pode ficar em destaque (MAIS ABRANGENTE) na landing page.
var garantirDestaqueUnico = async function (plano) {
  if (!plano || plano.destaque !== true) return;
  await Plano.update({ destaque: false }, { where: { id: { [Op.ne]: plano.id } } });
};

exports.listar = async function (req, res) {
  try {
    var planos = await Plano.findAll({ order: [["preco_mensal", "ASC"], ["nome", "ASC"]] });
    return res.status(200).json({ dados: planos });
  } catch (e) {
    return erro(res, e);
  }
};

exports.criar = async function (req, res) {
  try {
    var corpo = req.body || {};
    var erros = validar(corpo, false);
    if (erros.length) return res.status(400).json({ error: erros.join(" ") });

    var plano = await Plano.create(Object.assign({
      subtitulo: null,
      descricao: null,
      preco_mensal: 0,
      duracao_dias: 30,
      max_utilizadores: null,
      modulos: [],
      funcionalidades: [],
      destaque: false,
      activo: true,
    }, dadosDoPlano(corpo)));

    await garantirDestaqueUnico(plano);

    await registar(req, "Criar", "planos", "plano", plano.id, {
      nome: plano.nome, preco_mensal: plano.preco_mensal, duracao_dias: plano.duracao_dias,
      max_utilizadores: plano.max_utilizadores, modulos: plano.modulos, activo: plano.activo,
    }, "Plano '" + plano.nome + "' criado");
    return res.status(201).json({ dados: plano });
  } catch (e) {
    return erro(res, e);
  }
};

exports.actualizar = async function (req, res) {
  try {
    var plano = await Plano.findByPk(req.params.id);
    if (!plano) return res.status(404).json({ error: "Plano não encontrado" });

    var corpo = req.body || {};
    var erros = validar(corpo, true);
    if (erros.length) return res.status(400).json({ error: erros.join(" ") });

    var dados = dadosDoPlano(corpo);
    if (dados.nome !== undefined && dados.nome.length < 2) {
      return res.status(400).json({ error: "Indique o nome do plano." });
    }

    await plano.update(dados);
    if (dados.destaque === true) {
      await garantirDestaqueUnico(plano);
    }
    await registar(req, "Actualizar", "planos", "plano", plano.id, dados, "Plano '" + plano.nome + "' actualizado");
    return res.status(200).json({ dados: plano });
  } catch (e) {
    return erro(res, e);
  }
};

// Remocao logica: desactiva o plano para nao quebrar subscricoes antigas.
exports.remover = async function (req, res) {
  try {
    var plano = await Plano.findByPk(req.params.id);
    if (!plano) return res.status(404).json({ error: "Plano não encontrado" });
    await plano.update({ activo: false, destaque: false });
    await registar(req, "Eliminar", "planos", "plano", plano.id, null, "Plano '" + plano.nome + "' desactivado");
    return res.status(200).json({ mensagem: "Plano desactivado." });
  } catch (e) {
    return erro(res, e);
  }
};
