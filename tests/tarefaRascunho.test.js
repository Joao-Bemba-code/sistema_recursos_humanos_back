var test = require("node:test");
var assert = require("node:assert/strict");
var { normalizarDados, temConteudo } = require("../helpers/tarefaRascunho");

test("rascunho vazio recebe valores por omissao seguros", function () {
  var dados = normalizarDados(null);
  assert.equal(dados.titulo, "");
  assert.equal(dados.descricao, "");
  assert.equal(dados.prioridade, "Media");
  assert.deepEqual(dados.alocacoes, []);
});

test("rascunho aceita titulo, descricao, prioridade e alocacoes", function () {
  var dados = normalizarDados({
    titulo: "Preparar relatorio",
    descricao: "Falta anexar os numeros",
    prioridade: "Alta",
    alocacoes: [
      {
        colaborador_id: "abc",
        descricao: "Montar tabela",
        janela_inicio: "2026-12-10T09:00",
        janela_fim: "2026-12-10T17:00",
      },
    ],
  });

  assert.equal(dados.titulo, "Preparar relatorio");
  assert.equal(dados.descricao, "Falta anexar os numeros");
  assert.equal(dados.prioridade, "Alta");
  assert.equal(dados.alocacoes.length, 1);
  assert.equal(dados.alocacoes[0].colaborador_id, "abc");
  assert.equal(dados.alocacoes[0].janela_inicio, "2026-12-10T09:00");
});

test("prioridade invalida cai para Media e campos estranhos sao ignorados", function () {
  var dados = normalizarDados({
    titulo: 123,
    prioridade: "Muito urgente",
    alocacoes: "nao e lista",
  });

  assert.equal(dados.titulo, "123");
  assert.equal(dados.prioridade, "Media");
  assert.deepEqual(dados.alocacoes, []);
});

test("rascunho limita o numero de alocacoes e o tamanho dos textos", function () {
  var alocacoes = [];
  for (var i = 0; i < 60; i++) {
    alocacoes.push({ colaborador_id: "colab-" + i, descricao: "x" });
  }

  var dados = normalizarDados({
    titulo: new Array(500).join("a"),
    descricao: new Array(6000).join("b"),
    alocacoes: alocacoes,
  });

  assert.equal(dados.titulo.length, 200);
  assert.equal(dados.descricao.length, 5000);
  assert.equal(dados.alocacoes.length, 50);
  assert.equal(dados.alocacoes[49].colaborador_id, "colab-49");
});

test("so as janelas pre-preenchidas nao contam como conteudo do rascunho", function () {
  var soJanelas = normalizarDados({
    alocacoes: [
      { colaborador_id: "", descricao: "", janela_inicio: "2026-12-10T09:00", janela_fim: "2026-12-10T17:00" },
    ],
  });
  assert.equal(temConteudo(soJanelas), false);

  assert.equal(temConteudo(normalizarDados({ titulo: "Algo" })), true);
  assert.equal(temConteudo(normalizarDados({ descricao: "Detalhe" })), true);
  assert.equal(temConteudo(normalizarDados({ alocacoes: [{ colaborador_id: "abc" }] })), true);
  assert.equal(temConteudo(normalizarDados({ alocacoes: [{ descricao: "Subtarefa" }] })), true);
});
