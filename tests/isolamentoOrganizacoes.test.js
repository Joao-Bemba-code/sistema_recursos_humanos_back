var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var { fakeRes, fakeReq, comStubs } = require("./helpersTestes");

var models = require("../models");
var { Organizacao, Utilizador, Colaborador } = models;

var organizacaoController = require("../controllers/organizacaoController");
var userController = require("../controllers/userController");
var plataformaController = require("../controllers/plataformaController");
var {
  MODULOS_SISTEMA,
  requireSuperAdmin,
  requireModuloOuRole,
  normalizarPermissoesSistema,
  prepararUtilizador,
} = require("../protect/rbac");

var ORG_INEXISTENTE = "00000000-0000-0000-0000-000000000000";

function orgFake(id, nome) {
  var org = {
    id: id,
    nome: nome,
    nome_curto: null,
    nif: "NIF-" + id,
    email: id + "@org.ao",
    telefone: null,
    endereco: null,
    cidade: null,
    provincia: null,
    pais: "Angola",
    website: null,
    dominio: null,
    logo_url: null,
    modelo_contrato_url: null,
    modelo_contrato_nome: null,
    activo: true,
    createdAt: new Date("2026-01-01"),
    updates: [],
    update: async function (dados) {
      org.updates.push(dados);
      Object.assign(org, dados);
      return org;
    },
  };
  return org;
}

function ler(relativo) {
  return fs.readFileSync(path.join(__dirname, "..", relativo), "utf8");
}

// ==================== ORGANIZACOES ====================

