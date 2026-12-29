var { Subscricao, Plano } = require("../models");

// Regras unicas sobre a subscricao efetiva de uma organizacao.
// - Uma subscricao Paga activa manda sobre o periodo de Teste.
// - Um Teste so conta enquanto estiver Activo e a data_fim nao tiver passado.
// - Testes Expirados/Cancelados continuam a bloquear o acesso ate o suporte
//   reactivar (reactivarTeste volta a colocar estado "Activa" com nova data).
// As datas sao comparadas como YYYY-MM-DD no fuso local, tal como sao
// gravadas nas colunas DATEONLY.

var doisDigitos = function (n) {
  return String(n).padStart(2, "0");
};

var formatarLocal = function (d) {
  return d.getFullYear() + "-" + doisDigitos(d.getMonth() + 1) + "-" + doisDigitos(d.getDate());
};

var hojeLocal = function () {
  return formatarLocal(new Date());
};

var dataLocalISO = function (valor) {
  if (!valor) return "";
  if (typeof valor === "string") {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(valor.trim());
    return m ? m[1] + "-" + m[2] + "-" + m[3] : "";
  }
  if (valor instanceof Date && !isNaN(valor.getTime())) return formatarLocal(valor);
  return "";
};

var carregarSubscricoes = async function (organizacaoId, transaction) {
  if (!organizacaoId) return [];
  var opcoes = {
    where: { organizacao_id: organizacaoId },
    order: [["data_fim", "DESC"], ["createdAt", "DESC"]],
    include: [{ model: Plano, as: "plano" }],
  };
  if (transaction) opcoes.transaction = transaction;
  var subs = await Subscricao.findAll(opcoes);
  return Array.isArray(subs) ? subs : [];
};

var ordenarPorFim = function (subs) {
  return (subs || []).slice().sort(function (a, b) {
    return String(dataLocalISO(b.data_fim)).localeCompare(String(dataLocalISO(a.data_fim)));
  });
};

var escolherSubscricao = function (subs, hoje) {
  var ordenadas = ordenarPorFim(subs);
  var paga = null;
  var teste = null;
  ordenadas.forEach(function (s) {
    if (!s || s.estado !== "Activa") return;
    if (s.tipo === "Pago" && !paga) {
      paga = s;
    } else if (s.tipo === "Teste" && !teste) {
      var fim = dataLocalISO(s.data_fim);
      if (fim && fim >= hoje) teste = s;
    }
  });
  return paga || teste;
};

var temTesteBloqueado = function (subs, hoje) {
  var ordenadas = ordenarPorFim(subs);
  var teste = null;
  for (var i = 0; i < ordenadas.length; i++) {
    if (ordenadas[i] && ordenadas[i].tipo === "Teste") { teste = ordenadas[i]; break; }
  }
  if (!teste) return false;
  if (teste.estado === "Expirada" || teste.estado === "Cancelada") return true;
  if (teste.estado === "Activa") {
    var fim = dataLocalISO(teste.data_fim);
    return !fim || fim < hoje;
  }
  return false;
};

// Devolve a subscricao que define o plano atual da organizacao, ou null.
var subscricaoEfetiva = async function (organizacaoId, transaction) {
  var subs = await carregarSubscricoes(organizacaoId, transaction);
  return escolherSubscricao(subs, hojeLocal());
};

// Verdadeiro quando a conta de teste expirou (ou foi cancelada) e nao existe
// uma subscricao paga activa. Marca como "Expirada" um Teste Activo cuja data
// fim ja passou, para o estado ficar gravado.
var testeExpirado = async function (organizacaoId, transaction) {
  if (!organizacaoId) return false;
  var subs = await carregarSubscricoes(organizacaoId, transaction);
  var pagaActiva = subs.some(function (s) {
    return s && s.tipo === "Pago" && s.estado === "Activa";
  });
  if (pagaActiva) return false;

  var ordenadas = ordenarPorFim(subs);
  var teste = null;
  for (var i = 0; i < ordenadas.length; i++) {
    if (ordenadas[i] && ordenadas[i].tipo === "Teste") { teste = ordenadas[i]; break; }
  }
  if (!teste) return false;

  if (teste.estado === "Expirada" || teste.estado === "Cancelada") return true;
  if (teste.estado !== "Activa") return false;

  var hoje = hojeLocal();
  var fim = dataLocalISO(teste.data_fim);
  if (fim && fim >= hoje) return false;

  if (typeof teste.update === "function") {
    await teste.update({ estado: "Expirada" }, transaction ? { transaction: transaction } : undefined);
  }
  return true;
};

module.exports = {
  hojeLocal: hojeLocal,
  dataLocalISO: dataLocalISO,
  carregarSubscricoes: carregarSubscricoes,
  escolherSubscricao: escolherSubscricao,
  subscricaoEfetiva: subscricaoEfetiva,
  temTesteBloqueado: temTesteBloqueado,
  testeExpirado: testeExpirado,
};
