var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Comentarios dos comunicados (avisos). Qualquer utilizador da organizacao
// que ve o comunicado pode comentar. Sem FKs a nivel de BD (TiDB).
var ComunicacaoComentario = sequelize.define("ComunicacaoComentario", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  comunicado_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  texto: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
}, {
  tableName: "comunicado_comentarios",
  timestamps: true,
  indexes: [
    { fields: ["comunicado_id"] },
  ],
});

module.exports = { ComunicacaoComentario };
