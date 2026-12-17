var { Op } = require("sequelize");
var { PedidoColaborador, Colaborador, Utilizador, Perfil, Notificacao, RegistoPresenca, Credito } = require("../models");
var notificacaoController = require("./notificacaoController");
var { justificarDispensa, obterHorarioPrevisto, formatarDataLocal } = require("../helpers/bancoHoras");
var { avaliarElegibilidadeCredito } = require("../helpers/elegibilidadeCredito");
var { guardarFicheiro, urlDoFicheiro, apagarFicheiroDeUrl, responderComFicheiro } = require("../helpers/ficheiros");
var { obterIdsResponsaveis } = require("../helpers/responsaveisPedido");
var { camposColaboradorAlias } = require("../helpers/pesquisa");

var dadosDoPedido = function (pedido) {
  if (!pedido || !pedido.dados) return {};
  if (typeof pedido.dados === "string") {
    try { return JSON.parse(pedido.dados); } catch (e) { return {}; }
  }
  return pedido.dados;
};

// Converte "HH:MM" em minutos e vice-versa (usado na dispensa por horas).
var horaParaMinutos = function (valor) {
  if (!valor) return null;
  var partes = String(valor).split(":");
  var h = parseInt(partes[0], 10);
  var m = parseInt(partes[1], 10);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
};
var minutosParaHora = function (minutos) {
  var total = Math.max(0, Math.round(minutos));
  return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
};

var list = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 15;
    var offset = (page - 1) * limit;
    var estado = req.query.estado;
    var tipo = req.query.tipo;
    var search = req.query.search || "";

    var where = {
      organizacao_id: req.utilizador.organizacao_id,
    };

    var perfilNome = req.utilizador.perfil ? req.utilizador.perfil.nome : "";
    var isColaborador = perfilNome === "Colaborador";

    if (isColaborador) {
      var colaborador = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
      });
      if (!colaborador) {
        return res.status(200).json({
          dados: [],
          paginacao: { total: 0, pagina: page, limite: limit, total_paginas: 0 },
        });
      }
      where.colaborador_id = colaborador.id;
    }

    if (estado) where.estado = estado;
    if (tipo) where.tipo = tipo;
    if (search) {
      where[Op.or] = [
        { titulo: { [Op.like]: "%" + search + "%" } },
        { descricao: { [Op.like]: "%" + search + "%" } },
      ].concat(camposColaboradorAlias(search, "colaborador"));
    }

    var { count, rows } = await PedidoColaborador.findAndCountAll({
      where: where,
      include: [
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador", "utilizador_id"] },
      ],
      order: [["createdAt", "DESC"]],
      limit: limit,
      offset: offset,
      subQuery: false,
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
    console.log("Erro ao listar pedidos:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getById = async function (req, res) {
  try {
    var pedido = await PedidoColaborador.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
      include: [
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador", "utilizador_id"] },
      ],
    });

    if (!pedido) {
      return res.status(404).json({ error: "Pedido nao encontrado" });
    }

    // O colaborador so pode ver os seus proprios pedidos; admin/gestor ve todos.
    var perfilNome = req.utilizador.perfil ? req.utilizador.perfil.nome : "";
    if (perfilNome === "Colaborador") {
      var meuColaborador = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
      });
      if (!meuColaborador || pedido.colaborador_id !== meuColaborador.id) {
        return res.status(404).json({ error: "Pedido nao encontrado" });
      }
    }

    return res.status(200).json({ dados: pedido });
  } catch (e) {
    console.log("Erro ao obter pedido:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Download do comprovativo anexado ao pedido. O administrador precisa de
// guardar o documento no computador, nao apenas de o abrir no browser.
// Um colaborador so descarrega os documentos dos seus proprios pedidos.
var downloadDocumento = async function (req, res) {
  try {
    var pedido = await PedidoColaborador.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
    });

    if (!pedido) {
      return res.status(404).json({ error: "Pedido nao encontrado" });
    }
    if (!pedido.documento) {
      return res.status(404).json({ error: "Este pedido nao tem documento anexado" });
    }

    var perfilNome = req.utilizador.perfil ? req.utilizador.perfil.nome : "";
    if (perfilNome === "Colaborador") {
      var meuRegisto = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
        attributes: ["id"],
      });
      if (!meuRegisto || String(meuRegisto.id) !== String(pedido.colaborador_id)) {
        return res.status(403).json({ error: "Sem permissao sobre este documento" });
      }
    }

    var enviado = await responderComFicheiro(res, pedido.documento, "comprovativo-" + (pedido.tipo || "documento") + ".pdf");
    if (!enviado) {
      return res.status(404).json({ error: "Nao foi possivel obter o documento" });
    }
  } catch (e) {
    console.log("Erro ao descarregar documento do pedido:", e.message);
    return res.status(500).json({ error: "Erro ao descarregar o documento" });
  }
};

