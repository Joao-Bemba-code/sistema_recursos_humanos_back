var { DataTypes } = require("sequelize");
var { sequelize } = require("../config");

// ==================== SUPORTE / CHAT DE AJUDA ====================
// Base de conhecimento (artigos), conversas do widget de suporte, mensagens
// e tickets. Sem FKs a nivel de BD para compatibilidade com TiDB.
// Nao pertencem a nenhuma organizacao em particular: sao do suporte da
// plataforma SGHR (o visitante pode ser anonimo ou um utilizador autenticado).

// Artigo da base de conhecimento. O bot (sem IA) procura nestes artigos a
// resposta mais provavel para a pergunta do visitante. Geridos no painel de
// suporte (super-admin).
var ArtigoConhecimento = sequelize.define("ArtigoConhecimento", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  titulo: {
    type: DataTypes.STRING(200),
    allowNull: false,
  },
  categoria: {
    type: DataTypes.STRING(100),
    allowNull: true,
  },
  // Palavras-chave separadas por virgulas/virgula. Ajudam o bot a encontrar
  // o artigo mesmo quando a pergunta nao usa as palavras do titulo.
  palavras_chave: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
  conteudo: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
  // publico: pode ser mostrado/usado no widget publico (landing e login).
  // Activo: participa nas respostas do bot.
  publico: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  activo: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  ordem: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  criado_por: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "suporte_artigos",
  timestamps: true,
  indexes: [
    { fields: ["activo", "publico"] },
  ],
});

// Conversa do widget de suporte. O visitante recebe um token secreto (guardado
// no navegador) que prova que a conversa e dele - sem o token ninguem consegue
// ler nem escrever numa conversa, mesmo conhecendo o id (evita IDOR).
var SuporteConversa = sequelize.define("SuporteConversa", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  token: {
    type: DataTypes.STRING(80),
    allowNull: false,
    unique: true,
  },
  origem: {
    type: DataTypes.STRING(30),
    allowNull: false,
    defaultValue: "landing",
  },
  // bot: ainda a falar com o assistente; aberto: ticket entregue a equipa;
  // respondido: a equipa respondeu; fechado: conversa encerrada.
  estado: {
    type: DataTypes.ENUM("bot", "aberto", "respondido", "fechado"),
    allowNull: false,
    defaultValue: "bot",
  },
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  nome_contacto: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  email_contacto: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
}, {
  tableName: "suporte_conversas",
  timestamps: true,
  indexes: [
    { fields: ["estado"] },
    { fields: ["organizacao_id"] },
  ],
});

var SuporteMensagem = sequelize.define("SuporteMensagem", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  conversa_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  autor: {
    type: DataTypes.ENUM("visitante", "bot", "equipa", "sistema"),
    allowNull: false,
  },
  texto: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
  // Artigo usado pelo bot para responder (opcional).
  artigo_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  // Utilizador da equipa que respondeu (quando autor = equipa).
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  tableName: "suporte_mensagens",
  timestamps: true,
  indexes: [
    { fields: ["conversa_id", "createdAt"] },
  ],
});

// Ticket aberto a partir de uma conversa. A equipa responde no painel de
// suporte e a resposta aparece na conversa do visitante.
var SuporteTicket = sequelize.define("SuporteTicket", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  conversa_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  assunto: {
    type: DataTypes.STRING(200),
    allowNull: false,
  },
  estado: {
    type: DataTypes.ENUM("Aberto", "Em andamento", "Respondido", "Fechado"),
    allowNull: false,
    defaultValue: "Aberto",
  },
  prioridade: {
    type: DataTypes.ENUM("Baixa", "Normal", "Alta"),
    allowNull: false,
    defaultValue: "Normal",
  },
  origem: {
    type: DataTypes.STRING(30),
    allowNull: true,
  },
  organizacao_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  utilizador_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  nome_contacto: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  email_contacto: {
    type: DataTypes.STRING(200),
    allowNull: true,
  },
  // Artigo da base de conhecimento criado a partir deste ticket (opcional).
  artigo_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  respondido_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  fechado_em: {
    type: DataTypes.DATE,
    allowNull: true,
  },
}, {
  tableName: "suporte_tickets",
  timestamps: true,
  indexes: [
    { fields: ["estado"] },
    { fields: ["conversa_id"] },
  ],
});

module.exports = { ArtigoConhecimento, SuporteConversa, SuporteMensagem, SuporteTicket };
