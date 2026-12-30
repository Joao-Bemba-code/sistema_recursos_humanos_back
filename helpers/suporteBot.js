var crypto = require("crypto");

// Motor de respostas do chat de suporte (Fase 1: sem IA).
// Procura o artigo da base de conhecimento mais relacionado com a pergunta do
// visitante usando palavras-chave, titulo e conteudo. E um modulo puro (sem
// BD) para ser facil de testar.

var MENSAGENS = {
  BOAS_VINDAS: "Olá! Sou o assistente do SGHR. Posso ajudar com dúvidas sobre o sistema, planos, acessos e funcionalidades. O que gostaria de saber?",
  SAUDACAO: "Olá! Em que posso ajudar sobre o SGHR? Pode perguntar, por exemplo: «Como começo?» ou «Funciona com relógio biométrico?».",
  SEM_RESPOSTA: "Não encontrei uma resposta segura para essa pergunta na nossa base de conhecimento. Pode tentar reformular, ou abrir um ticket para a equipa SGHR responder directamente.",
  TICKET_ABERTO: function (referencia) {
    return "Ticket " + referencia + " aberto. A equipa SGHR vai responder por aqui. Pode acompanhar a resposta nesta janela.";
  },
};

// Palavras sem significado para a pesquisa (nao contam para a pontuacao).
var STOPWORDS = {};
[
  "a", "o", "e", "de", "da", "do", "das", "dos", "em", "no", "na", "nos", "nas",
  "um", "uma", "uns", "umas", "para", "por", "com", "sem", "sobre", "como",
  "quando", "onde", "qual", "quais", "que", "quem", "ao", "aos", "as", "os",
  "se", "ja", "mais", "muito", "pouco", "meu", "minha", "meus", "minhas",
  "seu", "sua", "seus", "suas", "eu", "tu", "ele", "ela", "eles", "elas",
  "voce", "voces", "isto", "isso", "aquilo", "este", "esta", "estes", "estas",
  "esse", "essa", "esses", "essas", "ou", "mas", "tambem", "entao", "sim",
  "nao", "favor", "gostaria", "queria", "saber", "ter", "tenho", "tem", "sou",
  "esta", "estou", "ser", "foi", "sao", "pode", "podem", "consigo", "consegue",
].forEach(function (p) { STOPWORDS[p] = true; });

var SAUDACOES = {};
[
  "ola", "oi", "bom", "boa", "dia", "tarde", "noite", "tudo", "bem", "obrigado",
  "obrigada", "ok", "certo", "hello", "hi",
].forEach(function (p) { SAUDACOES[p] = true; });

function normalizar(texto) {
  return String(texto || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizar(texto, manterStopwords) {
  var partes = normalizar(texto).split(" ").filter(Boolean);
  var vistos = {};
  var saida = [];
  partes.forEach(function (p) {
    if (!manterStopwords && (p.length < 3 || STOPWORDS[p])) return;
    if (vistos[p]) return;
    vistos[p] = true;
    saida.push(p);
  });
  return saida;
}

// Duas palavras sao equivalentes se forem iguais ou partilharem o mesmo
// radical inicial (ex.: "preco"/"precos", "comeco"/"comecar").
function palavrasEquivalentes(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  var n = Math.min(5, a.length, b.length);
  return n >= 4 && a.slice(0, n) === b.slice(0, n);
}

function contemToken(lista, token) {
  for (var i = 0; i < lista.length; i++) {
    if (palavrasEquivalentes(lista[i], token)) return true;
  }
  return false;
}

function indexarArtigo(artigo) {
  var a = artigo || {};
  return {
    titulo: tokenizar(a.titulo, true),
    palavras: tokenizar(a.palavras_chave || a.palavrasChave || "", false),
    categoria: tokenizar(a.categoria || "", false),
    conteudo: tokenizar(a.conteudo || "", false),
  };
}

// Pesos: palavra-chave 4, titulo 3, categoria 2, conteudo 1.
function pontuarArtigo(tokensConsulta, indice) {
  var matched = 0;
  var score = 0;
  var forte = 0;
  tokensConsulta.forEach(function (qt) {
    var melhor = 0;
    if (contemToken(indice.palavras, qt)) melhor = 4;
    else if (contemToken(indice.titulo, qt)) melhor = 3;
    else if (contemToken(indice.categoria, qt)) melhor = 2;
    else if (contemToken(indice.conteudo, qt)) melhor = 1;
    if (melhor > 0) {
      matched++;
      score += melhor;
      if (melhor >= 2) forte++;
    }
  });
  return {
    score: score,
    matched: matched,
    forte: forte,
    cobertura: tokensConsulta.length ? matched / tokensConsulta.length : 0,
  };
}

function eSaudacao(texto) {
  var partes = normalizar(texto).split(" ").filter(Boolean);
  if (!partes.length) return false;
  var temSaudacao = false;
  for (var i = 0; i < partes.length; i++) {
    if (!SAUDACOES[partes[i]]) return false;
    temSaudacao = true;
  }
  return temSaudacao;
}

// Procura a melhor resposta na lista de artigos.
// Devolve { artigo, alternativas } ou { artigo: null, alternativas: [] }.
function procurarResposta(pergunta, artigos) {
  var tokens = tokenizar(pergunta, false);
  if (!tokens.length) return { artigo: null, alternativas: [] };

  var candidatos = [];
  (Array.isArray(artigos) ? artigos : []).forEach(function (artigo) {
    if (!artigo) return;
    var indice = indexarArtigo(artigo);
    var p = pontuarArtigo(tokens, indice);
    var aceite = p.score >= 4 && (p.forte >= 1 || p.cobertura >= 0.5);
    if (aceite) {
      candidatos.push({
        artigo: artigo,
        score: p.score,
        matched: p.matched,
        cobertura: p.cobertura,
        ordem: Number(artigo.ordem) || 0,
      });
    }
  });

  if (!candidatos.length) return { artigo: null, alternativas: [] };

  candidatos.sort(function (x, y) {
    if (y.score !== x.score) return y.score - x.score;
    if (y.matched !== x.matched) return y.matched - x.matched;
    if (x.ordem !== y.ordem) return x.ordem - y.ordem;
    return String(x.artigo.titulo || "").localeCompare(String(y.artigo.titulo || ""));
  });

  var melhor = candidatos[0].artigo;
  var alternativas = candidatos.slice(1, 3).map(function (c) { return c.artigo; });
  return { artigo: melhor, alternativas: alternativas };
}

// Sugere palavras-chave a partir de um texto (usado ao transformar um ticket
// num artigo da base de conhecimento).
function sugerirPalavrasChave(texto, maximo) {
  var tokens = tokenizar(texto, false);
  return tokens.slice(0, maximo || 6).join(", ");
}

function gerarToken() {
  return crypto.randomBytes(24).toString("hex");
}

// Referencia curta e legivel do ticket (8 primeiros caracteres do id).
function referenciaTicket(id) {
  return String(id || "").replace(/-/g, "").slice(0, 8).toUpperCase();
}

module.exports = {
  MENSAGENS: MENSAGENS,
  normalizar: normalizar,
  tokenizar: tokenizar,
  eSaudacao: eSaudacao,
  procurarResposta: procurarResposta,
  sugerirPalavrasChave: sugerirPalavrasChave,
  gerarToken: gerarToken,
  referenciaTicket: referenciaTicket,
  palavrasEquivalentes: palavrasEquivalentes,
};
