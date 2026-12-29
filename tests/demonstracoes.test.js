var test = require("node:test");
var assert = require("node:assert/strict");
var { fakeRes, fakeReq, comStubs } = require("./helpersTestes");

process.env.SECRET = process.env.SECRET || "segredo-de-teste-com-mais-de-32-caracteres-1234567890";

var models = require("../models");
var {
  sequelize, PedidoDemonstracao, Subscricao, Plano, Organizacao,
  Utilizador, Perfil, LogAuditoria,
} = models;
var plataformaController = require("../controllers/plataformaController");
var publicoController = require("../controllers/publicoController");
var email = require("../helpers/email");

function novoPedido(extra) {
  var pedido = Object.assign({
    id: "ped-1",
    nome: "Ana Costa",
    empresa: "Empresa Demo Lda",
    email: "ana@demo.ao",
    telefone: "923000000",
    mensagem: "Queremos conhecer o sistema de RH.",
    estado: "Novo",
    updates: [],
    update: async function (dados) {
      pedido.updates.push(dados);
      Object.assign(pedido, dados);
      return pedido;
    },
  }, extra || {});
  return pedido;
}

function txFake(estado) {
  return {
    LOCK: { UPDATE: "UPDATE" },
    commit: async function () { estado.commit++; },
    rollback: async function () { estado.rollback++; },
  };
}

async function executarConversao(opcoes) {
  opcoes = opcoes || {};
  var estado = {
    commit: 0, rollback: 0, pedido: opcoes.pedido === undefined ? novoPedido() : opcoes.pedido,
    plano: opcoes.plano === undefined
      ? { id: "plano-teste", nome: "Teste (7 dias)", duracao_dias: 7, modulos: null }
      : opcoes.plano,
    subscricao: null, org: null, admin: null, emailEnviado: null, planoConsulta: null,
    emailExistente: opcoes.emailExistente || null, orgExistente: opcoes.orgExistente || null,
    subExistente: opcoes.subExistente || null, res: null,
  };
  var tx = txFake(estado);
  await comStubs([
    [sequelize, "transaction", async function () { return tx; }],
    [PedidoDemonstracao, "findByPk", async function () { return estado.pedido; }],
    [Subscricao, "findOne", async function () { return estado.subExistente; }],
    [Plano, "findOne", async function (consulta) { estado.planoConsulta = consulta; return estado.plano; }],
    [Utilizador, "findOne", async function (consulta) {
      var where = consulta && consulta.where ? consulta.where : {};
      if (where.email) return estado.emailExistente;
      return null;
    }],
    [Organizacao, "findOne", async function () { return estado.orgExistente; }],
    [Perfil, "findOne", async function () { return { id: "perfil-admin", nome: "Administrador Geral", nivel: 4 }; }],
    [Perfil, "create", async function (dados) { return Object.assign({ id: "perfil-admin" }, dados); }],
    [Organizacao, "create", async function (dados) { estado.org = Object.assign({ id: "org-nova" }, dados); return estado.org; }],
    [Utilizador, "create", async function (dados) {
      estado.admin = Object.assign({ id: "user-admin" }, dados);
      return estado.admin;
    }],
    [Subscricao, "create", async function (dados) { estado.subscricao = Object.assign({ id: "sub-1" }, dados); return estado.subscricao; }],
    [LogAuditoria, "create", async function () { return {}; }],
    [email, "enviarCredenciaisDemo", async function (dados) { estado.emailEnviado = dados; return { enviado: false, motivo: "SMTP nao configurado" }; }],
  ], async function () {
    var res = fakeRes();
    await plataformaController.converterDemonstracao(
      fakeReq({ params: { id: "ped-1" }, body: opcoes.body || {}, utilizador: { id: "super", super_admin: true } }),
      res
    );
    estado.res = res;
  });
  return estado;
}

test("pedido publico de demonstracao valida consentimento e cria estado Novo", async function () {
  var criado = null;
  await comStubs([
    [PedidoDemonstracao, "create", async function (dados) { criado = dados; return { id: "ped-novo", dados: dados }; }],
  ], async function () {
    var base = {
      nome: "Ana Costa", empresa: "Empresa Demo", email: "ANA@DEMO.AO",
      telefone: "923000000", mensagem: "Preciso de uma demonstracao.", origem: "landing",
    };

    var resSemConsentimento = fakeRes();
    await publicoController.criarPedidoDemonstracao(fakeReq({ body: Object.assign({}, base, { consentimento: false }) }), resSemConsentimento);
    assert.equal(resSemConsentimento.statusCode, 400);
    assert.equal(criado, null);

    var resValido = fakeRes();
    await publicoController.criarPedidoDemonstracao(fakeReq({ body: Object.assign({}, base, { consentimento: true }) }), resValido);
    assert.equal(resValido.statusCode, 201);
    assert.equal(resValido.body.ok, true);
    assert.equal(criado.estado, "Novo");
    assert.equal(criado.email, "ana@demo.ao");
    assert.equal(criado.consentimento, true);
  });
});

