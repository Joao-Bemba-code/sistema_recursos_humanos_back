var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// ==================== INTEGRACOES (API externa) ====================
// Chaves de API que permitem a outros sistemas (ex.: sistema central de RH)
// lerem dados de UMA organizacao. A chave em texto simples so e mostrada uma
// vez ao ser criada; na BD guarda-se apenas o hash SHA-256 e um prefixo
// visivel para identificar a chave no painel.

var ChaveApi = sequelize.define("ChaveApi", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  // A chave pertence sempre a uma unica organizacao. Todos os pedidos feitos
  // com ela ficam limitados a essa organizacao (nunca ao que vier no pedido).
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  nome: {
    type: DataTypes.STRING(120),
    allowNull: false,
  },
  // Prefixo visivel (ex.: "sghr_a1b2c3d4") para identificar a chave.
  prefixo: {
    type: DataTypes.STRING(20),
    allowNull: false,
  },
  // SHA-256 (hex) da chave completa. Nunca se guarda a chave em claro.
  hash_chave: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
  },
  // Permissoes separadas por virgulas (ex.: "colaboradores:ler").
  scopes: {
    type: DataTypes.STRING(500),
    allowNull: false,
    defaultValue: "colaboradores:ler",
  },
  expira_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  revogada_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  ultima_utilizacao_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  criado_por: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "integracao_chaves",
  timestamps: true,
  indexes: [
    { fields: ["organizacao_id"] },
    { fields: ["prefixo"] },
  ],
});

module.exports = { ChaveApi };
