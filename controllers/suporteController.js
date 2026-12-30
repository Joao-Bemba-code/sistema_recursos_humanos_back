var { Op } = require("sequelize");
var {
  ArtigoConhecimento,
  SuporteConversa,
  SuporteMensagem,
  SuporteTicket,
} = require("../models");
var bot = require("../helpers/suporteBot");

// ==================== SUPORTE (widget de ajuda) ====================
// Rotas publicas (landing, login e sistema) + rotas do painel de suporte
// (super-admin da plataforma). O visitante anonimo so acede a propria conversa
// atraves do token secreto devolvido ao iniciar; nunca por id sozinho.

var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
var ORIGENS = ["landing", "login", "sistema"];
var ESTADOS_TICKET = ["Aberto", "Em andamento", "Respondido", "Fechado"];
var LIMITE_MENSAGEM = 2000;
var LIMITE_RESPOSTA = 4000;
var LIMITE_ARTIGO = 8000;

function texto(valor, max) {
  if (typeof valor !== "string") return "";
  return valor.trim().slice(0, max);
}

function escopoConversa(req) {
  var u = req && req.utilizador;
  if (!u || !u.id) return { utilizador_id: null, organizacao_id: null };
  return { utilizador_id: u.id, organizacao_id: u.organizacao_id || null };
}

function mensagemPublica(m) {
  return {
    id: m.id,
    autor: m.autor,
    texto: m.texto,
    artigo_id: m.artigo_id || null,
    createdAt: m.createdAt,
  };
}

function mensagemAdmin(m) {
  return {
    id: m.id,
    autor: m.autor,
    texto: m.texto,
    artigo_id: m.artigo_id || null,
    utilizador_id: m.utilizador_id || null,
    createdAt: m.createdAt,
  };
}

function ticketPublico(t) {
  if (!t) return null;
  return {
    id: t.id,
    referencia: bot.referenciaTicket(t.id),
    assunto: t.assunto,
    estado: t.estado,
    createdAt: t.createdAt,
  };
}

function ticketAdmin(t) {
  if (!t) return null;
  return {
    id: t.id,
    referencia: bot.referenciaTicket(t.id),
    conversa_id: t.conversa_id,
    assunto: t.assunto,
    estado: t.estado,
    prioridade: t.prioridade,
    origem: t.origem || null,
    organizacao_id: t.organizacao_id || null,
    utilizador_id: t.utilizador_id || null,
    nome_contacto: t.nome_contacto || null,
    email_contacto: t.email_contacto || null,
    artigo_id: t.artigo_id || null,
    respondido_em: t.respondido_em || null,
    fechado_em: t.fechado_em || null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

// A conversa so e acessivel a quem tem o id E o token (segredo guardado no
// navegador do visitante). Sem token valido devolve null (404).
async function buscarConversaPublica(req) {
  var body = (req && req.body) || {};
  var query = (req && req.query) || {};
  var id = String((req && req.params && req.params.id) || "").trim();
  var token = texto(body.token || query.token, 120);
  if (!id || token.length < 20) return null;
  return SuporteConversa.findOne({ where: { id: id, token: token } });
}

async function listarSugestoes() {
  var artigos = await ArtigoConhecimento.findAll({
    where: { activo: true, publico: true },
    order: [["ordem", "ASC"], ["createdAt", "ASC"]],
    limit: 4,
    attributes: ["id", "titulo", "categoria"],
  });
  return (artigos || []).map(function (a) {
    return { id: a.id, titulo: a.titulo, categoria: a.categoria || null };
  });
}

// ==================== ROTAS PUBLICAS ====================

// GET /api/publico/suporte/artigos
// Lista curta (id, titulo, categoria) dos artigos publicos usados como
// sugestoes no widget.
exports.listarArtigosPublicos = async function (req, res) {
  try {
    var sugestoes = await listarSugestoes();
    return res.status(200).json({ dados: sugestoes });
  } catch (e) {
    console.log("Erro ao listar artigos publicos de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel carregar as sugestoes." });
  }
};

// POST /api/publico/suporte/conversas
// Inicia uma conversa com o assistente. Devolve o token secreto que o
// visitante tem de enviar nos pedidos seguintes.
exports.iniciarConversa = async function (req, res) {
  try {
    var body = (req && req.body) || {};
    var origem = texto(body.origem, 30).toLowerCase();
    if (ORIGENS.indexOf(origem) === -1) origem = "landing";
    var escopo = escopoConversa(req);

    var conversa = await SuporteConversa.create({
      token: bot.gerarToken(),
      origem: origem,
      estado: "bot",
      utilizador_id: escopo.utilizador_id,
      organizacao_id: escopo.organizacao_id,
    });
    var boasVindas = await SuporteMensagem.create({
      conversa_id: conversa.id,
      autor: "bot",
      texto: bot.MENSAGENS.BOAS_VINDAS,
    });
    var sugestoes = await listarSugestoes();

    return res.status(201).json({
      id: conversa.id,
      token: conversa.token,
      estado: conversa.estado,
      mensagens: [mensagemPublica(boasVindas)],
      sugestoes: sugestoes,
      ticket: null,
    });
  } catch (e) {
    console.log("Erro ao iniciar conversa de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel iniciar a conversa. Tente novamente." });
  }
};

