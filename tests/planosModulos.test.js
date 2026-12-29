var test = require("node:test");
var assert = require("node:assert/strict");
var { fakeRes, fakeReq, comStubs } = require("./helpersTestes");

process.env.SECRET = process.env.SECRET || "segredo-de-teste-com-mais-de-32-caracteres-1234567890";

var models = require("../models");
var { Plano, Subscricao, Organizacao, Utilizador, Perfil, Colaborador, LogAuditoria, sequelize } = models;

var planoController = require("../controllers/planoController");
var publicoController = require("../controllers/publicoController");
var authController = require("../controllers/authController");
var userController = require("../controllers/userController");
var { modulosDoPlano, exigirModuloPlano, normalizarModulos } = require("../protect/planoModulos");
var { MODULOS_SISTEMA } = require("../protect/rbac");

function utilizadorFake(extra) {
  var base = Object.assign({
    id: "u-1",
    nome_completo: "Ana Silva",
    email: "ana@org.ao",
    username: "ana",
    password: "hash-secreto",
    token_reset: "reset-secreto",
    token_reset_expira: new Date(),
    activo: true,
    bloqueado: false,
    super_admin: false,
    organizacao_id: "org-1",
    organizacao: { id: "org-1", activo: true },
    perfil: {
      id: "perfil-1",
      nome: "Colaborador",
      descricao: "",
      nivel: 1,
      activo: true,
      permissoes: { colaboradores: ["read"] },
    },
    perfis_extra: [],
  }, extra || {});
  base.toJSON = function () {
    return {
      id: base.id,
      nome_completo: base.nome_completo,
      email: base.email,
      username: base.username,
      password: base.password,
      token_reset: base.token_reset,
      activo: base.activo,
      super_admin: base.super_admin,
      organizacao_id: base.organizacao_id,
      organizacao: base.organizacao,
      perfil: Object.assign({}, base.perfil),
      perfis_extra: base.perfis_extra.slice(),
    };
  };
  if (!base.verificarPassword) {
    base.verificarPassword = async function (senha) { return senha === "Senha1234"; };
  }
  if (!base.update) {
    base.update = async function (dados) { Object.assign(base, dados); return base; };
  }
  return base;
}

function subscricaoCom(modulos, extra) {
  return Object.assign({
    tipo: "Teste",
    estado: "Activa",
    data_fim: "2099-12-31",
    plano: { nome: "Plano Teste", modulos: modulos },
  }, extra || {});
}

// ==================== NORMALIZACAO DE MODULOS ====================

test("normalizarModulos aceita apenas modulos conhecidos, sem duplicados", function () {
  assert.deepEqual(
    normalizarModulos(["colaboradores", "assiduidade", "colaboradores", "creditos", "inventado", null, "  ferias  "]),
    ["colaboradores", "assiduidade", "ferias"]
  );
  assert.deepEqual(normalizarModulos('["formacao","x","formacao"]'), ["formacao"]);
  assert.deepEqual(normalizarModulos(null), []);
  assert.deepEqual(normalizarModulos({}), []);
  assert.equal(MODULOS_SISTEMA.length, 19);
  assert.equal(MODULOS_SISTEMA.some(function (m) { return m.chave === "creditos"; }), false);
});

// ==================== PLANOS (CRUD / NORMALIZACAO) ====================

test("criar plano guarda exatamente max_utilizadores e modulos configurados", async function () {
  var capturado = null;
  await comStubs([
    [Plano, "create", async function (dados) { capturado = dados; return Object.assign({ id: "plano-1" }, dados); }],
    [Plano, "update", async function () { return [0]; }],
    [LogAuditoria, "create", async function () { return {}; }],
  ], async function () {
    var res = fakeRes();
    await planoController.criar(fakeReq({
      body: {
        nome: "Profissional",
        preco_mensal: 25000,
        duracao_dias: 30,
        max_utilizadores: "25",
        modulos: ["colaboradores", "assiduidade", "colaboradores", "modulo_falso", "creditos"],
        funcionalidades: ["25 utilizadores", "25 utilizadores", "Assiduidade"],
      },
    }), res);

    assert.equal(res.statusCode, 201);
    assert.equal(capturado.max_utilizadores, 25);
    assert.deepEqual(capturado.modulos, ["colaboradores", "assiduidade"]);
    assert.deepEqual(capturado.funcionalidades, ["25 utilizadores", "Assiduidade"]);
  });
});

