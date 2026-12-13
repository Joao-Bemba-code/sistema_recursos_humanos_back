// Sequencia do modulo de formacao:
// Programa de Formacao -> Plano de Execucao -> Curso -> Inscricao -> Avaliacao
// -> Ocorrencia. As rotas de Curso, Inscricao e Avaliacao continuam no
// formacaoController; este ficheiro trata do programa, do plano e da ocorrencia.
var { Op } = require("sequelize");
var {
  ProgramaFormacao,
  PlanoExecucaoFormacao,
  OcorrenciaFormacao,
  CursoFormacao,
  Colaborador,
} = require("../models");
var { orgDaSessao, ORG_INEXISTENTE } = require("../helpers/organizacao");
var notificacaoController = require("./notificacaoController");

var MODULO = "formacao";

var CAMPOS_PROGRAMA = [
  "codigo", "fase", "unidade", "emissao", "nome", "objetivo_geral",
  "categoria", "carga_horaria", "vagas", "periodo", "horario", "local",
  "nota_minima", "equipa", "modulos",
];

var CAMPOS_PLANO = [
  "nome", "responsavel", "data_inicio", "data_fim", "local", "vagas",
  "estado", "observacoes",
];

var CAMPOS_OCORRENCIA = [
  "programa_id", "plano_id", "curso_id", "colaborador_id", "tipo",
  "gravidade", "data_ocorrencia", "descricao", "medidas", "estado",
];

var ESTADOS_PROGRAMA = ["Pendente", "Aprovado", "Rejeitado"];
var ESTADOS_PLANO = ["Pendente", "Em_Execucao", "Concluido", "Cancelado"];
var ESTADOS_OCORRENCIA = ["Aberta", "Em_Analise", "Resolvida", "Arquivada"];
var TIPOS_OCORRENCIA = ["Falta", "Atraso", "Desistencia", "Incidente", "Elogio", "Outro"];

var texto = function (valor) {
  if (valor === null || valor === undefined) return null;
  var limpo = String(valor).trim();
  return limpo === "" ? null : limpo;
};

var numeroOuNulo = function (valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  var n = Number(valor);
  return isNaN(n) ? null : n;
};

// Aceita lista já em JSON ou texto JSON vindo do formulário.
var normalizarModulos = function (valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  var lista = valor;
  if (typeof valor === "string") {
    try {
      lista = JSON.parse(valor);
    } catch (e) {
      return null;
    }
  }
  if (!Array.isArray(lista)) return null;
  return lista
    .map(function (modulo) {
      if (!modulo) return null;
      if (typeof modulo === "string") {
        var nome = texto(modulo);
        return nome ? { nome: nome } : null;
      }
      return {
        nome: texto(modulo.nome || modulo.titulo),
        horas: numeroOuNulo(modulo.horas),
        descricao: texto(modulo.descricao),
      };
    })
    .filter(Boolean);
};

var paginacao = function (req) {
  var page = parseInt(req.query.page) || 1;
  var limit = parseInt(req.query.limit) || 15;
  if (page < 1) page = 1;
  if (limit < 1 || limit > 100) limit = 15;
  return { page: page, limit: limit, offset: (page - 1) * limit };
};

var respostaPaginada = function (rows, count, pag) {
  return {
    dados: rows,
    paginacao: {
      total: count,
      pagina: pag.page,
      limite: pag.limit,
      total_paginas: Math.ceil(count / pag.limit) || 1,
    },
  };
};

var notificarUtilizador = async function (orgId, utilizadorId, titulo, mensagem, tipo) {
  if (!orgId || !utilizadorId) return;
  try {
    await notificacaoController.create({
      organizacao_id: orgId,
      utilizador_id: utilizadorId,
      titulo: titulo,
      mensagem: mensagem,
      tipo: tipo || "info",
      link: "/dashboard/formacao/programas",
      modulo: MODULO,
    });
  } catch (e) {
    console.log("Aviso: notificação de formação não criada:", e.message);
  }
};

