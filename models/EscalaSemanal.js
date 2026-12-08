var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Escala semanal de um colaborador: um horario por dia da semana
// (0=domingo ... 6=sabado, numeracao do JS getDay). Hora de entrada e saida
// ambas preenchidas = dia de trabalho com esse horario; ambas vazias = descanso.
// Um horario pode passar da meia-noite (ex.: seguranca 20:00-04:00) — nesse
// caso a saida acontece no dia seguinte.
//
// Turnos de varios dias (seguranca que dorme na empresa): duracao_dias indica
// quantos dias depois do inicio o colaborador sai. Ex.: entrada Segunda 08:00
// com duracao_dias=2 -> sai Quarta 08:00. Os dias do meio e o dia de saida NAO
// tem registo proprio na assiduidade: o turno inteiro e um unico registo, com a
// entrada no primeiro dia e a saida no ultimo. duracao_dias=0 mantem o
// comportamento normal (turno do proprio dia, incluindo turnos nocturnos).
//
// O almoco e configuravel por dia: tem_almoco=false desliga a janela do almoco
// nesse turno; quando ligado, usa hora_saida_almoco/hora_entrada_almoco (ou os
// valores por omissao 12:00/13:00).
// Se o colaborador nao tiver nenhuma linha nesta tabela, o biometro usa o
// fallback antigo: dias_descanso da ficha + horario global (08:00/16:00).
var EscalaSemanal = sequelize.define("EscalaSemanal", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  colaborador_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  dia_semana: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: { min: 0, max: 6 },
  },
  hora_entrada: {
    type: DataTypes.STRING(5),
    allowNull: true,
  },
  hora_saida: {
    type: DataTypes.STRING(5),
    allowNull: true,
  },
  duracao_dias: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: { min: 0, max: 6 },
  },
  tem_almoco: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  hora_saida_almoco: {
    type: DataTypes.STRING(5),
    allowNull: true,
  },
  hora_entrada_almoco: {
    type: DataTypes.STRING(5),
    allowNull: true,
  },
}, {
  tableName: "escalas_semanais",
  timestamps: true,
  indexes: [
    { fields: ["colaborador_id", "dia_semana"], unique: true },
    { fields: ["colaborador_id"] },
  ],
});

module.exports = EscalaSemanal;
