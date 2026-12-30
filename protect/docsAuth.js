var docs = require("../helpers/docsAcesso");

// Middlewares de acesso a documentacao da API (/api/docs).
//
// A restricao e feita SEMPRE no servidor: o HTML do Swagger, o openapi.json,
// o app.js e os ficheiros JS/CSS so sao servidos com sessao valida de
// super-admin. Esconder o botao no painel nao e a seguranca; a seguranca e
// este middleware, que responde 401 a qualquer pedido sem sessao.
//
// Unico ponto de entrada: o token curto de arranque gerado pela rota
// autenticada /api/plataforma/integracoes/docs-token (super-admin).

var HTML_SEM_ACESSO =
  "<!doctype html>\n" +
  "<html lang=\"pt\">\n" +
  "<head>\n" +
  "  <meta charset=\"utf-8\" />\n" +
  "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n" +
  "  <meta name=\"robots\" content=\"noindex, nofollow\" />\n" +
  "  <title>Acesso restrito · SGHR</title>\n" +
  "</head>\n" +
  "<body style=\"margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:linear-gradient(160deg,#0f172a 0%,#1e293b 55%,#0f172a 100%);color:#e2e8f0;\">\n" +
  "  <main style=\"width:100%;max-width:430px;background:#ffffff;color:#0f172a;border-radius:18px;padding:34px 30px;box-shadow:0 24px 60px rgba(0,0,0,.35);text-align:center;\">\n" +
  "    <div style=\"width:56px;height:56px;margin:0 auto 18px;border-radius:14px;background:#fef3c7;display:flex;align-items:center;justify-content:center;\">\n" +
  "      <svg width=\"28\" height=\"28\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"#b45309\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\">\n" +
  "        <rect x=\"4\" y=\"11\" width=\"16\" height=\"10\" rx=\"2\"></rect>\n" +
  "        <path d=\"M8 11V8a4 4 0 0 1 8 0v3\"></path>\n" +
  "      </svg>\n" +
  "    </div>\n" +
  "    <h1 style=\"margin:0 0 10px;font-size:22px;line-height:1.25;font-weight:700;\">Acesso restrito</h1>\n" +
  "    <p style=\"margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;\">\n" +
  "      Esta documenta&ccedil;&atilde;o &eacute; privada e reservada aos administradores da plataforma SGHR.\n" +
  "    </p>\n" +
  "    <div style=\"text-align:left;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;font-size:13px;line-height:1.6;color:#334155;\">\n" +
  "      <strong style=\"display:block;color:#0f172a;margin-bottom:4px;\">Se &eacute; administrador da plataforma:</strong>\n" +
  "      Entre no painel da plataforma, abra <strong>Integra&ccedil;&otilde;es</strong> e clique em <strong>Documenta&ccedil;&atilde;o (Swagger)</strong>.\n" +
  "    </div>\n" +
  "    <p style=\"margin:16px 0 0;font-size:12px;line-height:1.5;color:#94a3b8;\">\n" +
  "      Sem sess&atilde;o v&aacute;lida de administrador, a documenta&ccedil;&atilde;o n&atilde;o &eacute; disponibilizada.&nbsp; SGHR &middot; API de Integra&ccedil;&atilde;o\n" +
  "    </p>\n" +
  "  </main>\n" +
  "</body>\n" +
  "</html>\n";

function ehPedidoJson(req) {
  var caminho = String((req && (req.path || req.url)) || "").split("?")[0];
  return caminho !== "" && caminho !== "/" && caminho !== "/index.html";
}

// Cabecalhos aplicados a todas as respostas da documentacao (incluindo 401).
function cabecalhosSeguros(res) {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-Robots-Tag", "noindex, nofollow");
}

// Troca ?token=... (token curto de arranque) por cookie HttpOnly de sessao.
function bootstrapTokenDocs(req, res, next) {
  var query = (req && req.query) || {};
  var token = String(query.token || "").trim();
  if (!token) return next();

  cabecalhosSeguros(res);

  // Aceita token de arranque (do painel) ou de sessao valido.
  var dados = docs.verificarTokenDocs(token, { aceitarBootstrap: true });
  if (!dados) {
    return res.status(401).type("html").send(HTML_SEM_ACESSO);
  }

  var sessao = docs.gerarTokenSessao({ id: dados.sub });
  res.set("Set-Cookie", docs.cabecalhoCookie(sessao.token, req));
  // Redirecciona para o URL sem token (nao fica no historico nem nos logs).
  return res.redirect(302, "/api/docs/");
}

// Exige cookie de sessao de documentacao ou Authorization: Bearer <sessao>.
function exigirAcessoDocs(req, res, next) {
  cabecalhosSeguros(res);
  var token = docs.obterToken(req);
  var dados = docs.verificarTokenDocs(token);
  if (!dados) {
    if (ehPedidoJson(req)) {
      return res.status(401).json({ error: "Acesso restrito." });
    }
    return res.status(401).type("html").send(HTML_SEM_ACESSO);
  }
  req.docsUtilizador = dados;
  return next();
}

module.exports = {
  bootstrapTokenDocs: bootstrapTokenDocs,
  exigirAcessoDocs: exigirAcessoDocs,
  cabecalhosSeguros: cabecalhosSeguros,
  HTML_SEM_ACESSO: HTML_SEM_ACESSO,
};
