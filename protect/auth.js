var jwt = require("jsonwebtoken");
var { Utilizador, Perfil, Organizacao } = require("../models");
var { prepararUtilizador } = require("./rbac");
var subscricaoHelper = require("../helpers/subscricao");
var { exigir2fa } = require("../helpers/perfis");

var authenticate = async (req, res, next) => {
  try {
    var header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Token de autenticação necessário" });
    }

    var token = header.split(" ")[1];
    var decoded;
    try {
      decoded = jwt.verify(token, process.env.SECRET, { algorithms: ["HS256"] });
      if (decoded && decoded.type === "refresh") {
        return res.status(401).json({ error: "Token de atualizacao invalido para acesso" });
      }
    } catch (e) {
      if (e.name === "TokenExpiredError") {
        return res.status(401).json({ error: "Sessão expirada. Faça login novamente." });
      }
      return res.status(401).json({ error: "Token inválido" });
    }

    var utilizador = await Utilizador.findByPk(decoded.id, {
      include: [
        { model: Perfil, as: "perfil" },
        { model: Perfil, as: "perfis_extra" },
        { model: Organizacao, as: "organizacao" },
      ],
    });

    if (!utilizador) {
      return res.status(401).json({ error: "Utilizador não encontrado" });
    }

    // Versao da sessao: um token emitido antes de uma troca de palavra-passe
    // (ou reposicao de 2FA) deixa de servir, mesmo que ainda nao tenha expirado.
    var svToken = Number(decoded.sv) || 0;
    var svActual = Number(utilizador.sessao_versao) || 0;
    if (svToken !== svActual) {
      return res.status(401).json({ error: "Sessão expirada. Faça login novamente." });
    }

    if (!utilizador.activo) {
      return res.status(403).json({ error: "Conta desactivada. Contacte o administrador." });
    }

    if (utilizador.bloqueado) {
      return res.status(403).json({ error: "Conta bloqueada. Contacte o administrador." });
    }

    // Bloqueio temporario por tentativas falhadas de login.
    if (utilizador.bloqueado_ate && new Date(utilizador.bloqueado_ate).getTime() > Date.now()) {
      return res.status(429).json({ error: "Demasiadas tentativas. Tente novamente mais tarde." });
    }

    // Organizacao desactivada pela plataforma: ninguem dessa org entra.
    // O super-admin nao tem organizacao, por isso nao e afectado.
    if (utilizador.organizacao && utilizador.organizacao.activo === false) {
      return res.status(403).json({ error: "Organização desactivada. Contacte o suporte." });
    }

    // Conta de teste expirada: bloqueia tambem sessoes ja abertas com um token
    // ainda valido, para o fim do periodo de teste ser aplicado de imediato.
    if (!utilizador.super_admin && utilizador.organizacao_id) {
      try {
        if (await subscricaoHelper.testeExpirado(utilizador.organizacao_id)) {
          return res.status(403).json({
            error: "O período de teste terminou. Contacte o suporte para reactivar a conta.",
            teste_expirado: true,
          });
        }
      } catch (eTeste) {
        console.log(" Aviso: nao foi possivel verificar o periodo de teste:", eTeste.message);
      }
    }

    // Palavra-passe marcada para troca: so passa o perfil e a troca em si.
    // Assim a senha temporaria entregue ao utilizador deixa de dar acesso aos
    // dados ate ser substituida.
    if (utilizador.must_change_password) {
      var url = String(req.originalUrl || req.url || "").split("?")[0];
      var permitido = /^\/auth\/(profile|change-password)\/?$/.test(url);
      if (!permitido) {
        return res.status(403).json({
          error: "É necessário alterar a palavra-passe antes de continuar.",
          must_change_password: true,
        });
      }
    }

    // A conta da plataforma (super-admin) e os administradores gerais das
    // organizacoes sao obrigados a ter 2FA activo. Sem isso a sessao so serve
    // para ver o perfil, confirmar o email, configurar/activar o 2FA e alterar
    // a palavra-passe ou o email.
    if (exigir2fa(utilizador) && !utilizador.dois_fatores_activo) {
      var url2fa = String(req.originalUrl || req.url || "").split("?")[0];
      var permitido2fa = /^\/auth\/(profile|2fa\/(configurar|activar|email\/(iniciar|confirmar))|change-password|change-email|email\/reenviar-verificacao)\/?$/.test(url2fa);
      if (!permitido2fa) {
        return res.status(403).json({
          error: "Active a verificação em dois passos para continuar.",
          requer_configurar_2fa: true,
        });
      }
    }

    prepararUtilizador(utilizador);

    req.utilizador = utilizador;
    req.organizacao_id = utilizador.organizacao_id;
    next();
  } catch (e) {
    console.log("Erro no authenticate:", e.message);
    return res.status(500).json({ error: "Erro interno de autenticação" });
  }
};

// Como o authenticate, mas aceita o token tambem via ?token=... - usado
// pelas rotas de ficheiros, onde <img> e <a href> nao enviam o header
// Authorization.
var authenticateFlexivel = async (req, res, next) => {
  var header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    // O token no endereco (?token=) serve para <img> e <a href> abrirem um
    // ficheiro. So se aceita em leituras (GET/HEAD), nunca em escritas.
    var metodo = String(req.method || "GET").toUpperCase();
    var tokenQuery = req.query && req.query.token;
    if (tokenQuery && (metodo === "GET" || metodo === "HEAD")) {
      req.headers.authorization = "Bearer " + tokenQuery;
    }
  }
  return authenticate(req, res, next);
};

var authenticateOptional = async (req, res, next) => {
  try {
    var header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      req.utilizador = null;
      return next();
    }
    var token = header.split(" ")[1];
    try {
      var decoded = jwt.verify(token, process.env.SECRET, { algorithms: ["HS256"] });
      if (decoded && decoded.type === "refresh") {
        req.utilizador = null;
        return next();
      }
      var utilizador = await Utilizador.findByPk(decoded.id, {
        include: [
          { model: Perfil, as: "perfil" },
          { model: Perfil, as: "perfis_extra" },
          { model: Organizacao, as: "organizacao" },
        ],
      });
      var svTokenOpt = Number(decoded.sv) || 0;
      var svActualOpt = utilizador ? (Number(utilizador.sessao_versao) || 0) : 0;
      if (utilizador && svTokenOpt !== svActualOpt) utilizador = null;
      if (utilizador) prepararUtilizador(utilizador);
      req.utilizador = utilizador || null;
      req.organizacao_id = utilizador ? utilizador.organizacao_id : null;
    } catch (e) {
      req.utilizador = null;
    }
    next();
  } catch (e) {
    req.utilizador = null;
    next();
  }
};

module.exports = { authenticate, authenticateOptional, authenticateFlexivel };
