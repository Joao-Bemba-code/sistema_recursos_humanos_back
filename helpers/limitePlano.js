var { Utilizador } = require("../models");
var { subscricaoEfetiva } = require("./subscricao");

// Limite de utilizadores do plano activo da organizacao (se existir).
// Devolve a mensagem de erro quando o limite foi atingido, ou null.
var verificarLimitePlano = async function (organizacaoId, transaction) {
  if (!organizacaoId) return null;
  var sub = await subscricaoEfetiva(organizacaoId, transaction);
  var max = sub && sub.plano ? parseInt(sub.plano.max_utilizadores, 10) : 0;
  if (!max || max < 1) return null;
  var total = await Utilizador.count(Object.assign({ where: { organizacao_id: organizacaoId, super_admin: false } }, transaction ? { transaction: transaction } : {}));
  if (total >= max) {
    return "Limite de " + max + " utilizador(es) do plano '" + (sub.plano.nome || "actual") + "' atingido. Active um plano superior para adicionar mais contas.";
  }
  return null;
};

module.exports = { verificarLimitePlano };
