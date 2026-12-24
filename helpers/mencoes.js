// Mencoes em comentarios de comunicados: "@username" ou "@email".
// Funcoes puras para validar o comentario e encontrar os utilizadores
// mencionados; o controller usa-as para notificar as pessoas mencionadas.

var LIMITE_COMENTARIO = 2000;

// Valida o texto do comentario. Devolve string de erro ou null se for valido.
var validarTextoComentario = function (texto) {
  if (typeof texto !== "string") return "Escreva o comentário";
  var t = texto.trim();
  if (!t) return "Escreva o comentário";
  if (t.length > LIMITE_COMENTARIO) {
    return "Comentário demasiado longo (máximo " + LIMITE_COMENTARIO + " caracteres)";
  }
  return null;
};

// Extrai as mencoes unicas, em minusculas, por ordem de aparecimento.
// Aceita "@joao.silva", "@joao_silva" e "@nome@dominio.ao".
var extrairMencoes = function (texto) {
  var out = [];
  var vistos = {};
  // O @ tem de iniciar uma mencao: nao conta quando faz parte de um email.
  var re = /(^|[^a-zA-Z0-9._%+-])@([a-zA-Z0-9][a-zA-Z0-9._-]*(?:@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)?)/g;
  var m;
  var s = String(texto || "");
  while ((m = re.exec(s)) !== null) {
    var chave = m[2].toLowerCase().replace(/[._-]+$/, "");
    if (!chave || vistos[chave]) continue;
    vistos[chave] = true;
    out.push(chave);
    if (out.length >= 20) break;
  }
  return out;
};

// Encontra, entre os utilizadores da organizacao, os que correspondem as
// mencoes: pelo username ou pela parte antes do "@" do email.
var filtrarMencionados = function (utilizadores, mencoes, autorId) {
  if (!Array.isArray(utilizadores) || !Array.isArray(mencoes) || mencoes.length === 0) return [];
  var alvos = {};
  mencoes.forEach(function (m) { alvos[String(m).toLowerCase()] = true; });
  var out = [];
  var ids = {};
  utilizadores.forEach(function (u) {
    if (!u) return;
    if (autorId && String(u.id) === String(autorId)) return;
    var username = String(u.username || "").toLowerCase();
    var emailLocal = String(u.email || "").split("@")[0].toLowerCase();
    var email = String(u.email || "").toLowerCase();
    var acertou = alvos[username] || alvos[emailLocal] || alvos[email];
    if (!acertou) return;
    if (ids[u.id]) return;
    ids[u.id] = true;
    out.push(u);
  });
  return out;
};

module.exports = {
  LIMITE_COMENTARIO,
  validarTextoComentario,
  extrairMencoes,
  filtrarMencionados,
};
