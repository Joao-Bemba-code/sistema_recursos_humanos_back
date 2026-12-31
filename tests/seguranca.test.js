var test = require("node:test");
var assert = require("node:assert/strict");
var { fakeRes, fakeReq, comStubs } = require("./helpersTestes");

process.env.SECRET = process.env.SECRET || "segredo-de-teste-com-mais-de-32-caracteres-1234567890";

var models = require("../models");
var { Utilizador, DispositivoConfiavel, Subscricao, Colaborador } = models;
var tf = require("../helpers/twoFactor");
var ev = require("../helpers/emailVerificacao");
var authController = require("../controllers/authController");
var userController = require("../controllers/userController");
var emailHelper = require("../helpers/email");
var { authenticate } = require("../protect/auth");

function userFake(extra) {
  var u = Object.assign({
    id: "u-1",
    nome_completo: "Ana Silva",
    email: "ana@org.ao",
    username: "ana",
    password: "hash",
    activo: true,
    bloqueado: false,
    super_admin: false,
    organizacao_id: "org-1",
    organizacao: { id: "org-1", activo: true },
    perfil: { id: "p1", nome: "Colaborador", nivel: 1, permissoes: {}, activo: true },
    perfis_extra: [],
    dois_fatores_activo: false,
    dois_fatores_segredo: null,
    dois_fatores_pendente: null,
    dois_fatores_pendente_em: null,
    dois_fatores_codigos: null,
    dois_fatores_activado_em: null,
    email_verificado: true,
    email_verificado_em: null,
    email_verificacao_obrigatoria: false,
    tentativas_login: 0,
    bloqueado_ate: null,
    must_change_password: false,
  }, extra || {});
  u.verificarPassword = async function (senha) { return senha === "Senha1234"; };
  u.__updates = [];
  u.update = async function (dados) {
    u.__updates.push(dados);
    Object.assign(u, dados);
    return u;
  };
  u.toJSON = function () { return Object.assign({}, u); };
  return u;
}

// ==================== HELPERS 2FA ====================

test("twoFactor: TOTP segue o vetor de teste RFC 6238 e valida janela de tempo", function () {
  var segredo = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(tf.gerarCodigo(segredo, 59000), "287082");
  assert.equal(tf.verificarCodigo(segredo, "287082", 59000), true);
  // 30 segundos depois ainda e aceite (janela +-1 passo).
  assert.equal(tf.verificarCodigo(segredo, "287082", 89000), true);
  // Muito depois ja nao.
  assert.equal(tf.verificarCodigo(segredo, "287082", 120000), false);
  assert.equal(tf.verificarCodigo(segredo, "000000", 59000), false);
  assert.equal(tf.verificarCodigo(segredo, "abc", 59000), false);
});

test("twoFactor: segredo e cifrado (AES-256-GCM) e nao volta em claro", function () {
  var segredo = tf.gerarSegredo();
  assert.match(segredo, /^[A-Z2-7]+$/);
  var cifrado = tf.encriptarSegredo(segredo);
  assert.notEqual(cifrado, segredo);
  assert.notEqual(cifrado.indexOf(segredo), 0);
  assert.equal(tf.desencriptarSegredo(cifrado), segredo);
  // Texto adulterado nao decifra.
  assert.equal(tf.desencriptarSegredo(cifrado.slice(0, -2) + "xx"), null);
});

test("twoFactor: codigos de recuperacao sao de uso unico", function () {
  var codigos = tf.gerarCodigosRecuperacao();
  assert.equal(codigos.length, 10);
  var hashes = tf.hashesDeCodigos(codigos);
  assert.equal(tf.contarCodigosRecuperacao(hashes), 10);
  assert.ok(hashes.indexOf(codigos[0]) === -1, "nao guardar o codigo em claro");
  var r1 = tf.usarCodigoRecuperacao(hashes, codigos[0]);
  assert.equal(r1.valido, true);
  assert.equal(tf.contarCodigosRecuperacao(r1.restantes), 9);
  // Reutilizar o mesmo codigo falha.
  var r2 = tf.usarCodigoRecuperacao(r1.restantes, codigos[0]);
  assert.equal(r2.valido, false);
  // Outro codigo continua a funcionar.
  var r3 = tf.usarCodigoRecuperacao(r1.restantes, codigos[3]);
  assert.equal(r3.valido, true);
});

