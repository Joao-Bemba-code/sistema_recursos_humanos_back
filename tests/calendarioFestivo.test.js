var test = require("node:test");
var assert = require("node:assert/strict");
var { CALENDARIO_FESTIVO, aplicarCalendarioFestivo } = require("../helpers/calendarioFestivo");
var { calcularMovimentosDoRegisto } = require("../helpers/bancoHoras");

// Repositorio em memoria com o mesmo contrato do modelo Feriado.
var criarRepositorio = function (iniciais) {
  var linhas = [];
  var adaptar = function (f) {
    if (!f.update) {
      f.update = async function (campos) {
        Object.assign(f, campos);
      };
    }
    return f;
  };
  (iniciais || []).forEach(function (f) {
    linhas.push(adaptar(Object.assign({ meio_dia: false, hora_limite: null, organizacao_id: null }, f)));
  });
  return {
    linhas: linhas,
    adaptar: adaptar,
    findOne: async function ({ where }) {
      return linhas.find(function (f) { return f.data === where.data; }) || null;
    },
    create: async function (dados) {
      var linha = adaptar(Object.assign({}, dados));
      linhas.push(linha);
      return linha;
    },
  };
};

var previstoPadrao = { entrada: "08:00", saida: "16:00", horas: 8 };
var registo = function (horaSaida, horasTrabalhadas) {
  return { estado: "Presente", hora_saida: horaSaida, horas_trabalhadas: horasTrabalhadas };
};

test("calendario festivo cobre todas as datas do comunicado para todas as orgs", function () {
  var porData = {};
  CALENDARIO_FESTIVO.forEach(function (d) { porData[d.data] = d; });

  assert.deepEqual(
    Object.keys(porData).sort(),
    ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]
  );
  // Meio-dia apenas em 24/12 e 31/12, ate as 12h00.
  assert.equal(porData["2026-12-24"].meio_dia, true);
  assert.equal(porData["2026-12-24"].hora_limite, "12:00");
  assert.equal(porData["2026-12-31"].meio_dia, true);
  assert.equal(porData["2026-12-31"].hora_limite, "12:00");
  ["2026-12-25", "2026-12-26", "2026-12-27", "2027-01-01", "2027-01-02", "2027-01-03"].forEach(function (d) {
    assert.equal(porData[d].meio_dia, false);
  });
});

test("aplicarCalendarioFestivo cria uma unica vez e preserva feriados existentes", async function () {
  var repo = criarRepositorio();
  var r1 = await aplicarCalendarioFestivo({ findOne: repo.findOne, create: repo.create });
  assert.equal(r1.criados, 8);
  assert.equal(r1.actualizados, 0);
  assert.equal(repo.linhas.length, 8);
  assert.ok(repo.linhas.every(function (f) { return f.organizacao_id === null; }));

  var r2 = await aplicarCalendarioFestivo({
    findOne: repo.findOne,
    create: function () { throw new Error("nao devia criar duplicados"); },
  });
  assert.equal(r2.criados, 0);
  assert.equal(r2.actualizados, 0);
  assert.equal(repo.linhas.length, 8);
});

test("dia 24 ja existente com o mesmo proposito e deixado; sem meio-dia recebe a regra sem perder a descricao", async function () {
  var repo = criarRepositorio([
    { data: "2026-12-24", descricao: "Meio dia de Natal", meio_dia: true, hora_limite: "12:00", organizacao_id: "org-1" },
    { data: "2026-12-31", descricao: "Feriado da empresa", meio_dia: false, hora_limite: null, organizacao_id: "org-1" },
  ]);
  var actualizacoes = [];
  repo.linhas.forEach(function (linha) {
    var atualizarOriginal = linha.update;
    linha.update = async function (campos) {
      actualizacoes.push(campos);
      await atualizarOriginal(campos);
    };
  });

  var resultado = await aplicarCalendarioFestivo(repo);
  assert.equal(resultado.criados, 6);
  assert.equal(resultado.actualizados, 1);
  assert.deepEqual(actualizacoes, [{ meio_dia: true, hora_limite: "12:00" }]);
  var dia24 = repo.linhas.find(function (f) { return f.data === "2026-12-24"; });
  var dia31 = repo.linhas.find(function (f) { return f.data === "2026-12-31"; });
  assert.equal(dia24.descricao, "Meio dia de Natal");
  assert.equal(dia24.organizacao_id, "org-1");
  assert.equal(dia31.descricao, "Feriado da empresa");
  assert.equal(dia31.meio_dia, true);
  assert.equal(dia31.hora_limite, "12:00");
});

test("dia normal: saida as 12h00 gera 4h de divida no banco de horas", function () {
  var res = calcularMovimentosDoRegisto(registo("12:00", 4), previstoPadrao, null);
  assert.equal(res.horasDeficit, 4);
  assert.equal(res.horasCredito, 0);
});

test("meio-dia festivo (24/12 e 31/12): saida as 12h00 nao gera divida nem credito", function () {
  var feriado = { meio_dia: true, hora_limite: "12:00" };
  var res = calcularMovimentosDoRegisto(registo("12:00", 4), previstoPadrao, feriado);
  assert.equal(res.horasDeficit, 0);
  assert.equal(res.horasCredito, 0);

  // Saiu antes das 12h00: so essa antecipacao e' divida (1h).
  var cedo = calcularMovimentosDoRegisto(registo("11:00", 3), previstoPadrao, feriado);
  assert.equal(cedo.horasDeficit, 1);
  assert.equal(cedo.horasCredito, 0);

  // Ficou ate as 16h00: as 4h depois do limite sao credito (horas realmente trabalhadas).
  var extra = calcularMovimentosDoRegisto(registo("16:00", 8), previstoPadrao, feriado);
  assert.equal(extra.horasDeficit, 0);
  assert.equal(extra.horasCredito, 4);
});

test("feriado inteiro (25 a 27/12, 01 a 03/01): nenhum movimento no banco de horas", function () {
  var feriado = { meio_dia: false, hora_limite: null };
  var res = calcularMovimentosDoRegisto(registo("12:00", 4), previstoPadrao, feriado);
  assert.equal(res.horasDeficit, 0);
  assert.equal(res.horasCredito, 0);

  var res2 = calcularMovimentosDoRegisto(registo("16:00", 8), previstoPadrao, feriado);
  assert.equal(res2.horasDeficit, 0);
  assert.equal(res2.horasCredito, 0);
});
