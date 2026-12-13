var { Op } = require("sequelize");
var { CicloAvaliacao, AvaliacaoDesempenho, AvaliacaoAcao, Colaborador, Utilizador, TarefaAlocacao } = require("../models");
var { ORG_INEXISTENTE, incluirColaboradorDaOrg } = require("../helpers/organizacao");
var { termoLike, camposColaboradorAlias } = require("../helpers/pesquisa");
var notificacaoController = require("./notificacaoController");

// ==================== CICLOS ====================

var listCiclos = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 15;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var estado = req.query.estado;

    var where = { organizacao_id: req.organizacao_id || ORG_INEXISTENTE };
    if (search) {
      where[Op.or] = [
        { nome: { [Op.like]: "%" + search + "%" } },
        { descricao: { [Op.like]: "%" + search + "%" } },
      ];
    }
    if (estado) where.estado = estado;

    var { count, rows } = await CicloAvaliacao.findAndCountAll({
      where: where,
      order: [["data_inicio", "DESC"]],
      limit: limit,
      offset: offset,
    });

    return res.status(200).json({
      dados: rows,
      paginacao: {
        total: count,
        pagina: page,
        limite: limit,
        total_paginas: Math.ceil(count / limit),
      },
    });
  } catch (e) {
    console.log("Erro ao listar ciclos de avaliacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getCiclo = async function (req, res) {
  try {
    var ciclo = await CicloAvaliacao.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
      include: [
        { model: AvaliacaoDesempenho, as: "avaliacoes", required: false, include: [
          incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador"]),
        ] },
      ],
    });

    if (!ciclo) {
      return res.status(404).json({ error: "Ciclo de avaliacao nao encontrado" });
    }

    return res.status(200).json({ dados: ciclo });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createCiclo = async function (req, res) {
  try {
    var dados = req.body;

    if (!dados.nome || !dados.data_inicio || !dados.data_fim) {
      return res.status(400).json({ error: "nome, data_inicio e data_fim sao obrigatorios" });
    }

    if (!req.organizacao_id) {
      return res.status(403).json({ error: "A sua conta nao esta associada a uma organizacao" });
    }
    dados.organizacao_id = req.organizacao_id;

    var ciclo = await CicloAvaliacao.create(dados);

    return res.status(201).json({
      mensagem: "Ciclo de avaliacao criado com sucesso",
      dados: ciclo,
    });
  } catch (e) {
    console.log("Erro ao criar ciclo de avaliacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updateCiclo = async function (req, res) {
  try {
    var ciclo = await CicloAvaliacao.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!ciclo) {
      return res.status(404).json({ error: "Ciclo de avaliacao nao encontrado" });
    }

    var camposProtegidos = ["id", "organizacao_id", "createdAt", "updatedAt"];
    var dadosActualizar = {};

    var keys = Object.keys(req.body);
    for (var i = 0; i < keys.length; i++) {
      if (camposProtegidos.indexOf(keys[i]) === -1) {
        dadosActualizar[keys[i]] = req.body[keys[i]];
      }
    }

    await ciclo.update(dadosActualizar);

    return res.status(200).json({
      mensagem: "Ciclo de avaliacao actualizado com sucesso",
      dados: ciclo,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removeCiclo = async function (req, res) {
  try {
    var ciclo = await CicloAvaliacao.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!ciclo) {
      return res.status(404).json({ error: "Ciclo de avaliacao nao encontrado" });
    }

    var temAvaliacoes = await AvaliacaoDesempenho.count({ where: { ciclo_id: req.params.id } });
    if (temAvaliacoes > 0) {
      return res.status(400).json({ error: "Nao e possivel eliminar ciclo com avaliacoes associadas" });
    }

    await ciclo.destroy();

    return res.status(200).json({ mensagem: "Ciclo de avaliacao eliminado com sucesso" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== AVALIACOES ====================

var calcularClassificacao = function (notaFinal) {
  if (notaFinal >= 18) return "Excelente";
  if (notaFinal >= 15) return "Bom";
  if (notaFinal >= 10) return "Suficiente";
  if (notaFinal >= 5) return "Insuficiente";
  return "Mau";
};

// ==================== NOTAS AUTOMATICAS (a partir das tarefas) ====================

// As notas da avaliacao sao automaticas, calculadas a partir das tarefas
// validadas do colaborador dentro do periodo do ciclo:
//   - nota tecnica        = media das notas automaticas das tarefas validadas
//   - nota comportamental = pontualidade (20 x tarefas dentro do prazo / total)
//   - nota final          = media das duas
// O administrador apenas comenta e valida; nao escreve notas.
var calcularAutoNotas = async function (colaboradorId, ciclo, organizacaoId) {
  var inicio = new Date(ciclo.data_inicio + "T00:00:00");
  var fim = new Date(ciclo.data_fim + "T23:59:59");

  var alocacoes = await TarefaAlocacao.findAll({
    where: {
      organizacao_id: organizacaoId,
      colaborador_id: colaboradorId,
      estado: "Validada",
      janela_fim: { [Op.between]: [inicio, fim] },
    },
    order: [["janela_fim", "ASC"]],
  });

  var total = alocacoes.length;
  var dentroPrazo = 0;
  var soma = 0;
  var comNota = 0;

  alocacoes.forEach(function (a) {
    var nota = a.nota !== null && a.nota !== undefined ? parseFloat(a.nota) : null;
    if (nota !== null && !isNaN(nota)) {
      soma += nota;
      comNota++;
      // Nota >= 12 significa que terminou dentro da janela (12/16/20);
      // nota 5 e entregue no/fora do prazo.
      if (nota >= 12) dentroPrazo++;
    }
  });

  var calculo = {
    total_tarefas: total,
    dentro_prazo: dentroPrazo,
    nota_tecnica: null,
    nota_comportamental: null,
    nota_final: null,
    classificacao: null,
  };

  if (comNota > 0) {
    calculo.nota_tecnica = Math.round((soma / comNota) * 100) / 100;
  }
  if (total > 0) {
    calculo.nota_comportamental = Math.round((20 * dentroPrazo / total) * 100) / 100;
  }
  if (calculo.nota_tecnica !== null && calculo.nota_comportamental !== null) {
    calculo.nota_final = Math.round(((calculo.nota_tecnica + calculo.nota_comportamental) / 2) * 100) / 100;
    calculo.classificacao = calcularClassificacao(calculo.nota_final);
  }

  return calculo;
};

// Devolve as notas automaticas de um colaborador num ciclo (o ecra de
// avaliacao mostra este painel ao administrador antes de guardar).
var autoCalculo = async function (req, res) {
  try {
    var colaboradorId = req.query.colaborador_id;
    var cicloId = req.query.ciclo_id;
    if (!colaboradorId) {
      return res.status(400).json({ error: "colaborador_id e obrigatorio" });
    }
    if (!cicloId) {
      return res.status(400).json({ error: "ciclo_id e obrigatorio" });
    }

    var ciclo = await CicloAvaliacao.findOne({
      where: { id: cicloId, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!ciclo) {
      return res.status(404).json({ error: "Ciclo de avaliacao nao encontrado" });
    }

    var colaborador = await Colaborador.findOne({
      where: { id: colaboradorId, organizacao_id: req.utilizador.organizacao_id },
    });
    if (!colaborador) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }

    var calculo = await calcularAutoNotas(colaboradorId, ciclo, req.utilizador.organizacao_id);
    return res.status(200).json({ dados: calculo });
  } catch (e) {
    console.log("Erro no calculo automatico da avaliacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var listAvaliacoes = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 15;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var estado = req.query.estado;
    var ciclo_id = req.query.ciclo_id;
    var colaborador_id = req.query.colaborador_id;
    var classificacao = req.query.classificacao;

    var where = {};
    if (estado) where.estado = estado;
    if (ciclo_id) where.ciclo_id = ciclo_id;
    if (colaborador_id) where.colaborador_id = colaborador_id;
    if (classificacao) where.classificacao = classificacao;

    var include = [
      { model: CicloAvaliacao, as: "ciclo", attributes: ["id", "nome", "data_inicio", "data_fim"] },
      incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador"]),
    ];

    if (search) {
      // Pesquisa pelo colaborador (nome/numero/NIF/...) ou pelo nome do ciclo.
      where[Op.or] = camposColaboradorAlias(search, "colaborador").concat([
        { "$ciclo.nome$": { [Op.like]: termoLike(search) } },
      ]);
    }

    var { count, rows } = await AvaliacaoDesempenho.findAndCountAll({
      where: where,
      include: include,
      distinct: true,
      // Necessario para pesquisar por "$colaborador.campo$"/"$ciclo.nome$".
      subQuery: false,
      order: [["createdAt", "DESC"]],
      limit: limit,
      offset: offset,
    });

    return res.status(200).json({
      dados: rows,
      paginacao: {
        total: count,
        pagina: page,
        limite: limit,
        total_paginas: Math.ceil(count / limit),
      },
    });
  } catch (e) {
    console.log("Erro ao listar avaliacoes de desempenho:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createAvaliacao = async function (req, res) {
  try {
    var dados = req.body;

    dados.colaborador_id = dados.colaborador_id;
    dados.ciclo_id = dados.ciclo_id;
    if (!dados.colaborador_id) {
      return res.status(400).json({ error: "colaborador_id e obrigatorio" });
    }
    if (!dados.ciclo_id) {
      return res.status(400).json({ error: "ciclo_id e obrigatorio" });
    }

    var ciclo = await CicloAvaliacao.findOne({
      where: { id: dados.ciclo_id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!ciclo) {
      return res.status(400).json({ error: "Ciclo de avaliacao nao encontrado" });
    }

    var colaboradorExiste = await Colaborador.findOne({
      where: { id: dados.colaborador_id, organizacao_id: req.utilizador.organizacao_id },
    });
    if (!colaboradorExiste) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }

    // As notas sao automaticas, a partir das tarefas validadas no periodo do
    // ciclo. O que vier do cliente e ignorado.
    var calculo = await calcularAutoNotas(dados.colaborador_id, ciclo, req.utilizador.organizacao_id);
    dados.nota_tecnica = calculo.nota_tecnica;
    dados.nota_comportamental = calculo.nota_comportamental;
    dados.nota_final = calculo.nota_final;
    dados.classificacao = calculo.classificacao;

    var avaliacao = await AvaliacaoDesempenho.create(dados);

    try {
      var colab = await Colaborador.findByPk(dados.colaborador_id, { attributes: ["id", "nome_completo", "utilizador_id"] });
      if (colab && colab.utilizador_id) {
        var ciclo = await CicloAvaliacao.findByPk(dados.ciclo_id, { attributes: ["nome"] });
        await notificacaoController.create({
          organizacao_id: req.utilizador.organizacao_id,
          utilizador_id: colab.utilizador_id,
          titulo: "Nova Avaliacao",
          mensagem: "Foi registada uma avaliacao de desempenho para o ciclo '" + (ciclo ? ciclo.nome : "—") + "'.",
          tipo: "info",
          lida: false,
          link: "/dashboard/portal",
          modulo: "avaliacao",
        });
      }
    } catch (notifErr) {
      console.log("Aviso: nao foi possivel criar notificacao para colaborador:", notifErr.message);
    }

    return res.status(201).json({
      mensagem: "Avaliacao de desempenho criada com sucesso",
      dados: avaliacao,
    });
  } catch (e) {
    console.log("Erro ao criar avaliacao de desempenho:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updateAvaliacao = async function (req, res) {
  try {
    var avaliacao = await AvaliacaoDesempenho.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
    });
    if (!avaliacao) {
      return res.status(404).json({ error: "Avaliacao de desempenho nao encontrada" });
    }

    var camposProtegidos = ["id", "colaborador_id", "ciclo_id", "createdAt", "updatedAt", "nota_tecnica", "nota_comportamental", "nota_final", "classificacao"];
    var dadosActualizar = {};

    var keys = Object.keys(req.body);
    for (var i = 0; i < keys.length; i++) {
      if (camposProtegidos.indexOf(keys[i]) === -1) {
        dadosActualizar[keys[i]] = req.body[keys[i]];
      }
    }

    // As notas sao automaticas: recalculadas a partir das tarefas validadas
    // no periodo do ciclo. O cliente nao as pode alterar.
    var ciclo = await CicloAvaliacao.findByPk(avaliacao.ciclo_id);
    if (ciclo) {
      var calculo = await calcularAutoNotas(avaliacao.colaborador_id, ciclo, req.utilizador.organizacao_id);
      dadosActualizar.nota_tecnica = calculo.nota_tecnica;
      dadosActualizar.nota_comportamental = calculo.nota_comportamental;
      dadosActualizar.nota_final = calculo.nota_final;
      dadosActualizar.classificacao = calculo.classificacao;
    }

    await avaliacao.update(dadosActualizar);

    try {
      var colabUpdate = await Colaborador.findByPk(avaliacao.colaborador_id, { attributes: ["id", "nome_completo", "utilizador_id"] });
      if (colabUpdate && colabUpdate.utilizador_id) {
        var cicloUpdate = await CicloAvaliacao.findByPk(avaliacao.ciclo_id, { attributes: ["nome"] });
        var novoEstado = dadosActualizar.estado || avaliacao.estado;
        var msgNotif = "A sua avaliacao no ciclo '" + (cicloUpdate ? cicloUpdate.nome : "—") + "' foi actualizada.";
        if (novoEstado === "Validada") msgNotif = "A sua avaliacao no ciclo '" + (cicloUpdate ? cicloUpdate.nome : "—") + "' foi validada. Nota final: " + (dadosActualizar.nota_final || avaliacao.nota_final || "—");
        await notificacaoController.create({
          organizacao_id: req.utilizador.organizacao_id,
          utilizador_id: colabUpdate.utilizador_id,
          titulo: "Avaliacao Actualizada",
          mensagem: msgNotif,
          tipo: novoEstado === "Validada" ? "success" : "info",
          lida: false,
          link: "/dashboard/portal",
          modulo: "avaliacao",
        });
      }
    } catch (notifErr) {
      console.log("Aviso: nao foi possivel criar notificacao para colaborador:", notifErr.message);
    }

    var actualizado = await AvaliacaoDesempenho.findByPk(req.params.id, {
      include: [
        { model: CicloAvaliacao, as: "ciclo", attributes: ["id", "nome"] },
        incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador"]),
      ],
    });

    return res.status(200).json({
      mensagem: "Avaliacao de desempenho actualizada com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== ACOES ENVIADAS AO COLABORADOR ====================

// Cada acao do administrador (convite para reuniao, pedido de feedback, plano
// de melhoria, reconhecimento) fica registada e gera uma notificacao para o
// colaborador. A notificacao aparece no sino do site e, se o dispositivo
// estiver subscrito, tambem chega por push.
var TIPOS_ACAO = {
  reuniao: { titulo: "Convite para reuniao", icone: "event" },
  feedback: { titulo: "Pedido de feedback", icone: "rate_review" },
  plano_melhoria: { titulo: "Plano de melhoria", icone: "route" },
  reconhecimento: { titulo: "Reconhecimento", icone: "thumb_up" },
  outro: { titulo: "Comunicacao da avaliacao", icone: "campaign" },
};

var formatarDataHora = function (valor) {
  var d = valor instanceof Date ? valor : new Date(valor);
  if (isNaN(d.getTime())) return null;
  var pad = function (n) { return String(n).padStart(2, "0"); };
  return pad(d.getDate()) + "/" + pad(d.getMonth() + 1) + "/" + d.getFullYear() +
    " as " + pad(d.getHours()) + ":" + pad(d.getMinutes());
};

var acaoJson = function (acao) {
  return {
    id: acao.id,
    tipo: acao.tipo,
    tipo_label: TIPOS_ACAO[acao.tipo] ? TIPOS_ACAO[acao.tipo].titulo : acao.tipo,
    assunto: acao.assunto,
    mensagem: acao.mensagem,
    data_reuniao: acao.data_reuniao,
    local_reuniao: acao.local_reuniao,
    notificado: !!acao.notificado,
    criado_em: acao.createdAt,
  };
};

var listAcoes = async function (req, res) {
  try {
    var avaliacao = await AvaliacaoDesempenho.findOne({
      where: { id: req.params.id },
      attributes: ["id"],
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
    });
    if (!avaliacao) {
      return res.status(404).json({ error: "Avaliacao de desempenho nao encontrada" });
    }

    var acoes = await AvaliacaoAcao.findAll({
      where: { avaliacao_id: avaliacao.id },
      order: [["createdAt", "DESC"]],
      limit: 50,
    });

    return res.status(200).json({ dados: acoes.map(acaoJson) });
  } catch (e) {
    console.log("Erro ao listar acoes da avaliacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var enviarAcao = async function (req, res) {
  try {
    var avaliacao = await AvaliacaoDesempenho.findOne({
      where: { id: req.params.id },
      attributes: ["id", "colaborador_id", "ciclo_id"],
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "utilizador_id"])],
    });
    if (!avaliacao) {
      return res.status(404).json({ error: "Avaliacao de desempenho nao encontrada" });
    }

    var corpo = req.body || {};
    var tipo = String(corpo.tipo || "").trim();
    if (!TIPOS_ACAO[tipo]) {
      return res.status(400).json({ error: "Tipo de acao invalido" });
    }

    var mensagem = String(corpo.mensagem || "").trim();
    if (!mensagem) {
      return res.status(400).json({ error: "Escreva a mensagem a enviar ao colaborador" });
    }
    if (mensagem.length > 3000) mensagem = mensagem.slice(0, 3000);

    var dataReuniao = null;
    if (tipo === "reuniao") {
      dataReuniao = corpo.data_reuniao ? new Date(corpo.data_reuniao) : null;
      if (!dataReuniao || isNaN(dataReuniao.getTime())) {
        return res.status(400).json({ error: "Indique a data e a hora da reuniao" });
      }
    }

    var assunto = String(corpo.assunto || "").trim().slice(0, 200) || TIPOS_ACAO[tipo].titulo;

    var acao = await AvaliacaoAcao.create({
      organizacao_id: req.organizacao_id || req.utilizador.organizacao_id || null,
      avaliacao_id: avaliacao.id,
      colaborador_id: avaliacao.colaborador_id,
      utilizador_id: req.utilizador ? req.utilizador.id : null,
      tipo: tipo,
      assunto: assunto,
      mensagem: mensagem,
      data_reuniao: dataReuniao,
      local_reuniao: tipo === "reuniao" ? String(corpo.local_reuniao || "").trim().slice(0, 200) || null : null,
      notificado: false,
    });

    // Aviso em tempo real: sino do site (a TopNavBar consulta a cada 15s) e
    // push, quando o colaborador tem conta e dispositivo subscrito.
    var notificado = false;
    if (avaliacao.colaborador && avaliacao.colaborador.utilizador_id) {
      var ciclo = await CicloAvaliacao.findByPk(avaliacao.ciclo_id, { attributes: ["nome"] });
      var nomeCiclo = ciclo ? ciclo.nome : "—";
      var detalhe = mensagem.length > 160 ? mensagem.slice(0, 157) + "..." : mensagem;
      if (tipo === "reuniao") {
        detalhe = "Reuniao marcada para " + formatarDataHora(dataReuniao) +
          (acao.local_reuniao ? " em " + acao.local_reuniao : "") + ". " + detalhe;
      }
      var criada = await notificacaoController.create({
        organizacao_id: req.utilizador.organizacao_id,
        utilizador_id: avaliacao.colaborador.utilizador_id,
        titulo: TIPOS_ACAO[tipo].titulo + " — " + nomeCiclo,
        mensagem: detalhe,
        tipo: tipo === "reconhecimento" ? "success" : (tipo === "plano_melhoria" ? "warning" : "info"),
        lida: false,
        link: "/dashboard/portal",
        modulo: "avaliacao",
      });
      if (criada) {
        notificado = true;
        await acao.update({ notificado: true });
      }
    }

    return res.status(201).json({
      mensagem: notificado
        ? "Aviso enviado ao colaborador"
        : "Acao registada. O colaborador ainda nao tem conta de acesso, por isso nao recebeu o aviso.",
      dados: acaoJson(acao),
    });
  } catch (e) {
    console.log("Erro ao enviar acao da avaliacao:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { listCiclos, getCiclo, createCiclo, updateCiclo, removeCiclo, listAvaliacoes, createAvaliacao, updateAvaliacao, autoCalculo, listAcoes, enviarAcao };
