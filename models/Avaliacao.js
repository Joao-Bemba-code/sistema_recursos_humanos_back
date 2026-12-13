var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

var CicloAvaliacao = sequelize.define("CicloAvaliacao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  nome: {
    type: DataTypes.STRING(150),
    allowNull: false,
  },
  descricao: {
    type: DataTypes.TEXT,
    allowNull: true,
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
    type: DataTypes.ENUM("Planeado", "Em_curso", "Concluido", "Cancelado"),
    defaultValue: "Planeado",
  },
}, {
  tableName: "ciclos_avaliacao",
  timestamps: true,
});

var AvaliacaoDesempenho = sequelize.define("AvaliacaoDesempenho", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nota_tecnica: {
    type: DataTypes.DECIMAL(4, 2),
    allowNull: true,
    comment: "Nota de 0 a 20",
  },
  nota_comportamental: {
    type: DataTypes.DECIMAL(4, 2),
    allowNull: true,
  },
  nota_final: {
    type: DataTypes.DECIMAL(4, 2),
    allowNull: true,
  },
  classificacao: {
    type: DataTypes.ENUM("Excelente", "Bom", "Suficiente", "Insuficiente", "Mau"),
    allowNull: true,
  },
  objectivos: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: "Objectivos e nível de conclusão",
  },
  pontos_fortes: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  pontos_melhoria: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  plano_melhoria: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  feedback_avaliador: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  feedback_avaliado: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  estado: {
    type: DataTypes.ENUM("Rascunho", "Submetida", "Validada", "Arquivada"),
    defaultValue: "Rascunho",
  },
}, {
  tableName: "avaliacoes_desempenho",
  timestamps: true,
});

// Acao tomada depois da avaliacao e enviada ao colaborador (convite para
// reuniao de feedback, pedido de auto-avaliacao, plano de melhoria, ...).
// Fica registada para o historico e gera uma notificacao em tempo real
// (sino do site + push) para a conta do colaborador.
var AvaliacaoAcao = sequelize.define("AvaliacaoAcao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  avaliacao_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  colaborador_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: true,
    comment: "Quem enviou a acao",
  },
  tipo: {
    type: DataTypes.ENUM("reuniao", "feedback", "plano_melhoria", "reconhecimento", "outro"),
    allowNull: false,
    defaultValue: "feedback",
  },
  assunto: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  mensagem: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
  data_reuniao: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: "Data e hora da reuniao (so para tipo reuniao)",
  },
  local_reuniao: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  notificado: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: "O colaborador tem conta e recebeu o aviso",
  },
}, {
  tableName: "avaliacao_acoes",
  timestamps: true,
  indexes: [
    { fields: ["avaliacao_id"] },
    { fields: ["colaborador_id"] },
    { fields: ["organizacao_id"] },
  ],
});

module.exports = { CicloAvaliacao, AvaliacaoDesempenho, AvaliacaoAcao };