// GET /api/publico/suporte/conversas/:id?token=...
// Devolve a conversa e as mensagens (usado ao reabrir o widget e no polling
// enquanto existe um ticket).
exports.obterConversa = async function (req, res) {
  try {
    var conversa = await buscarConversaPublica(req);
    if (!conversa) return res.status(404).json({ error: "Conversa nao encontrada" });

    var mensagens = await SuporteMensagem.findAll({
      where: { conversa_id: conversa.id },
      order: [["createdAt", "ASC"], ["id", "ASC"]],
    });
    var ticket = await SuporteTicket.findOne({ where: { conversa_id: conversa.id } });
    var sugestoes = conversa.estado === "bot" ? await listarSugestoes() : [];

    return res.status(200).json({
      id: conversa.id,
      estado: conversa.estado,
      mensagens: (mensagens || []).map(mensagemPublica),
      ticket: ticketPublico(ticket),
      sugestoes: sugestoes,
    });
  } catch (e) {
    console.log("Erro ao obter conversa de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel carregar a conversa." });
  }
};

// POST /api/publico/suporte/conversas/:id/mensagens
// Recebe a mensagem do visitante. Se ainda nao houver ticket, o bot responde
// com base na base de conhecimento; se ja houver ticket, a mensagem fica para
// a equipa (e um ticket "Respondido" volta a "Aberto").
exports.enviarMensagem = async function (req, res) {
  try {
    var conversa = await buscarConversaPublica(req);
    if (!conversa) return res.status(404).json({ error: "Conversa nao encontrada" });

    var body = (req && req.body) || {};
    var conteudo = texto(body.texto, LIMITE_MENSAGEM);
    if (conteudo.length < 1) return res.status(400).json({ error: "Escreva uma mensagem." });
    if (conversa.estado === "fechado") {
      return res.status(409).json({ error: "Esta conversa foi encerrada. Inicie uma nova conversa." });
    }

    var visitante = await SuporteMensagem.create({
      conversa_id: conversa.id,
      autor: "visitante",
      texto: conteudo,
    });
    var criadas = [visitante];
    var semResposta = false;
    var sugestoes = [];
    var ticket = await SuporteTicket.findOne({ where: { conversa_id: conversa.id } });

    if (ticket) {
      // Conversa entregue a equipa: o bot nao se intromete.
      if (ticket.estado === "Respondido") {
        await ticket.update({ estado: "Aberto" });
        await conversa.update({ estado: "aberto" });
      }
    } else if (bot.eSaudacao(conteudo)) {
      var mSaudacao = await SuporteMensagem.create({
        conversa_id: conversa.id,
        autor: "bot",
        texto: bot.MENSAGENS.SAUDACAO,
      });
      criadas.push(mSaudacao);
      sugestoes = await listarSugestoes();
    } else {
      var artigos = await ArtigoConhecimento.findAll({
        where: { activo: true, publico: true },
        order: [["ordem", "ASC"], ["createdAt", "ASC"]],
      });
      var resultado = bot.procurarResposta(conteudo, artigos || []);
      if (resultado.artigo) {
        var resposta = resultado.artigo.titulo + "\n\n" + resultado.artigo.conteudo;
        var mBot = await SuporteMensagem.create({
          conversa_id: conversa.id,
          autor: "bot",
          texto: resposta,
          artigo_id: resultado.artigo.id || null,
        });
        criadas.push(mBot);
        sugestoes = (resultado.alternativas || []).map(function (a) {
          return { id: a.id, titulo: a.titulo, categoria: a.categoria || null };
        });
      } else {
        semResposta = true;
        var mFallback = await SuporteMensagem.create({
          conversa_id: conversa.id,
          autor: "bot",
          texto: bot.MENSAGENS.SEM_RESPOSTA,
        });
        criadas.push(mFallback);
        sugestoes = await listarSugestoes();
      }
    }

    return res.status(201).json({
      mensagens: criadas.map(mensagemPublica),
      semResposta: semResposta,
      sugestoes: sugestoes,
      ticket: ticketPublico(ticket),
    });
  } catch (e) {
    console.log("Erro ao enviar mensagem de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel enviar a mensagem. Tente novamente." });
  }
};