test("converter demonstracao sem plano usa o plano padrao de teste e cria subscricao ligada", async function () {
  var r = await executarConversao();
  assert.equal(r.res.statusCode, 201);
  assert.equal(r.commit, 1);
  assert.equal(r.rollback, 0);
  assert.equal(r.pedido.estado, "Convertido");
  assert.equal(r.subscricao.plano_id, "plano-teste");
  assert.equal(r.subscricao.tipo, "Teste");
  assert.equal(r.subscricao.estado, "Activa");
  assert.equal(r.subscricao.organizacao_id, "org-nova");
  assert.equal(r.subscricao.pedido_demonstracao_id, "ped-1");
  assert.equal(r.admin.organizacao_id, "org-nova");
  assert.equal(r.admin.must_change_password, true);
  assert.equal(r.planoConsulta.where.nome, "Teste (7 dias)");
  assert.equal(r.emailEnviado.email, "ana@demo.ao");
  assert.equal(r.emailEnviado.dias, 7);
  assert.ok(r.res.body.dados.password_temporaria);
});

test("converter demonstracao sem plano padrao ativo e sem plano escolhido e recusado", async function () {
  var r = await executarConversao({ plano: null });
  assert.equal(r.res.statusCode, 400);
  assert.match(r.res.body.error, /plano de teste padrão não está disponível/);
  assert.equal(r.commit, 0);
  assert.equal(r.rollback, 1);
  assert.equal(r.subscricao, null);
  assert.equal(r.org, null);
  assert.equal(r.pedido.estado, "Novo");
});

test("converter demonstracao com plano escolhido valida plano, duracao e email", async function () {
  var r = await executarConversao({
    plano: { id: "plano-prof", nome: "Profissional", duracao_dias: 30, modulos: ["colaboradores"] },
    body: { plano_id: "plano-prof" },
  });
  assert.equal(r.res.statusCode, 201);
  assert.equal(r.planoConsulta.where.id, "plano-prof");
  assert.equal(r.planoConsulta.where.activo, true);
  assert.equal(r.subscricao.plano_id, "plano-prof");
  assert.equal(r.emailEnviado.dias, 30);

  var rManual = await executarConversao({
    plano: { id: "plano-prof", nome: "Profissional", duracao_dias: 30, modulos: ["colaboradores"] },
    body: { plano_id: "plano-prof", dias: 10 },
  });
  assert.equal(rManual.res.statusCode, 201);
  assert.equal(rManual.emailEnviado.dias, 10);

  var rSemEmail = await executarConversao({
    pedido: novoPedido({ email: "invalido" }),
  });
  assert.equal(rSemEmail.res.statusCode, 400);
  assert.equal(rSemEmail.commit, 0);
  assert.equal(rSemEmail.rollback, 1);
});

test("converter demonstracao bloqueia pedidos ja convertidos, fechados ou com conta duplicada", async function () {
  var convertido = await executarConversao({ pedido: novoPedido({ estado: "Convertido" }) });
  assert.equal(convertido.res.statusCode, 409);
  assert.equal(convertido.commit, 0);

  var fechado = await executarConversao({ pedido: novoPedido({ estado: "Fechado" }) });
  assert.equal(fechado.res.statusCode, 400);
  assert.equal(fechado.commit, 0);

  var inexistente = await executarConversao({ pedido: null });
  assert.equal(inexistente.res.statusCode, 404);

  var subDuplicada = await executarConversao({ subExistente: { id: "sub-antiga" } });
  assert.equal(subDuplicada.res.statusCode, 409);
  assert.equal(subDuplicada.commit, 0);

  var emailDuplicado = await executarConversao({ emailExistente: { id: "u-outro" } });
  assert.equal(emailDuplicado.res.statusCode, 409);
  assert.equal(emailDuplicado.commit, 0);
  assert.equal(emailDuplicado.rollback, 1);
});

test("actualizar estado de demonstracao respeita estados validos e bloqueia Convertido", async function () {
  var pedido = novoPedido({ estado: "Novo" });
  var estado = { commit: 0, rollback: 0 };
  var tx = txFake(estado);
  await comStubs([
    [sequelize, "transaction", async function () { return tx; }],
    [PedidoDemonstracao, "findByPk", async function () { return pedido; }],
  ], async function () {
    var resInvalido = fakeRes();
    await plataformaController.actualizarDemonstracao(fakeReq({ params: { id: "ped-1" }, body: { estado: "Outro" } }), resInvalido);
    assert.equal(resInvalido.statusCode, 400);

    var resConvertido = fakeRes();
    await plataformaController.actualizarDemonstracao(fakeReq({ params: { id: "ped-1" }, body: { estado: "Convertido" } }), resConvertido);
    assert.equal(resConvertido.statusCode, 400);

    var resOk = fakeRes();
    await plataformaController.actualizarDemonstracao(fakeReq({ params: { id: "ped-1" }, body: { estado: "Contactado" } }), resOk);
    assert.equal(resOk.statusCode, 200);
    assert.equal(pedido.estado, "Contactado");

    pedido.estado = "Convertido";
    var resBloqueado = fakeRes();
    await plataformaController.actualizarDemonstracao(fakeReq({ params: { id: "ped-1" }, body: { estado: "Fechado" } }), resBloqueado);
    assert.equal(resBloqueado.statusCode, 409);
    assert.equal(pedido.estado, "Convertido");
  });
});

