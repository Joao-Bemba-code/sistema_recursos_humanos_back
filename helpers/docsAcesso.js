var jwt = require("jsonwebtoken");

// Acesso restrito a documentacao da API (Swagger/OpenAPI).
//
// A documentacao NAO e publica: so abre com sessao de super-admin.
// Como o Swagger abre numa nova aba (que nao envia o cabecalho Authorization
// guardado no painel), o painel pede um token curto de arranque (bootstrap)
// e abre /api/docs?token=...; o servidor troca esse token por um cookie
// HttpOnly de sessao (30 min, SameSite=Lax, Secure em HTTPS) e redirecciona
// para /api/docs/ para o token nao ficar no URL.
//
// Os tokens sao JWTs assinados com o SECRET do servidor e so servem para a
// documentacao (tipo "docs_api"); nao dao acesso a mais nada da API.

var COOKIE_DOCS = "sghr_docs";
var VALIDADE_BOOTSTRAP_SEGUNDOS = 120; // 2 minutos para abrir a aba
var VALIDADE_SESSAO_SEGUNDOS = 30 * 60; // 30 minutos de leitura da documentacao

function segredo() {
  return process.env.SECRET;
}

function criarToken(idUtilizador, bootstrap, segundos) {
  var payload = {
    tipo: "docs_api",
    docs: true,
    super_admin: true,
    bootstrap: !!bootstrap,
    sub: idUtilizador || null,
  };
  var token = jwt.sign(payload, segredo(), { algorithm: "HS256", expiresIn: segundos });
  return {
    token: token,
    expira_em: new Date(Date.now() + segundos * 1000).toISOString(),
    validade_segundos: segundos,
  };
}

// Token de arranque: gerado apenas no painel (rota de super-admin).
function gerarTokenBootstrap(utilizador) {
  return criarToken(utilizador && utilizador.id, true, VALIDADE_BOOTSTRAP_SEGUNDOS);
}

// Token de sessao: colocado no cookie HttpOnly depois de validar o bootstrap.
function gerarTokenSessao(utilizador) {
  return criarToken(utilizador && utilizador.id, false, VALIDADE_SESSAO_SEGUNDOS);
}

// Valida um token de documentacao. Por defeito recusa tokens de bootstrap
// (esses so servem para trocar pelo cookie de sessao).
function verificarTokenDocs(token, opcoes) {
  if (!token) return null;
  var opts = opcoes || {};
  try {
    var dados = jwt.verify(String(token), segredo(), { algorithms: ["HS256"] });
    if (!dados || dados.tipo !== "docs_api" || dados.docs !== true || dados.super_admin !== true) {
      return null;
    }
    if (!opts.aceitarBootstrap && dados.bootstrap === true) return null;
    return dados;
  } catch (e) {
    return null;
  }
}

function lerCookies(req) {
  var cabecalho = (req && req.headers && req.headers.cookie) || "";
  var mapa = {};
  String(cabecalho).split(";").forEach(function (parte) {
    var idx = parte.indexOf("=");
    if (idx === -1) return;
    var nome = parte.slice(0, idx).trim();
    var valor = parte.slice(idx + 1).trim();
    if (!nome) return;
    try {
      mapa[nome] = decodeURIComponent(valor);
    } catch (e) {
      mapa[nome] = valor;
    }
  });
  return mapa;
}

// Token aceite nos pedidos: Authorization: Bearer <sessao> ou cookie HttpOnly.
function obterToken(req) {
  var headers = (req && req.headers) || {};
  var auth = String(headers.authorization || "").trim();
  if (/^Bearer\s+/i.test(auth)) {
    var token = auth.replace(/^Bearer\s+/i, "").trim();
    if (token) return token;
  }
  var cookies = lerCookies(req);
  return cookies[COOKIE_DOCS] || "";
}

function ehHttps(req) {
  var headers = (req && req.headers) || {};
  if (req && req.secure) return true;
  var proto = String(headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

function cabecalhoCookie(token, req) {
  var partes = [
    COOKIE_DOCS + "=" + encodeURIComponent(token),
    "Path=/api/docs",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=" + VALIDADE_SESSAO_SEGUNDOS,
  ];
  if (ehHttps(req)) partes.push("Secure");
  return partes.join("; ");
}

module.exports = {
  COOKIE_DOCS: COOKIE_DOCS,
  VALIDADE_BOOTSTRAP_SEGUNDOS: VALIDADE_BOOTSTRAP_SEGUNDOS,
  VALIDADE_SESSAO_SEGUNDOS: VALIDADE_SESSAO_SEGUNDOS,
  gerarTokenBootstrap: gerarTokenBootstrap,
  gerarTokenSessao: gerarTokenSessao,
  verificarTokenDocs: verificarTokenDocs,
  lerCookies: lerCookies,
  obterToken: obterToken,
  cabecalhoCookie: cabecalhoCookie,
};
