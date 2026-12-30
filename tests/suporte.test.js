var test = require("node:test");
var assert = require("node:assert/strict");
var { fakeRes, fakeReq, comStubs } = require("./helpersTestes");

process.env.SECRET = process.env.SECRET || "segredo-de-teste-com-mais-de-32-caracteres-1234567890";

var models = require("../models");
var { ArtigoConhecimento, SuporteConversa, SuporteMensagem, SuporteTicket } = models;
var bot = require("../helpers/suporteBot");
var suporte = require("../controllers/suporteController");

var TOKEN_OK = "token-secreto-da-conversa-1234567890abcdef";

var ARTIGOS = [
  {
    id: "art-biometro",
    titulo: "Funciona com relógio biométrico?",
    categoria: "Assiduidade",
    palavras_chave: "relogio, biometrico, ponto, picagem, assiduidade, equipamento",
    conteudo: "O SGHR pode receber dados de relógios biométricos compatíveis para alimentar a assiduidade.",
    activo: true,
    publico: true,
    ordem: 5,
  },
  {
    id: "art-comeco",
    titulo: "Como começo a usar o SGHR?",
    categoria: "Planos e contratação",
    palavras_chave: "comecar, comeco, demonstracao, teste, conta, plano, planos, preco, preco, custos",
    conteudo: "O primeiro passo é pedir uma demonstração através do formulário na página inicial.",
    activo: true,
    publico: true,
    ordem: 7,
  },
  {
    id: "art-empresas",
    titulo: "Posso gerir várias empresas?",
    categoria: "Organizações",
    palavras_chave: "varias empresas, multi-organizacao, organizacoes, empresas, filiais",
    conteudo: "Sim. O SGHR é multi-organização, com a informação de cada empresa separada.",
    activo: true,
    publico: true,
    ordem: 3,
  },
];

function conversaFake(extra) {
  var c = Object.assign({
    id: "conv-1",
    token: TOKEN_OK,
    origem: "landing",
    estado: "bot",
    utilizador_id: null,
    organizacao_id: null,
    updates: [],
    update: async function (dados) {
      c.updates.push(dados);
      Object.assign(c, dados);
      return c;
    },
  }, extra || {});
  return c;
}

function ticketFake(extra) {
  var t = Object.assign({
    id: "abcdef12-3456-4789-8abc-def012345678",
    conversa_id: "conv-1",
    assunto: "Problema no acesso",
    estado: "Aberto",
    prioridade: "Normal",
    origem: "landing",
    organizacao_id: null,
    utilizador_id: null,
    nome_contacto: "Ana",
    email_contacto: "ana@empresa.ao",
    artigo_id: null,
    respondido_em: null,
    fechado_em: null,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    updates: [],
    update: async function (dados) {
      t.updates.push(dados);
      Object.assign(t, dados);
      return t;
    },
  }, extra || {});
  return t;
}

function mensagemFake(dados) {
  return Object.assign({
    id: "msg-" + Math.random().toString(16).slice(2, 8),
    createdAt: new Date(),
  }, dados);
}

// ==================== MOTOR DO BOT (funcoes puras) ====================

test("bot encontra o artigo certo e ignora acentos e maiusculas", function () {
  var r = bot.procurarResposta("RELÓGIO biométrico funciona?", ARTIGOS);
  assert.equal(r.artigo && r.artigo.id, "art-biometro");
});

test("bot encontra artigo por palavra-chave mesmo sem acento", function () {
  var r = bot.procurarResposta("como comecar?", ARTIGOS);
  assert.equal(r.artigo && r.artigo.id, "art-comeco");
  var r2 = bot.procurarResposta("quero gerir varias empresas", ARTIGOS);
  assert.equal(r2.artigo && r2.artigo.id, "art-empresas");
});

test("bot nao inventa resposta quando nao ha artigo relacionado", function () {
  var r = bot.procurarResposta("qual e a capital da Australia?", ARTIGOS);
  assert.equal(r.artigo, null);
  var vazio = bot.procurarResposta("", ARTIGOS);
  assert.equal(vazio.artigo, null);
});

