// Utilitarios partilhados pelos testes. Nao e um ficheiro de teste
// (nao termina em .test.js), por isso o node --test nao o executa.

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status: function (codigo) { this.statusCode = codigo; return this; },
    json: function (corpo) { this.body = corpo; return this; },
  };
}

function fakeReq(extra) {
  return Object.assign({
    body: {},
    params: {},
    query: {},
    headers: {},
    socket: {},
    utilizador: null,
    organizacao_id: null,
  }, extra || {});
}

// Substitui metodos de modelos/objetos durante um teste e repoe tudo no fim.
// lista = [[objeto, "metodo", funcao], ...]
function comStubs(lista, fn) {
  var restaurar = lista.map(function (item) {
    var obj = item[0], chave = item[1], valor = item[2];
    var tinhaPropria = Object.prototype.hasOwnProperty.call(obj, chave);
    var original = obj[chave];
    obj[chave] = valor;
    return function () {
      if (tinhaPropria) obj[chave] = original;
      else delete obj[chave];
    };
  });
  return Promise.resolve().then(fn).finally(function () {
    restaurar.reverse().forEach(function (r) { r(); });
  });
}

module.exports = { fakeRes: fakeRes, fakeReq: fakeReq, comStubs: comStubs };
