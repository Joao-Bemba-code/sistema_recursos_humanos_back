var express = require("express");
var router = express.Router();
var openapi = require("../docs/openapi");
var docsAuth = require("../protect/docsAuth");

// Documentacao interativa da API (Swagger UI) servida localmente a partir do
// pacote swagger-ui-dist (sem CDN, compativel com o CSP do helmet).
//
// ACESSO RESTRITO: nada e publico. So abre com sessao de super-admin,
// iniciada a partir do painel da plataforma (Integracoes > Documentacao),
// que pede um token curto de arranque a /api/plataforma/integracoes/docs-token.
// O token e trocado por um cookie HttpOnly e o URL fica limpo.

var pastaSwagger = null;
try {
  pastaSwagger = require("swagger-ui-dist").getAbsoluteFSPath();
} catch (e) {
  pastaSwagger = null;
}

var HTML_SWAGGER =
  "<!doctype html>\n" +
  "<html lang=\"pt\">\n" +
  "<head>\n" +
  "  <meta charset=\"utf-8\" />\n" +
  "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n" +
  "  <title>SGHR - API de Integracao (Swagger)</title>\n" +
  "  <link rel=\"stylesheet\" href=\"/api/docs/assets/swagger-ui.css\" />\n" +
  "</head>\n" +
  "<body>\n" +
  "  <div id=\"swagger-ui\"></div>\n" +
  "  <script src=\"/api/docs/assets/swagger-ui-bundle.js\"></script>\n" +
  "  <script src=\"/api/docs/assets/swagger-ui-standalone-preset.js\"></script>\n" +
  "  <script src=\"/api/docs/app.js\"></script>\n" +
  "</body>\n" +
  "</html>\n";

var JS_INIT =
  "window.onload = function () {\n" +
  "  window.ui = SwaggerUIBundle({\n" +
  "    url: \"/api/docs/openapi.json\",\n" +
  "    dom_id: \"#swagger-ui\",\n" +
  "    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],\n" +
  "    layout: \"StandaloneLayout\",\n" +
  "    deepLinking: true,\n" +
  "  });\n" +
  "};\n";

var HTML_FALLBACK =
  "<!doctype html>\n" +
  "<html lang=\"pt\"><head><meta charset=\"utf-8\" /><title>SGHR - API de Integracao</title></head>\n" +
  "<body style=\"font-family: system-ui, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 16px;\">\n" +
  "  <h1>SGHR - API de Integracao</h1>\n" +
  "  <p>Especificacao OpenAPI: <a href=\"/api/docs/openapi.json\">/api/docs/openapi.json</a></p>\n" +
  "  <ul>\n" +
  "    <li><code>GET /api/integracoes/v1/colaboradores</code> - listar colaboradores da organizacao da chave</li>\n" +
  "    <li><code>GET /api/integracoes/v1/colaboradores/{id}</code> - obter um colaborador</li>\n" +
  "  </ul>\n" +
  "  <p>Autenticacao: cabecalho <code>X-API-Key: sghr_...</code> ou <code>Authorization: Bearer sghr_...</code>.</p>\n" +
  "</body></html>\n";

// 1) Arranque: troca ?token=... (do painel) por cookie HttpOnly de sessao.
router.get("/", docsAuth.bootstrapTokenDocs);

// 2) Tudo o resto exige sessao valida de super-admin (cookie ou Bearer).
router.use(docsAuth.exigirAcessoDocs);

router.get("/openapi.json", function (req, res) {
  res.set("Cache-Control", "no-store");
  return res.status(200).json(openapi);
});

if (pastaSwagger) {
  router.get("/app.js", function (req, res) {
    res.type("application/javascript").send(JS_INIT);
  });
  router.use("/assets", express.static(pastaSwagger, {
    index: false,
    dotfiles: "deny",
    setHeaders: function (res) {
      res.set("Cache-Control", "private, max-age=3600");
    },
  }));
  router.get("/", function (req, res) {
    res.type("html").send(HTML_SWAGGER);
  });
} else {
  router.get("/", function (req, res) {
    res.type("html").send(HTML_FALLBACK);
  });
}

module.exports = router;