var create = async function (req, res) {
  try {
    var dados = req.body;

    if (!dados.tipo || !dados.titulo) {
      return res.status(400).json({ error: "tipo e titulo sao obrigatorios" });
    }

    var colaborador = await Colaborador.findOne({
      where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
    });

    if (!colaborador) {
      return res.status(400).json({ error: "Colaborador nao encontrado para o utilizador actual" });
    }

    var dadosParsed = dados.dados || null;
    if (typeof dadosParsed === "string") {
      try { dadosParsed = JSON.parse(dadosParsed); } catch (e) { dadosParsed = { raw: dadosParsed }; }
    }

    if (dados.tipo === "credito") {
      var elegibilidade = await avaliarElegibilidadeCredito(colaborador.id, {
        valor: dadosParsed && dadosParsed.valor,
        parcelas: dadosParsed && dadosParsed.parcelas,
      });
      if (!elegibilidade.elegivel) {
        return res.status(400).json({
          error: "Pedido de crédito não elegível",
          motivos: elegibilidade.motivos,
          dados: elegibilidade,
        });
      }
      dadosParsed = Object.assign({}, dadosParsed, {
        elegibilidade: elegibilidade,
        prestacao_mensal: elegibilidade.prestacao_mensal,
        parcelas: elegibilidade.parcelas,
        valor: elegibilidade.valor_solicitado,
      });
    }

    var pedido = await PedidoColaborador.create({
      organizacao_id: req.utilizador.organizacao_id,
      colaborador_id: colaborador.id,
      tipo: dados.tipo,
      titulo: dados.titulo,
      descricao: dados.descricao || null,
      estado: "pendente",
      dados: dadosParsed,
    });

    if (req.files && req.files.ficheiro) {
      var guardado = await guardarFicheiro({
        file: req.files.ficheiro,
        pasta: "pedidos",
        organizacao_id: req.utilizador.organizacao_id,
        carregado_por: req.utilizador.id,
      });
      await pedido.update({ documento: urlDoFicheiro(guardado) });
    }

    var resultado = await PedidoColaborador.findByPk(pedido.id, {
      include: [
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador", "utilizador_id"] },
      ],
    });

    try {
      var tipoLabels = { ferias: "Férias", adiantamento: "Adiantamento", justificacao: "Justificação", aumento: "Aumento", dispensa: "Dispensa", licenca: "Licença", credito: "Crédito", carta: "Carta/Declaração", outro: "Outro" };
      var tipoNome = tipoLabels[pedido.tipo] || pedido.tipo;
      var notificados = {};

      function avisar(utilizadorId, titulo, mensagem, link, tipo) {
        if (!utilizadorId || notificados[utilizadorId]) return;
        notificados[utilizadorId] = true;
        return notificacaoController.create({
          organizacao_id: req.utilizador.organizacao_id,
          utilizador_id: utilizadorId,
          titulo: titulo,
          mensagem: mensagem,
          tipo: tipo || "info",
          link: link,
          modulo: "pedidos",
        });
      }

      // Confirmacao para quem submeteu o pedido.
      await avisar(
        colaborador.utilizador_id,
        "Pedido submetido",
        "O seu pedido de " + tipoNome + " foi recebido e está Em análise.",
        "/dashboard/portal",
        "success"
      );

      // RH e administradores da mesma organizacao.
      var adminPerfis = ["Administrador Geral", "Director Geral", "Director de Recursos Humanos", "Técnico de RH"];
      var adminPerfisRows = await Perfil.findAll({
        where: { nome: { [Op.in]: adminPerfis } },
      });
      if (adminPerfisRows.length > 0) {
        var adminPerfilIds = adminPerfisRows.map(function (p) { return p.id; });
        var admins = await Utilizador.findAll({
          where: { perfil_id: { [Op.in]: adminPerfilIds }, organizacao_id: req.utilizador.organizacao_id },
        });
        for (var i = 0; i < admins.length; i++) {
          await avisar(
            admins[i].id,
            "Novo Pedido",
            colaborador.nome_completo + " submeteu um pedido de " + tipoNome + ": " + pedido.titulo,
            "/dashboard/pedidos",
            "info"
          );
        }
      }

      // Supervisores/responsaveis da unidade, seccao e departamento do colaborador.
      var responsaveis = await obterIdsResponsaveis(colaborador, req.utilizador.organizacao_id);
      for (var j = 0; j < responsaveis.length; j++) {
        await avisar(
          responsaveis[j],
          "Novo Pedido na equipa",
          colaborador.nome_completo + " submeteu um pedido de " + tipoNome + ": " + pedido.titulo + ". Verifique em Em análise.",
          "/dashboard/pedidos",
          "warning"
        );
      }
    } catch (notifErr) {
      console.log("Aviso: nao foi possivel criar notificacoes do pedido:", notifErr.message);
    }

    return res.status(201).json({
      mensagem: "Pedido criado com sucesso",
      dados: resultado,
    });
  } catch (e) {
    console.log("Erro ao criar pedido:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updateEstado = async function (req, res) {
  try {
    var pedido = await PedidoColaborador.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
      include: [
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador", "utilizador_id"] },
      ],
    });

    if (!pedido) {
      return res.status(404).json({ error: "Pedido nao encontrado" });
    }

    var novoEstado = req.body.estado;
    if (!novoEstado || ["processando", "aprovado", "rejeitado"].indexOf(novoEstado) === -1) {
      return res.status(400).json({ error: "Estado invalido. Use 'processando', 'aprovado' ou 'rejeitado'" });
    }

    // 'pendente' aceita os tres destinos. 'processando' (o admin ja aceitou o
    // pedido e esta a trata-lo) aceita apenas a decisao final. Os restantes
    // estados ja tem decisao e nao voltam atras por esta via.
    var estadoAnterior = pedido.estado;
    if (estadoAnterior !== "pendente" && estadoAnterior !== "processando") {
      return res.status(400).json({ error: "Este pedido ja foi decidido e nao pode voltar a ser analisado" });
    }
    if (estadoAnterior === "processando" && novoEstado === "processando") {
      return res.status(400).json({ error: "O pedido ja esta em analise" });
    }

    var comentarioTexto = req.body.comentario ? String(req.body.comentario).trim() : "";
    if (novoEstado === "rejeitado" && !comentarioTexto) {
      return res.status(400).json({ error: "Indique o parecer/motivo da rejeicao" });
    }

    var dadosEstado = { estado: novoEstado };
    if (novoEstado === "processando") {
      // Ainda nao ha resposta ao colaborador, por isso responded_by/responded_at
      // ficam vazios ate a decisao final. O comentario e opcional nesta fase.
      if (comentarioTexto) dadosEstado.comentario = comentarioTexto;
    } else {
      dadosEstado.responded_by = req.utilizador.id;
      dadosEstado.responded_at = new Date();
      dadosEstado.comentario = comentarioTexto || null;
    }

    if (pedido.tipo === "credito") {
      var dadosCredito = dadosDoPedido(pedido);
      var alteracoesCredito = req.body.dadosCredito || null;
      if (alteracoesCredito && (alteracoesCredito.valor != null || alteracoesCredito.parcelas != null)) {
        var novoValor = alteracoesCredito.valor != null
          ? Number(alteracoesCredito.valor)
          : Number(dadosCredito.valor || 0);
        var novasParcelas = alteracoesCredito.parcelas != null
          ? parseInt(alteracoesCredito.parcelas, 10)
          : parseInt(dadosCredito.parcelas || 0, 10);
        var reavaliacao = await avaliarElegibilidadeCredito(pedido.colaborador_id, {
          valor: novoValor,
          parcelas: novasParcelas,
        });
        if (!reavaliacao.elegivel) {
          return res.status(400).json({
            error: "Crédito não elegível com os dados alterados",
            motivos: reavaliacao.motivos,
            dados: reavaliacao,
          });
        }
        dadosCredito = Object.assign({}, dadosCredito, {
          valor: reavaliacao.valor_solicitado,
          parcelas: reavaliacao.parcelas,
          prestacao_mensal: reavaliacao.prestacao_mensal,
          elegibilidade: reavaliacao,
        });
      }
      if (novoEstado === "aprovado" && !dadosCredito.documento_assinado) {
        return res.status(400).json({ error: "Anexe a ficha de crédito assinada antes de aprovar" });
      }
      // Copia mới: Sequelize so guarda o campo JSON quando a referencia muda.
      dadosEstado.dados = Object.assign({}, dadosCredito);
    }

    await pedido.update(dadosEstado);

    if (novoEstado === "aprovado" && pedido.tipo === "credito") {
      try {
        var dadosCreditoAprovado = dadosDoPedido(pedido);
        var elegibilidadeAprovada = dadosCreditoAprovado.elegibilidade ||
          await avaliarElegibilidadeCredito(pedido.colaborador_id, {
            valor: dadosCreditoAprovado.valor,
            parcelas: dadosCreditoAprovado.parcelas,
          });
        var prestacaoAprovada = Number(dadosCreditoAprovado.prestacao_mensal || elegibilidadeAprovada.prestacao_mensal || 0);
        var existeCredito = await Credito.findOne({
          where: {
            colaborador_id: pedido.colaborador_id,
            valor: dadosCreditoAprovado.valor,
            desconto_mensal: prestacaoAprovada,
            motivo: "Crédito aprovado via pedido " + pedido.id,
          },
        });
        if (!existeCredito) {
          await Credito.create({
            colaborador_id: pedido.colaborador_id,
            valor: dadosCreditoAprovado.valor,
            desconto_mensal: prestacaoAprovada,
            valor_pago: 0,
            data_concessao: new Date().toISOString().substring(0, 10),
            motivo: "Crédito aprovado via pedido " + pedido.id,
            estado: "Ativo",
            criado_por: req.utilizador.id,
          });
        }
      } catch (creditoErr) {
        console.log("Erro ao criar crédito aprovado:", creditoErr.message);
      }
    }

    if (novoEstado === "aprovado" && pedido.tipo === "justificacao") {
      try {
        var dadosJustificacao = null;
        if (pedido.dados) {
          dadosJustificacao = typeof pedido.dados === "string" ? JSON.parse(pedido.dados) : pedido.dados;
        }
        var registo = null;
        if (dadosJustificacao && dadosJustificacao.registos_presenca_id) {
          registo = await RegistoPresenca.findByPk(dadosJustificacao.registos_presenca_id);
        }
        if (!registo && dadosJustificacao && dadosJustificacao.data) {
          registo = await RegistoPresenca.findOne({
            where: {
              colaborador_id: pedido.colaborador_id,
              data: dadosJustificacao.data,
            },
          });
        }
        if (registo) {
          await registo.update({
            justificado: true,
            justificacao_observacoes: pedido.comentario || dadosJustificacao.tipo || null,
            // O comprovativo anexado no pedido fica também no registo de
            // presença, para o admin o ver na página de faltas ("Ver Doc").
            documento_justificacao: pedido.documento || registo.documento_justificacao || null,
          });
          console.log("Falta justificada via pedido:", registo.id, "data:", registo.data);
        }
      } catch (justErr) {
        console.log("Erro ao justificar falta via pedido:", justErr.message);
      }
    }

    // Dispensa aprovada: marca presenca como "Dispensa" no periodo e justifica
    // horas em falta no banco. Suporta meio-dia (manha/tarde) inserindo horas.
    if (novoEstado === "aprovado" && pedido.tipo === "dispensa") {
      try {
        var dadosDisp = dadosDoPedido(pedido);
        var inicioDisp = formatarDataLocal(dadosDisp.data_inicio || dadosDisp.data);
        var fimDisp = formatarDataLocal(dadosDisp.data_fim || inicioDisp);
        if (!inicioDisp) inicioDisp = formatarDataLocal(new Date());
        if (!fimDisp || fimDisp < inicioDisp) fimDisp = inicioDisp;
        var periodoDia = String(dadosDisp.periodo_dia || dadosDisp.periodo || "dia_inteiro").toLowerCase();
        var meioDia = periodoDia === "manha" || periodoDia === "tarde";
        var porHoras = periodoDia === "horas" || periodoDia === "por_horas";
        var horasPedidas = porHoras ? Number(dadosDisp.horas || dadosDisp.horas_dispensa || 0) : 0;
        var horaInicioPedida = porHoras ? (dadosDisp.hora_inicio || dadosDisp.hora_inicio_dispensa || null) : null;

        // percorre datas do periodo
        var cursor = new Date(inicioDisp + "T00:00:00");
        var limite = new Date(fimDisp + "T00:00:00");
        while (cursor <= limite) {
          var dataStr = formatarDataLocal(cursor);
          var previsto = await obterHorarioPrevisto(pedido.colaborador_id, dataStr);
          var horasPrev = (previsto && previsto.horas) ? Number(previsto.horas) : 8;
          var entradaPrev = (previsto && previsto.entrada) ? previsto.entrada : "08:00";
          var saidaPrev = (previsto && previsto.saida) ? previsto.saida : "17:00";

          var campos = {
            estado: "Dispensa",
            justificado: true,
            justificacao_observacoes: comentarioTexto || "Dispensa aprovada",
            documento_justificacao: pedido.documento || null,
          };

          if (porHoras && horasPedidas > 0) {
            // Dispensa por horas: credita so as horas dispensadas e completa o
            // resto do horario como tratamento normal (a divida e justificada
            // mais abaixo por justificarDispensa).
            var horasDisp = Math.round(Math.min(horasPedidas, horasPrev) * 100) / 100;
            var minInicio = horaParaMinutos(horaInicioPedida);
            if (minInicio === null) minInicio = horaParaMinutos(entradaPrev);
            if (minInicio === null) minInicio = 8 * 60;
            campos.hora_entrada = minutosParaHora(minInicio);
            campos.hora_saida = minutosParaHora(minInicio + horasDisp * 60);
            campos.horas_trabalhadas = horasDisp;
          } else if (meioDia) {
            // Meio-dia: insere horas da metade dispensada (para nao gerar desconto).
            var horasMeio = Math.round((horasPrev / 2) * 100) / 100;
            if (periodoDia === "manha") {
              // dispensado de manha -> regista entrada/saida da manha como horas cumpridas por dispensa
              campos.hora_entrada = entradaPrev;
              // calcula fim da manha
              var partsE = String(entradaPrev).split(":");
              var minE = (parseInt(partsE[0],10)||0)*60 + (parseInt(partsE[1],10)||0);
              var minFim = minE + Math.round(horasMeio * 60);
              var hh = String(Math.floor(minFim/60)).padStart(2,'0');
              var mm = String(minFim%60).padStart(2,'0');
              campos.hora_saida = hh + ":" + mm;
              campos.horas_trabalhadas = horasMeio;
            } else {
              // dispensado de tarde -> regista a tarde como horas cumpridas por dispensa
              var partsS = String(saidaPrev).split(":");
              var minS = (parseInt(partsS[0],10)||0)*60 + (parseInt(partsS[1],10)||0);
              var minIni = minS - Math.round(horasMeio * 60);
              var hh2 = String(Math.floor(minIni/60)).padStart(2,'0');
              var mm2 = String(minIni%60).padStart(2,'0');
              campos.hora_entrada = hh2 + ":" + mm2;
              campos.hora_saida = saidaPrev;
              campos.horas_trabalhadas = horasMeio;
            }
          } else {
            // Dia inteiro: insere horas previstas completas
            campos.hora_entrada = entradaPrev;
            campos.hora_saida = saidaPrev;
            campos.horas_trabalhadas = Math.round(horasPrev * 100) / 100;
          }

          var reg = await RegistoPresenca.findOne({ where: { colaborador_id: pedido.colaborador_id, data: dataStr } });
          if (reg) {
            // Nao apaga picagens biometricas reais: so preenche horas se faltarem
            var update = Object.assign({}, campos);
            if (reg.hora_entrada && reg.hora_saida) {
              delete update.hora_entrada;
              delete update.hora_saida;
              delete update.horas_trabalhadas;
            }
            await reg.update(update);
          } else {
            await RegistoPresenca.create(Object.assign({
              organizacao_id: pedido.organizacao_id,
              colaborador_id: pedido.colaborador_id,
              data: dataStr,
              metodo: "Manual",
            }, campos));
          }

          cursor.setDate(cursor.getDate() + 1);
        }

        var justificadas = await justificarDispensa(pedido);
        console.log("Dispensa aprovada: presencas marcadas como Dispensa" +
          (porHoras ? " (por horas: " + horasPedidas + "h)" : (meioDia ? " (meio-dia)" : "")) +
          ", banco justificado=" + justificadas);
      } catch (dispErr) {
        console.log("Erro ao aplicar dispensa na assiduidade:", dispErr.message);
      }
    }

    var utilizadorColaborador = null;
    if (pedido.colaborador && pedido.colaborador.utilizador_id) {
      utilizadorColaborador = await Utilizador.findByPk(pedido.colaborador.utilizador_id);
    }
    console.log("Notificacao colaborador: colaborador_id=", pedido.colaborador_id, "utilizador_id=", pedido.colaborador ? pedido.colaborador.utilizador_id : "N/A", "encontrado=", !!utilizadorColaborador);

    if (utilizadorColaborador) {
      var tituloNotificacao = novoEstado === "aprovado"
        ? "Pedido Aprovado"
        : novoEstado === "rejeitado"
          ? "Pedido Rejeitado"
          : "Pedido em análise";
      var mensagemNotificacao = novoEstado === "aprovado"
        ? "O seu pedido '" + pedido.titulo + "' foi aprovado."
        : novoEstado === "rejeitado"
          ? "O seu pedido '" + pedido.titulo + "' foi rejeitado."
          : "O seu pedido '" + pedido.titulo + "' está em análise.";
      var tipoNotificacao = novoEstado === "aprovado"
        ? "success"
        : novoEstado === "rejeitado" ? "error" : "info";

      var notifResult = await notificacaoController.create({
        organizacao_id: req.utilizador.organizacao_id,
        utilizador_id: utilizadorColaborador.id,
        titulo: tituloNotificacao,
        mensagem: mensagemNotificacao,
        tipo: tipoNotificacao,
        link: "/dashboard/portal",
        modulo: "pedidos",
      });
      console.log("Notificacao criada:", !!notifResult);
    } else {
      console.log("Notificacao NAO criada: utilizador do colaborador nao encontrado. Verifique se o colaborador tem utilizador_id preenchido.");
    }

    var actualizado = await PedidoColaborador.findByPk(pedido.id, {
      include: [
        { model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador", "utilizador_id"] },
      ],
    });

    return res.status(200).json({
      mensagem: "Estado do pedido actualizado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    console.log("Erro ao actualizar estado do pedido:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var anexarDocumentoAssinado = async function (req, res) {
  try {
    var pedido = await PedidoColaborador.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
        tipo: "credito",
      },
    });
    if (!pedido) {
      return res.status(404).json({ error: "Pedido de crédito nao encontrado" });
    }
    if (["pendente", "processando"].indexOf(pedido.estado) === -1) {
      return res.status(400).json({ error: "Este pedido já foi decidido" });
    }
    if (!req.files || !req.files.ficheiro) {
      return res.status(400).json({ error: "Envie o ficheiro PDF assinado" });
    }

    var guardado = await guardarFicheiro({
      file: req.files.ficheiro,
      pasta: "pedidos",
      organizacao_id: req.utilizador.organizacao_id,
      carregado_por: req.utilizador.id,
    });
    var dados = dadosDoPedido(pedido);
    var dadosAtualizados = Object.assign({}, dados, {
      documento_assinado: urlDoFicheiro(guardado),
      documento_assinado_em: new Date().toISOString(),
    });
    await pedido.update({ dados: dadosAtualizados });

    return res.status(200).json({
      mensagem: "Ficha de crédito assinada anexada com sucesso",
      dados: pedido,
    });
  } catch (e) {
    console.log("Erro ao anexar ficha de crédito assinada:", e.message);
    return res.status(500).json({ error: "Erro ao anexar o documento assinado" });
  }
};

var getStats = async function (req, res) {
  try {
    var baseWhere = {
      organizacao_id: req.utilizador.organizacao_id,
    };

    var perfilNome = req.utilizador.perfil ? req.utilizador.perfil.nome : "";
    var isColaborador = perfilNome === "Colaborador";

    if (isColaborador) {
      var colaborador = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
      });
      if (colaborador) {
        baseWhere.colaborador_id = colaborador.id;
      }
    }

    var pendentes = await PedidoColaborador.count({
      where: Object.assign({}, baseWhere, { estado: "pendente" }),
    });

    var processando = await PedidoColaborador.count({
      where: Object.assign({}, baseWhere, { estado: "processando" }),
    });

    var aprovados = await PedidoColaborador.count({
      where: Object.assign({}, baseWhere, { estado: "aprovado" }),
    });

    var rejeitados = await PedidoColaborador.count({
      where: Object.assign({}, baseWhere, { estado: "rejeitado" }),
    });

    var cancelados = await PedidoColaborador.count({
      where: Object.assign({}, baseWhere, { estado: "cancelado" }),
    });

    return res.status(200).json({
      dados: {
        pendentes: pendentes,
        processando: processando,
        aprovados: aprovados,
        rejeitados: rejeitados,
        cancelados: cancelados,
        total: pendentes + processando + aprovados + rejeitados + cancelados,
      },
    });
  } catch (e) {
    console.log("Erro ao obter estatisticas:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var remove = async function (req, res) {
  try {
    var pedido = await PedidoColaborador.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
    });

    if (!pedido) {
      return res.status(404).json({ error: "Pedido nao encontrado" });
    }

    if (pedido.documento) {
      await apagarFicheiroDeUrl(pedido.documento);
    }
    var dadosRemocao = dadosDoPedido(pedido);
    if (dadosRemocao.documento_assinado) {
      await apagarFicheiroDeUrl(dadosRemocao.documento_assinado);
    }

    await pedido.destroy();

    return res.status(200).json({ mensagem: "Pedido eliminado com sucesso" });
  } catch (e) {
    console.log("Erro ao eliminar pedido:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { list, getById, create, updateEstado, getStats, remove, downloadDocumento, anexarDocumentoAssinado };