test("bot reconhece saudacoes e gera token/referencia", function () {
  assert.equal(bot.eSaudacao("Olá, bom dia!"), true);
  assert.equal(bot.eSaudacao("bom dia, como começo?"), false);
  assert.match(bot.gerarToken(), /^[a-f0-9]{48}$/);
  assert.equal(bot.referenciaTicket("abcdef12-3456-4789-8abc-def012345678"), "ABCDEF12");
  assert.equal(bot.sugerirPalavrasChave("Problema no acesso ao portal", 2), "problema, acesso");
});

// ==================== ROTAS PUBLICAS ====================

test("iniciar conversa cria token secreto e mensagem de boas-vindas", async function () {
  var criada = null;
  var msgCriada = null;
  await comStubs([
    [SuporteConversa, "create", async function (dados) {
      criada = Object.assign({ id: "conv-nova" }, dados);
      return criada;
    }],
    [SuporteMensagem, "create", async function (dados) {
      msgCriada = Object.assign({ id: "msg-1", createdAt: new Date() }, dados);
      return msgCriada;
    }],
    [ArtigoConhecimento, "findAll", async function () {
      return [{ id: "art-1", titulo: "O que é o SGHR?", categoria: "Geral" }];
    }],
  ], async function () {
    var res = fakeRes();
    await suporte.iniciarConversa(
      fakeReq({ body: { origem: "login", organizacao_id: "org-hack", utilizador_id: "u-hack" } }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.id, "conv-nova");
    assert.equal(res.body.token, criada.token);
    assert.equal(criada.origem, "login");
    assert.equal(criada.estado, "bot");
    assert.equal(criada.organizacao_id, null);
    assert.equal(criada.utilizador_id, null);
    assert.equal(msgCriada.autor, "bot");
    assert.equal(msgCriada.texto, bot.MENSAGENS.BOAS_VINDAS);
    assert.equal(res.body.sugestoes.length, 1);
  });
});

test("iniciar conversa com sessao valida liga conversa ao utilizador e a sua organizacao", async function () {
  var criada = null;
  await comStubs([
    [SuporteConversa, "create", async function (dados) {
      criada = Object.assign({ id: "conv-nova" }, dados);
      return criada;
    }],
    [SuporteMensagem, "create", async function (dados) { return mensagemFake(dados); }],
    [ArtigoConhecimento, "findAll", async function () { return []; }],
  ], async function () {
    var res = fakeRes();
    await suporte.iniciarConversa(
      fakeReq({
        body: { origem: "sistema", organizacao_id: "org-outra" },
        utilizador: { id: "u-1", organizacao_id: "org-A" },
      }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(criada.utilizador_id, "u-1");
    assert.equal(criada.organizacao_id, "org-A");
    assert.equal(criada.origem, "sistema");
  });
});

test("origem invalida cai para landing", async function () {
  var criada = null;
  await comStubs([
    [SuporteConversa, "create", async function (dados) { criada = dados; return Object.assign({ id: "c" }, dados); }],
    [SuporteMensagem, "create", async function (dados) { return mensagemFake(dados); }],
    [ArtigoConhecimento, "findAll", async function () { return []; }],
  ], async function () {
    var res = fakeRes();
    await suporte.iniciarConversa(fakeReq({ body: { origem: "<script>" } }), res);
    assert.equal(criada.origem, "landing");
  });
});

test("conversa sem token ou com token errado nao e devolvida (anti-IDOR)", async function () {
  var consultas = 0;
  await comStubs([
    [SuporteConversa, "findOne", async function (opcoes) {
      consultas++;
      return opcoes.where.token === TOKEN_OK ? conversaFake() : null;
    }],
  ], async function () {
    var semToken = fakeRes();
    await suporte.obterConversa(fakeReq({ params: { id: "conv-1" }, query: {} }), semToken);
    assert.equal(semToken.statusCode, 404);

    var tokenErrado = fakeRes();
    await suporte.obterConversa(fakeReq({ params: { id: "conv-1" }, query: { token: "outro-token-qualquer-1234567890" } }), tokenErrado);
    assert.equal(tokenErrado.statusCode, 404);
    assert.equal(consultas, 1, "sem token nem chega a consultar a BD");
  });
});

test("obter conversa valida devolve mensagens, ticket e sugestoes", async function () {
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake(); }],
    [SuporteMensagem, "findAll", async function () {
      return [{ id: "m1", autor: "bot", texto: "Olá", artigo_id: null, createdAt: new Date() }];
    }],
    [SuporteTicket, "findOne", async function () { return ticketFake(); }],
    [ArtigoConhecimento, "findAll", async function () {
      return [{ id: "art-1", titulo: "O que é o SGHR?", categoria: "Geral" }];
    }],
  ], async function () {
    var res = fakeRes();
    await suporte.obterConversa(fakeReq({ params: { id: "conv-1" }, query: { token: TOKEN_OK } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mensagens.length, 1);
    assert.equal(res.body.ticket.referencia, "ABCDEF12");
    assert.equal(res.body.ticket.email_contacto, undefined, "rota publica nao expoe e-mail do contacto");
    assert.equal(res.body.sugestoes.length, 1);
  });
});

test("enviar mensagem sem token valido e recusado", async function () {
  var criadas = 0;
  await comStubs([
    [SuporteConversa, "findOne", async function () { return null; }],
    [SuporteMensagem, "create", async function (dados) { criadas++; return mensagemFake(dados); }],
  ], async function () {
    var res = fakeRes();
    await suporte.enviarMensagem(
      fakeReq({ params: { id: "conv-1" }, body: { token: "errado-errado-errado-123456", texto: "olá" } }),
      res
    );
    assert.equal(res.statusCode, 404);
    assert.equal(criadas, 0);
  });
});

test("bot responde com o artigo quando ha correspondencia", async function () {
  var criadas = [];
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake(); }],
    [SuporteMensagem, "create", async function (dados) { var m = mensagemFake(dados); criadas.push(m); return m; }],
    [SuporteTicket, "findOne", async function () { return null; }],
    [ArtigoConhecimento, "findAll", async function () { return ARTIGOS; }],
  ], async function () {
    var res = fakeRes();
    await suporte.enviarMensagem(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, texto: "Funciona com relogio biometrico?" } }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(criadas.length, 2);
    assert.equal(criadas[0].autor, "visitante");
    assert.equal(criadas[1].autor, "bot");
    assert.equal(criadas[1].artigo_id, "art-biometro");
    assert.match(criadas[1].texto, /relógio biométrico/i);
    assert.equal(res.body.semResposta, false);
    assert.equal(res.body.mensagens.length, 2);
  });
});