// POST /api/publico/suporte/conversas/:id/ticket
// Abre um ticket para a equipa SGHR a partir da conversa. Para visitantes
// anonimos exige nome e e-mail; para utilizadores com sessao valida usa os
// dados da conta (nunca a organizacao enviada pelo corpo do pedido).
exports.abrirTicket = async function (req, res) {
  try {
    var conversa = await buscarConversaPublica(req);
    if (!conversa) return res.status(404).json({ error: "Conversa nao encontrada" });
    if (conversa.estado === "fechado") {
      return res.status(409).json({ error: "Esta conversa foi encerrada. Inicie uma nova conversa." });
    }

    var existente = await SuporteTicket.findOne({ where: { conversa_id: conversa.id } });
    if (existente) {
      return res.status(200).json({ ticket: ticketPublico(existente), jaExistia: true, mensagens: [] });
    }

    var body = (req && req.body) || {};
    var u = (req && req.utilizador) || null;
    var nome = texto((u && u.nome_completo) || body.nome, 200);
    var email = texto((u && u.email) || body.email, 200).toLowerCase();
    if (nome.length < 2) return res.status(400).json({ error: "Indique o seu nome." });
    if (!EMAIL_REGEX.test(email)) return res.status(400).json({ error: "Indique um e-mail valido." });

    var assunto = texto(body.assunto, 200);
    if (assunto.length < 3) {
      var ultima = await SuporteMensagem.findOne({
        where: { conversa_id: conversa.id, autor: "visitante" },
        order: [["createdAt", "DESC"]],
      });
      assunto = ultima ? texto(ultima.texto, 80) : "";
      if (assunto.length < 3) assunto = "Pedido de apoio";
    }

    var ticket = await SuporteTicket.create({
      conversa_id: conversa.id,
      assunto: assunto,
      estado: "Aberto",
      prioridade: "Normal",
      origem: conversa.origem || null,
      organizacao_id: conversa.organizacao_id || (u && u.organizacao_id) || null,
      utilizador_id: conversa.utilizador_id || (u && u.id) || null,
      nome_contacto: nome,
      email_contacto: email,
    });
    var confirmacao = await SuporteMensagem.create({
      conversa_id: conversa.id,
      autor: "sistema",
      texto: bot.MENSAGENS.TICKET_ABERTO(bot.referenciaTicket(ticket.id)),
    });
    await conversa.update({ estado: "aberto", nome_contacto: nome, email_contacto: email });

    return res.status(201).json({
      ticket: ticketPublico(ticket),
      jaExistia: false,
      mensagens: [mensagemPublica(confirmacao)],
    });
  } catch (e) {
    console.log("Erro ao abrir ticket de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel abrir o ticket. Tente novamente." });
  }
};

// ==================== PAINEL DE SUPORTE (super-admin) ====================

function camposArtigo(body, exigirTudo) {
  var dados = {};
  if (exigirTudo || body.titulo !== undefined) {
    var titulo = texto(body.titulo, 200);
    if (titulo.length < 3) return { error: "Indique o titulo do artigo (minimo 3 caracteres)." };
    dados.titulo = titulo;
  }
  if (exigirTudo || body.conteudo !== undefined) {
    var conteudo = texto(body.conteudo, LIMITE_ARTIGO);
    if (conteudo.length < 10) return { error: "Escreva o conteudo do artigo (minimo 10 caracteres)." };
    dados.conteudo = conteudo;
  }
  if (exigirTudo || body.categoria !== undefined) {
    dados.categoria = texto(body.categoria, 100) || null;
  }
  if (exigirTudo || body.palavras_chave !== undefined) {
    dados.palavras_chave = texto(body.palavras_chave, 500) || null;
  }
  if (exigirTudo || body.publico !== undefined) {
    dados.publico = body.publico !== false;
  }
  if (exigirTudo || body.activo !== undefined) {
    dados.activo = body.activo !== false;
  }
  if (exigirTudo || body.ordem !== undefined) {
    var ordem = Number(body.ordem);
    dados.ordem = isFinite(ordem) && ordem > 0 ? Math.trunc(ordem) : 0;
  }
  return { dados: dados };
}

