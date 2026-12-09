var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

var Colaborador = sequelize.define("Colaborador", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  // A numeracao e por organizacao: COL-00001 pode existir em varias orgs.
  // O UNICO composto (organizacao_id + numero_colaborador) esta nos indexes
  // abaixo; nao pode haver UNICO global nesta coluna.
  numero_colaborador: {
    type: DataTypes.STRING(20),
    allowNull: false,
  },
  id_biometrico: {
    type: DataTypes.STRING(30),
    allowNull: true,
  },
  // Dias de descanso semanais, no formato do JS getDay: 0=domingo ... 6=sabado.
  // Ex.: "0,6" = descansa domingo e sabado (padrao). Quem trabalha ao sabado
  // fica por ex. "0" (so descansa domingo) — e e marcado Ausente se nao picar.
  dias_descanso: {
    type: DataTypes.STRING(30),
    allowNull: true,
    defaultValue: "0,6",
  },
  nome_completo: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  nome_curto: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  data_nascimento: {
    type: DataTypes.DATEONLY,
    allowNull: true,
  },
  genero: {
    type: DataTypes.ENUM("M", "F", "Outro"),
    allowNull: true,
  },
  estado_civil: {
    type: DataTypes.ENUM("Solteiro(a)", "Casado(a)", "Divorciado(a)", "Viúvo(a)", "União de Facto"),
    allowNull: true,
  },
  // Usada nos contratos ("de nacionalidade ...").
  nacionalidade: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  nif: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  bi: {
    type: DataTypes.STRING(30),
    allowNull: true,
  },
  bi_validade: {
    type: DataTypes.DATEONLY,
    allowNull: true,
  },
  email_pessoal: {
    type: DataTypes.STRING(150),
    allowNull: true,
  },
  email_institucional: {
    type: DataTypes.STRING(150),
    allowNull: true,
  },
  telefone: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  telefone_emergencia: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  endereco: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  cidade: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  provincia: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  fotografia: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  numero_seguranca_social: {
    type: DataTypes.STRING(30),
    allowNull: true,
  },
  conta_bancaria: {
    type: DataTypes.STRING(30),
    allowNull: true,
  },
  banco: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  // 42 e suficiente para o IBAN com espacos ou pontos (max. 34 digitos +
  // separadores). O controlador grava sempre sem separadores.
  iban: {
    type: DataTypes.STRING(42),
    allowNull: true,
  },
  habilitacoes: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  formacao_academica: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  curriculo: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  tipo_colaborador: {
    type: DataTypes.ENUM("Interno", "Externo", "Formador_Interno", "Formador_Externo", "Estagiario"),
    defaultValue: "Interno",
  },
  // Unidade de negocio a que o colaborador pertence. Sao fixas as tres
  // unidades da grafica; ver UNIDADES_NEGOCIO no frontend e
  // UNIDADES_NEGOCIO_VALIDAS no folhaSalarialController.
  unidade_negocio: {
    type: DataTypes.ENUM("Artes Gráficas", "Formação Profissional", "Soluções Digitais"),
    allowNull: true,
  },
  estado: {
    type: DataTypes.ENUM("Activo", "Inactivo", "Suspenso", "Aposentado", "Desligado"),
    defaultValue: "Activo",
  },
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  // Unidade organizacional a que o colaborador pertence (Model Unidade).
  unidade_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  data_admissao: {
    type: DataTypes.DATEONLY,
    allowNull: true,
  },
  // Rascunho: registo ainda por concluir (sem data de admissao, inactivo).
  rascunho: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  data_desligamento: {
    type: DataTypes.DATEONLY,
    allowNull: true,
  },
  motivo_desligamento: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  observacoes: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "colaboradores",
  timestamps: true,
  indexes: [
    { fields: ["numero_colaborador"] },
    { fields: ["organizacao_id", "numero_colaborador"], unique: true },
    { fields: ["estado"] },
    { fields: ["tipo_colaborador"] },
    { fields: ["nome_completo"] },
  ],
});

module.exports = Colaborador;
