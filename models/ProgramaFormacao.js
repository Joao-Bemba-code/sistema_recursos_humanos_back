var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Programa de formacao: documento de abertura (quem pede, para que unidade,
// qual o objetivo) que passa por aprovacao antes de gerar planos de execucao.
var ProgramaFormacao = sequelize.define("ProgramaFormacao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
    comment: "Organizacao dona do programa (isolamento entre organizacoes)",
  },
  // Cabecalho do documento.
  codigo: { type: DataTypes.STRING(50), allowNull: true },
  fase: { type: DataTypes.STRING(100), allowNull: true },
  unidade: { type: DataTypes.STRING(150), allowNull: true },
  emissao: { type: DataTypes.STRING(50), allowNull: true },
  nome: {
    type: DataTypes.STRING(200),
    allowNull: false,
    comment: "Nome do programa de formacao",
  },
  objetivo_geral: {
    type: DataTypes.TEXT,
    allowNull: false,
    comment: "Obrigatorio na criacao",
  },
  categoria: { type: DataTypes.STRING(100), allowNull: true },
  carga_horaria: {
    type: DataTypes.STRING(50),
    allowNull: true,
    comment: "Texto: o RH escreve 40h, 3 meses, etc.",
  },
  vagas: { type: DataTypes.STRING(50), allowNull: true },
  periodo: { type: DataTypes.STRING(100), allowNull: true },
  horario: { type: DataTypes.STRING(100), allowNull: true },
  local: { type: DataTypes.STRING(200), allowNull: true },
  nota_minima: {
    type: DataTypes.DECIMAL(4, 2),
    allowNull: true,
    defaultValue: 10,
  },
  equipa: { type: DataTypes.TEXT, allowNull: true },
  modulos: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: "Lista de modulos guardada no proprio programa",
  },
  estado: {
    type: DataTypes.ENUM("Pendente", "Aprovado", "Rejeitado"),
    defaultValue: "Pendente",
  },
  decidido_por: { type: DataTypes.UUID, allowNull: true },
  decidido_em: { type: DataTypes.DATE, allowNull: true },
  motivo: { type: DataTypes.TEXT, allowNull: true },
  criado_por: { type: DataTypes.UUID, allowNull: true },
  autor_id: { type: DataTypes.UUID, allowNull: true },
}, {
  tableName: "programas_formacao",
  timestamps: true,
});

// Plano de execucao: como o programa aprovado vai ser executado
// (responsavel, datas, local, vagas).
var PlanoExecucaoFormacao = sequelize.define("PlanoExecucaoFormacao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  programa_id: { type: DataTypes.UUID, allowNull: false },
  nome: { type: DataTypes.STRING(200), allowNull: false },
  responsavel: { type: DataTypes.STRING(200), allowNull: true },
  data_inicio: { type: DataTypes.DATEONLY, allowNull: true },
  data_fim: { type: DataTypes.DATEONLY, allowNull: true },
  local: { type: DataTypes.STRING(200), allowNull: true },
  vagas: { type: DataTypes.INTEGER, allowNull: true },
  estado: {
    type: DataTypes.ENUM("Pendente", "Em_Execucao", "Concluido", "Cancelado"),
    defaultValue: "Pendente",
  },
  observacoes: { type: DataTypes.TEXT, allowNull: true },
  criado_por: { type: DataTypes.UUID, allowNull: true },
}, {
  tableName: "planos_formacao",
  timestamps: true,
});

// Ocorrencia de formacao: falta, desistencia, incidente ou elogio registado
// durante a formacao, ligado ao programa, ao plano, ao curso e/ou ao
// colaborador.
var OcorrenciaFormacao = sequelize.define("OcorrenciaFormacao", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  programa_id: { type: DataTypes.UUID, allowNull: true },
  plano_id: { type: DataTypes.UUID, allowNull: true },
  curso_id: { type: DataTypes.UUID, allowNull: true },
  colaborador_id: { type: DataTypes.UUID, allowNull: true },
  tipo: {
    type: DataTypes.ENUM("Falta", "Atraso", "Desistencia", "Incidente", "Elogio", "Outro"),
    defaultValue: "Outro",
  },
  gravidade: {
    type: DataTypes.ENUM("Baixa", "Media", "Alta"),
    defaultValue: "Media",
  },
  data_ocorrencia: { type: DataTypes.DATEONLY, allowNull: true },
  descricao: { type: DataTypes.TEXT, allowNull: false },
  medidas: { type: DataTypes.TEXT, allowNull: true },
  estado: {
    type: DataTypes.ENUM("Aberta", "Em_Analise", "Resolvida", "Arquivada"),
    defaultValue: "Aberta",
  },
  registado_por: { type: DataTypes.UUID, allowNull: true },
}, {
  tableName: "ocorrencias_formacao",
  timestamps: true,
});

module.exports = { ProgramaFormacao, PlanoExecucaoFormacao, OcorrenciaFormacao };