test("bot sinaliza sem resposta quando nao encontra artigo", async function () {
  var criadas = [];
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake(); }],
    [SuporteMensagem, "create", async function (dados) { var m = mensagemFake(dados); criadas.push(m); return m; }],
    [SuporteTicket, "findOne", async function () { return null; }],
    [ArtigoConhecimento, "findAll", async function () { return ARTIGOS; }],
  ], async function () {
    var res = fakeRes();
    await suporte.enviarMensagem(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, texto: "xyzabc pergunta sem sentido" } }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.semResposta, true);
    assert.equal(criadas[1].texto, bot.MENSAGENS.SEM_RESPOSTA);
    assert.equal(criadas[1].artigo_id, undefined);
  });
});

test("quando ja existe ticket o bot nao responde e o ticket Respondido reabre", async function () {
  var criadas = [];
  var conversa = conversaFake({ estado: "respondido" });
  var ticket = ticketFake({ estado: "Respondido" });
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversa; }],
    [SuporteMensagem, "create", async function (dados) { var m = mensagemFake(dados); criadas.push(m); return m; }],
    [SuporteTicket, "findOne", async function () { return ticket; }],
    [ArtigoConhecimento, "findAll", async function () { throw new Error("nao devia consultar artigos"); }],
  ], async function () {
    var res = fakeRes();
    await suporte.enviarMensagem(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, texto: "Já passou algum tempo, alguma novidade?" } }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(criadas.length, 1, "so guarda a mensagem do visitante");
    assert.equal(criadas[0].autor, "visitante");
    assert.equal(ticket.updates[0].estado, "Aberto");
    assert.equal(conversa.estado, "aberto");
    assert.equal(res.body.semResposta, false);
  });
});

