var { ChaveApi, Organizacao } = require("../models");
var chaves = require("../helpers/integracaoChaves");

// Autenticacao das rotas de integracao por chave de API.
// A chave pode vir no cabecalho "X-API-Key" ou "Authorization: Bearer sghr_...".
// A organizacao e SEMPRE a dona da chave (nunca a do corpo/query do pedido).

function extrairChave(req) {
  var headers = (req && req.headers) || {};
  var valor = headers["x-api-key"] || headers["authorization"] || "";
  valor = String(valor || "").trim();
  if (/^Bearer\s+/i.test(valor)) valor = valor.replace(/^Bearer\s+/i, "").trim();
  return valor;
}

function autenticarChaveApi(scopeNecessario) {
  return async function (req, res, next) {
    try {
      var valor = extrairChave(req);
      var prefixo = chaves.prefixoDe(valor);
      if (!prefixo) {
        return res.status(401).json({ error: "Chave de API em falta ou invalida" });
      }

      var registo = await ChaveApi.findOne({
        where: { prefixo: prefixo },
        include: [{ model: Organizacao, as: "organizacao", attributes: ["id", "nome"], required: false }],
      });
      var hashRecebido = chaves.hashChave(valor);
      if (!registo || !chaves.compararHashSeguro(hashRecebido, registo.hash_chave)) {
        return res.status(401).json({ error: "Chave de API invalida" });
      }

      var estado = chaves.estadoChave(registo);
      if (estado === "revogada") {
        return res.status(401).json({ error: "Chave de API revogada" });
      }
      if (estado === "expirada") {
        return res.status(401).json({ error: "Chave de API expirada" });
      }
      if (scopeNecessario && !chaves.temScope(registo, scopeNecessario)) {
        return res.status(403).json({ error: "Chave de API sem permissao para este recurso" });
      }

      req.chaveApi = registo;
      req.organizacao_id = registo.organizacao_id;

      // Registo de ultima utilizacao (no maximo uma escrita por minuto por chave).
      var agora = new Date();
      var ultima = registo.ultima_utilizacao_em ? new Date(registo.ultima_utilizacao_em).getTime() : 0;
      if (!ultima || agora.getTime() - ultima > 60000) {
        try {
          Promise.resolve(registo.update({ ultima_utilizacao_em: agora })).catch(function () {});
        } catch (e) { /* nunca bloquear o pedido por causa do registo */ }
      }

      return next();
    } catch (e) {
      console.log("Erro ao validar chave de API:", e.message);
      return res.status(500).json({ error: "Erro ao validar a chave de API" });
    }
  };
}

module.exports = { autenticarChaveApi, extrairChave };