test("twoFactor: desafio temporario e opaco, sem uid, de uso unico e separa ambitos", function () {
  var u = userFake();
  var org = tf.gerarDesafio2fa(u, "org");
  assert.match(org, /^[a-f0-9]{64}$/);
  assert.equal(org.indexOf(String(u.id)), -1, "o desafio nao pode conter o id do utilizador");
  assert.equal(u.dois_fatores_desafio_hash, tf.hashTokenDesafio(org));
  assert.notEqual(u.dois_fatores_desafio_hash, org);
  assert.equal(tf.desafioValido(u, org, "org"), true);
  assert.equal(tf.desafioValido(u, org, "plataforma"), false);
  assert.equal(tf.desafioValido(u, "invalido", "org"), false);

  var plat = tf.gerarDesafio2fa(u, "plataforma");
  assert.notEqual(plat, org);
  assert.equal(tf.desafioValido(u, plat, "plataforma"), true);
  assert.equal(tf.desafioValido(u, plat, "org"), false);

  // Expirado ou hash de outro utilizador nao serve.
  u.dois_fatores_desafio_expira = new Date(Date.now() - 1000);
  assert.equal(tf.desafioValido(u, plat, "plataforma"), false);

  var u2 = userFake({ id: "u-2" });
  tf.gerarDesafio2fa(u2, "org");
  var outro = tf.gerarDesafio2fa(userFake(), "org");
  assert.equal(tf.desafioValido(u2, outro, "org"), false);
});

test("twoFactor: token de dispositivo e aleatorio e guardado apenas como hash", function () {
  var a = tf.gerarTokenDispositivo();
  var b = tf.gerarTokenDispositivo();
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash.length, 64);
  assert.equal(a.hash, tf.hashTokenDispositivo(a.token));
  assert.notEqual(a.hash.indexOf(a.token), 0);
});

// ==================== VERIFICACAO DE EMAIL ====================

test("emailVerificacao: token de 64 hex, hash SHA-256 e link com o token", function () {
  var g = ev.gerarToken();
  assert.match(g.token, /^[a-f0-9]{64}$/);
  assert.equal(g.hash, ev.hashToken(g.token));
  assert.notEqual(g.hash, g.token);
  assert.ok(ev.linkVerificacao(g.token).indexOf(encodeURIComponent(g.token)) !== -1);
  assert.ok(ev.linkVerificacao(g.token).indexOf("/verificar-email") !== -1);
});

test("confirmarEmail valida token, confirma a conta e limpa o token", async function () {
  var g = ev.gerarToken();
  var u = userFake({
    email_verificado: false,
    email_verificacao_obrigatoria: true,
    token_verificacao_email: g.hash,
    token_verificacao_expira: new Date(Date.now() + 3600000),
  });
  await comStubs([
    [Utilizador, "findOne", async function (opcoes) {
      return opcoes.where.token_verificacao_email === g.hash ? u : null;
    }],
  ], async function () {
    var res = fakeRes();
    await authController.confirmarEmail(fakeReq({ body: { token: g.token } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(u.email_verificado, true);
    assert.equal(u.email_verificacao_obrigatoria, false);
    assert.equal(u.token_verificacao_email, null);
    assert.ok(u.email_verificado_em);
  });
});

test("confirmarEmail recusa token invalido ou expirado", async function () {
  var g = ev.gerarToken();
  var u = userFake({
    email_verificado: false,
    token_verificacao_email: g.hash,
    token_verificacao_expira: new Date(Date.now() - 1000),
  });
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
  ], async function () {
    var res = fakeRes();
    await authController.confirmarEmail(fakeReq({ body: { token: g.token } }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(u.email_verificado, false);

    var res2 = fakeRes();
    await authController.confirmarEmail(fakeReq({ body: { token: "curto" } }), res2);
    assert.equal(res2.statusCode, 400);
  });
});

// ==================== LOGIN COM EMAIL / 2FA ====================

test("login bloqueia conta nova com email por confirmar (obrigatorio)", async function () {
  var u = userFake({ email_verificado: false, email_verificacao_obrigatoria: true });
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.email_nao_verificado, true);
    assert.equal(res.body.token, undefined);
  });
});