test("conversa fechada recusa novas mensagens e novos tickets", async function () {
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake({ estado: "fechado" }); }],
    [SuporteMensagem, "create", async function () { throw new Error("nao devia criar mensagem"); }],
    [SuporteTicket, "findOne", async function () { throw new Error("nao devia consultar ticket"); }],
  ], async function () {
    var res1 = fakeRes();
    await suporte.enviarMensagem(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, texto: "Olá?" } }),
      res1
    );
    assert.equal(res1.statusCode, 409);

    var res2 = fakeRes();
    await suporte.abrirTicket(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, nome: "Ana", email: "ana@empresa.ao" } }),
      res2
    );
    assert.equal(res2.statusCode, 409);
  });
});

test("abrir ticket anonimo exige nome e e-mail validos", async function () {
  var criados = 0;
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake(); }],
    [SuporteTicket, "findOne", async function () { return null; }],
    [SuporteTicket, "create", async function (dados) { criados++; return ticketFake(dados); }],
  ], async function () {
    var res = fakeRes();
    await suporte.abrirTicket(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, nome: "", email: "invalido" } }),
      res
    );
    assert.equal(res.statusCode, 400);
    assert.equal(criados, 0);
  });
});

test("abrir ticket usa dados do corpo apenas quando anonimo e ignora organizacao enviada", async function () {
  var criado = null;
  var msgSistema = null;
  var conversa = conversaFake();
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversa; }],
    [SuporteTicket, "findOne", async function () { return null; }],
    [SuporteTicket, "create", async function (dados) { criado = dados; return ticketFake(dados); }],
    [SuporteMensagem, "create", async function (dados) { msgSistema = mensagemFake(dados); return msgSistema; }],
  ], async function () {
    var res = fakeRes();
    await suporte.abrirTicket(
      fakeReq({
        params: { id: "conv-1" },
        body: {
          token: TOKEN_OK,
          nome: "Carlos Silva",
          email: "CARLOS@Empresa.ao",
          assunto: "Dúvida sobre férias",
          organizacao_id: "org-hack",
          utilizador_id: "u-hack",
        },
      }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.jaExistia, false);
    assert.equal(criado.nome_contacto, "Carlos Silva");
    assert.equal(criado.email_contacto, "carlos@empresa.ao");
    assert.equal(criado.organizacao_id, null);
    assert.equal(criado.utilizador_id, null);
    assert.equal(criado.assunto, "Dúvida sobre férias");
    assert.equal(criado.estado, "Aberto");
    assert.equal(msgSistema.autor, "sistema");
    assert.equal(msgSistema.texto, bot.MENSAGENS.TICKET_ABERTO("ABCDEF12"));
    assert.equal(conversa.estado, "aberto");
    assert.equal(res.body.ticket.referencia, "ABCDEF12");
  });
});

