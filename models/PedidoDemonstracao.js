var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Pedido de demonstracao enviado pelo formulario da landing page (site publico).
// Nao pertence a nenhuma organizacao: e um contacto comercial.
var PedidoDemonstracao = sequelize.define("PedidoDemonstracao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nome: { type: DataTypes.STRING(200), allowNull: false },
  empresa: { type: DataTypes.STRING(200), allowNull: false },
  email: { type: DataTypes.STRING(200), allowNull: false },
  telefone: { type: DataTypes.STRING(50), allowNull: true },
  mensagem: { type: DataTypes.TEXT, allowNull: false },
  consentimento: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  estado: {
    type: DataTypes.ENUM("Novo", "Contactado", "Fechado", "Convertido"),
    defaultValue: "Novo",
  },
  origem: { type: DataTypes.STRING(100), allowNull: true },
}, {
  tableName: "pedidos_demonstracao",
  timestamps: true,
});

module.exports = PedidoDemonstracao;
