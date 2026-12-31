var { DataTypes } = require("sequelize");
var bcrypt = require("bcryptjs");
var { sequelize } = require("../config");

var Utilizador = sequelize.define("Utilizador", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nome_completo: {
    type: DataTypes.STRING(200),
    allowNull: false,
  },
  email: {
    type: DataTypes.STRING(150),
    allowNull: false,
    unique: true,
    validate: { isEmail: true },
  },
  username: {
    type: DataTypes.STRING(50),
    allowNull: false,
    unique: true,
  },
  password: {
    type: DataTypes.STRING(255),
    allowNull: false,
  },
  telefone: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  // Organizacao a que a conta pertence. Fica nula apenas para o super-admin
  // da plataforma (dono do sistema, sem dados de nenhuma organizacao).
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  // Conta de plataforma: pode criar e gerir organizacoes, mas nao pertence a
  // nenhuma delas. Nunca deve ser atribuida a utilizadores normais.
  super_admin: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  fotografia: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  ultimo_login: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  must_change_password: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  activo: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
  },
  bloqueado: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  tentativas_login: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  // Bloqueio temporario por tentativas falhadas. O campo "bloqueado" fica
  // reservado ao bloqueio manual feito pelo administrador.
  bloqueado_ate: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  token_reset: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  token_reset_expira: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // ==================== VERIFICACAO DE EMAIL ====================
  // email_verificado: o email foi confirmado (pelo proprio utilizador ou por
  // um administrador depois de confirmar a identidade).
  // email_verificacao_obrigatoria: quando true, a conta so entra depois de
  // confirmar o email. Contas antigas ficam false para nao perderem o acesso
  // de imediato; contas novas criadas pelo sistema ficam true.
  email_verificado: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  email_verificado_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  email_verificacao_obrigatoria: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  token_verificacao_email: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  token_verificacao_expira: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // ==================== VERIFICACAO EM DOIS PASSOS (2FA) ====================
  dois_fatores_activo: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  // Segredo TOTP cifrado (AES-256-GCM); nunca e devolvido pela API.
  dois_fatores_segredo: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  // Segredo temporario enquanto o utilizador configura a aplicacao (15 min).
  dois_fatores_pendente: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  dois_fatores_pendente_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // JSON com os hashes HMAC dos codigos de recuperacao (uso unico).
  dois_fatores_codigos: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  dois_fatores_activado_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // Codigo OTP enviado por email (alternativa ao codigo da aplicacao).
  // Guardado apenas como HMAC-SHA256; expira em 10 minutos, uso unico.
  dois_fatores_email_codigo: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  dois_fatores_email_expira: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  dois_fatores_email_tentativas: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  dois_fatores_email_envio_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // Desafio temporario entre a palavra-passe e o codigo 2FA (5 min, uso unico).
  // Guardado apenas o hash SHA-256 de um token aleatorio; nunca contem uid.
  dois_fatores_desafio_hash: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  dois_fatores_desafio_ambito: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  dois_fatores_desafio_expira: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // Recuperacao de palavra-passe por email (link de uso unico, 30 min).
  // Guardado apenas o hash SHA-256 do token.
  token_recuperacao_hash: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  token_recuperacao_expira: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // Versao da sessao: vai no token de sessao. Sempre que a palavra-passe ou o
  // 2FA sao alterados/repostos, este numero sobe e as sessoes antigas deixam
  // de funcionar (mesmo antes de o token expirar).
  sessao_versao: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
}, {
  tableName: "utilizadores",
  timestamps: true,
  hooks: {
    beforeCreate: async (user) => {
      if (user.password) {
        var salt = await bcrypt.genSalt(12);
        user.password = await bcrypt.hash(user.password, salt);
      }
    },
    beforeUpdate: async (user) => {
      if (user.changed("password") && user.password) {
        var salt = await bcrypt.genSalt(12);
        user.password = await bcrypt.hash(user.password, salt);
      }
    },
  },
});

Utilizador.prototype.verificarPassword = async function (password) {
  return bcrypt.compare(password, this.password);
};

Utilizador.prototype.toJSON = function () {
  var values = Object.assign({}, this.get());
  delete values.password;
  delete values.token_reset;
  delete values.token_reset_expira;
  delete values.token_verificacao_email;
  delete values.token_verificacao_expira;
  delete values.dois_fatores_segredo;
  delete values.dois_fatores_pendente;
  delete values.dois_fatores_pendente_em;
  delete values.dois_fatores_codigos;
  delete values.dois_fatores_email_codigo;
  delete values.dois_fatores_desafio_hash;
  delete values.dois_fatores_desafio_ambito;
  delete values.dois_fatores_desafio_expira;
  delete values.token_recuperacao_hash;
  delete values.token_recuperacao_expira;
  delete values.sessao_versao;
  values.dois_fatores_activo = !!values.dois_fatores_activo;
  return values;
};

module.exports = Utilizador;