test("criar plano sem max_utilizadores fica ilimitado (null) e aceita lista vazia de modulos", async function () {
  var capturado = null;
  await comStubs([
    [Plano, "create", async function (dados) { capturado = dados; return Object.assign({ id: "plano-2" }, dados); }],
    [Plano, "update", async function () { return [0]; }],
    [LogAuditoria, "create", async function () { return {}; }],
  ], async function () {
    var res = fakeRes();
    await planoController.criar(fakeReq({ body: { nome: "Enterprise", max_utilizadores: "", modulos: [] } }), res);
    assert.equal(res.statusCode, 201);
    assert.equal(capturado.max_utilizadores, null);
    assert.deepEqual(capturado.modulos, []);

    var capturado2 = null;
    await comStubs([
      [Plano, "create", async function (dados) { capturado2 = dados; return Object.assign({ id: "plano-3" }, dados); }],
      [LogAuditoria, "create", async function () { return {}; }],
    ], async function () {
      var res2 = fakeRes();
      await planoController.criar(fakeReq({ body: { nome: "Ilimitado", max_utilizadores: null } }), res2);
      assert.equal(res2.statusCode, 201);
      assert.equal(capturado2.max_utilizadores, null);
      assert.deepEqual(capturado2.modulos, []);
    });
  });
});

test("criar plano rejeita max_utilizadores invalido (zero ou negativo)", async function () {
  var criou = false;
  await comStubs([
    [Plano, "create", async function () { criou = true; return {}; }],
  ], async function () {
    for (var valor of [0, -1, "0", "-5", "abc", "2.5", "12abc", "1e3", 2.5, true, {}]) {
      var res = fakeRes();
      await planoController.criar(fakeReq({ body: { nome: "Plano Invalido", max_utilizadores: valor } }), res);
      assert.equal(res.statusCode, 400, "valor " + JSON.stringify(valor));
      assert.match(res.body.error, /máximo de utilizadores/);
    }
    assert.equal(criou, false);
  });
});

test("criar plano aceita espacos como sem limite e rejeita duracao invalida", async function () {
  var capturado = null;
  await comStubs([
    [Plano, "create", async function (dados) { capturado = dados; return Object.assign({ id: "plano-9" }, dados); }],
    [LogAuditoria, "create", async function () { return {}; }],
  ], async function () {
    var res = fakeRes();
    await planoController.criar(fakeReq({ body: { nome: "Sem Limite", max_utilizadores: "   " } }), res);
    assert.equal(res.statusCode, 201);
    assert.equal(capturado.max_utilizadores, null);

    for (var duracao of [0, -3, "abc", "30abc", 1.5]) {
      var res2 = fakeRes();
      await planoController.criar(fakeReq({ body: { nome: "Duracao Invalida", duracao_dias: duracao } }), res2);
      assert.equal(res2.statusCode, 400, "duracao " + JSON.stringify(duracao));
    }
  });
});