test("login deixa entrar conta antiga (email opcional) mas sinaliza email_verificado=false", async function () {
  var u = userFake({ email_verificado: false, email_verificacao_obrigatoria: false });
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(typeof res.body.token, "string");
    assert.equal(res.body.utilizador.email_verificado, false);
  });
});

test("login com 2FA activo pede desafio quando o dispositivo nao e confiavel", async function () {
  var u = userFake({ dois_fatores_activo: true, dois_fatores_segredo: tf.encriptarSegredo(tf.gerarSegredo()) });
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
    [DispositivoConfiavel, "findOne", async function () { return null; }],
    [emailHelper, "enviar", async function () { return { enviado: false }; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.requer_2fa, true);
    assert.equal(typeof res.body.desafio, "string");
    assert.match(res.body.desafio, /^[a-f0-9]{64}$/);
    assert.equal(res.body.desafio.indexOf(String(u.id)), -1);
    assert.equal(res.body.token, undefined);
    assert.equal(tf.desafioValido(u, res.body.desafio, "org"), true);
    assert.equal(tf.desafioValido(u, res.body.desafio, "plataforma"), false);
    assert.equal(res.body.email_verificado, true);
    assert.equal(res.body.email_mascarado, "an***@org.ao");
  });
});

test("login com 2FA activo aceita dispositivo confiavel e emite sessao", async function () {
  var u = userFake({ dois_fatores_activo: true, dois_fatores_segredo: tf.encriptarSegredo(tf.gerarSegredo()) });
  var actualizouDispositivo = false;
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
    [Colaborador, "findOne", async function () { return null; }],
    [DispositivoConfiavel, "findOne", async function () {
      return { update: async function () { actualizouDispositivo = true; } };
    }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({
      body: { email: "ana@org.ao", password: "Senha1234", dispositivo_token: "token-confiado" },
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.requer_2fa, undefined);
    assert.equal(typeof res.body.token, "string");
    assert.equal(actualizouDispositivo, true);
  });
});

test("verificar2fa aceita codigo TOTP e emite sessao", async function () {
  var segredo = tf.gerarSegredo();
  var u = userFake({ dois_fatores_activo: true, dois_fatores_segredo: tf.encriptarSegredo(segredo) });
  var desafio = tf.gerarDesafio2fa(u, "org");
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.verificar2fa(fakeReq({
      body: { desafio: desafio, codigo: tf.gerarCodigo(segredo) },
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(typeof res.body.token, "string");
    assert.equal(res.body.utilizador.dois_fatores_activo, true);
    assert.equal(u.tentativas_login, 0);
  });
});

test("verificar2fa consome codigo de recuperacao e recusa reutilizacao", async function () {
  var segredo = tf.gerarSegredo();
  var codigos = tf.gerarCodigosRecuperacao();
  var u = userFake({
    dois_fatores_activo: true,
    dois_fatores_segredo: tf.encriptarSegredo(segredo),
    dois_fatores_codigos: tf.hashesDeCodigos(codigos),
  });
  var desafio = tf.gerarDesafio2fa(u, "org");
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafio, codigo: codigos[1] } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(tf.contarCodigosRecuperacao(u.dois_fatores_codigos), 9);

    var res2 = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafio, codigo: codigos[1] } }), res2);
    assert.equal(res2.statusCode, 400);
  });
});

test("verificar2fa recusa codigo errado e desafio de outro ambito", async function () {
  var segredo = tf.gerarSegredo();
  var u = userFake({ dois_fatores_activo: true, dois_fatores_segredo: tf.encriptarSegredo(segredo) });
  var desafioPlat = tf.gerarDesafio2fa(u, "plataforma");
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
  ], async function () {
    var res = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafioPlat, codigo: tf.gerarCodigo(segredo) } }), res);
    assert.equal(res.statusCode, 401);

    var desafioOk = tf.gerarDesafio2fa(u, "org");
    var res2 = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafioOk, codigo: "000000" } }), res2);
    assert.equal(res2.statusCode, 400);
  });
});

