var test = require("node:test");
var assert = require("node:assert/strict");
var {
  escalaDoDia,
  escalaNaData,
  diasDoTurno,
  atribuirHorarios,
  calcularHorasTrabalhadas,
  classificarEstado,
} = require("../controllers/biometroController");

var colab = { id: "c1", dias_descanso: null };

// Escala: Segunda 08:00 -> Quarta 08:00 (turno de 2 dias, dorme na empresa).
var mapa = {
  c1: {
    1: {
      hora_entrada: "08:00",
      hora_saida: "08:00",
      duracao_dias: 2,
      tem_almoco: true,
      hora_saida_almoco: null,
      hora_entrada_almoco: null,
    },
  },
};

// 2026-12-07 e' segunda-feira.
test("turno de varios dias cobre inicio, meio e fim sem criar registos extra", function () {
  var seg = escalaNaData(colab, mapa, "2026-12-07");
  var ter = escalaNaData(colab, mapa, "2026-12-08");
  var qua = escalaNaData(colab, mapa, "2026-12-09");
  var qui = escalaNaData(colab, mapa, "2026-12-10");

  assert.equal(seg.origem, "inicio");
  assert.equal(seg.dataInicio, "2026-12-07");
  assert.equal(seg.dataFim, "2026-12-09");
  assert.equal(seg.dias, 2);

  assert.equal(ter.origem, "meio");
  assert.equal(ter.dataInicio, "2026-12-07");
  assert.equal(ter.dataFim, "2026-12-09");

  assert.equal(qua.origem, "fim");
  assert.equal(qua.dataInicio, "2026-12-07");

  assert.equal(qui, null);
});

test("duracao 0 continua a ser um turno do proprio dia", function () {
  assert.equal(diasDoTurno({ entrada: "08:00", saida: "16:00", duracao_dias: 0 }), 0);
  // Nocturno sem duracao gravada: saida no dia seguinte.
  assert.equal(diasDoTurno({ entrada: "20:00", saida: "04:00", duracao_dias: 0 }), 1);
  assert.equal(diasDoTurno({ entrada: "20:00", saida: "04:00", duracao_dias: 2 }), 2);
});

test("turno explicito tem prioridade sobre uma linha no dia do meio", function () {
  // Dados antigos/sobrepostos: segunda 2 dias + terca com horario proprio.
  // Terca pertence ao turno de segunda (nao inicia um turno novo).
  var sobreposto = {
    c1: {
      1: { hora_entrada: "08:00", hora_saida: "08:00", duracao_dias: 2, tem_almoco: false },
      2: { hora_entrada: "08:00", hora_saida: "16:00", duracao_dias: 0, tem_almoco: true },
    },
  };
  var terca = escalaNaData(colab, sobreposto, "2026-12-08");
  assert.equal(terca.origem, "meio");
  assert.equal(terca.dataInicio, "2026-12-07");
});

test("turnos nocturnos antigos (duracao 0) continuam a iniciar em cada dia", function () {
  // Segunda e terca ambas 20:00-04:00: terca e' um novo turno, nao o fim do de segunda.
  var nocturno = {
    c1: {
      1: { hora_entrada: "20:00", hora_saida: "04:00", duracao_dias: 0, tem_almoco: false },
      2: { hora_entrada: "20:00", hora_saida: "04:00", duracao_dias: 0, tem_almoco: false },
    },
  };
  var terca = escalaNaData(colab, nocturno, "2026-12-08");
  assert.equal(terca.origem, "inicio");
  assert.equal(terca.dataInicio, "2026-12-08");
});

test("horas trabalhadas incluem os dias do turno", function () {
  assert.equal(calcularHorasTrabalhadas("08:00", "16:00"), 8);
  assert.equal(calcularHorasTrabalhadas("20:00", "04:00"), 8);
  assert.equal(calcularHorasTrabalhadas("20:00", "04:00", 1), 8);
  assert.equal(calcularHorasTrabalhadas("08:00", "08:00", 2), 48);
  assert.equal(calcularHorasTrabalhadas("08:00", "16:00", 1), 32);
});

test("picagem de saida dois dias depois fecha o registo do dia de inicio", function () {
  var escala = escalaDoDia(colab, mapa, 1);
  assert.equal(escala.duracao_dias, 2);

  var picagens = [
    { hora: "08:00:00", ts: new Date("2026-12-07T08:00:00"), dataStr: "2026-12-07" },
    { hora: "12:30:00", ts: new Date("2026-12-07T12:30:00"), dataStr: "2026-12-07" },
    { hora: "08:05:00", ts: new Date("2026-12-09T08:05:00"), dataStr: "2026-12-09" },
  ];
  var r = atribuirHorarios(null, null, picagens, escala, "2026-12-07");

  assert.equal(r.entrada, "08:00:00");
  assert.equal(r.saida, "08:05:00");
  assert.equal(r.saida_almoco, "12:30:00");
  assert.equal(calcularHorasTrabalhadas(r.entrada, r.saida, 2), 48.08);
});

test("almoco desligado na escala nao cria janela de almoco", function () {
  var mapaSemAlmoco = {
    c1: {
      1: {
        hora_entrada: "08:00",
        hora_saida: "16:00",
        duracao_dias: 0,
        tem_almoco: false,
      },
    },
  };
  var escala = escalaDoDia(colab, mapaSemAlmoco, 1);
  var picagens = [
    { hora: "08:00:00", ts: new Date("2026-12-07T08:00:00"), dataStr: "2026-12-07" },
    { hora: "12:00:00", ts: new Date("2026-12-07T12:00:00"), dataStr: "2026-12-07" },
    { hora: "16:00:00", ts: new Date("2026-12-07T16:00:00"), dataStr: "2026-12-07" },
  ];
  var r = atribuirHorarios(null, null, picagens, escala, "2026-12-07");
  assert.equal(r.saida, "16:00:00");
  assert.equal(r.saida_almoco, null);
});

test("turno em curso (varios dias) fica Em_Curso ate haver saida", function () {
  var hoje = new Date();
  var dataHoje = hoje.getFullYear() + "-" +
    String(hoje.getMonth() + 1).padStart(2, "0") + "-" +
    String(hoje.getDate()).padStart(2, "0");
  var fim = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 2);
  var dataFim = fim.getFullYear() + "-" +
    String(fim.getMonth() + 1).padStart(2, "0") + "-" +
    String(fim.getDate()).padStart(2, "0");

  var escala = { entrada: "08:00", saida: "08:00", duracao_dias: 2, dataInicio: dataHoje, dataFim: dataFim };
  assert.equal(classificarEstado("08:00", false, dataHoje, escala), "Em_Curso");
});