exports.listarArtigosAdmin = async function (req, res) {
  try {
    var artigos = await ArtigoConhecimento.findAll({
      order: [["ordem", "ASC"], ["createdAt", "ASC"]],
    });
    return res.status(200).json({ dados: artigos });
  } catch (e) {
    console.log("Erro ao listar artigos de suporte:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

exports.criarArtigo = async function (req, res) {
  try {
    var body = (req && req.body) || {};
    var r = camposArtigo(body, true);
    if (r.error) return res.status(400).json({ error: r.error });
    var artigo = await ArtigoConhecimento.create(Object.assign({}, r.dados, {
      criado_por: (req.utilizador && req.utilizador.id) || null,
    }));
    return res.status(201).json({ dados: artigo });
  } catch (e) {
    console.log("Erro ao criar artigo de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel guardar o artigo." });
  }
};

exports.actualizarArtigo = async function (req, res) {
  try {
    var artigo = await ArtigoConhecimento.findByPk(req.params.id);
    if (!artigo) return res.status(404).json({ error: "Artigo nao encontrado" });
    var body = (req && req.body) || {};
    var r = camposArtigo(body, false);
    if (r.error) return res.status(400).json({ error: r.error });
    await artigo.update(r.dados);
    return res.status(200).json({ dados: artigo });
  } catch (e) {
    console.log("Erro ao actualizar artigo de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel guardar o artigo." });
  }
};

exports.eliminarArtigo = async function (req, res) {
  try {
    var artigo = await ArtigoConhecimento.findByPk(req.params.id);
    if (!artigo) return res.status(404).json({ error: "Artigo nao encontrado" });
    await artigo.destroy();
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.log("Erro ao eliminar artigo de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel eliminar o artigo." });
  }
};