test("abrir ticket com sessao valida usa nome, e-mail e organizacao do token", async function () {
  var criado = null;
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake({ utilizador_id: "u-1", organizacao_id: "org-A" }); }],
    [SuporteTicket, "findOne", async function () { return null; }],
    [SuporteTicket, "create", async function (dados) { criado = dados; return ticketFake(dados); }],
    [SuporteMensagem, "findOne", async function () { return { texto: "Não consigo entrar na minha conta" }; }],
    [SuporteMensagem, "create", async function (dados) { return mensagemFake(dados); }],
  ], async function () {
    var res = fakeRes();
    await suporte.abrirTicket(
      fakeReq({
        params: { id: "conv-1" },
        body: { token: TOKEN_OK, nome: "Outro Nome", email: "outro@evil.ao", organizacao_id: "org-hack" },
        utilizador: { id: "u-1", nome_completo: "Maria Real", email: "maria@org-a.ao", organizacao_id: "org-A" },
      }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(criado.nome_contacto, "Maria Real");
    assert.equal(criado.email_contacto, "maria@org-a.ao");
    assert.equal(criado.organizacao_id, "org-A");
    assert.equal(criado.utilizador_id, "u-1");
    assert.equal(criado.assunto, "Não consigo entrar na minha conta");
  });
});

test("abrir ticket quando ja existe devolve o existente sem duplicar", async function () {
  var criados = 0;
  var existente = ticketFake();
  await comStubs([
    [SuporteConversa, "findOne", async function () { return conversaFake(); }],
    [SuporteTicket, "findOne", async function () { return existente; }],
    [SuporteTicket, "create", async function () { criados++; return existente; }],
  ], async function () {
    var res = fakeRes();
    await suporte.abrirTicket(
      fakeReq({ params: { id: "conv-1" }, body: { token: TOKEN_OK, nome: "Ana", email: "ana@empresa.ao" } }),
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.jaExistia, true);
    assert.equal(criados, 0);
  });
});

// ==================== PAINEL DE SUPORTE ====================

