var { MODULOS_SISTEMA } = require("./rbac");
var {
  carregarSubscricoes,
  escolherSubscricao,
  temTesteBloqueado,
  hojeLocal,
} = require("../helpers/subscricao");

var CHAVES = MODULOS_SISTEMA.map(function (m) { return m.chave; });
var NOMES = {};
MODULOS_SISTEMA.forEach(function (m) { NOMES[m.chave] = m.nome; });

var normalizarModulos = function (valor) {
  if (typeof valor === "string") {
    try { valor = JSON.parse(valor); } catch (e) { valor = null; }
  }
  if (!Array.isArray(valor)) return [];
  var out = [];
  valor.forEach(function (chave) {
    var c = String(chave || "").trim();
    if (CHAVES.indexOf(c) !== -1 && out.indexOf(c) === -1) out.push(c);
  });
  return out;
};

// Devolve null quando nao ha restricao (sem subscricao/plano, ou plano sem
// modulos marcados = todos os modulos). Caso contrario devolve as chaves dos
// modulos incluidos no plano activo da organizacao. Um teste expirado ou
// cancelado sem subscricao paga activa nao liberta modulos (devolve []).
var modulosDoPlano = async function (organizacao_id) {
  if (!organizacao_id) return null;
  try {
    var subs = await carregarSubscricoes(organizacao_id);
    var hoje = hojeLocal();
    var sub = escolherSubscricao(subs, hoje);
    if (!sub) {
      if (temTesteBloqueado(subs, hoje)) return [];
      return null;
    }
    if (!sub.plano) return null;
    var mods = normalizarModulos(sub.plano.modulos);
    if (mods.length === 0) return null;
    return mods;
  } catch (e) {
    return null;
  }
};

// Middleware: bloqueia rotas de modulos que nao fazem parte do plano da
// organizacao do utilizador. O super-admin da plataforma nunca e afectado.
var exigirModuloPlano = function (modulo) {
  return async function (req, res, next) {
    try {
      var utilizador = req.utilizador;
      if (!utilizador || utilizador.super_admin) return next();
      var orgId = utilizador.organizacao_id || req.organizacao_id;
      var mods = await modulosDoPlano(orgId);
      if (mods && mods.indexOf(modulo) === -1) {
        return res.status(403).json({
          error: "O módulo '" + (NOMES[modulo] || modulo) + "' não está incluído no plano da sua organização.",
          modulo_plano_necessario: modulo,
        });
      }
      return next();
    } catch (e) {
      return next();
    }
  };
};

module.exports = { modulosDoPlano, exigirModuloPlano, normalizarModulos };