test("actualizar plano aplica apenas os campos enviados e normaliza modulos", async function () {
  var actualizacoes = [];
  var plano = {
    id: "plano-1",
    nome: "Antigo",
    destaque: false,
    update: async function (dados) { actualizacoes.push(dados); Object.assign(this, dados); return this; },
  };
  await comStubs([
    [Plano, "findByPk", async function () { return plano; }],
    [LogAuditoria, "create", async function () { return {}; }],
  ], async function () {
    var res = fakeRes();
    await planoController.actualizar(fakeReq({
      params: { id: "plano-1" },
      body: { max_utilizadores: 10, modulos: ["ferias", "x", "ferias", "portal"] },
    }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(actualizacoes[0], { max_utilizadores: 10, modulos: ["ferias", "portal"] });

    var res2 = fakeRes();
    await planoController.actualizar(fakeReq({ params: { id: "plano-1" }, body: { modulos: [] } }), res2);
    assert.equal(res2.statusCode, 200);
    assert.deepEqual(actualizacoes[1], { modulos: [] });

    var res3 = fakeRes();
    await planoController.actualizar(fakeReq({ params: { id: "plano-1" }, body: { max_utilizadores: 0 } }), res3);
    assert.equal(res3.statusCode, 400);
    assert.equal(actualizacoes.length, 2);
  });
});

test("actualizar plano inexistente devolve 404", async function () {
  await comStubs([
    [Plano, "findByPk", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await planoController.actualizar(fakeReq({ params: { id: "nao-existe" }, body: { nome: "Outro" } }), res);
    assert.equal(res.statusCode, 404);
  });
});

// ==================== PLANOS PUBLICOS (LANDING) ====================

test("planos publicos mostram os ativos com valores reais e escondem o plano de teste", async function () {
  var consulta = null;
  var planos = [
    {
      id: "p1", nome: "Profissional", subtitulo: "Para equipas", descricao: "Desc",
      preco_mensal: "15000.50", duracao_dias: 30, max_utilizadores: 25,
      modulos: '["colaboradores","ferias"]', funcionalidades: '["Item A","Item B"]', destaque: true,
    },
    { id: "p2", nome: "Plano Teste 7 dias", preco_mensal: 0, modulos: [], funcionalidades: [], destaque: false },
    { id: "p3", nome: "Demonstração", preco_mensal: 0, modulos: [], funcionalidades: [], destaque: false },
    {
      id: "p4", nome: "Básico", subtitulo: null, descricao: null,
      preco_mensal: "0", duracao_dias: 30, max_utilizadores: null,
      modulos: "json-invalido", funcionalidades: null, destaque: false,
    },
  ];
  await comStubs([
    [Plano, "findAll", async function (opcoes) { consulta = opcoes; return planos; }],
  ], async function () {
    var res = fakeRes();
    await publicoController.listarPlanos(fakeReq(), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(consulta.where, { activo: true });
    assert.equal(res.body.dados.length, 2);

    var p = res.body.dados[0];
    assert.equal(p.max_utilizadores, 25);
    assert.deepEqual(p.modulos, ["colaboradores", "ferias"]);
    assert.deepEqual(p.funcionalidades, ["Item A", "Item B"]);
    assert.equal(p.preco_mensal, 15000.5);
    assert.equal(p.destaque, true);

    var b = res.body.dados[1];
    assert.equal(b.max_utilizadores, null);
    assert.deepEqual(b.modulos, []);
    assert.deepEqual(b.funcionalidades, []);
    assert.equal(b.subtitulo, "");
    assert.equal(b.destaque, false);
  });
});

// ==================== MODULOS DO PLANO DA ORGANIZACAO ====================

test("modulosDoPlano le a subscricao ativa mais recente e devolve os modulos do plano", async function () {
  var consulta = null;
  var modsAtuais = ["colaboradores", "assiduidade", "desconhecido"];
  await comStubs([
    [Subscricao, "findAll", async function (opcoes) { consulta = opcoes; return [subscricaoCom(modsAtuais)]; }],
  ], async function () {
    var mods = await modulosDoPlano("org-1");
    assert.deepEqual(mods, ["colaboradores", "assiduidade"]);
    assert.equal(consulta.where.organizacao_id, "org-1");
    assert.equal(consulta.include[0].model, Plano);
    assert.equal(consulta.include[0].as, "plano");
    assert.deepEqual(consulta.order[0], ["data_fim", "DESC"]);

    // Alterar o plano reflete-se imediatamente na chamada seguinte (sem cache).
    modsAtuais = ["colaboradores", "ferias"];
    assert.deepEqual(await modulosDoPlano("org-1"), ["colaboradores", "ferias"]);
  });
});

test("modulosDoPlano considera plano sem modulos ou sem subscricao como sem restricao", async function () {
  var resultado = { valor: [] };
  await comStubs([
    [Subscricao, "findAll", async function () { return resultado.valor; }],
  ], async function () {
    resultado.valor = [];
    assert.equal(await modulosDoPlano("org-1"), null);
    resultado.valor = [subscricaoCom([])];
    assert.equal(await modulosDoPlano("org-1"), null);
    resultado.valor = [subscricaoCom(null)];
    assert.equal(await modulosDoPlano("org-1"), null);
    resultado.valor = [subscricaoCom("[]")];
    assert.equal(await modulosDoPlano("org-1"), null);
    resultado.valor = [subscricaoCom([], { plano: null })];
    assert.equal(await modulosDoPlano("org-1"), null);
  });

  var chamou = false;
  await comStubs([
    [Subscricao, "findAll", async function () { chamou = true; return []; }],
  ], async function () {
    assert.equal(await modulosDoPlano(null), null);
    assert.equal(chamou, false);
  });
});

test("modulosDoPlano ignora teste expirado/cancelado e prefere subscricao paga ativa", async function () {
  await comStubs([
    [Subscricao, "findAll", async function () {
      return [subscricaoCom(["colaboradores"], { data_fim: "2000-01-01" })];
    }],
  ], async function () {
    // Teste Activo mas com data fim no passado: nao liberta todos os modulos.
    assert.deepEqual(await modulosDoPlano("org-1"), []);
  });

  await comStubs([
    [Subscricao, "findAll", async function () {
      return [subscricaoCom(["colaboradores"], { estado: "Expirada" })];
    }],
  ], async function () {
    assert.deepEqual(await modulosDoPlano("org-1"), []);
  });

  await comStubs([
    [Subscricao, "findAll", async function () {
      return [
        subscricaoCom(["colaboradores"], { data_fim: "2000-01-01" }),
        subscricaoCom(["ferias"], { tipo: "Pago", data_fim: "2099-12-31" }),
      ];
    }],
  ], async function () {
    assert.deepEqual(await modulosDoPlano("org-1"), ["ferias"]);
  });
});

test("exigirModuloPlano bloqueia modulos fora do plano e deixa passar os incluidos", async function () {
  await comStubs([
    [Subscricao, "findAll", async function () { return [subscricaoCom(["colaboradores"])]; }],
  ], async function () {
    var req = fakeReq({ utilizador: { id: "u1", organizacao_id: "org-1", super_admin: false } });

    var res = fakeRes();
    var passou = false;
    await exigirModuloPlano("assiduidade")(req, res, function () { passou = true; });
    assert.equal(passou, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.modulo_plano_necessario, "assiduidade");
    assert.match(res.body.error, /não está incluído no plano/);

    var res2 = fakeRes();
    var passou2 = false;
    await exigirModuloPlano("colaboradores")(req, res2, function () { passou2 = true; });
    assert.equal(passou2, true);
  });
});

test("exigirModuloPlano nao restringe super-admin nem organizacoes sem plano", async function () {
  var consultas = 0;
  await comStubs([
    [Subscricao, "findAll", async function () { consultas++; return [subscricaoCom(["colaboradores"])]; }],
  ], async function () {
    var passou = false;
    await exigirModuloPlano("assiduidade")(
      fakeReq({ utilizador: { id: "super", organizacao_id: null, super_admin: true } }),
      fakeRes(),
      function () { passou = true; }
    );
    assert.equal(passou, true);
    assert.equal(consultas, 0);
  });

  await comStubs([
    [Subscricao, "findAll", async function () { return []; }],
  ], async function () {
    var passou = false;
    await exigirModuloPlano("assiduidade")(
      fakeReq({ utilizador: { id: "u2", organizacao_id: "org-2", super_admin: false } }),
      fakeRes(),
      function () { passou = true; }
    );
    assert.equal(passou, true);
  });
});

// ==================== PERFIL / LOGIN ====================

test("perfil devolve modulos_plano do plano atual e remove segredos", async function () {
  var modsAtuais = ["colaboradores", "portal"];
  await comStubs([
    [Subscricao, "findAll", async function () { return [subscricaoCom(modsAtuais)]; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.getProfile(fakeReq({ utilizador: utilizadorFake() }), res);
    assert.equal(res.statusCode, 200);
    var u = res.body.utilizador;
    assert.deepEqual(u.modulos_plano, ["colaboradores", "portal"]);
    assert.equal(u.password, undefined);
    assert.equal(u.token_reset, undefined);
    assert.equal(u.perfis_extra, undefined);
    assert.equal(u.super_admin, false);
    assert.equal(u.organizacao_id, "org-1");
    assert.ok(Array.isArray(u.perfis));

    modsAtuais = ["colaboradores", "portal", "ferias"];
    var res2 = fakeRes();
    await authController.getProfile(fakeReq({ utilizador: utilizadorFake() }), res2);
    assert.deepEqual(res2.body.utilizador.modulos_plano, ["colaboradores", "portal", "ferias"]);
  });
});

test("conta da plataforma nunca recebe modulos_plano de organizacao", async function () {
  var consultou = false;
  await comStubs([
    [Subscricao, "findAll", async function () { consultou = true; return [subscricaoCom(["colaboradores"])]; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.getProfile(
      fakeReq({ utilizador: utilizadorFake({ super_admin: true, organizacao_id: null, organizacao: null }) }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.utilizador.super_admin, true);
    assert.equal(res.body.utilizador.modulos_plano, null);
    assert.equal(consultou, false);
  });
});

test("login devolve token e modulos_plano da organizacao", async function () {
  var user = utilizadorFake();
  await comStubs([
    [Utilizador, "findOne", async function () { return user; }],
    [Subscricao, "findAll", async function () {
      return [subscricaoCom(["colaboradores", "ferias"])];
    }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(typeof res.body.token, "string");
    assert.deepEqual(res.body.utilizador.modulos_plano, ["colaboradores", "ferias"]);
    assert.equal(res.body.utilizador.password, undefined);
    assert.equal(user.tentativas_login, 0);
  });
});

test("login de organizacao recusa a conta da plataforma (super-admin)", async function () {
  var user = utilizadorFake({ super_admin: true, organizacao_id: null, organizacao: null });
  await comStubs([
    [Utilizador, "findOne", async function () { return user; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "super@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.acesso_plataforma, true);
  });
});

test("login recusa organizacao desactivada e palavra-passe errada", async function () {
  var userOrgOff = utilizadorFake({ organizacao: { id: "org-1", activo: false } });
  await comStubs([
    [Utilizador, "findOne", async function () { return userOrgOff; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /Organização desactivada/);
  });

  var userMau = utilizadorFake();
  userMau.verificarPassword = async function () { return false; };
  await comStubs([
    [Utilizador, "findOne", async function () { return userMau; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "errada" } }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(userMau.tentativas_login, 1);
  });
});

test("login de conta de teste expirada e bloqueado mesmo depois de marcada como Expirada", async function () {
  var user = utilizadorFake();
  var estadoSub = "Activa";
  var updates = [];
  var sub = {
    tipo: "Teste",
    estado: estadoSub,
    data_fim: "2000-01-01",
    update: async function (dados) { updates.push(dados); estadoSub = dados.estado; sub.estado = dados.estado; },
  };
  await comStubs([
    [Utilizador, "findOne", async function () { return user; }],
    [Subscricao, "findAll", async function () { return [sub]; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.teste_expirado, true);
    assert.equal(estadoSub, "Expirada");
    assert.deepEqual(updates, [{ estado: "Expirada" }]);

    // Segundo login: a subscricao ja esta Expirada, mas o bloqueio mantem-se.
    var res2 = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res2);
    assert.equal(res2.statusCode, 403);
    assert.equal(res2.body.teste_expirado, true);
    assert.deepEqual(updates, [{ estado: "Expirada" }]);
  });
});

test("subscricao paga ativa deixa entrar mesmo com teste antigo expirado", async function () {
  var user = utilizadorFake();
  await comStubs([
    [Utilizador, "findOne", async function () { return user; }],
    [Subscricao, "findAll", async function () {
      return [
        subscricaoCom(["colaboradores"], { estado: "Expirada", data_fim: "2000-01-01" }),
        subscricaoCom(["colaboradores", "ferias"], { tipo: "Pago", data_fim: "2099-12-31" }),
      ];
    }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.login(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.utilizador.modulos_plano, ["colaboradores", "ferias"]);
  });
});

test("authenticate bloqueia sessoes abertas de contas de teste expiradas", async function () {
  var { authenticate } = require("../protect/auth");
  var user = utilizadorFake();
  var sub = subscricaoCom(["colaboradores"], { estado: "Expirada", data_fim: "2000-01-01" });
  var token = authController.generateToken(user);
  await comStubs([
    [Utilizador, "findByPk", async function () { return user; }],
    [Subscricao, "findAll", async function () { return [sub]; }],
  ], async function () {
    var res = fakeRes();
    var nextChamado = false;
    await authenticate(
      fakeReq({ headers: { authorization: "Bearer " + token }, originalUrl: "/api/colaboradores" }),
      res,
      function () { nextChamado = true; }
    );
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.teste_expirado, true);
    assert.equal(nextChamado, false);
  });
});

test("loginPlataforma aceita apenas super-admin e nao expoe modulos de organizacao", async function () {
  var normal = utilizadorFake();
  var tentouSenha = 0;
  normal.verificarPassword = async function () { tentouSenha++; return true; };
  await comStubs([
    [Utilizador, "findOne", async function () { return normal; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.loginPlataforma(fakeReq({ body: { email: "ana@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(tentouSenha, 0);
  });

  var superUser = utilizadorFake({ super_admin: true, organizacao_id: null, organizacao: null });
  var consultouSub = false;
  await comStubs([
    [Utilizador, "findOne", async function () { return superUser; }],
    [Subscricao, "findAll", async function () { consultouSub = true; return []; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await authController.loginPlataforma(fakeReq({ body: { email: "super@org.ao", password: "Senha1234" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(typeof res.body.token, "string");
    assert.equal(res.body.utilizador.super_admin, true);
    assert.equal(res.body.utilizador.modulos_plano, null);
    assert.equal(consultouSub, false);
  });
});

// ==================== LIMITE DE UTILIZADORES DO PLANO ====================

function bodyNovoUtilizador(extra) {
  return Object.assign({
    nome_completo: "Novo Colaborador",
    email: "novo@org.ao",
    username: "novocolab",
    password: "SenhaForte123",
    perfil_id: "perfil-1",
  }, extra || {});
}

function sessaoAdmin(extra) {
  return Object.assign({
    id: "admin",
    organizacao_id: "org-1",
    super_admin: false,
    perfil: { id: "p-admin", nome: "Administrador Geral", nivel: 4, permissoes: {}, activo: true },
    perfis_extra: [],
  }, extra || {});
}

async function executarCreate(opcoes) {
  var estado = {
    rollback: 0, commit: 0, transacaoAberta: 0, criado: null, opcoesCreate: null,
    consultaSub: null, consultaCount: null, lock: null, res: null,
  };
  var tx = {
    LOCK: { UPDATE: "UPDATE" },
    commit: async function () { estado.commit++; },
    rollback: async function () { estado.rollback++; },
  };
  var req = fakeReq({
    body: bodyNovoUtilizador(opcoes.body),
    organizacao_id: "org-1",
    utilizador: opcoes.superAdmin
      ? { id: "super", super_admin: true }
      : sessaoAdmin(),
  });
  var res = fakeRes();
  await comStubs([
    [sequelize, "transaction", async function () { estado.transacaoAberta++; return tx; }],
    [Organizacao, "findByPk", async function (id, o) { estado.lock = o && o.lock; return { id: id, nome: "Org" }; }],
    [Subscricao, "findAll", async function (o) {
      estado.consultaSub = o;
      return opcoes.sub ? [Object.assign({ tipo: "Pago", estado: "Activa", data_fim: "2099-12-31" }, opcoes.sub)] : [];
    }],
    [Perfil, "findAll", async function () {
      return [{ id: "perfil-1", nome: "Colaborador", nivel: 1, permissoes: {}, activo: true }];
    }],
    [Utilizador, "count", async function (o) { estado.consultaCount = o; return opcoes.total || 0; }],
    [Utilizador, "findOne", async function () { return null; }],
    [Utilizador, "create", async function (dados, o) { estado.criado = dados; estado.opcoesCreate = o; return { id: "u-novo" }; }],
    [Utilizador, "findByPk", async function () { return { id: "u-novo", nome_completo: "Novo Colaborador", email: "novo@org.ao" }; }],
    [Colaborador, "update", async function () { return [0]; }],
  ], async function () {
    await userController.create(req, res);
  });
  estado.res = res;
  return estado;
}

test("criar utilizador recusa quando o limite de utilizadores do plano foi atingido", async function () {
  var r = await executarCreate({ sub: { plano: { nome: "Plano Base", max_utilizadores: 2 } }, total: 2 });
  assert.equal(r.res.statusCode, 403);
  assert.match(r.res.body.error, /Limite de 2 utilizador\(es\) do plano 'Plano Base' atingido/);
  assert.equal(r.criado, null);
  assert.equal(r.rollback, 1);
  assert.equal(r.commit, 0);
  assert.equal(r.consultaSub.where.organizacao_id, "org-1");
  assert.equal(r.consultaSub.include[0].model, Plano);
  assert.equal(r.consultaSub.transaction !== undefined, true);
  assert.equal(r.consultaCount.where.organizacao_id, "org-1");
  assert.equal(r.consultaCount.where.super_admin, false);
  assert.equal(r.lock, "UPDATE");
});

test("criar utilizador permite enquanto houver vagas no plano", async function () {
  var r = await executarCreate({ sub: { plano: { nome: "Plano Base", max_utilizadores: 2 } }, total: 1 });
  assert.equal(r.res.statusCode, 201);
  assert.ok(r.criado);
  assert.equal(r.criado.organizacao_id, "org-1");
  assert.equal(r.commit, 1);
  assert.equal(r.rollback, 0);
});

test("plano sem max_utilizadores (null ou 0) nao limita a criacao", async function () {
  var r1 = await executarCreate({ sub: { plano: { nome: "Enterprise", max_utilizadores: null } }, total: 500 });
  assert.equal(r1.res.statusCode, 201);
  var r2 = await executarCreate({ sub: { plano: { nome: "Legado", max_utilizadores: 0 } }, total: 500 });
  assert.equal(r2.res.statusCode, 201);
  var r3 = await executarCreate({ sub: null, total: 500 });
  assert.equal(r3.res.statusCode, 201);
});

test("super-admin da plataforma nao fica limitado pelo plano", async function () {
  var r = await executarCreate({
    sub: { plano: { nome: "Plano Base", max_utilizadores: 1 } },
    total: 50,
    superAdmin: true,
  });
  assert.equal(r.res.statusCode, 201);
  assert.equal(r.transacaoAberta, 0);
  assert.equal(r.commit, 0);
  assert.equal(r.consultaSub, null);
  assert.equal(r.consultaCount, null);
});

test("criar utilizador recusa atribuir perfil de nivel superior ao de quem cria", async function () {
  var r = await executarCreate({
    body: { perfil_id: "perfil-admin" },
    sub: { plano: { nome: "Plano Base", max_utilizadores: 5 } },
    total: 1,
  });
  // O stub de perfis devolve apenas perfil-1; perfil-admin nao existe -> 400.
  assert.equal(r.res.statusCode, 400);
  assert.equal(r.criado, null);
});

// ==================== REGISTO (/auth/register) ====================

async function executarRegister(opcoes) {
  var estado = { criado: null, consultouSub: false, res: null, rollback: 0, commit: 0, transacaoAberta: 0, lock: null, opcoesCreate: null };
  var orgId = "org-1";
  var novo = utilizadorFake({
    id: "u-novo",
    nome_completo: "Registado",
    email: "reg@org.ao",
    username: "reg",
    organizacao_id: orgId,
    perfil: { id: "perfil-1", nome: "Colaborador", nivel: 1, permissoes: {}, activo: true },
  });
  var tx = {
    LOCK: { UPDATE: "UPDATE" },
    commit: async function () { estado.commit++; },
    rollback: async function () { estado.rollback++; },
  };
  var sessao = opcoes.utilizador;
  if (sessao && !sessao.super_admin && !sessao.perfil) sessao = sessaoAdmin(sessao);
  await comStubs([
    [sequelize, "transaction", async function () { estado.transacaoAberta++; return tx; }],
    [Utilizador, "findOne", async function (opcoesFind) {
      var where = opcoesFind && opcoesFind.where ? opcoesFind.where : {};
      if (where.email || where.username) return null;
      return novo;
    }],
    [Perfil, "findAll", async function (o) {
      if (opcoes.perfis) return opcoes.perfis;
      return [{ id: "perfil-1", nome: "Colaborador", nivel: 1, permissoes: {}, activo: true }];
    }],
    [Perfil, "findOne", async function () { return { id: "perfil-1", nome: "Colaborador", nivel: 1, permissoes: {} }; }],
    [Organizacao, "findByPk", async function (id, o) {
      if (o && o.lock) estado.lock = o.lock;
      return opcoes.org || { id: id, activo: true };
    }],
    [Subscricao, "findAll", async function () {
      estado.consultouSub = true;
      return opcoes.sub ? [Object.assign({ tipo: "Pago", estado: "Activa", data_fim: "2099-12-31" }, opcoes.sub)] : [];
    }],
    [Utilizador, "count", async function () { return opcoes.total || 0; }],
    [Utilizador, "create", async function (dados, o) { estado.criado = dados; estado.opcoesCreate = o; return { id: "u-novo" }; }],
    [Colaborador, "findOne", async function () { return null; }],
  ], async function () {
    var req = fakeReq({
      body: Object.assign({
        nome_completo: "Registado",
        email: "reg@org.ao",
        username: "reg",
        password: "SenhaForte123",
        organizacao_id: "org-2",
      }, opcoes.body || {}),
      utilizador: sessao,
    });
    var res = fakeRes();
    await authController.register(req, res);
    estado.res = res;
  });
  return estado;
}

test("register respeita o limite de utilizadores do plano da organizacao", async function () {
  var r = await executarRegister({
    utilizador: { id: "admin", organizacao_id: "org-1", super_admin: false },
    sub: { plano: { nome: "Plano Base", max_utilizadores: 2 } },
    total: 2,
  });
  assert.equal(r.res.statusCode, 403);
  assert.match(r.res.body.error, /Limite de 2 utilizador\(es\)/);
  assert.equal(r.criado, null);
  assert.equal(r.rollback, 1);
  assert.equal(r.lock, "UPDATE");
});

test("register ignora organizacao_id enviada por utilizador de organizacao", async function () {
  var r = await executarRegister({
    utilizador: { id: "admin", organizacao_id: "org-1", super_admin: false },
    sub: { plano: { nome: "Plano Base", max_utilizadores: 5 } },
    total: 1,
    body: { organizacao_id: "org-2" },
  });
  assert.equal(r.res.statusCode, 201);
  assert.equal(r.criado.organizacao_id, "org-1");
  assert.equal(r.opcoesCreate && r.opcoesCreate.transaction !== undefined, true);
  assert.equal(r.lock, "UPDATE");
});

test("register de super-admin pode escolher a organizacao e nao e limitado pelo plano", async function () {
  var r = await executarRegister({
    utilizador: { id: "super", organizacao_id: null, super_admin: true },
    sub: { plano: { nome: "Plano Base", max_utilizadores: 1 } },
    total: 10,
    body: { organizacao_id: "org-2" },
  });
  assert.equal(r.res.statusCode, 201);
  assert.equal(r.criado.organizacao_id, "org-2");
  assert.equal(r.transacaoAberta, 0);
  // Nao verifica o limite do plano; a unica consulta a subscricoes e a dos
  // modulos do plano ao serializar o utilizador criado.
  assert.equal(r.opcoesCreate && !r.opcoesCreate.transaction, true);
});

test("register recusa perfil de nivel superior ao de quem cria a conta", async function () {
  var r = await executarRegister({
    utilizador: {
      id: "gestor", organizacao_id: "org-1", super_admin: false,
      perfil: { id: "p-rh", nome: "Técnico de RH", nivel: 2, permissoes: { utilizadores: ["create"] }, activo: true },
      perfis_extra: [],
    },
    perfis: [{ id: "perfil-admin", nome: "Administrador Geral", nivel: 4, permissoes: {}, activo: true }],
    sub: { plano: { nome: "Plano Base", max_utilizadores: 5 } },
    total: 1,
    body: { perfil_id: "perfil-admin" },
  });
  assert.equal(r.res.statusCode, 403);
  assert.match(r.res.body.error, /nível superior/);
  assert.equal(r.criado, null);
  assert.equal(r.transacaoAberta, 0);
});