// ==================== CONFIGURAR / ACTIVAR / DESACTIVAR ====================

test("configurar2fa e activar2fa guardam segredo cifrado e devolvem codigos de recuperacao uma vez", async function () {
  var u = userFake();
  await comStubs([
    [Utilizador, "findByPk", async function () { return u; }],
    [DispositivoConfiavel, "destroy", async function () { return 0; }],
  ], async function () {
    var res = fakeRes();
    await authController.configurar2fa(fakeReq({ utilizador: { id: u.id } }), res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.segredo);
    assert.equal(res.body.otpauth.indexOf("otpauth://totp/"), 0);
    assert.ok(!u.dois_fatores_pendente || u.dois_fatores_pendente.indexOf(res.body.segredo) === -1);
    assert.ok(res.body.qr && res.body.qr.indexOf("data:image/png;base64,") === 0);

    var res2 = fakeRes();
    await authController.activar2fa(fakeReq({
      utilizador: { id: u.id },
      body: { codigo: tf.gerarCodigo(res.body.segredo) },
    }), res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(u.dois_fatores_activo, true);
    assert.equal(tf.desencriptarSegredo(u.dois_fatores_segredo), res.body.segredo);
    assert.equal(res2.body.codigos_recuperacao.length, 10);
    assert.equal(tf.contarCodigosRecuperacao(u.dois_fatores_codigos), 10);
    assert.equal(u.dois_fatores_pendente, null);
  });
});

test("activar2fa recusa codigo invalido e configuracao expirada", async function () {
  var u = userFake({
    dois_fatores_pendente: tf.encriptarSegredo(tf.gerarSegredo()),
    dois_fatores_pendente_em: new Date(Date.now() - 60 * 60 * 1000),
  });
  await comStubs([
    [Utilizador, "findByPk", async function () { return u; }],
  ], async function () {
    var res = fakeRes();
    await authController.activar2fa(fakeReq({ utilizador: { id: u.id }, body: { codigo: "123456" } }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(u.dois_fatores_activo, false);
  });
});

test("desativar2fa exige senha e codigo e e proibido para super-admin", async function () {
  var segredo = tf.gerarSegredo();
  var u = userFake({ dois_fatores_activo: true, dois_fatores_segredo: tf.encriptarSegredo(segredo) });
  var superU = userFake({ super_admin: true, dois_fatores_activo: true, dois_fatores_segredo: tf.encriptarSegredo(segredo) });
  await comStubs([
    [Utilizador, "findByPk", async function (id) { return id === "super" ? superU : u; }],
    [DispositivoConfiavel, "destroy", async function () { return 1; }],
  ], async function () {
    var resSuper = fakeRes();
    await authController.desativar2fa(fakeReq({
      utilizador: { id: "super" },
      body: { password: "Senha1234", codigo: tf.gerarCodigo(segredo) },
    }), resSuper);
    assert.equal(resSuper.statusCode, 403);
    assert.equal(superU.dois_fatores_activo, true);

    // Senha errada.
    var res1 = fakeRes();
    await authController.desativar2fa(fakeReq({
      utilizador: { id: u.id },
      body: { password: "errada", codigo: tf.gerarCodigo(segredo) },
    }), res1);
    assert.equal(res1.statusCode, 400);

    // Senha e codigo certos.
    var res2 = fakeRes();
    await authController.desativar2fa(fakeReq({
      utilizador: { id: u.id },
      body: { password: "Senha1234", codigo: tf.gerarCodigo(segredo) },
    }), res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(u.dois_fatores_activo, false);
    assert.equal(u.dois_fatores_segredo, null);
  });
});

// ==================== SUPER-ADMIN OBRIGADO A 2FA ====================

test("authenticate obriga super-admin sem 2FA a configurar antes de usar o painel", async function () {
  var superU = userFake({ super_admin: true, organizacao_id: null, organizacao: null, dois_fatores_activo: false });
  var token = authController.generateToken(superU);
  await comStubs([
    [Utilizador, "findByPk", async function () { return superU; }],
  ], async function () {
    var res = fakeRes();
    var nextChamado = false;
    await authenticate(
      fakeReq({ headers: { authorization: "Bearer " + token }, originalUrl: "/api/plataforma/resumo" }),
      res,
      function () { nextChamado = true; }
    );
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.requer_configurar_2fa, true);
    assert.equal(nextChamado, false);

    // Configurar/activar sao permitidos.
    var res2 = fakeRes();
    var next2 = false;
    await authenticate(
      fakeReq({ headers: { authorization: "Bearer " + token }, originalUrl: "/auth/2fa/configurar" }),
      res2,
      function () { next2 = true; }
    );
    assert.equal(next2, true);
    assert.equal(res2.statusCode, 200);

    // Com 2FA activo, o painel fica acessivel.
    superU.dois_fatores_activo = true;
    var res3 = fakeRes();
    var next3 = false;
    await authenticate(
      fakeReq({ headers: { authorization: "Bearer " + token }, originalUrl: "/api/plataforma/resumo" }),
      res3,
      function () { next3 = true; }
    );
    assert.equal(next3, true);
  });
});

// ==================== ADMIN: CONFIRMAR EMAIL / REPOR 2FA ====================

// ==================== OTP POR EMAIL (2FA) ====================

test("twoFactor: codigo OTP por email e aleatorio, com hash ligado ao utilizador", function () {
  var c1 = tf.gerarCodigoEmailOtp();
  assert.match(c1, /^\d{6}$/);
  var h = tf.hashCodigoEmailOtp(c1, "u-1");
  assert.equal(h.length, 64);
  assert.notEqual(h, c1);
  assert.equal(tf.verificarCodigoEmailOtp(c1, "u-1", h), true);
  assert.equal(tf.verificarCodigoEmailOtp(c1, "u-2", h), false);
  assert.equal(tf.verificarCodigoEmailOtp("000000" === c1 ? "111111" : "000000", "u-1", h), false);
  assert.equal(tf.hashCodigoEmailOtp(c1, "u-1"), h);
});

test("enviarCodigo2faEmail guarda hash, envia para o email confirmado e respeita cooldown", async function () {
  var u = userFake({ dois_fatores_activo: true, email_verificado: true, email: "ana@org.ao", dois_fatores_email_envio_em: null });
  var enviados = [];
  await comStubs([
    [Utilizador, "findByPk", async function () { return u; }],
    [Utilizador, "findOne", async function () { return u; }],
    [emailHelper, "enviar", async function (para, assunto, html, texto) {
      enviados.push({ para: para, assunto: assunto, html: html, texto: texto });
      return { enviado: true, mensagem: "ok" };
    }],
  ], async function () {
    var desafio = tf.gerarDesafio2fa(u, "org");
    var res = fakeRes();
    await authController.enviarCodigo2faEmail(fakeReq({ body: { desafio: desafio } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.enviado, true);
    assert.equal(res.body.email_mascarado, "an***@org.ao");
    assert.equal(enviados.length, 1);
    assert.equal(enviados[0].para, "ana@org.ao");
    var m = /(\d{6})/.exec(enviados[0].texto);
    assert.ok(m, "o email deve conter o codigo de 6 digitos");
    assert.equal(typeof u.dois_fatores_email_codigo, "string");
    assert.equal(u.dois_fatores_email_codigo.length, 64);
    assert.notEqual(u.dois_fatores_email_codigo, m[1]);
    assert.equal(tf.verificarCodigoEmailOtp(m[1], u.id, u.dois_fatores_email_codigo), true);
    assert.ok(new Date(u.dois_fatores_email_expira).getTime() > Date.now());
    assert.equal(u.dois_fatores_email_tentativas, 0);

    // Pedido imediato: cooldown de 60s, nao reenvia.
    var res2 = fakeRes();
    await authController.enviarCodigo2faEmail(fakeReq({ body: { desafio: desafio } }), res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.enviado, false);
    assert.ok(res2.body.aguarde_segundos > 0);
    assert.equal(enviados.length, 1);
  });

  // Email nao confirmado: nao envia codigo.
  var u2 = userFake({ dois_fatores_activo: true, email_verificado: false });
  var enviados2 = 0;
  await comStubs([
    [Utilizador, "findByPk", async function () { return u2; }],
    [Utilizador, "findOne", async function () { return u2; }],
    [emailHelper, "enviar", async function () { enviados2++; return { enviado: true }; }],
  ], async function () {
    var res = fakeRes();
    await authController.enviarCodigo2faEmail(fakeReq({ body: { desafio: tf.gerarDesafio2fa(u2, "org") } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.enviado, false);
    assert.equal(res.body.email_confirmado, false);
    assert.equal(enviados2, 0);
  });
});

test("verificar2fa aceita codigo OTP por email, apaga-o e limita tentativas", async function () {
  var codigo = "123456";
  var u = userFake({
    dois_fatores_activo: true,
    email_verificado: true,
    dois_fatores_email_codigo: tf.hashCodigoEmailOtp(codigo, "u-1"),
    dois_fatores_email_expira: new Date(Date.now() + 10 * 60 * 1000),
    dois_fatores_email_tentativas: 0,
  });
  var desafio = tf.gerarDesafio2fa(u, "org");
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [Subscricao, "findAll", async function () { return []; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafio, codigo: codigo } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(typeof res.body.token, "string");
    assert.equal(u.dois_fatores_email_codigo, null);
    assert.equal(u.dois_fatores_email_expira, null);
    assert.equal(u.dois_fatores_email_tentativas, 0);
  });

  // Codigo errado conta tentativa; ao chegar a 5 apaga o codigo.
  var uErr = userFake({
    dois_fatores_activo: true,
    email_verificado: true,
    dois_fatores_email_codigo: tf.hashCodigoEmailOtp(codigo, "u-1"),
    dois_fatores_email_expira: new Date(Date.now() + 10 * 60 * 1000),
    dois_fatores_email_tentativas: 0,
  });
  var desafioErr = tf.gerarDesafio2fa(uErr, "org");
  await comStubs([
    [Utilizador, "findOne", async function () { return uErr; }],
    [Subscricao, "findAll", async function () { return []; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafioErr, codigo: "000000" } }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(uErr.dois_fatores_email_tentativas, 1);
    uErr.dois_fatores_email_tentativas = 4;
    uErr.tentativas_login = 0;
    var res2 = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: desafioErr, codigo: "000000" } }), res2);
    assert.equal(res2.statusCode, 400);
    assert.equal(uErr.dois_fatores_email_codigo, null);
    assert.equal(uErr.dois_fatores_email_tentativas, 0);
  });

  // Codigo expirado e recusado.
  var uExp = userFake({
    dois_fatores_activo: true,
    dois_fatores_email_codigo: tf.hashCodigoEmailOtp(codigo, "u-1"),
    dois_fatores_email_expira: new Date(Date.now() - 1000),
  });
  await comStubs([
    [Utilizador, "findOne", async function () { return uExp; }],
    [Subscricao, "findAll", async function () { return []; }],
  ], async function () {
    var res = fakeRes();
    await authController.verificar2fa(fakeReq({ body: { desafio: tf.gerarDesafio2fa(uExp, "org"), codigo: codigo } }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(uExp.dois_fatores_email_codigo, null);
  });
});

// ==================== RECUPERAR / REDEFINIR PALAVRA-PASSE ====================

test("recuperarSenha so envia link para conta activa com email confirmado e guarda hash", async function () {
  var u = userFake({ email_verificado: true, activo: true, bloqueado: false });
  var enviados = [];
  await comStubs([
    [Utilizador, "findOne", async function () { return u; }],
    [emailHelper, "enviar", async function (para, assunto, html, texto) {
      enviados.push({ para: para, assunto: assunto, html: html, texto: texto });
      return { enviado: true, mensagem: "ok" };
    }],
  ], async function () {
    var res = fakeRes();
    await authController.recuperarSenha(fakeReq({ body: { email: "ana@org.ao" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(enviados.length, 1);
    assert.equal(enviados[0].para, "ana@org.ao");
    var m = /token=([a-f0-9]{64})/.exec(enviados[0].texto);
    assert.ok(m, "o email deve conter o link com token");
    assert.equal(u.token_recuperacao_hash, ev.hashTokenRecuperacao(m[1]));
    assert.notEqual(u.token_recuperacao_hash, m[1]);
    assert.ok(new Date(u.token_recuperacao_expira).getTime() > Date.now());

    // Novo pedido imediato: cooldown de 60s por conta, nao reenvia nem troca o token.
    var resCooldown = fakeRes();
    await authController.recuperarSenha(fakeReq({ body: { email: "ana@org.ao" } }), resCooldown);
    assert.equal(resCooldown.statusCode, 200);
    assert.equal(enviados.length, 1);
    assert.equal(u.token_recuperacao_hash, ev.hashTokenRecuperacao(m[1]));
  });

  // Email nao confirmado: resposta igual, sem enviar.
  var naoVerificado = userFake({ email_verificado: false });
  var envios = 0;
  await comStubs([
    [Utilizador, "findOne", async function () { return naoVerificado; }],
    [emailHelper, "enviar", async function () { envios++; return { enviado: true }; }],
  ], async function () {
    var res = fakeRes();
    await authController.recuperarSenha(fakeReq({ body: { email: "ana@org.ao" } }), res);
    assert.equal(res.statusCode, 200);
    assert.match(res.body.mensagem, /Se o e-mail pertencer/);
    assert.equal(envios, 0);
    assert.equal(naoVerificado.token_recuperacao_hash, undefined);
  });
});

test("redefinirSenha valida token, forca da senha e limpa tokens/dispositivos", async function () {
  var gerado = ev.gerarTokenRecuperacao();
  var u = userFake({
    token_recuperacao_hash: gerado.hash,
    token_recuperacao_expira: new Date(Date.now() + 30 * 60 * 1000),
    dois_fatores_email_codigo: "abc",
    dois_fatores_desafio_hash: "desafio-antigo",
    sessao_versao: 2,
  });
  var dispositivosRemovidos = 0;
  await comStubs([
    [Utilizador, "findOne", async function (opcoes) {
      return opcoes && opcoes.where && opcoes.where.token_recuperacao_hash === gerado.hash ? u : null;
    }],
    [DispositivoConfiavel, "destroy", async function () { dispositivosRemovidos++; return 1; }],
  ], async function () {
    // Senha fraca.
    var r1 = fakeRes();
    await authController.redefinirSenha(fakeReq({ body: { token: gerado.token, password: "123" } }), r1);
    assert.equal(r1.statusCode, 400);
    assert.equal(u.password, "hash");

    // Token invalido.
    var r2 = fakeRes();
    await authController.redefinirSenha(fakeReq({ body: { token: "a".repeat(64), password: "NovaSenha123" } }), r2);
    assert.equal(r2.statusCode, 400);

    // Token valido.
    var r3 = fakeRes();
    await authController.redefinirSenha(fakeReq({ body: { token: gerado.token, password: "NovaSenha123" } }), r3);
    assert.equal(r3.statusCode, 200);
    assert.equal(u.password, "NovaSenha123");
    assert.equal(u.token_recuperacao_hash, null);
    assert.equal(u.token_recuperacao_expira, null);
    assert.equal(u.must_change_password, false);
    assert.equal(u.tentativas_login, 0);
    assert.equal(u.bloqueado_ate, null);
    assert.equal(u.dois_fatores_email_codigo, null);
    assert.equal(u.dois_fatores_desafio_hash, null);
    assert.equal(u.sessao_versao, 3);
    assert.equal(dispositivosRemovidos, 1);
  });

  // Token expirado.
  var expirado = ev.gerarTokenRecuperacao();
  var uExp = userFake({
    token_recuperacao_hash: expirado.hash,
    token_recuperacao_expira: new Date(Date.now() - 1000),
  });
  await comStubs([
    [Utilizador, "findOne", async function () { return uExp; }],
  ], async function () {
    var r = fakeRes();
    await authController.redefinirSenha(fakeReq({ body: { token: expirado.token, password: "NovaSenha123" } }), r);
    assert.equal(r.statusCode, 400);
    assert.equal(uExp.token_recuperacao_hash, null);
  });
});

test("userController.verificarEmail e repor2fa actualizam a conta da organizacao", async function () {
  var alvo = userFake({
    id: "alvo-1",
    email_verificado: false,
    email_verificacao_obrigatoria: true,
    dois_fatores_activo: true,
    dois_fatores_segredo: "v1.x.y.z",
    dois_fatores_codigos: "[]",
  });
  var admin = {
    id: "admin-1",
    organizacao_id: "org-1",
    super_admin: false,
    perfil: { id: "p-admin", nome: "Administrador Geral", nivel: 4, permissoes: {}, activo: true },
    perfis_extra: [],
  };
  await comStubs([
    [Utilizador, "findOne", async function () { return alvo; }],
    [DispositivoConfiavel, "destroy", async function () { return 1; }],
  ], async function () {
    var res = fakeRes();
    await userController.verificarEmail(fakeReq({
      utilizador: admin, params: { id: alvo.id }, body: { verificado: true },
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(alvo.email_verificado, true);
    assert.equal(alvo.email_verificacao_obrigatoria, false);

    var res2 = fakeRes();
    await userController.verificarEmail(fakeReq({
      utilizador: admin, params: { id: alvo.id }, body: { verificado: false },
    }), res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(alvo.email_verificado, false);
    assert.equal(alvo.email_verificacao_obrigatoria, true);

    var res3 = fakeRes();
    await userController.repor2fa(fakeReq({ utilizador: admin, params: { id: alvo.id } }), res3);
    assert.equal(res3.statusCode, 200);
    assert.equal(alvo.dois_fatores_activo, false);
    assert.equal(alvo.dois_fatores_segredo, null);
    assert.equal(alvo.dois_fatores_codigos, null);
    assert.equal(alvo.sessao_versao, 1);
  });
});

// ==================== ENDURECIMENTO DE SESSOES E CABECALHOS ====================

test("authenticate rejeita token de sessao de versao antiga", async function () {
  var u = userFake({ super_admin: true, organizacao_id: null, organizacao: null, dois_fatores_activo: true });
  var token = authController.generateToken(u);
  u.sessao_versao = 1; // simula troca de senha/reposicao de 2FA
  await comStubs([
    [Utilizador, "findByPk", async function () { return u; }],
  ], async function () {
    var res = fakeRes();
    var nextChamado = false;
    await authenticate(
      fakeReq({ headers: { authorization: "Bearer " + token }, originalUrl: "/api/plataforma/resumo" }),
      res,
      function () { nextChamado = true; }
    );
    assert.equal(res.statusCode, 401);
    assert.equal(nextChamado, false);
  });
});

test("changePassword invalida sessoes antigas e devolve token novo", async function () {
  var jwt = require("jsonwebtoken");
  var u = userFake({ sessao_versao: 1, dois_fatores_desafio_hash: "antigo" });
  await comStubs([
    [Utilizador, "findByPk", async function () { return u; }],
    [DispositivoConfiavel, "destroy", async function () { return 1; }],
  ], async function () {
    var res = fakeRes();
    await authController.changePassword(fakeReq({
      utilizador: { id: u.id },
      body: { password_atual: "Senha1234", password_nova: "NovaSenha123" },
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(u.password, "NovaSenha123");
    assert.equal(u.sessao_versao, 2);
    assert.equal(u.dois_fatores_desafio_hash, null);
    assert.equal(u.token_recuperacao_hash, null);
    var decoded = jwt.verify(res.body.token, process.env.SECRET);
    assert.equal(decoded.sv, 2);
    assert.equal(decoded.id, u.id);
  });
});

test("email helper limpa cabecalhos e recusa enderecos invalidos", async function () {
  assert.equal(emailHelper.limparCabecalho("Assunto\r\nBcc: outro@evil.ao"), "Assunto Bcc: outro@evil.ao");
  assert.equal(emailHelper.emailValido("ana@org.ao"), true);
  assert.equal(emailHelper.emailValido("ana@org.ao\r\nBcc: x@y.ao"), false);
  assert.equal(emailHelper.emailValido("sem-arroba"), false);
  var enviado = false;
  await comStubs([
    [emailHelper, "configurado", function () { return true; }],
  ], async function () {
    var r = await emailHelper.enviar("ana@org.ao\r\nBcc: x@y.ao", "Assunto", "<p>oi</p>", "oi");
    enviado = r.enviado;
    assert.equal(enviado, false);
  });
});