test("criar artigo valida titulo e conteudo e guarda criado_por", async function () {
  var criado = null;
  await comStubs([
    [ArtigoConhecimento, "create", async function (dados) { criado = Object.assign({ id: "art-novo" }, dados); return criado; }],
  ], async function () {
    var invalido = fakeRes();
    await suporte.criarArtigo(fakeReq({ body: { titulo: "ab", conteudo: "conteudo suficientemente longo" } }), invalido);
    assert.equal(invalido.statusCode, 400);

    var invalido2 = fakeRes();
    await suporte.criarArtigo(fakeReq({ body: { titulo: "Titulo valido", conteudo: "curto" } }), invalido2);
    assert.equal(invalido2.statusCode, 400);
    assert.equal(criado, null);

    var res = fakeRes();
    await suporte.criarArtigo(
      fakeReq({
        body: {
          titulo: "Como exportar relatorios?",
          conteudo: "Abra o menu Relatorios e escolha o periodo que pretende exportar.",
          palavras_chave: "relatorios, exportar, excel, pdf",
          categoria: "Relatorios",
          ordem: "4",
          publico: true,
          activo: true,
        },
        utilizador: { id: "super-1", super_admin: true },
      }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(criado.criado_por, "super-1");
    assert.equal(criado.ordem, 4);
    assert.equal(criado.publico, true);
  });
});

test("actualizar artigo aplica so os campos enviados e 404 se nao existir", async function () {
  var artigo = {
    id: "art-1", titulo: "Titulo antigo", conteudo: "Conteudo antigo do artigo", categoria: "Geral",
    palavras_chave: null, publico: true, activo: true, ordem: 1,
    updates: [],
    update: async function (dados) { artigo.updates.push(dados); Object.assign(artigo, dados); return artigo; },
  };
  await comStubs([
    [ArtigoConhecimento, "findByPk", async function (id) { return id === "art-1" ? artigo : null; }],
  ], async function () {
    var res = fakeRes();
    await suporte.actualizarArtigo(fakeReq({ params: { id: "art-1" }, body: { activo: false } }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(artigo.updates[0], { activo: false });
    assert.equal(artigo.titulo, "Titulo antigo");

    var naoExiste = fakeRes();
    await suporte.actualizarArtigo(fakeReq({ params: { id: "art-x" }, body: { activo: false } }), naoExiste);
    assert.equal(naoExiste.statusCode, 404);
  });
});

test("eliminar artigo apaga o registo ou devolve 404", async function () {
  var apagado = false;
  await comStubs([
    [ArtigoConhecimento, "findByPk", async function (id) {
      if (id !== "art-1") return null;
      return { id: "art-1", destroy: async function () { apagado = true; } };
    }],
  ], async function () {
    var res = fakeRes();
    await suporte.eliminarArtigo(fakeReq({ params: { id: "art-1" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(apagado, true);

    var res2 = fakeRes();
    await suporte.eliminarArtigo(fakeReq({ params: { id: "art-2" } }), res2);
    assert.equal(res2.statusCode, 404);
  });
});

test("responder ticket guarda mensagem da equipa e marca Respondido", async function () {
  var criada = null;
  var conversaUpdates = [];
  var ticket = ticketFake({ estado: "Aberto" });
  await comStubs([
    [SuporteTicket, "findByPk", async function () { return ticket; }],
    [SuporteMensagem, "create", async function (dados) { criada = mensagemFake(dados); return criada; }],
    [SuporteConversa, "update", async function (dados, opcoes) { conversaUpdates.push({ dados: dados, opcoes: opcoes }); }],
  ], async function () {
    var vazia = fakeRes();
    await suporte.responderTicket(fakeReq({ params: { id: ticket.id }, body: { texto: "   " }, utilizador: { id: "super-1" } }), vazia);
    assert.equal(vazia.statusCode, 400);

    var res = fakeRes();
    await suporte.responderTicket(
      fakeReq({ params: { id: ticket.id }, body: { texto: "Ja pode repor a palavra-passe no menu Configuracoes." }, utilizador: { id: "super-1" } }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(criada.autor, "equipa");
    assert.equal(criada.utilizador_id, "super-1");
    assert.equal(criada.conversa_id, "conv-1");
    assert.equal(ticket.estado, "Respondido");
    assert.ok(ticket.respondido_em);
    assert.equal(conversaUpdates[0].dados.estado, "respondido");
    assert.equal(conversaUpdates[0].opcoes.where.id, "conv-1");
  });
});

test("ticket fechado nao aceita resposta ate ser reaberto", async function () {
  await comStubs([
    [SuporteTicket, "findByPk", async function () { return ticketFake({ estado: "Fechado" }); }],
    [SuporteMensagem, "create", async function () { throw new Error("nao devia criar mensagem"); }],
  ], async function () {
    var res = fakeRes();
    await suporte.responderTicket(fakeReq({ params: { id: "t1" }, body: { texto: "Resposta" }, utilizador: { id: "super-1" } }), res);
    assert.equal(res.statusCode, 409);
  });
});

test("actualizar estado do ticket sincroniza a conversa e valida o estado", async function () {
  var conversaUpdates = [];
  var ticket = ticketFake({ estado: "Aberto" });
  await comStubs([
    [SuporteTicket, "findByPk", async function () { return ticket; }],
    [SuporteConversa, "update", async function (dados, opcoes) { conversaUpdates.push({ dados: dados, opcoes: opcoes }); }],
  ], async function () {
    var invalido = fakeRes();
    await suporte.actualizarTicket(fakeReq({ params: { id: ticket.id }, body: { estado: "Hacked" } }), invalido);
    assert.equal(invalido.statusCode, 400);

    var fechar = fakeRes();
    await suporte.actualizarTicket(fakeReq({ params: { id: ticket.id }, body: { estado: "Fechado" } }), fechar);
    assert.equal(fechar.statusCode, 200);
    assert.equal(ticket.estado, "Fechado");
    assert.ok(ticket.fechado_em);
    assert.equal(conversaUpdates[0].dados.estado, "fechado");

    var reabrir = fakeRes();
    await suporte.actualizarTicket(fakeReq({ params: { id: ticket.id }, body: { estado: "Em andamento" } }), reabrir);
    assert.equal(reabrir.statusCode, 200);
    assert.equal(ticket.fechado_em, null);
    assert.equal(conversaUpdates[1].dados.estado, "aberto");
  });
});

test("criar artigo a partir de ticket usa a resposta da equipa e liga o artigo ao ticket", async function () {
  var artigoCriado = null;
  var ticket = ticketFake({ estado: "Respondido", assunto: "Como repor palavra-passe" });
  await comStubs([
    [SuporteTicket, "findByPk", async function () { return ticket; }],
    [SuporteMensagem, "findAll", async function () {
      return [
        { autor: "visitante", texto: "Esqueci a senha" },
        { autor: "equipa", texto: "Va a Configuracoes e escolha Repor palavra-passe do utilizador." },
      ];
    }],
    [ArtigoConhecimento, "create", async function (dados) { artigoCriado = Object.assign({ id: "art-novo" }, dados); return artigoCriado; }],
  ], async function () {
    var res = fakeRes();
    await suporte.criarArtigoDeTicket(
      fakeReq({ params: { id: ticket.id }, body: {}, utilizador: { id: "super-1" } }),
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(artigoCriado.titulo, "Como repor palavra-passe");
    assert.match(artigoCriado.conteudo, /Configuracoes/);
    assert.ok(artigoCriado.palavras_chave && artigoCriado.palavras_chave.length > 0);
    assert.equal(artigoCriado.criado_por, "super-1");
    assert.equal(ticket.artigo_id, "art-novo");
  });
});

test("criar artigo a partir de ticket sem resposta da equipa exige conteudo", async function () {
  var ticket = ticketFake({ estado: "Aberto" });
  await comStubs([
    [SuporteTicket, "findByPk", async function () { return ticket; }],
    [SuporteMensagem, "findAll", async function () { return [{ autor: "visitante", texto: "Pergunta" }]; }],
  ], async function () {
    var res = fakeRes();
    await suporte.criarArtigoDeTicket(fakeReq({ params: { id: ticket.id }, body: {}, utilizador: { id: "super-1" } }), res);
    assert.equal(res.statusCode, 400);
  });
});

test("listar tickets filtra por estado e devolve contagens por estado", async function () {
  var opcoesUsadas = null;
  await comStubs([
    [SuporteTicket, "findAll", async function (opcoes) {
      if (opcoes && opcoes.limit) { opcoesUsadas = opcoes; return [ticketFake({ estado: "Aberto" })]; }
      return [{ estado: "Aberto" }, { estado: "Aberto" }, { estado: "Respondido" }];
    }],
    [SuporteMensagem, "findAll", async function () {
      return [{ id: "m1", conversa_id: "conv-1", autor: "visitante", texto: "Mensagem", createdAt: new Date() }];
    }],
  ], async function () {
    var res = fakeRes();
    await suporte.listarTickets(fakeReq({ query: { estado: "Aberto", busca: "ana" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(opcoesUsadas.where.estado, "Aberto");
    assert.ok(opcoesUsadas.where[require("sequelize").Op.or]);
    assert.equal(res.body.dados.length, 1);
    assert.equal(res.body.dados[0].mensagens_total, 1);
    assert.equal(res.body.dados[0].ultima_mensagem.autor, "visitante");
    assert.equal(res.body.contagens.Aberto, 2);
    assert.equal(res.body.contagens.Respondido, 1);
  });
});

test("rotas: publico exige token nas conversas e plataforma exige super-admin", function () {
  var fs = require("fs");
  var path = require("path");
  var publicoRouters = fs.readFileSync(path.join(__dirname, "..", "routers", "publico.js"), "utf8");
  var plataformaRouters = fs.readFileSync(path.join(__dirname, "..", "routers", "plataforma.js"), "utf8");
  assert.match(publicoRouters, /authenticateOptional/);
  assert.match(publicoRouters, /limiteSuporteMensagem/);
  var rotasSuporte = plataformaRouters.split("\n").filter(function (l) { return l.indexOf("/suporte/") !== -1; });
  assert.ok(rotasSuporte.length >= 8);
  rotasSuporte.forEach(function (linha) {
    assert.match(linha, /requireSuperAdmin/);
  });
});
