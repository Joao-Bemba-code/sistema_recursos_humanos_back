var { Op, fn, col } = require("sequelize");
var { LogAuditoria, Utilizador } = require("../models");

var texto = function (valor, max) {
  if (valor === null || valor === undefined) return "";
  return String(valor).trim().slice(0, max || 100);
};

var numero = function (valor, omissao, max) {
  var n = parseInt(valor, 10);
  if (!isFinite(n) || n < 1) return omissao;
  return Math.min(n, max);
};

var erro = function (res, e) {
  console.log(" Erro na auditoria:", e.message);
  return res.status(500).json({ error: "Erro interno do servidor" });
};

var construirWhere = function (req) {
  var where = {};

  // Isolamento: super-admin ve tudo; demais utilizadores so veem a sua org.
  if (!req.utilizador || !req.utilizador.super_admin) {
    where.organizacao_id = req.organizacao_id || "__sem_organizacao__";
  }

  var modulo = texto(req.query.modulo, 50);
  var accao = texto(req.query.accao, 50);
  var entidade = texto(req.query.entidade, 100);
  var utilizadorId = texto(req.query.utilizador_id, 36);
  var busca = texto(req.query.busca, 200);

  if (modulo) where.modulo = modulo;
  if (accao) where.accao = accao;
  if (entidade) where.entidade = entidade;
  if (utilizadorId) where.utilizador_id = utilizadorId;

  var condicoes = [];
  if (req.query.de) condicoes.push({ createdAt: { [Op.gte]: new Date(req.query.de) } });
  if (req.query.ate) {
    var ate = new Date(req.query.ate);
    if (!isNaN(ate.getTime())) ate.setHours(23, 59, 59, 999);
    condicoes.push({ createdAt: { [Op.lte]: ate } });
  }
  if (condicoes.length) where[Op.and] = condicoes;

  if (busca) {
    where[Op.or] = [
      { descricao: { [Op.like]: "%" + busca + "%" } },
      { entidade: { [Op.like]: "%" + busca + "%" } },
      { accao: { [Op.like]: "%" + busca + "%" } },
    ];
  }

  return where;
};

exports.listar = async function (req, res) {
  try {
    var limite = numero(req.query.limite || req.query.limit, 50, 200);
    var pagina = numero(req.query.pagina || req.query.page, 1, 100000);
    var where = construirWhere(req);

    var total = await LogAuditoria.count({ where: where });
    var registos = await LogAuditoria.findAll({
      where: where,
      include: [{ model: Utilizador, as: "utilizador", attributes: ["id", "nome_completo", "email"] }],
      order: [["createdAt", "DESC"]],
      limit: limite,
      offset: (pagina - 1) * limite,
    });

    return res.status(200).json({
      dados: registos,
      total: total,
      pagina: pagina,
      paginas: Math.max(1, Math.ceil(total / limite)),
      limite: limite,
    });
  } catch (e) {
    return erro(res, e);
  }
};

// Agrupa no proprio SQL (COUNT ... GROUP BY) para nao carregar milhares de
// registos para memoria quando a tabela ja tem muitos logs.
var agrupar = async function (campo, where) {
  var linhas = await LogAuditoria.findAll({
    where: where,
    attributes: [campo, [fn("COUNT", col("id")), "total"]],
    group: [campo],
    raw: true,
  });
  var mapa = {};
  linhas.forEach(function (l) {
    var chave = l[campo] === null || l[campo] === undefined ? "(sem valor)" : String(l[campo]);
    mapa[chave] = parseInt(l.total, 10) || 0;
  });
  return mapa;
};

exports.resumo = async function (req, res) {
  try {
    var where = construirWhere(req);

    // Opcoes dos filtros (modulo/acção) nao dependem dos filtros de modulo/acção
    // ja aplicados, para o utilizador poder trocar de opcao sem perder a lista.
    var whereOpcoes = {};
    if (!req.utilizador || !req.utilizador.super_admin) {
      whereOpcoes.organizacao_id = req.organizacao_id || "__sem_organizacao__";
    }
    var mapaModulos = await agrupar("modulo", whereOpcoes);
    var mapaAccoes = await agrupar("accao", whereOpcoes);

    var porModulo = await agrupar("modulo", where);
    var porAccao = await agrupar("accao", where);
    var total = await LogAuditoria.count({ where: where });

    var porDia = {};
    var hoje = new Date();
    for (var i = 6; i >= 0; i--) {
      var d = new Date(hoje);
      d.setDate(hoje.getDate() - i);
      porDia[d.toISOString().slice(0, 10)] = 0;
    }
    var inicio = new Date();
    inicio.setHours(0, 0, 0, 0);
    inicio.setDate(inicio.getDate() - 6);
    var condicoes = (where[Op.and] || []).slice();
    condicoes.push({ createdAt: { [Op.gte]: inicio } });
    var where7 = Object.assign({}, where);
    where7[Op.and] = condicoes;

    var dias = await LogAuditoria.findAll({
      where: where7,
      attributes: ["createdAt"],
      raw: true,
    });
    dias.forEach(function (r) {
      var dia = new Date(r.createdAt).toISOString().slice(0, 10);
      if (porDia[dia] !== undefined) porDia[dia]++;
    });

    return res.status(200).json({
      dados: {
        total: total,
        por_accao: porAccao,
        por_modulo: porModulo,
        ultimos_7_dias: porDia,
        modulos: Object.keys(mapaModulos).sort(),
        accoes: Object.keys(mapaAccoes).sort(),
      },
    });
  } catch (e) {
    return erro(res, e);
  }
};

exports.exportar = async function (req, res) {
  try {
    var where = construirWhere(req);
    var registos = await LogAuditoria.findAll({
      where: where,
      include: [{ model: Utilizador, as: "utilizador", attributes: ["id", "nome_completo", "email"] }],
      order: [["createdAt", "DESC"]],
      limit: 5000,
    });
    return res.status(200).json({ dados: registos });
  } catch (e) {
    return erro(res, e);
  }
};
