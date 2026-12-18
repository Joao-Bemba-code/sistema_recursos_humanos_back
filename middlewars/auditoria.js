var { LogAuditoria } = require("../models");

// Nunca guardar palavras-passe, tokens ou outros segredos no log de auditoria.
var SENSIVEL = /password|senha|passwd|token|secret|api[_-]?key|chave|cookie|authorization/i;

function limpar(valor, profundidade) {
  profundidade = profundidade || 0;
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== "object") return String(valor).slice(0, 2000);
  if (profundidade > 3) return "[OMITIDO]";
  if (Array.isArray(valor)) {
    return valor.slice(0, 20).map(function (v) { return limpar(v, profundidade + 1); });
  }
  var saida = {};
  Object.keys(valor).slice(0, 60).forEach(function (chave) {
    if (SENSIVEL.test(chave)) {
      saida[chave] = "[REDACTADO]";
    } else if (valor[chave] && typeof valor[chave] === "object") {
      saida[chave] = limpar(valor[chave], profundidade + 1);
    } else {
      saida[chave] = valor[chave] === null || valor[chave] === undefined ? null : String(valor[chave]).slice(0, 2000);
    }
  });
  return saida;
}

function infoRota(url) {
  var limpo = String(url || "").split("?")[0];
  var partes = limpo.split("/").filter(Boolean);
  var modulo = partes[0] === "api" ? (partes[1] || "api") : (partes[0] || "geral");
  if (modulo === "plataforma" && partes[2]) modulo = "plataforma/" + partes[2];
  var entidade = partes[partes.length - 1] || modulo;
  if (/^[0-9a-f]{8}-/i.test(entidade) || /^\d+$/.test(entidade)) {
    entidade = partes[partes.length - 2] || modulo;
  }
  return { modulo: modulo.slice(0, 50), entidade: entidade.slice(0, 100) };
}

function accaoDa(req) {
  var url = String(req.originalUrl || req.url || "").toLowerCase();
  if (url.indexOf("/login") !== -1) return "Login";
  if (url.indexOf("/logout") !== -1) return "Logout";
  if (req.method === "POST") return "Criar";
  if (req.method === "PUT" || req.method === "PATCH") return "Actualizar";
  if (req.method === "DELETE") return "Eliminar";
  return String(req.method).slice(0, 50);
}

function descricaoDa(accao, info, utilizador, status) {
  var quem = utilizador && utilizador.nome_completo ? utilizador.nome_completo : "Acesso anónimo";
  var frase = accao.toLowerCase() + " em " + info.modulo;
  if (info.entidade && info.entidade !== info.modulo) frase += " (" + info.entidade + ")";
  if (status >= 400) frase += " — falhou (" + status + ")";
  return quem + " " + frase;
}

function ipDo(req) {
  var encaminhado = req.headers["x-forwarded-for"];
  if (encaminhado) return String(encaminhado).split(",")[0].trim().slice(0, 45);
  return (req.ip || req.socket && req.socket.remoteAddress || "").slice(0, 45);
}

// Registo explicito (usado em accoes especiais como converter demonstracao).
var registar = async function (req, accao, modulo, entidade, entidadeId, dadosDepois, descricao) {
  try {
    var utilizador = req && req.utilizador ? req.utilizador : null;
    await LogAuditoria.create({
      utilizador_id: utilizador ? utilizador.id : null,
      accao: String(accao || "Accao").slice(0, 50),
      modulo: String(modulo || "geral").slice(0, 50),
      entidade: entidade ? String(entidade).slice(0, 100) : null,
      entidade_id: entidadeId || null,
      dados_antes: null,
      dados_depois: dadosDepois ? limpar(dadosDepois) : null,
      ip_address: req ? ipDo(req) : null,
      user_agent: req && req.headers && req.headers["user-agent"] ? String(req.headers["user-agent"]).slice(0, 2000) : null,
      descricao: descricao ? String(descricao).slice(0, 4000) : null,
      organizacao_id: utilizador ? (utilizador.organizacao_id || null) : null,
      visivel_colaborador: false,
    });
  } catch (e) {
    // Auditoria nunca pode impedir a accao principal.
    console.log(" Aviso: nao foi possivel registar auditoria:", e.message);
  }
};

// Middleware global: regista POST/PUT/PATCH/DELETE depois da resposta.
// E instalado antes das rotas; req.utilizador ja esta preenchido nessa altura
// porque o authenticate de cada rota correu durante o pedido.
var middleware = function (req, res, next) {
  var metodo = String(req.method || "GET").toUpperCase();
  if (metodo === "GET" || metodo === "HEAD" || metodo === "OPTIONS") return next();

  res.once("finish", function () {
    var info = infoRota(req.originalUrl || req.url);
    var accao = accaoDa(req);
    var utilizador = req.utilizador || null;
    registar(
      req,
      accao,
      info.modulo,
      info.entidade,
      null,
      req.body || null,
      descricaoDa(accao, info, utilizador, res.statusCode)
    );
  });

  return next();
};

module.exports = { middleware, registar, limpar };