test("reactivar teste exige subscricao de teste e reactiva organizacao e administrador", async function () {
  var pedido = novoPedido({ estado: "Convertido" });
  var estado = { commit: 0, rollback: 0 };
  var tx = txFake(estado);
  var updatesSub = [];
  var updatesOrg = [];
  var updatesAdmin = [];
  var sub = Object.assign({
    id: "sub-1", organizacao_id: "org-1", plano_id: "plano-teste", tipo: "Teste", estado: "Expirada",
    data_inicio: "2026-01-01", data_fim: "2026-01-08",
    update: async function (dados, o) { updatesSub.push({ dados: dados, opcoes: o }); Object.assign(sub, dados); return sub; },
  });
  var admin = {
    id: "u-admin", activo: false, bloqueado: true, tentativas_login: 3,
    update: async function (dados) { updatesAdmin.push(dados); Object.assign(admin, dados); return admin; },
  };
  await comStubs([
    [sequelize, "transaction", async function () { return tx; }],
    [PedidoDemonstracao, "findByPk", async function () { return pedido; }],
    [Subscricao, "findOne", async function () { return sub; }],
    [Plano, "findByPk", async function () { return { id: "plano-teste", duracao_dias: 7 }; }],
    [Organizacao, "update", async function (dados, o) { updatesOrg.push({ dados: dados, opcoes: o }); return [1]; }],
    [Utilizador, "findOne", async function () { return admin; }],
    [LogAuditoria, "create", async function () { return {}; }],
  ], async function () {
    var res = fakeRes();
    await plataformaController.reactivarTeste(
      fakeReq({ params: { id: "ped-1" }, body: { dias: 10 }, utilizador: { id: "super", super_admin: true } }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(sub.estado, "Activa");
    assert.equal(updatesSub[0].dados.estado, "Activa");
    assert.equal(updatesOrg[0].dados.activo, true);
    assert.equal(updatesOrg[0].opcoes.where.id, "org-1");
    assert.equal(updatesAdmin[0].activo, true);
    assert.equal(updatesAdmin[0].bloqueado, false);

    sub.tipo = "Pago";
    var resPago = fakeRes();
    await plataformaController.reactivarTeste(fakeReq({ params: { id: "ped-1" }, body: {} }), resPago);
    assert.equal(resPago.statusCode, 400);
  });
});

test("reenviar credenciais gera nova senha apenas para o administrador da organizacao", async function () {
  var pedido = novoPedido({ estado: "Convertido" });
  var estado = { commit: 0, rollback: 0 };
  var tx = txFake(estado);
  var consultaAdmin = null;
  var updates = [];
  var admin = {
    id: "u-admin", nome_completo: "Ana Costa", email: "ana@demo.ao",
    update: async function (dados) { updates.push(dados); return admin; },
  };
  var sub = { id: "sub-1", organizacao_id: "org-1", data_inicio: "2026-01-01", data_fim: "2026-01-08" };
  var enviado = null;
  await comStubs([
    [sequelize, "transaction", async function () { return tx; }],
    [PedidoDemonstracao, "findByPk", async function () { return pedido; }],
    [Subscricao, "findOne", async function () { return sub; }],
    [Utilizador, "findOne", async function (consulta) { consultaAdmin = consulta; return admin; }],
    [LogAuditoria, "create", async function () { return {}; }],
    [email, "enviarCredenciaisDemo", async function (dados) { enviado = dados; return { enviado: false }; }],
  ], async function () {
    var res = fakeRes();
    await plataformaController.reenviarCredenciais(
      fakeReq({ params: { id: "ped-1" }, body: {}, utilizador: { id: "super", super_admin: true } }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(consultaAdmin.where.organizacao_id, "org-1");
    assert.equal(consultaAdmin.where.super_admin, false);
    assert.deepEqual(consultaAdmin.order, [["createdAt", "ASC"]]);
    assert.equal(updates[0].must_change_password, true);
    assert.equal(updates[0].bloqueado, false);
    assert.equal(enviado.email, "ana@demo.ao");
    assert.equal(enviado.dias, 7);
    assert.ok(res.body.dados.password_temporaria);
  });
});
