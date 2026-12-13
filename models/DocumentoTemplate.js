var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// Banco de modelos da Gestao Documental. Cada modelo guarda o corpo (HTML)
// com placeholders {{chave}}, o cabecalho e o rodape, e a configuracao da
// pagina (margens/orientacao). O PDF final e impresso pelo navegador a
// partir do HTML renderizado com os dados do colaborador.
var DocumentoTemplate = sequelize.define("DocumentoTemplate", {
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
    type: DataTypes.STRING(160),
    allowNull: false,
  },
  // Prefixo do documento (ex.: RH-DEC, RH-OF, RH-COM). Entra na referencia:
  // RH-DEC-0001/2026.
  codigo: {
    type: DataTypes.STRING(40),
    allowNull: false,
  },
  // oficio | declaracao | comunicado | plano | contrato | certificado | outro
  categoria: {
    type: DataTypes.STRING(40),
    allowNull: false,
    defaultValue: "outro",
  },
  descricao: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // Corpo do documento. Pode conter HTML e placeholders.
  html: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  cabecalho_html: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  rodape_html: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  // JSON com { top, right, bottom, left } em milimetros.
  margens: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  papel: {
    type: DataTypes.STRING(10),
    allowNull: false,
    defaultValue: "A4",
  },
  // portrait | landscape
  orientacao: {
    type: DataTypes.STRING(12),
    allowNull: false,
    defaultValue: "portrait",
  },
  // JSON com etiquetas dos campos manuais: { "documento.assunto": "Assunto" }.
  variaveis: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  ativo: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  versao: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
  },
  criado_por: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  atualizado_por: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "documento_templates",
  timestamps: true,
  indexes: [
    { fields: ["organizacao_id"] },
    { fields: ["codigo"] },
    { fields: ["categoria"] },
    { fields: ["ativo"] },
  ],
});

// Registo de cada documento emitido a partir de um modelo. Guarda o HTML
// final (fotografia do momento), a referencia sequencial por modelo/ano e os
// dados usados, para auditoria e reimpressao.
var DocumentoEmitido = sequelize.define("DocumentoEmitido", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  template_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  template_nome: {
    type: DataTypes.STRING(160),
    allowNull: true,
  },
  template_codigo: {
    type: DataTypes.STRING(40),
    allowNull: true,
  },
  categoria: {
    type: DataTypes.STRING(40),
    allowNull: true,
  },
  colaborador_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  colaborador_nome: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  numero_sequencial: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
  },
  ano: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  referencia: {
    type: DataTypes.STRING(80),
    allowNull: false,
  },
  // JSON com todos os valores usados na renderizacao.
  dados: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  // HTML final (com placeholders ja substituidos).
  html: {
    type: DataTypes.TEXT("long"),
    allowNull: true,
  },
  hash_verificacao: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  // emitido | anulado
  estado: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: "emitido",
  },
  emitido_por: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  emitido_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  anulado_por: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  anulado_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  motivo_anulacao: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // Ligacao ao anexo criado na ficha do colaborador.
  colaborador_documento_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "documentos_emitidos",
  timestamps: true,
  indexes: [
    { fields: ["organizacao_id"] },
    { fields: ["template_id"] },
    { fields: ["colaborador_id"] },
    { fields: ["ano"] },
    { fields: ["estado"] },
    { fields: ["referencia"] },
  ],
});

module.exports = { DocumentoTemplate, DocumentoEmitido };