test("listar organizacoes: administrador de organizacao ve apenas a sua", async function () {
  var orgs = [orgFake("org-A", "Empresa Alpha"), orgFake("org-B", "Empresa Beta")];
  var consulta = null;
  await comStubs([
    [Organizacao, "findAll", async function (opcoes) {
      consulta = opcoes;
      return orgs.filter(function (o) { return !opcoes.where.id || o.id === opcoes.where.id; });
    }],
  ], async function () {
    var res = fakeRes();
    await organizacaoController.list(
      fakeReq({ utilizador: { id: "u-a", organizacao_id: "org-A", super_admin: false } }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(consulta.where.id, "org-A");
    assert.deepEqual(res.body.dados.map(function (o) { return o.id; }), ["org-A"]);
  });
});

test("listar organizacoes: utilizador sem organizacao nao recebe nenhuma (fail-closed)", async function () {
  var consultou = false;
  await comStubs([
    [Organizacao, "findAll", async function () { consultou = true; return []; }],
  ], async function () {
    var res = fakeRes();
    await organizacaoController.list(
      fakeReq({ utilizador: { id: "u", organizacao_id: null, super_admin: false } }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.dados, []);
    assert.equal(consultou, false);
  });
});

test("listar organizacoes: super-admin ve todas", async function () {
  var orgs = [orgFake("org-A", "Empresa Alpha"), orgFake("org-B", "Empresa Beta")];
  var consulta = null;
  await comStubs([
    [Organizacao, "findAll", async function (opcoes) { consulta = opcoes; return orgs; }],
  ], async function () {
    var res = fakeRes();
    await organizacaoController.list(
      fakeReq({ utilizador: { id: "super", organizacao_id: null, super_admin: true } }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(consulta.where.id, undefined);
    assert.equal(res.body.dados.length, 2);
  });
});

test("getById de organizacao isola outras organizacoes", async function () {
  var orgs = [orgFake("org-A", "Empresa Alpha"), orgFake("org-B", "Empresa Beta")];
  await comStubs([
    [Organizacao, "findByPk", async function (id) {
      return orgs.find(function (o) { return o.id === id; }) || null;
    }],
  ], async function () {
    var adminA = { id: "u-a", organizacao_id: "org-A", super_admin: false };

    var resOutra = fakeRes();
    await organizacaoController.getById(fakeReq({ utilizador: adminA, params: { id: "org-B" } }), resOutra);
    assert.equal(resOutra.statusCode, 404);

    var resPropria = fakeRes();
    await organizacaoController.getById(fakeReq({ utilizador: adminA, params: { id: "org-A" } }), resPropria);
    assert.equal(resPropria.statusCode, 200);
    assert.equal(resPropria.body.dados.id, "org-A");

    var resSuper = fakeRes();
    await organizacaoController.getById(
      fakeReq({ utilizador: { id: "super", organizacao_id: null, super_admin: true }, params: { id: "org-B" } }),
      resSuper
    );
    assert.equal(resSuper.statusCode, 200);
    assert.equal(resSuper.body.dados.id, "org-B");

    var resInexistente = fakeRes();
    await organizacaoController.getById(fakeReq({ utilizador: adminA, params: { id: "org-X" } }), resInexistente);
    assert.equal(resInexistente.statusCode, 404);
  });
});

test("actualizar organizacao: nao edita outra org e nao permite alterar activo sem ser plataforma", async function () {
  var orgs = [orgFake("org-A", "Empresa Alpha"), orgFake("org-B", "Empresa Beta")];
  await comStubs([
    [Organizacao, "findByPk", async function (id) {
      return orgs.find(function (o) { return o.id === id; }) || null;
    }],
    [Organizacao, "findOne", async function () { return null; }],
  ], async function () {
    var adminA = { id: "u-a", organizacao_id: "org-A", super_admin: false };

    var resOutra = fakeRes();
    await organizacaoController.update(
      fakeReq({ utilizador: adminA, params: { id: "org-B" }, body: { nome: "Hacked" } }),
      resOutra
    );
    assert.equal(resOutra.statusCode, 404);
    assert.equal(orgs[1].updates.length, 0);
    assert.equal(orgs[1].nome, "Empresa Beta");

    var resPropria = fakeRes();
    await organizacaoController.update(
      fakeReq({
        utilizador: adminA,
        params: { id: "org-A" },
        body: { nome: "Alpha Nova", activo: false, logo_url: "https://x/y.png", campo_desconhecido: "x" },
      }),
      resPropria
    );
    assert.equal(resPropria.statusCode, 200);
    assert.deepEqual(orgs[0].updates[0], { nome: "Alpha Nova", logo_url: "https://x/y.png" });
    assert.equal(orgs[0].activo, true);

    var resSuper = fakeRes();
    await organizacaoController.update(
      fakeReq({
        utilizador: { id: "super", organizacao_id: null, super_admin: true },
        params: { id: "org-B" },
        body: { nome: "Beta Off", activo: false },
      }),
      resSuper
    );
    assert.equal(resSuper.statusCode, 200);
    assert.deepEqual(orgs[1].updates[0], { nome: "Beta Off", activo: false });
  });
});

test("actualizar organizacao rejeita NIF duplicado de outra organizacao", async function () {
  var orgs = [orgFake("org-A", "Empresa Alpha"), orgFake("org-B", "Empresa Beta")];
  var atualizou = false;
  orgs[0].update = async function () { atualizou = true; return orgs[0]; };
  await comStubs([
    [Organizacao, "findByPk", async function (id) {
      return orgs.find(function (o) { return o.id === id; }) || null;
    }],
    [Organizacao, "findOne", async function (opcoes) {
      return opcoes.where.nif === "NIF-org-B" ? orgs[1] : null;
    }],
  ], async function () {
    var res = fakeRes();
    await organizacaoController.update(
      fakeReq({
        utilizador: { id: "u-a", organizacao_id: "org-A", super_admin: false },
        params: { id: "org-A" },
        body: { nif: "NIF-org-B" },
      }),
      res
    );
    assert.equal(res.statusCode, 409);
    assert.equal(atualizou, false);
  });
});

// ==================== UTILIZADORES ====================

function contaFake(id, orgId) {
  var conta = {
    id: id,
    nome_completo: "Conta " + id,
    organizacao_id: orgId,
    perfil: null,
    perfis_extra: [],
    toJSON: function () {
      return {
        id: id,
        nome_completo: "Conta " + id,
        organizacao_id: orgId,
        perfil: null,
        perfis_extra: [],
      };
    },
  };
  return conta;
}

test("utilizadores: getById so encontra contas da propria organizacao", async function () {
  var consultas = [];
  await comStubs([
    [Utilizador, "findOne", async function (opcoes) {
      consultas.push(opcoes.where);
      if (opcoes.where.id === "u-b" && opcoes.where.organizacao_id === "org-B") return contaFake("u-b", "org-B");
      if (opcoes.where.id === "u-a" && opcoes.where.organizacao_id === "org-A") return contaFake("u-a", "org-A");
      return null;
    }],
  ], async function () {
    var adminA = { id: "u-admin", organizacao_id: "org-A", super_admin: false };

    var resOutra = fakeRes();
    await userController.getById(
      fakeReq({ utilizador: adminA, organizacao_id: "org-A", params: { id: "u-b" } }),
      resOutra
    );
    assert.equal(resOutra.statusCode, 404);
    assert.equal(consultas[0].organizacao_id, "org-A");

    var resPropria = fakeRes();
    await userController.getById(
      fakeReq({ utilizador: adminA, organizacao_id: "org-A", params: { id: "u-a" } }),
      resPropria
    );
    assert.equal(resPropria.statusCode, 200);
    assert.equal(resPropria.body.dados.id, "u-a");

    var resSemOrg = fakeRes();
    await userController.getById(
      fakeReq({ utilizador: { id: "x", organizacao_id: null, super_admin: false }, organizacao_id: null, params: { id: "u-a" } }),
      resSemOrg
    );
    assert.equal(resSemOrg.statusCode, 404);
    assert.equal(consultas[2].organizacao_id, ORG_INEXISTENTE);
  });
});

test("utilizadores: listagem fica limitada a organizacao da sessao", async function () {
  var consultaU = null;
  var consultaSemConta = null;
  await comStubs([
    [Utilizador, "findAll", async function (opcoes) { consultaU = opcoes; return []; }],
    [Colaborador, "findAll", async function (opcoes) { consultaSemConta = opcoes; return []; }],
  ], async function () {
    var res = fakeRes();
    await userController.list(
      fakeReq({ utilizador: { id: "admin", organizacao_id: "org-A", super_admin: false }, organizacao_id: "org-A" }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(consultaU.where.organizacao_id, "org-A");
    assert.equal(consultaSemConta.where.organizacao_id, "org-A");
    assert.ok(consultaU.attributes.exclude.indexOf("password") !== -1);
    assert.equal(res.body.paginacao.total, 0);

    // Conta da plataforma (sem organizacao) nao lista contas de nenhuma org.
    var resSuper = fakeRes();
    await userController.list(
      fakeReq({ utilizador: { id: "super", organizacao_id: null, super_admin: true }, organizacao_id: null }),
      resSuper
    );
    assert.equal(consultaU.where.organizacao_id, ORG_INEXISTENTE);
    assert.deepEqual(resSuper.body.dados, []);
  });
});

test("utilizadores: update/remove nao alteram contas de outra organizacao", async function () {
  var consultas = [];
  var atualizou = false;
  await comStubs([
    [Utilizador, "findOne", async function (opcoes) {
      consultas.push(opcoes.where);
      return null;
    }],
    [Utilizador, "findByPk", async function () { atualizou = true; return contaFake("u-b", "org-A"); }],
  ], async function () {
    var adminA = { id: "u-admin", organizacao_id: "org-A", super_admin: false };

    var resUpdate = fakeRes();
    await userController.update(
      fakeReq({
        utilizador: adminA,
        organizacao_id: "org-A",
        params: { id: "u-b" },
        body: { nome_completo: "Alterado", activo: false },
      }),
      resUpdate
    );
    assert.equal(resUpdate.statusCode, 404);

    var resRemove = fakeRes();
    await userController.remove(
      fakeReq({ utilizador: adminA, organizacao_id: "org-A", params: { id: "u-b" } }),
      resRemove
    );
    assert.equal(resRemove.statusCode, 404);

    assert.equal(atualizou, false);
    assert.equal(consultas.length, 2);
    assert.equal(consultas[0].organizacao_id, "org-A");
    assert.equal(consultas[1].organizacao_id, "org-A");
  });
});

test("utilizadores: nao elimina a propria conta", async function () {
  var desactivou = false;
  var eu = contaFake("u-admin", "org-A");
  eu.update = async function () { desactivou = true; };
  await comStubs([
    [Utilizador, "findOne", async function () { return eu; }],
  ], async function () {
    var res = fakeRes();
    await userController.remove(
      fakeReq({
        utilizador: { id: "u-admin", organizacao_id: "org-A", super_admin: false },
        organizacao_id: "org-A",
        params: { id: "u-admin" },
      }),
      res
    );
    assert.equal(res.statusCode, 400);
    assert.equal(desactivou, false);
  });
});

// ==================== PLATAFORMA / SUPER-ADMIN ====================

test("plataforma: listar organizacoes devolve contagens por organizacao", async function () {
  var orgs = [orgFake("org-A", "Empresa Alpha"), orgFake("org-B", "Empresa Beta")];
  var consultasUsers = [];
  var consultasColabs = [];
  await comStubs([
    [Organizacao, "findAll", async function () { return orgs; }],
    [Utilizador, "count", async function (o) {
      consultasUsers.push(o);
      return o.where.organizacao_id === "org-A" ? 3 : 7;
    }],
    [Colaborador, "count", async function (o) {
      consultasColabs.push(o);
      return o.where.organizacao_id === "org-A" ? 10 : 20;
    }],
  ], async function () {
    var res = fakeRes();
    await plataformaController.listar(fakeReq({ utilizador: { id: "super", super_admin: true } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.dados.length, 2);
    assert.equal(res.body.dados[0].utilizadores, 3);
    assert.equal(res.body.dados[0].colaboradores, 10);
    assert.equal(res.body.dados[1].utilizadores, 7);
    assert.equal(res.body.dados[1].colaboradores, 20);
    assert.deepEqual(consultasUsers[0].where, { organizacao_id: "org-A", super_admin: false });
    assert.deepEqual(consultasColabs[0].where, { organizacao_id: "org-A" });
    assert.equal(res.body.dados[0].password, undefined);
  });
});

test("plataforma: lista os modulos do sistema sem creditos", function () {
  var res = fakeRes();
  plataformaController.modulos(fakeReq(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.dados, MODULOS_SISTEMA);
  assert.equal(res.body.dados.some(function (m) { return m.chave === "creditos"; }), false);
});

test("plataforma: lista utilizadores de uma organizacao sem dados sensiveis", async function () {
  var consulta = null;
  await comStubs([
    [Organizacao, "findByPk", async function () { return { id: "org-A", nome: "Empresa Alpha" }; }],
    [Utilizador, "findAll", async function (opcoes) {
      consulta = opcoes;
      return [{
        id: "u1", nome_completo: "Ana", email: "ana@a.ao", username: "ana",
        activo: true, bloqueado: false, must_change_password: false,
      }];
    }],
  ], async function () {
    var res = fakeRes();
    await plataformaController.listarUtilizadores(fakeReq({ params: { id: "org-A" } }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(consulta.where, { organizacao_id: "org-A", super_admin: false });
    assert.deepEqual(consulta.attributes, ["id", "nome_completo", "email", "username", "activo", "bloqueado", "must_change_password",
      "email_verificado", "email_verificado_em", "email_verificacao_obrigatoria", "dois_fatores_activo", "ultimo_login"]);
    assert.equal(res.body.dados.utilizadores.length, 1);
  });

  await comStubs([
    [Organizacao, "findByPk", async function () { return null; }],
  ], async function () {
    var res = fakeRes();
    await plataformaController.listarUtilizadores(fakeReq({ params: { id: "org-X" } }), res);
    assert.equal(res.statusCode, 404);
  });
});

// ==================== RBAC ====================

test("requireSuperAdmin exige conta da plataforma", function () {
  var res = fakeRes();
  var passou = false;
  requireSuperAdmin(fakeReq({ utilizador: { super_admin: false } }), res, function () { passou = true; });
  assert.equal(res.statusCode, 403);
  assert.equal(passou, false);

  var res2 = fakeRes();
  requireSuperAdmin(fakeReq({ utilizador: { super_admin: true } }), res2, function () { passou = true; });
  assert.equal(passou, true);

  var res3 = fakeRes();
  var passou3 = false;
  requireSuperAdmin(fakeReq({ utilizador: null }), res3, function () { passou3 = true; });
  assert.equal(res3.statusCode, 403);
  assert.equal(passou3, false);
});

test("permissoes: normaliza matriz, mantem read e funde perfis", function () {
  var norm = normalizarPermissoesSistema({
    colaboradores: ["read"],
    _all: ["read"],
    licencas: ["read"],
    ferias: ["update"],
    creditos: ["read"],
  });
  assert.deepEqual(norm, { colaboradores: ["read"], ferias: ["update", "read"] });

  var u = {
    perfil: { nome: "Gestor", nivel: 2, permissoes: { colaboradores: ["read"], ferias: ["read"] } },
    perfis_extra: [{ id: "p2", nome: "RH", nivel: 3, permissoes: { ferias: ["update"], formacao: ["read"] } }],
  };
  prepararUtilizador(u);
  assert.equal(u.perfil.nivel, 3);
  assert.deepEqual(u.perfil.permissoes, { colaboradores: ["read"], ferias: ["read", "update"], formacao: ["read"] });
  assert.equal(u.multiPerfil, true);
});

test("requireModuloOuRole aceita permissao na matriz ou perfil classico e recusa sem acesso", function () {
  function correr(utilizador, modulo, operacao, roles) {
    var res = fakeRes();
    var passou = false;
    var mw = requireModuloOuRole.apply(null, [modulo, operacao].concat(roles));
    mw(fakeReq({ utilizador: utilizador }), res, function () { passou = true; });
    return { passou: passou, res: res };
  }

  var comMatriz = { perfil: { nome: "Analista", nivel: 1, permissoes: { colaboradores: ["read"] } } };
  assert.equal(correr(comMatriz, "colaboradores", "read", "Administrador Geral").passou, true);
  assert.equal(correr(comMatriz, "colaboradores", "create", "Administrador Geral").passou, false);

  var classico = { perfil: { nome: "Administrador Geral", nivel: 2, permissoes: {} } };
  assert.equal(correr(classico, "colaboradores", "create", "Administrador Geral").passou, true);

  var nivel4 = { perfil: { nome: "Outro", nivel: 4, permissoes: {} } };
  assert.equal(correr(nivel4, "colaboradores", "delete", "Administrador Geral").passou, true);

  var semNada = { perfil: { nome: "Colaborador", nivel: 1, permissoes: { colaboradores: ["read"] } } };
  var r = correr(semNada, "colaboradores", "create", "Administrador Geral");
  assert.equal(r.passou, false);
  assert.equal(r.res.statusCode, 403);
});

// ==================== GUARDAS DE ROTAS ====================

test("index.js protege com o modulo do plano todas as rotas de modulos", function () {
  var fonte = ler("index.js");
  var esperado = {
    "/api/users": "utilizadores",
    "/api/perfis": "utilizadores",
    "/api/colaboradores": "colaboradores",
    "/api/departamentos": "departamentos",
    "/api/seccoes": "departamentos",
    "/api/unidades": "departamentos",
    "/api/contratos": "contratos",
    "/api/ferias": "ferias",
    "/api/assiduidade": "assiduidade",
    "/api/banco-horas": "assiduidade",
    "/api/formacao": "formacao",
    "/api/avaliacao": "avaliacao",
    "/api/folha-salarial": "folha_salarial",
    "/api/pedidos": "pedidos",
    "/api/portal": "portal",
    "/api/faltas": "faltas",
    "/api/ocorrencias": "advertencias",
    "/api/processos-disciplinares": "processos_disciplinares",
    "/api/comunicados": "comunicados",
    "/api/creditos": "creditos",
    "/api/escalas": "assiduidade",
    "/api/tarefas": "tarefas",
    "/api/chat": "mensagens",
    "/api/chat/chamadas": "mensagens",
    "/api/atividades": "atividades",
    "/api/documentos": "documentos_colaborador",
    "/api/mapa-assiduidade": "assiduidade",
  };
  Object.keys(esperado).forEach(function (rota) {
    var linha = 'app.use("' + rota + '", authenticate, exigirModuloPlano("' + esperado[rota] + '")';
    assert.ok(fonte.indexOf(linha) !== -1, "falta guarda de plano em " + rota + " (esperado " + esperado[rota] + ")");
  });
  // Organizacoes deixa de estar bloqueada globalmente por "configuracoes":
  // o GET e usado por varios modulos e as escritas tem guarda propria no router.
  assert.equal(fonte.indexOf('app.use("/api/organizacoes", authenticate, exigirModuloPlano'), -1);
  assert.ok(fonte.indexOf('app.use("/api/organizacoes", authenticate, organizacaoRoutes)') !== -1);
});

test("rotas de organizacoes aplicam o modulo do plano por rota", function () {
  var fonte = ler("routers/organizacoes.js");
  assert.match(fonte, /router\.put\("\/:id", exigirModuloPlano\("configuracoes"\), requireModuloOuRole\("configuracoes", "update"/);
  assert.match(fonte, /router\.post\("\/:id\/logo", exigirModuloPlano\("configuracoes"\)/);
  assert.match(fonte, /router\.post\("\/:id\/modelo-contrato", exigirModuloPlano\("documentos_colaborador"\)/);
  assert.match(fonte, /router\.delete\("\/:id\/modelo-contrato", exigirModuloPlano\("documentos_colaborador"\)/);
});

test("rotas de planos e da plataforma sao exclusivas do super-admin", function () {
  var planos = ler("routers/planos.js");
  assert.match(planos, /router\.use\(authenticate\)/);
  assert.match(planos, /router\.use\(requireSuperAdmin\)/);

  var plataforma = ler("routers/plataforma.js");
  var linhas = plataforma.split(/\r?\n/);
  var encontradas = 0;
  linhas.forEach(function (linha) {
    var m = linha.match(/router\.(get|post|put|patch|delete)\("([^"]+)"/);
    if (!m) return;
    if (m[1] === "post" && m[2] === "/login") return;
    encontradas++;
    assert.match(linha, /requireSuperAdmin/, "rota da plataforma sem requireSuperAdmin: " + linha.trim());
  });
  assert.ok(encontradas >= 15, "esperadas as rotas da plataforma");
});

test("registo de utilizadores exige permissao de gestao de utilizadores", function () {
  var fonte = ler("routers/auth.js");
  assert.match(fonte, /router\.post\("\/register", authenticate, requireModuloOuRole\("utilizadores", "create"/);
});
