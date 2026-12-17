var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

var RegistoPresenca = sequelize.define("RegistoPresenca", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  data: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  hora_entrada: {
    type: DataTypes.TIME,
    allowNull: true,
  },
  hora_saida: {
    type: DataTypes.TIME,
    allowNull: true,
  },
  // Horarios do almoco: apenas registo. NAO sao descontados de horas_trabalhadas
  // (a jornada continua a ser calculada entre hora_entrada e hora_saida).
  hora_saida_almoco: {
    type: DataTypes.TIME,
    allowNull: true,
  },
  hora_entrada_almoco: {
    type: DataTypes.TIME,
    allowNull: true,
  },
  horas_trabalhadas: {
    type: DataTypes.DECIMAL(5, 2),
    allowNull: true,
  },
  horas_extras: {
    type: DataTypes.DECIMAL(5, 2),
    defaultValue: 0,
  },
  estado: {
    type: DataTypes.ENUM("Presente", "Ausente", "Atrasado", "Licenca", "Ferias", "Fim_semana", "Em_Curso", "Dispensa"),
    defaultValue: "Presente",
  },
  metodo: {
    type: DataTypes.ENUM("Manual", "Biometrico", "GPS", "QR_Code"),
    defaultValue: "Manual",
  },
  observacoes: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  justificado: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  documento_justificacao: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  justificacao_observacoes: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // Colocado a true quando o RH edita o registo manualmente (ex.: esqueceu-se de
  // colocar o dedo no biometro). A ponte do biometro nunca volta a mexer nele.
  ajustado_manual: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  processada: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  processada_mes: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  processada_ano: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
}, {
  tableName: "registos_presenca",
  timestamps: true,
  indexes: [
    { fields: ["data"] },
    { fields: ["colaborador_id", "data"], unique: true },
  ],
});

var Turno = sequelize.define("Turno", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nome: {
    type: DataTypes.STRING(100),
    allowNull: false,
  },
  hora_inicio: {
    type: DataTypes.TIME,
    allowNull: false,
  },
  hora_fim: {
    type: DataTypes.TIME,
    allowNull: false,
  },
  dias_semana: {
    type: DataTypes.JSON,
    allowNull: false,
    comment: "Array com dias: [1,2,3,4,5] (segunda a sexta)",
  },
  flexivel: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  activo: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
  },
}, {
  tableName: "turnos",
  timestamps: true,
});

module.exports = { RegistoPresenca, Turno };
