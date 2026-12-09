var test = require("node:test");
var assert = require("node:assert/strict");
var {
  CAMPOS_COLABORADOR,
  termoLike,
  camposColaborador,
  whereColaborador,
  camposColaboradorAlias,
} = require("../helpers/pesquisa");

test("termoLike envolve o texto em percentagens", function () {
  assert.equal(termoLike("ana"), "%ana%");
  assert.equal(termoLike(""), "%%");
  assert.equal(termoLike(null), "%%");
});

test("camposColaborador cobre os identificadores usados em todos os modulos", function () {
  var condicoes = camposColaborador("COL-00012");
  assert.equal(condicoes.length, CAMPOS_COLABORADOR.length);

  var campos = condicoes.map(function (c) { return Object.keys(c)[0]; });
  ["nome_completo", "numero_colaborador", "nif", "bi", "email_pessoal", "telefone"].forEach(function (campo) {
    assert.ok(campos.indexOf(campo) !== -1, "falta o campo " + campo);
  });
});

test("whereColaborador junta a organizacao ao OR de pesquisa", function () {
  var where = whereColaborador("maria", "org-1");
  assert.equal(where.organizacao_id, "org-1");
  assert.ok(Array.isArray(where[Object.getOwnPropertySymbols(where)[0]]));
});

test("camposColaboradorAlias usa o prefixo do include", function () {
  var condicoes = camposColaboradorAlias("123", "colaborador");
  var chaves = condicoes.map(function (c) { return Object.keys(c)[0]; });
  assert.ok(chaves.indexOf("$colaborador.nif$") !== -1);
  assert.ok(chaves.indexOf("$colaborador.numero_colaborador$") !== -1);
});