var notificarColaborador = async function (orgId, colaboradorId, titulo, mensagem, tipo) {
  if (!orgId || !colaboradorId) return;
  try {
    var colaborador = await Colaborador.findOne({
      where: { id: colaboradorId, organizacao_id: orgId },
      attributes: ["id", "utilizador_id"],
    });
    if (!colaborador || !colaborador.utilizador_id) return;
    await notificacaoController.create({
      organizacao_id: orgId,
      utilizador_id: colaborador.utilizador_id,
      titulo: titulo,
      mensagem: mensagem,
      tipo: tipo || "info",
      link: "/dashboard/minhas-formacoes",
      modulo: MODULO,
    });
  } catch (e) {
    console.log("Aviso: notificação de ocorrência de formação não criada:", e.message);
  }
};

// ==================== PROGRAMA DE FORMACAO ====================

var listProgramas = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var pag = paginacao(req);
    var where = { organizacao_id: orgId || ORG_INEXISTENTE };
    var search = texto(req.query.search);
    if (search) {
      where[Op.or] = [
        { nome: { [Op.like]: "%" + search + "%" } },
        { codigo: { [Op.like]: "%" + search + "%" } },
        { categoria: { [Op.like]: "%" + search + "%" } },
        { objetivo_geral: { [Op.like]: "%" + search + "%" } },
      ];
    }
    if (req.query.estado) where.estado = req.query.estado;
    if (req.query.categoria) where.categoria = req.query.categoria;

    var { count, rows } = await ProgramaFormacao.findAndCountAll({
      where: where,
      order: [["createdAt", "DESC"]],
      limit: pag.limit,
      offset: pag.offset,
    });

    // Numero de planos de execucao por programa (evita repetir linhas no include).
    var ids = rows.map(function (p) { return p.id; });
    var contagens = {};
    if (ids.length) {
      var planos = await PlanoExecucaoFormacao.findAll({
        where: { programa_id: { [Op.in]: ids } },
        attributes: ["programa_id"],
      });
      planos.forEach(function (plano) {
        contagens[plano.programa_id] = (contagens[plano.programa_id] || 0) + 1;
      });
    }
    var dados = rows.map(function (programa) {
      var json = programa.toJSON();
      json.total_planos = contagens[programa.id] || 0;
      return json;
    });

    return res.status(200).json(respostaPaginada(dados, count, pag));
  } catch (e) {
    console.log("Erro ao listar programas de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getPrograma = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var programa = await ProgramaFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
      include: [
        {
          model: PlanoExecucaoFormacao,
          as: "planos",
          required: false,
          attributes: ["id", "nome", "responsavel", "data_inicio", "data_fim", "estado"],
        },
      ],
    });
    if (!programa) return res.status(404).json({ error: "Programa não encontrado" });
    return res.status(200).json({ dados: programa });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createPrograma = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var nome = texto(req.body.nome);
    var objetivo = texto(req.body.objetivo_geral);
    if (!nome) return res.status(400).json({ error: "O nome do programa é obrigatório" });
    if (!objetivo) return res.status(400).json({ error: "O objetivo geral é obrigatório" });

    var notaMinima = numeroOuNulo(req.body.nota_minima);
    if (notaMinima !== null && (notaMinima < 0 || notaMinima > 20)) {
      return res.status(400).json({ error: "A nota mínima tem de estar entre 0 e 20" });
    }

    var dados = { organizacao_id: orgId };
    CAMPOS_PROGRAMA.forEach(function (campo) {
      if (req.body[campo] !== undefined) dados[campo] = req.body[campo];
    });
    dados.nome = nome;
    dados.objetivo_geral = objetivo;
    dados.nota_minima = notaMinima === null ? 10 : notaMinima;
    dados.modulos = normalizarModulos(req.body.modulos);
    dados.estado = "Pendente";
    dados.criado_por = req.utilizador ? req.utilizador.id : null;
    dados.autor_id = req.utilizador ? req.utilizador.id : null;

    var programa = await ProgramaFormacao.create(dados);
    return res.status(201).json({ mensagem: "Programa de formação criado", dados: programa });
  } catch (e) {
    console.log("Erro ao criar programa de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updatePrograma = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var programa = await ProgramaFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!programa) return res.status(404).json({ error: "Programa não encontrado" });

    var alteracoes = {};
    CAMPOS_PROGRAMA.forEach(function (campo) {
      if (req.body[campo] !== undefined) alteracoes[campo] = req.body[campo];
    });
    if (alteracoes.nome !== undefined && !texto(alteracoes.nome)) {
      return res.status(400).json({ error: "O nome do programa é obrigatório" });
    }
    if (alteracoes.objetivo_geral !== undefined && !texto(alteracoes.objetivo_geral)) {
      return res.status(400).json({ error: "O objetivo geral é obrigatório" });
    }
    if (alteracoes.nota_minima !== undefined) {
      var notaMinima = numeroOuNulo(alteracoes.nota_minima);
      if (notaMinima !== null && (notaMinima < 0 || notaMinima > 20)) {
        return res.status(400).json({ error: "A nota mínima tem de estar entre 0 e 20" });
      }
      alteracoes.nota_minima = notaMinima;
    }
    if (req.body.modulos !== undefined) alteracoes.modulos = normalizarModulos(req.body.modulos);

    await programa.update(alteracoes);
    return res.status(200).json({ mensagem: "Programa actualizado", dados: programa });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Aprovar ou rejeitar. O autor recebe uma notificação com o motivo.
var decidirPrograma = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var estado = texto(req.body.estado);
    if (ESTADOS_PROGRAMA.indexOf(estado) === -1 || estado === "Pendente") {
      return res.status(400).json({ error: "Estado inválido. Use Aprovado ou Rejeitado" });
    }
    var programa = await ProgramaFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!programa) return res.status(404).json({ error: "Programa não encontrado" });

    await programa.update({
      estado: estado,
      decidido_por: req.utilizador ? req.utilizador.id : null,
      decidido_em: new Date(),
      motivo: texto(req.body.motivo),
    });

    await notificarUtilizador(
      orgId,
      programa.criado_por,
      "Programa de formação " + (estado === "Aprovado" ? "aprovado" : "rejeitado"),
      "O programa '" + programa.nome + "' foi " + (estado === "Aprovado" ? "aprovado" : "rejeitado") +
        (texto(req.body.motivo) ? ": " + texto(req.body.motivo) : "."),
      estado === "Aprovado" ? "success" : "warning"
    );

    return res.status(200).json({ mensagem: "Decisão registada", dados: programa });
  } catch (e) {
    console.log("Erro ao decidir programa de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removePrograma = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var programa = await ProgramaFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!programa) return res.status(404).json({ error: "Programa não encontrado" });
    await programa.destroy();
    return res.status(200).json({ mensagem: "Programa eliminado" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== PLANO DE EXECUCAO ====================

var listPlanos = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var pag = paginacao(req);
    var where = { organizacao_id: orgId || ORG_INEXISTENTE };
    if (req.query.programa_id) where.programa_id = req.query.programa_id;
    if (req.query.estado) where.estado = req.query.estado;
    var search = texto(req.query.search);
    if (search) {
      where[Op.or] = [
        { nome: { [Op.like]: "%" + search + "%" } },
        { responsavel: { [Op.like]: "%" + search + "%" } },
        { local: { [Op.like]: "%" + search + "%" } },
      ];
    }

    var { count, rows } = await PlanoExecucaoFormacao.findAndCountAll({
      where: where,
      include: [
        {
          model: ProgramaFormacao,
          as: "programa",
          required: false,
          attributes: ["id", "nome", "codigo", "estado"],
        },
      ],
      order: [["createdAt", "DESC"]],
      limit: pag.limit,
      offset: pag.offset,
    });

    return res.status(200).json(respostaPaginada(rows, count, pag));
  } catch (e) {
    console.log("Erro ao listar planos de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createPlano = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var programaId = texto(req.body.programa_id);
    var nome = texto(req.body.nome);
    if (!programaId) return res.status(400).json({ error: "Escolha o programa de formação" });
    if (!nome) return res.status(400).json({ error: "O nome do plano é obrigatório" });

    var programa = await ProgramaFormacao.findOne({
      where: { id: programaId, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!programa) return res.status(404).json({ error: "Programa não encontrado" });
    if (programa.estado !== "Aprovado") {
      return res.status(400).json({ error: "Só um programa aprovado pode ter plano de execução" });
    }

    var dados = { organizacao_id: orgId, programa_id: programaId };
    CAMPOS_PLANO.forEach(function (campo) {
      if (req.body[campo] !== undefined) dados[campo] = req.body[campo];
    });
    dados.nome = nome;
    dados.estado = "Pendente";
    dados.criado_por = req.utilizador ? req.utilizador.id : null;
    if (dados.data_inicio && dados.data_fim && String(dados.data_fim) < String(dados.data_inicio)) {
      return res.status(400).json({ error: "A data de fim não pode ser anterior à data de início" });
    }

    var plano = await PlanoExecucaoFormacao.create(dados);
    return res.status(201).json({ mensagem: "Plano de execução criado", dados: plano });
  } catch (e) {
    console.log("Erro ao criar plano de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updatePlano = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var plano = await PlanoExecucaoFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!plano) return res.status(404).json({ error: "Plano não encontrado" });

    var alteracoes = {};
    CAMPOS_PLANO.forEach(function (campo) {
      if (req.body[campo] !== undefined) alteracoes[campo] = req.body[campo];
    });
    if (alteracoes.estado && ESTADOS_PLANO.indexOf(alteracoes.estado) === -1) {
      return res.status(400).json({ error: "Estado do plano inválido" });
    }
    if (alteracoes.nome !== undefined && !texto(alteracoes.nome)) {
      return res.status(400).json({ error: "O nome do plano é obrigatório" });
    }
    var inicio = alteracoes.data_inicio !== undefined ? alteracoes.data_inicio : plano.data_inicio;
    var fim = alteracoes.data_fim !== undefined ? alteracoes.data_fim : plano.data_fim;
    if (inicio && fim && String(fim) < String(inicio)) {
      return res.status(400).json({ error: "A data de fim não pode ser anterior à data de início" });
    }

    await plano.update(alteracoes);
    return res.status(200).json({ mensagem: "Plano actualizado", dados: plano });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removePlano = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var plano = await PlanoExecucaoFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!plano) return res.status(404).json({ error: "Plano não encontrado" });
    await plano.destroy();
    return res.status(200).json({ mensagem: "Plano eliminado" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== OCORRENCIA DE FORMACAO ====================

var listOcorrencias = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var pag = paginacao(req);
    var where = { organizacao_id: orgId || ORG_INEXISTENTE };
    ["programa_id", "plano_id", "curso_id", "colaborador_id", "tipo", "gravidade", "estado"].forEach(function (campo) {
      if (req.query[campo]) where[campo] = req.query[campo];
    });
    var search = texto(req.query.search);
    if (search) {
      where[Op.or] = [
        { descricao: { [Op.like]: "%" + search + "%" } },
        { medidas: { [Op.like]: "%" + search + "%" } },
      ];
    }

    var { count, rows } = await OcorrenciaFormacao.findAndCountAll({
      where: where,
      include: [
        { model: ProgramaFormacao, as: "programa", required: false, attributes: ["id", "nome"] },
        { model: PlanoExecucaoFormacao, as: "plano", required: false, attributes: ["id", "nome"] },
        { model: CursoFormacao, as: "curso", required: false, attributes: ["id", "nome"] },
        { model: Colaborador, as: "colaborador", required: false, attributes: ["id", "nome_completo", "numero_colaborador"] },
      ],
      order: [["createdAt", "DESC"]],
      limit: pag.limit,
      offset: pag.offset,
    });

    return res.status(200).json(respostaPaginada(rows, count, pag));
  } catch (e) {
    console.log("Erro ao listar ocorrências de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createOcorrencia = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var descricao = texto(req.body.descricao);
    if (!descricao) return res.status(400).json({ error: "A descrição da ocorrência é obrigatória" });

    var dados = { organizacao_id: orgId };
    CAMPOS_OCORRENCIA.forEach(function (campo) {
      if (req.body[campo] !== undefined && req.body[campo] !== "") dados[campo] = req.body[campo];
    });
    dados.descricao = descricao;
    if (dados.tipo && TIPOS_OCORRENCIA.indexOf(dados.tipo) === -1) {
      return res.status(400).json({ error: "Tipo de ocorrência inválido" });
    }
    if (dados.estado && ESTADOS_OCORRENCIA.indexOf(dados.estado) === -1) {
      return res.status(400).json({ error: "Estado da ocorrência inválido" });
    }
    dados.registado_por = req.utilizador ? req.utilizador.id : null;

    if (dados.colaborador_id) {
      var colaborador = await Colaborador.findOne({
        where: { id: dados.colaborador_id, organizacao_id: orgId || ORG_INEXISTENTE },
        attributes: ["id"],
      });
      if (!colaborador) return res.status(404).json({ error: "Colaborador não encontrado" });
    }

    var ocorrencia = await OcorrenciaFormacao.create(dados);

    if (dados.colaborador_id) {
      await notificarColaborador(
        orgId,
        dados.colaborador_id,
        "Ocorrência de formação registada",
        "Foi registada uma ocorrência ('" + (dados.tipo || "Outro") + "'): " + descricao.slice(0, 140),
        "warning"
      );
    }

    return res.status(201).json({ mensagem: "Ocorrência registada", dados: ocorrencia });
  } catch (e) {
    console.log("Erro ao criar ocorrência de formação:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updateOcorrencia = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var ocorrencia = await OcorrenciaFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!ocorrencia) return res.status(404).json({ error: "Ocorrência não encontrada" });

    var alteracoes = {};
    CAMPOS_OCORRENCIA.forEach(function (campo) {
      if (req.body[campo] !== undefined) alteracoes[campo] = req.body[campo];
    });
    if (alteracoes.descricao !== undefined && !texto(alteracoes.descricao)) {
      return res.status(400).json({ error: "A descrição da ocorrência é obrigatória" });
    }
    if (alteracoes.estado && ESTADOS_OCORRENCIA.indexOf(alteracoes.estado) === -1) {
      return res.status(400).json({ error: "Estado da ocorrência inválido" });
    }
    if (alteracoes.tipo && TIPOS_OCORRENCIA.indexOf(alteracoes.tipo) === -1) {
      return res.status(400).json({ error: "Tipo de ocorrência inválido" });
    }

    await ocorrencia.update(alteracoes);
    return res.status(200).json({ mensagem: "Ocorrência actualizada", dados: ocorrencia });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removeOcorrencia = async function (req, res) {
  try {
    var orgId = orgDaSessao(req);
    var ocorrencia = await OcorrenciaFormacao.findOne({
      where: { id: req.params.id, organizacao_id: orgId || ORG_INEXISTENTE },
    });
    if (!ocorrencia) return res.status(404).json({ error: "Ocorrência não encontrada" });
    await ocorrencia.destroy();
    return res.status(200).json({ mensagem: "Ocorrência eliminada" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = {
  listProgramas,
  getPrograma,
  createPrograma,
  updatePrograma,
  decidirPrograma,
  removePrograma,
  listPlanos,
  createPlano,
  updatePlano,
  removePlano,
  listOcorrencias,
  createOcorrencia,
  updateOcorrencia,
  removeOcorrencia,
};
