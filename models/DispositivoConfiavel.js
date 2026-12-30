var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Dispositivo de confianca para o 2FA ("lembrar este dispositivo por 14
// dias"). Guardamos apenas o SHA-256 do token aleatorio que fica no browser;
// o token em claro nunca e guardado na base de dados. Pode ser revogado a
// qualquer momento (individualmente ou todos).
var DispositivoConfiavel = sequelize.define("DispositivoConfiavel", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  nome: {
    type: DataTypes.STRING(160),
    allowNull: true,
  },
  hash_token: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
  },
  expira_em: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  ultima_utilizacao_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
}, {
  tableName: "dispositivos_confiaveis",
  timestamps: true,
  indexes: [
    { fields: ["utilizador_id"] },
  ],
});

module.exports = { DispositivoConfiavel };
