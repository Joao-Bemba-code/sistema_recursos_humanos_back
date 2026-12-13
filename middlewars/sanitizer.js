var sanitize = require("./sanitize");

// O editor visual do banco de modelos envia HTML rico (negrito, listas,
// tabelas, imagens). Esse conteudo e saneado no controlador de documentos
// (sanitizarHtml) e nunca e injetado diretamente na pagina da aplicacao:
// e renderizado dentro de um iframe/documento isolado. Por isso nao pode
// passar pelo strip global de tags, que destruiria a formatacao.
var ROTAS_COM_HTML_RICO = [/^\/api\/documentos\/templates(\/|$)/];

var sanitizeBody = function (req, res, next) {
  var caminho = String(req.path || req.originalUrl || "").split("?")[0];
  var preservarHtml = ROTAS_COM_HTML_RICO.some(function (re) { return re.test(caminho); });
  if (preservarHtml) return next();
  if (req.body && typeof req.body === "object") {
    req.body = sanitize.deepSanitize(req.body);
  }
  if (req.query && typeof req.query === "object") {
    req.query = sanitize.deepSanitize(req.query);
  }
  if (req.params && typeof req.params === "object") {
    req.params = sanitize.deepSanitize(req.params);
  }
  next();
};

module.exports = { sanitizeBody };
