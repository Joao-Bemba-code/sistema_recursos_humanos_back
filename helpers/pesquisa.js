// Pesquisa de colaboradores partilhada por todos os modulos.
//
// Cada modulo procurava apenas um ou dois campos (por exemplo o nome), pelo
// que uma pessoa que existisse na lista desaparecia ao pesquisar pelo numero
// de colaborador, NIF ou BI. Esta lista central garante que todos os modulos
// aceitam os mesmos identificadores.
var { Op } = require("sequelize");

var CAMPOS_COLABORADOR = [
  "nome_completo",
  "nome_curto",
  "numero_colaborador",
  "id_biometrico",
  "nif",
  "bi",
  "numero_seguranca_social",
  "email_pessoal",
  "email_institucional",
  "telefone",
];

var termoLike = function (search) {
  return "%" + String(search || "") + "%";
};

// Condicoes OR para usar num `where` da propria tabela de colaboradores.
var camposColaborador = function (search) {
  var termo = termoLike(search);
  return CAMPOS_COLABORADOR.map(function (campo) {
    var condicao = {};
    condicao[campo] = { [Op.like]: termo };
    return condicao;
  });
};

// `where` completo (pesquisa + organizacao) para consultas a tabela
// colaboradores.
var whereColaborador = function (search, orgId) {
  var where = { [Op.or]: camposColaborador(search) };
  if (orgId) where.organizacao_id = orgId;
  return where;
};

// Condicoes OR com o prefixo do include (ex.: "$colaborador.nif$"). Usar
// apenas quando o include do colaborador existe; em consultas com limit/offset
// e preciso `subQuery: false` no findAll/findAndCountAll.
var camposColaboradorAlias = function (search, alias) {
  var prefixo = alias || "colaborador";
  var termo = termoLike(search);
  return CAMPOS_COLABORADOR.map(function (campo) {
    var condicao = {};
    condicao["$" + prefixo + "." + campo + "$"] = { [Op.like]: termo };
    return condicao;
  });
};

module.exports = {
  CAMPOS_COLABORADOR,
  termoLike,
  camposColaborador,
  whereColaborador,
  camposColaboradorAlias,
};
