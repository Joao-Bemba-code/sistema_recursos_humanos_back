var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Feriados globais (organizacao_id nulo, aplicaveis a todas as orgs) e da
// organizacao: nestes dias ninguem e marcado "Ausente" automatico pelo biometro
// (mesmo que seja dia de trabalho de quem esta escalado ao sabado).
// meio_dia = true indica dispensa so a partir de hora_limite (ex.: 12h00 nos
// dias 24/12 e 31/12): a manha e expediente normal e a saida ate essa hora nao
// gera falta nem divida no banco de horas.
var Feriado = sequelize.define("Feriado", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  data: {
    type: DataTypes.DATEONLY,
    allowNull: false,
    unique: true,
  },
  descricao: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  meio_dia: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  hora_limite: {
    type: DataTypes.STRING(5),
    allowNull: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "feriados",
  timestamps: true,
  indexes: [
    { fields: ["data"], unique: true },
  ],
});

module.exports = Feriado;
