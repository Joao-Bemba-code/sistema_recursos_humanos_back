// Calendario festivo institucional de Natal / Ano Novo (2026-2027).
// Regras do comunicado da Gerencia e KSCP do Grupo Kamatambu:
//   24/12 e 31/12: expediente normal ate as 12h00 (meio-dia festivo, sem
//     desconto no banco de horas nem registo de falta na saida antecipada);
//   25 a 27/12 e 01 a 03/01: encerramento / dispensa festiva (prolongamento,
//     incluindo sabados e domingos, para todas as organizacoes);
//   28 a 30/12 e 04/01: expediente normal.
// Os registos sao GLOBAIS (organizacao_id nulo): a tabela feriados tem UNICO
// por data, pelo que um unico registo cobre todas as organizacoes do sistema.
var CALENDARIO_FESTIVO = [
  { data: "2026-12-24", descricao: "Natal - meio-dia festivo (dispensa a partir das 12h00)", meio_dia: true, hora_limite: "12:00" },
  { data: "2026-12-25", descricao: "Natal", meio_dia: false, hora_limite: null },
  { data: "2026-12-26", descricao: "Prolongamento do Natal", meio_dia: false, hora_limite: null },
  { data: "2026-12-27", descricao: "Prolongamento do Natal", meio_dia: false, hora_limite: null },
  { data: "2026-12-31", descricao: "Ano Novo - meio-dia festivo (dispensa a partir das 12h00)", meio_dia: true, hora_limite: "12:00" },
  { data: "2027-01-01", descricao: "Ano Novo", meio_dia: false, hora_limite: null },
  { data: "2027-01-02", descricao: "Prolongamento do Ano Novo", meio_dia: false, hora_limite: null },
  { data: "2027-01-03", descricao: "Prolongamento do Ano Novo", meio_dia: false, hora_limite: null },
];

// Aplica o calendario de forma idempotente a cada arranque/deploy:
//   - Se a data nao existe, cria o feriado global.
//   - Se ja existe com o mesmo proposito (ex.: 24/12 ja registado como meio-dia
//     festivo a partir das 12h00), deixa como esta, preservando descricao e org.
//   - Se o dia 24 ou 31 ja existe mas sem o marcação de meio-dia, aplica apenas
//     os campos tecnicos (meio_dia / hora_limite) para nao gerar dividas nem
//     faltas, sem sobrescrever a descricao nem o organizacao_id existentes.
var aplicarCalendarioFestivo = async function (Feriado) {
  var criados = 0;
  var actualizados = 0;

  for (var i = 0; i < CALENDARIO_FESTIVO.length; i++) {
    var dia = CALENDARIO_FESTIVO[i];
    var existente = await Feriado.findOne({ where: { data: dia.data } });
    if (!existente) {
      try {
        await Feriado.create({
          data: dia.data,
          descricao: dia.descricao,
          meio_dia: !!dia.meio_dia,
          hora_limite: dia.hora_limite,
          organizacao_id: null,
        });
        criados++;
      } catch (e) {
        // Corrida entre dois arranques simultaneos: o UNICO por data resolve.
        if (e.name !== "SequelizeUniqueConstraintError") throw e;
      }
      continue;
    }

    if (dia.meio_dia && (!existente.meio_dia || String(existente.hora_limite || "") !== dia.hora_limite)) {
      await existente.update({ meio_dia: true, hora_limite: dia.hora_limite });
      actualizados++;
    }
  }

  return { criados: criados, actualizados: actualizados };
};

module.exports = { CALENDARIO_FESTIVO, aplicarCalendarioFestivo };