exports.listarTickets = async function (req, res) {
  try {
    var query = (req && req.query) || {};
    var where = {};
    var estado = texto(query.estado, 30);
    if (estado && ESTADOS_TICKET.indexOf(estado) !== -1) where.estado = estado;
    var busca = texto(query.busca, 100);
    if (busca) {
      where[Op.or] = [
        { assunto: { [Op.like]: "%" + busca + "%" } },
        { email_contacto: { [Op.like]: "%" + busca + "%" } },
        { nome_contacto: { [Op.like]: "%" + busca + "%" } },
      ];
    }

    var tickets = await SuporteTicket.findAll({ where: where, order: [["updatedAt", "DESC"]], limit: 200 });
    var todos = await SuporteTicket.findAll({ attributes: ["estado"] });
    var contagens = { Aberto: 0, "Em andamento": 0, Respondido: 0, Fechado: 0 };
    (todos || []).forEach(function (t) {
      if (contagens[t.estado] !== undefined) contagens[t.estado]++;
    });

    var ids = (tickets || []).map(function (t) { return t.conversa_id; }).filter(Boolean);
    var mensagens = ids.length
      ? await SuporteMensagem.findAll({
          where: { conversa_id: { [Op.in]: ids } },
          order: [["createdAt", "ASC"]],
          attributes: ["id", "conversa_id", "autor", "texto", "createdAt"],
        })
      : [];
    var porConversa = {};
    (mensagens || []).forEach(function (m) {
      if (!porConversa[m.conversa_id]) porConversa[m.conversa_id] = [];
      porConversa[m.conversa_id].push(m);
    });

    var dados = (tickets || []).map(function (t) {
      var lista = porConversa[t.conversa_id] || [];
      var ultima = lista.length ? lista[lista.length - 1] : null;
      return {
        id: t.id,
        referencia: bot.referenciaTicket(t.id),
        assunto: t.assunto,
        estado: t.estado,
        prioridade: t.prioridade,
        origem: t.origem || null,
        nome_contacto: t.nome_contacto || null,
        email_contacto: t.email_contacto || null,
        organizacao_id: t.organizacao_id || null,
        artigo_id: t.artigo_id || null,
        mensagens_total: lista.length,
        ultima_mensagem: ultima
          ? { autor: ultima.autor, texto: String(ultima.texto || "").slice(0, 140), createdAt: ultima.createdAt }
          : null,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      };
    });

    return res.status(200).json({ dados: dados, contagens: contagens });
  } catch (e) {
    console.log("Erro ao listar tickets de suporte:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

exports.obterTicket = async function (req, res) {
  try {
    var ticket = await SuporteTicket.findByPk(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Ticket nao encontrado" });
    var conversa = await SuporteConversa.findByPk(ticket.conversa_id);
    var mensagens = await SuporteMensagem.findAll({
      where: { conversa_id: ticket.conversa_id },
      order: [["createdAt", "ASC"], ["id", "ASC"]],
    });
    return res.status(200).json({
      dados: {
        ticket: ticketAdmin(ticket),
        conversa: conversa ? {
          id: conversa.id,
          origem: conversa.origem || null,
          estado: conversa.estado,
          utilizador_id: conversa.utilizador_id || null,
          organizacao_id: conversa.organizacao_id || null,
        } : null,
        mensagens: (mensagens || []).map(mensagemAdmin),
      },
    });
  } catch (e) {
    console.log("Erro ao obter ticket de suporte:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

exports.responderTicket = async function (req, res) {
  try {
    var ticket = await SuporteTicket.findByPk(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Ticket nao encontrado" });
    if (ticket.estado === "Fechado") {
      return res.status(409).json({ error: "Este ticket esta fechado. Mude o estado para o reabrir antes de responder." });
    }
    var body = (req && req.body) || {};
    var conteudo = texto(body.texto, LIMITE_RESPOSTA);
    if (conteudo.length < 1) return res.status(400).json({ error: "Escreva a resposta." });

    var mensagem = await SuporteMensagem.create({
      conversa_id: ticket.conversa_id,
      autor: "equipa",
      texto: conteudo,
      utilizador_id: (req.utilizador && req.utilizador.id) || null,
    });
    await ticket.update({ estado: "Respondido", respondido_em: new Date() });
    await SuporteConversa.update(
      { estado: "respondido" },
      { where: { id: ticket.conversa_id } }
    );

    return res.status(201).json({ dados: mensagemAdmin(mensagem), ticket: ticketAdmin(ticket) });
  } catch (e) {
    console.log("Erro ao responder ticket de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel enviar a resposta." });
  }
};

exports.actualizarTicket = async function (req, res) {
  try {
    var body = (req && req.body) || {};
    var estado = texto(body.estado, 30);
    if (ESTADOS_TICKET.indexOf(estado) === -1) {
      return res.status(400).json({ error: "Estado invalido" });
    }
    var ticket = await SuporteTicket.findByPk(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Ticket nao encontrado" });

    await ticket.update({
      estado: estado,
      fechado_em: estado === "Fechado" ? new Date() : null,
    });
    var estadoConversa = estado === "Fechado"
      ? "fechado"
      : estado === "Respondido"
        ? "respondido"
        : "aberto";
    await SuporteConversa.update(
      { estado: estadoConversa },
      { where: { id: ticket.conversa_id } }
    );

    return res.status(200).json({ dados: ticketAdmin(ticket) });
  } catch (e) {
    console.log("Erro ao actualizar ticket de suporte:", e.message);
    return res.status(500).json({ error: "Nao foi possivel actualizar o ticket." });
  }
};

// Transforma um ticket resolvido num artigo da base de conhecimento.
// A equipa revê o texto antes de guardar (aprendizagem com aprovacao humana).
exports.criarArtigoDeTicket = async function (req, res) {
  try {
    var ticket = await SuporteTicket.findByPk(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Ticket nao encontrado" });
    var body = (req && req.body) || {};

    var titulo = texto(body.titulo, 200) || texto(ticket.assunto, 200);
    if (titulo.length < 3) return res.status(400).json({ error: "Indique o titulo do artigo." });

    var conteudo = texto(body.conteudo, LIMITE_ARTIGO);
    if (!conteudo) {
      var mensagens = await SuporteMensagem.findAll({
        where: { conversa_id: ticket.conversa_id },
        order: [["createdAt", "ASC"]],
      });
      var resposta = null;
      (mensagens || []).forEach(function (m) {
        if (m.autor === "equipa") resposta = m.texto;
      });
      if (resposta) conteudo = texto(resposta, LIMITE_ARTIGO);
    }
    if (conteudo.length < 10) {
      return res.status(400).json({ error: "Escreva o conteudo do artigo (ou responda primeiro ao ticket)." });
    }

    var palavras = texto(body.palavras_chave, 500) || bot.sugerirPalavrasChave(titulo + " " + conteudo, 6);
    var ordem = Number(body.ordem);
    var artigo = await ArtigoConhecimento.create({
      titulo: titulo,
      categoria: texto(body.categoria, 100) || "Duvidas frequentes",
      palavras_chave: palavras || null,
      conteudo: conteudo,
      publico: body.publico !== false,
      activo: body.activo !== false,
      ordem: isFinite(ordem) && ordem > 0 ? Math.trunc(ordem) : 0,
      criado_por: (req.utilizador && req.utilizador.id) || null,
    });
    await ticket.update({ artigo_id: artigo.id });

    return res.status(201).json({ artigo: artigo, ticket: ticketAdmin(ticket) });
  } catch (e) {
    console.log("Erro ao criar artigo a partir de ticket:", e.message);
    return res.status(500).json({ error: "Nao foi possivel criar o artigo." });
  }
};
