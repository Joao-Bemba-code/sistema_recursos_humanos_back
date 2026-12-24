var test = require("node:test");
var assert = require("node:assert/strict");
var {
  LIMITE_COMENTARIO,
  validarTextoComentario,
  extrairMencoes,
  filtrarMencionados,
} = require("../helpers/mencoes");

test("validar comentario rejeita vazio, nao texto e texto demasiado longo", function () {
  assert.equal(validarTextoComentario(""), "Escreva o comentário");
  assert.equal(validarTextoComentario("   "), "Escreva o comentário");
  assert.equal(validarTextoComentario(null), "Escreva o comentário");
  assert.match(validarTextoComentario("a".repeat(LIMITE_COMENTARIO + 1)), /demasiado longo/);
  assert.equal(validarTextoComentario("Olá equipa"), null);
  assert.equal(validarTextoComentario("a".repeat(LIMITE_COMENTARIO)), null);
});

test("extrair mencoes aceita username e email, sem duplicados", function () {
  var mencoes = extrairMencoes("Olá @Joao.Silva e @maria@horizonte.ao, confirme com @joao.silva.");
  assert.deepEqual(mencoes, ["joao.silva", "maria@horizonte.ao"]);
  assert.deepEqual(extrairMencoes("Sem menções aqui nem email@exemplo.ao"), []);
  assert.deepEqual(extrairMencoes("@ana_fm @ana_fm"), ["ana_fm"]);
});

test("filtrar mencionados encontra utilizadores da organizacao e ignora o autor", function () {
  var utilizadores = [
    { id: "1", nome_completo: "João Silva", username: "joao.silva", email: "joao.silva@techangola.ao" },
    { id: "2", nome_completo: "Maria", username: "maria", email: "maria@horizonte.ao" },
    { id: "3", nome_completo: "Ana", username: "ana", email: "ana@horizonte.ao" },
  ];
  var r = filtrarMencionados(utilizadores, ["joao.silva", "maria@horizonte.ao", "desconhecido"], null);
  assert.deepEqual(r.map(function (u) { return u.id; }), ["1", "2"]);

  // O autor nao recebe notificacao do proprio comentario.
  var semAutor = filtrarMencionados(utilizadores, ["ana"], "3");
  assert.deepEqual(semAutor, []);

  assert.deepEqual(filtrarMencionados(utilizadores, [], null), []);
  assert.deepEqual(filtrarMencionados(null, ["ana"], null), []);
});
