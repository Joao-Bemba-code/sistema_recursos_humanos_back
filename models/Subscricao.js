var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Subscricao de uma organizacao. O tipo "Teste" e criado a partir de um
// pedido de demonstracao e expira ao fim de duracao_dias (por omissao 7).
var Subscricao = sequelize.define("Subscricao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  plano_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  pedido_demonstracao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  tipo: {
    type: DataTypes.ENUM("Teste", "Pago"),
    allowNull: false,
    defaultValue: "Teste",
  },
  data_inicio: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  data_fim: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  estado: {
    type: DataTypes.ENUM("Activa", "Expirada", "Cancelada"),
    allowNull: false,
    defaultValue: "Activa",
  },
  observacoes: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
}, {
  tableName: "subscricoes",
  timestamps: true,
  indexes: [
    { fields: ["organizacao_id", "estado"] },
    { fields: ["pedido_demonstracao_id"] },
    { fields: ["data_fim"] },
  ],
});

module.exports = Subscricao;
