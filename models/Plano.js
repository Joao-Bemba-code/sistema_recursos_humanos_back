var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Plano comercial da plataforma. Os precos sao em Kz (Angola).
// Um plano pode ser escolhido ao converter um pedido de demonstracao em conta.
var Plano = sequelize.define("Plano", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nome: {
    type: DataTypes.STRING(120),
    allowNull: false,
  },
  subtitulo: {
    type: DataTypes.STRING(150),
    allowNull: true,
    comment: "Texto curto acima do nome do plano na landing page (ex.: Para equipas pequenas)",
  },
  descricao: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  preco_mensal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0,
  },
  duracao_dias: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 30,
  },
  max_utilizadores: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  modulos: {
    type: DataTypes.JSON,
    allowNull: true,
  },
  funcionalidades: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: "Lista de itens mostrados em 'O que inclui' na landing page",
  },
  destaque: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: "Plano em destaque (MAIS ABRANGENTE) na landing page",
  },
  activo: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
}, {
  tableName: "planos",
  timestamps: true,
  indexes: [
    { fields: ["activo"] },
  ],
});

module.exports = Plano;
