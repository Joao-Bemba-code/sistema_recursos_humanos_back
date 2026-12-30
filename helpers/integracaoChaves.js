var crypto = require("crypto");

// Funcoes puras para gerar e validar chaves de API de integracao.
// Formato da chave: "sghr_" + 48 caracteres hexadecimais (24 bytes aleatorios).
// O prefixo visivel (13 caracteres: "sghr_" + 8 hex) serve para localizar a
// chave na BD; a validacao final e feita com comparacao em tempo constante do
// hash SHA-256 da chave completa.

var PREFIXO = "sghr_";
var TAMANHO_PREFIXO = 13;

var SCOPES_DISPONIVEIS = [
  {
    chave: "colaboradores:ler",
    nome: "Ler colaboradores",
    descricao: "Listar e consultar os colaboradores da organizacao (sem dados sensiveis).",
  },
];

function hashChave(chave) {
  return crypto.createHash("sha256").update(String(chave || ""), "utf8").digest("hex");
}

function gerarChave() {
  var chave = PREFIXO + crypto.randomBytes(24).toString("hex");
  return {
    chave: chave,
    prefixo: prefixoDe(chave),
    hash: hashChave(chave),
  };
}

function prefixoDe(chave) {
  var valor = String(chave || "").trim();
  if (valor.indexOf(PREFIXO) !== 0 || valor.length < TAMANHO_PREFIXO + 16) return null;
  return valor.slice(0, TAMANHO_PREFIXO);
}

// Aceita array ou texto separado por virgulas; descarta scopes desconhecidos.
function normalizarScopes(lista) {
  var valores = [];
  if (Array.isArray(lista)) valores = lista;
  else if (typeof lista === "string") valores = lista.split(",");
  var validos = SCOPES_DISPONIVEIS.map(function (s) { return s.chave; });
  var vistos = {};
  var saida = [];
  valores.forEach(function (item) {
    var v = String(item || "").trim().toLowerCase();
    if (!v || vistos[v] || validos.indexOf(v) === -1) return;
    vistos[v] = true;
    saida.push(v);
  });
  return saida;
}

function scopesDe(chave) {
  return normalizarScopes((chave && chave.scopes) || "");
}

function temScope(chave, scope) {
  return scopesDe(chave).indexOf(String(scope || "").toLowerCase()) !== -1;
}

// estado: "revogada" | "expirada" | "activa"
function estadoChave(chave, agora) {
  var ref = agora ? new Date(agora) : new Date();
  if (chave && chave.revogada_em) return "revogada";
  if (chave && chave.expira_em && new Date(chave.expira_em).getTime() <= ref.getTime()) return "expirada";
  return "activa";
}

function compararHashSeguro(a, b) {
  var bufA = Buffer.from(String(a || ""), "utf8");
  var bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch (e) {
    return false;
  }
}

module.exports = {
  PREFIXO: PREFIXO,
  TAMANHO_PREFIXO: TAMANHO_PREFIXO,
  SCOPES_DISPONIVEIS: SCOPES_DISPONIVEIS,
  hashChave: hashChave,
  gerarChave: gerarChave,
  prefixoDe: prefixoDe,
  normalizarScopes: normalizarScopes,
  scopesDe: scopesDe,
  temScope: temScope,
  estadoChave: estadoChave,
  compararHashSeguro: compararHashSeguro,
};
