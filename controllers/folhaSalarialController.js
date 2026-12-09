var { Op } = require("sequelize");
var { sequelize, Vencimento, Pagamento, Colaborador, RegistoPresenca, Credito, CreditoMovimento } = require("../models");
var { calcularDescontosCreditos, registarDescontosCreditos } = require("./creditoController");
var { calcularDesconto: calcularDescontoBancoHoras, marcarDescontado: marcarBancoHorasDescontado } = require("../helpers/bancoHoras");
var { ORG_INEXISTENTE, incluirColaboradorDaOrg, colaboradorNaOrg } = require("../helpers/organizacao");
var { camposColaborador } = require("../helpers/pesquisa");

// ==================== IMPOSTOS ANGOLA (IRT 2026 / INSS) ====================

// Unidades de negocio que podem ser filtradas ao processar a folha
// (mesma lista do ENUM unidade_negocio do modelo Colaborador)
var UNIDADES_NEGOCIO_VALIDAS = ["Artes Gráficas", "Formação Profissional", "Soluções Digitais"];

// Devolve a unidade pedida (string) ou null quando vem vazia/"Todas",
// caso em que a folha e processada para todos os colaboradores ativos.
var lerUnidadeNegocio = function (valor) {
  if (valor === undefined || valor === null) return null;
  var texto = String(valor).trim();
  if (texto === "" || texto === "Todas" || texto === "todas") return null;
  if (UNIDADES_NEGOCIO_VALIDAS.indexOf(texto) === -1) return false;
  return texto;
};

var TAXA_SEGURANCA_SOCIAL = 0.03;
var ISENCAO_SUBSIDIO_ALIMENTACAO = 30000;
var TABELA_IRT = [
  { ate: 150000, parcela: 0, taxa: 0 },
  { ate: 200000, parcela: 12500, taxa: 0.16 },
  { ate: 300000, parcela: 31250, taxa: 0.18 },
  { ate: 500000, parcela: 49250, taxa: 0.19 },
  { ate: 1000000, parcela: 87250, taxa: 0.20 },
  { ate: 1500000, parcela: 187250, taxa: 0.21 },
  { ate: 2000000, parcela: 292250, taxa: 0.22 },
  { ate: 2500000, parcela: 402250, taxa: 0.23 },
  { ate: 5000000, parcela: 517250, taxa: 0.24 },
  { ate: 10000000, parcela: 1117250, taxa: 0.245 },
  { ate: Infinity, parcela: 2342250, taxa: 0.25 },
];

var arredondar = function (v) { return Math.round(v * 100) / 100; };

// Limite de entrada para o desconto de atrasos (iguais aos do biometro):
// entrada ate 08:00 + tolerancia (15 min por omissao, ou seja 08:15) nao
// desconta nada; depois disso desconta-se o atraso minuto a minuto.
var HORARIO_ENTRADA_PADRAO = (process.env.HORARIO_ENTRADA || "08:00").slice(0, 5);
var TOLERANCIA_ATRASO_MINUTOS = parseInt(process.env.TOLERANCIA_ENTRADA || "15", 10);
if (isNaN(TOLERANCIA_ATRASO_MINUTOS) || TOLERANCIA_ATRASO_MINUTOS < 0) TOLERANCIA_ATRASO_MINUTOS = 15;

var paraMinutos = function (hora) {
  if (!hora) return null;
  var partes = String(hora).split(":");
  var h = parseInt(partes[0], 10);
  var m = parseInt(partes[1], 10);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
};

// "HH:MM:SS" -> segundos desde a meia-noite (os segundos tambem contam).
var paraSegundos = function (hora) {
  if (!hora) return null;
  var partes = String(hora).split(":");
  var h = parseInt(partes[0], 10);
  var m = parseInt(partes[1], 10);
  var s = parseInt(partes[2], 10);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 3600 + m * 60 + (isNaN(s) ? 0 : s);
};

var calcularSegurancaSocial = function (bruto) {
  return arredondar(bruto * TAXA_SEGURANCA_SOCIAL);
};

var calcularIRT = function (base) {
  if (base <= 0) return 0;
  for (var i = 0; i < TABELA_IRT.length; i++) {
    if (base <= TABELA_IRT[i].ate) {
      var limiteInferior = i === 0 ? 0 : TABELA_IRT[i - 1].ate;
      return arredondar(TABELA_IRT[i].parcela + (base - limiteInferior) * TABELA_IRT[i].taxa);
    }
  }
  return 0;
};

var temSegurancaSocial = async function (colaborador_id) {
  try {
    var colab = await Colaborador.findByPk(colaborador_id, { attributes: ["numero_seguranca_social"] });
    return !!colab && colab.numero_seguranca_social && String(colab.numero_seguranca_social).trim() !== "";
  } catch (e) {
    return false;
  }
};

var calcularDescontosObrigatorios = function (salarioBase, subsidios, horasExtras, aplicarSegurancaSocial) {
  var sb = parseFloat(salarioBase) || 0;
  var sub = parseFloat(subsidios) || 0;
  var he = parseFloat(horasExtras) || 0;
  var bruto = sb + sub + he;
  var ss = aplicarSegurancaSocial ? calcularSegurancaSocial(bruto) : 0;
  var subsidiosTributaveis = Math.max(0, sub - ISENCAO_SUBSIDIO_ALIMENTACAO);
  var baseIRT = sb + he + subsidiosTributaveis - ss;
  if (baseIRT < 0) baseIRT = 0;
  return { seguranca_social: ss, irt: calcularIRT(baseIRT), bruto: bruto };
};

// ==================== VENCIMENTOS ====================

var listVencimentos = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 15;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var estado = req.query.estado;
    var colaborador_id = req.query.colaborador_id;

    var where = {};
    if (estado) where.estado = estado;
    if (colaborador_id) where.colaborador_id = colaborador_id;

    var include = [
      incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador", "iban", "banco"]),
    ];

    if (search) {
      // Nome, numero de colaborador, NIF, BI, e-mails, telefone...
      include[0].where[Op.or] = camposColaborador(search);
    }

    var { count, rows } = await Vencimento.findAndCountAll({
      where: where,
      include: include,
      distinct: true,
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
    console.log("Erro ao listar vencimentos:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getVencimento = async function (req, res) {
  try {
    var vencimento = await Vencimento.findOne({
      where: { id: req.params.id },
      include: [
        incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador", "iban", "banco"]),
      ],
    });

    if (!vencimento) {
      return res.status(404).json({ error: "Vencimento nao encontrado" });
    }

    return res.status(200).json({ dados: vencimento });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var calcularTotais = function (dados) {
  var salarioBase = parseFloat(dados.salario_base) || 0;
  var subAlim = parseFloat(dados.subsidio_alimentacao) || 0;
  var subTrans = parseFloat(dados.subsidio_transporte) || 0;
  var subEduca = parseFloat(dados.subsidio_educacao) || 0;
  var outrosSub = parseFloat(dados.outros_subsidios) || 0;

  dados.total_bruto = Math.round((salarioBase + subAlim + subTrans + subEduca + outrosSub) * 100) / 100;

  var descIrt = parseFloat(dados.desconto_irt) || 0;
  var descSS = parseFloat(dados.desconto_seguranca_social) || 0;
  var outrosDesc = parseFloat(dados.outros_descontos) || 0;

  dados.total_liquido = Math.round((dados.total_bruto - descIrt - descSS - outrosDesc) * 100) / 100;

  return dados;
};

var formatarDataLocal = function (d) {
  var ano = d.getFullYear();
  var mes = String(d.getMonth() + 1).padStart(2, "0");
  var dia = String(d.getDate()).padStart(2, "0");
  return ano + "-" + mes + "-" + dia;
};

// Calcula o desconto de TODAS as faltas pendentes existentes no momento
// do processamento (sem limite de data). Se pagamentoId for passado
// (actualizacao/recalculo), as faltas ja processadas por ESSE pagamento
// tambem contam.
// Devolve { total, horas_falta, minutos_atraso, segundos_atraso, valor_hora,
//           valor_minuto, valor_segundo, valor_milissegundo }:
//   - "Ausente"  -> desconta 8 horas por dia
//   - "Atrasado" -> tempo depois do limite de entrada (08:15 por omissao) e
//                   minutado/segundado para consulta, mas AINDA NAO e
//                   descontado na folha (so as faltas entram no total).
// O salario diario e salario_base/30 e o valor da hora e diario/8 (jornada
// de 8 horas). A partir daqui derivam o valor do minuto, do segundo e do
// milissegundo, para uso quando o desconto de atrasos for activado.
var calcularDescontoFaltas = async function (colaborador_id, mes, ano, pagamentoId, apenasMes) {
  var resultado = {
    total: 0,
    horas_falta: 0,
    minutos_atraso: 0,
    segundos_atraso: 0,
    valor_hora: 0,
    valor_minuto: 0,
    valor_segundo: 0,
    valor_milissegundo: 0,
  };
  try {
    var where = {
      colaborador_id: colaborador_id,
      estado: { [Op.in]: ["Ausente", "Atrasado"] },
      justificado: false,
    };
    if (pagamentoId) {
      where[Op.or] = [
        { processada: false },
        { processada_mes: mes, processada_ano: ano },
      ];
    } else {
      where.processada = false;
    }
    // Modo "restaurar folha": desconta apenas as faltas/atrasos do proprio mes
    if (apenasMes) {
      where.data = {
        [Op.between]: [formatarDataLocal(new Date(ano, mes - 1, 1)), formatarDataLocal(new Date(ano, mes, 0))],
      };
    }

    var faltas = await RegistoPresenca.findAll({
      where: where,
      attributes: ["id", "data", "estado", "hora_entrada"],
    });

    if (faltas.length === 0) return resultado;

    var vencResult = await sequelize.query(
      "SELECT salario_base FROM contratos WHERE colaborador_id = ? AND estado = 'Activo' LIMIT 1",
      { replacements: [colaborador_id], type: sequelize.QueryTypes.SELECT }
    );

    if (!vencResult || vencResult.length === 0) {
      vencResult = await sequelize.query(
        "SELECT salario_base FROM contratos WHERE colaborador_id = ? ORDER BY createdAt DESC LIMIT 1",
        { replacements: [colaborador_id], type: sequelize.QueryTypes.SELECT }
      );
    }

    if (!vencResult || vencResult.length === 0) return resultado;

    var salarioDiario = parseFloat(vencResult[0].salario_base) / 30;
    var valorHora = salarioDiario / 8;
    var valorMinuto = valorHora / 60;
    var valorSegundo = valorMinuto / 60;
    var valorMilissegundo = valorSegundo / 1000;

    resultado.valor_hora = arredondar(valorHora);
    resultado.valor_minuto = arredondar(valorMinuto);
    resultado.valor_segundo = Math.round(valorSegundo * 10000) / 10000;
    resultado.valor_milissegundo = Math.round(valorMilissegundo * 1000000) / 1000000;

    var limiteEntradaSegundos = (paraMinutos(HORARIO_ENTRADA_PADRAO) + TOLERANCIA_ATRASO_MINUTOS) * 60;
    var horasDescontar = 0;
    var segundosAtraso = 0;

    faltas.forEach(function (f) {
      if (f.estado === "Ausente") {
        horasDescontar += 8;
      } else if (f.estado === "Atrasado") {
        var segundosEntrada = paraSegundos(f.hora_entrada);
        if (segundosEntrada !== null && segundosEntrada > limiteEntradaSegundos) {
          segundosAtraso += segundosEntrada - limiteEntradaSegundos;
        }
      }
    });

    resultado.horas_falta = horasDescontar;
    resultado.segundos_atraso = segundosAtraso;
    resultado.minutos_atraso = Math.round((segundosAtraso / 60) * 100) / 100;
    // Por enquanto so as FALTAS sao descontadas. Os atrasos continuam a ser
    // contados/minutados (campos acima) para consulta, mas nao entram no valor
    // descontado na folha até nova instrucao.
    resultado.total = arredondar(horasDescontar * valorHora);
    return resultado;
  } catch (e) {
    console.log("Erro ao calcular desconto de faltas:", e.message);
    return resultado;
  }
};

// Marca como processadas TODAS as faltas pendentes existentes no momento
// (as mesmas que acabaram de ser descontadas na folha desse mes).
// Com apenasMes=true, marca apenas as faltas/atrasos do proprio mes (restaurar folha).
var marcarFaltasProcessadas = async function (colaborador_id, mes, ano, transaction, apenasMes) {
  try {
    var opcoes = {
      where: {
        colaborador_id: colaborador_id,
        estado: { [Op.in]: ["Ausente", "Atrasado"] },
        justificado: false,
        processada: false,
      },
    };
    if (apenasMes) {
      opcoes.where.data = {
        [Op.between]: [formatarDataLocal(new Date(ano, mes - 1, 1)), formatarDataLocal(new Date(ano, mes, 0))],
      };
    }
    if (transaction) opcoes.transaction = transaction;
    await RegistoPresenca.update(
      { processada: true, processada_mes: mes, processada_ano: ano },
      opcoes
    );
  } catch (e) {
    console.log("Erro ao marcar faltas como processadas:", e.message);
  }
};

var PERCENTUAL_HORA_EXTRA = 1.5;

var calcularValorHorasExtras = async function (colaborador_id, mes, ano, salarioBase) {
  try {
    var dataInicio = new Date(ano, mes - 1, 1);
    var dataFim = new Date(ano, mes, 0);
    var strInicio = formatarDataLocal(dataInicio);
    var strFim = formatarDataLocal(dataFim);

    var resultado = await RegistoPresenca.findOne({
      where: {
        colaborador_id: colaborador_id,
        data: { [Op.between]: [strInicio, strFim] },
      },
      attributes: [[sequelize.fn("SUM", sequelize.col("horas_extras")), "total_horas_extras"]],
      raw: true,
    });

    var totalHoras = parseFloat(resultado && resultado.total_horas_extras) || 0;
    if (totalHoras <= 0) return 0;

    var salarioDiario = (parseFloat(salarioBase) || 0) / 30;
    var salarioHora = salarioDiario / 8;
    return arredondar(totalHoras * salarioHora * PERCENTUAL_HORA_EXTRA);
  } catch (e) {
    console.log("Erro ao calcular horas extras:", e.message);
    return 0;
  }
};

var getContratoActual = async function (req, res) {
  try {
    var { colaborador_id } = req.params;
    if (!(await colaboradorNaOrg(colaborador_id, req.organizacao_id))) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }
    console.log("DEBUG buscar contrato para:", colaborador_id);
    var contrato = await sequelize.query(
      "SELECT salario_base, subsidio_alimentacao, subsidio_transporte FROM contratos WHERE colaborador_id = ? AND estado = 'Activo' ORDER BY createdAt DESC LIMIT 1",
      { replacements: [colaborador_id], type: sequelize.QueryTypes.SELECT }
    );
    console.log("DEBUG contrato activo:", JSON.stringify(contrato));
    if (!contrato || contrato.length === 0) {
      contrato = await sequelize.query(
        "SELECT salario_base, subsidio_alimentacao, subsidio_transporte FROM contratos WHERE colaborador_id = ? ORDER BY createdAt DESC LIMIT 1",
        { replacements: [colaborador_id], type: sequelize.QueryTypes.SELECT }
      );
      console.log("DEBUG contrato fallback:", JSON.stringify(contrato));
    }
    if (!contrato || contrato.length === 0) {
      return res.status(404).json({ error: "Nenhum contrato encontrado para este colaborador" });
    }
    return res.status(200).json({ dados: contrato[0] });
  } catch (e) {
    console.log("Erro ao buscar contrato activo:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createVencimento = async function (req, res) {
  try {
    var dados = req.body;

    if (!dados.colaborador_id || !dados.salario_base || !dados.data_inicio) {
      return res.status(400).json({ error: "colaborador_id, salario_base e data_inicio sao obrigatorios" });
    }

    if (!(await colaboradorNaOrg(dados.colaborador_id, req.organizacao_id))) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }

    dados = calcularTotais(dados);

    if (!dados.total_bruto) dados.total_bruto = dados.salario_base;
    if (!dados.total_liquido) dados.total_liquido = dados.total_bruto;

    var vencimento = await Vencimento.create(dados);

    return res.status(201).json({
      mensagem: "Vencimento criado com sucesso",
      dados: vencimento,
    });
  } catch (e) {
    console.log("Erro ao criar vencimento:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updateVencimento = async function (req, res) {
  try {
    var vencimento = await Vencimento.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
    });
    if (!vencimento) {
      return res.status(404).json({ error: "Vencimento nao encontrado" });
    }

    var camposProtegidos = ["id", "colaborador_id", "createdAt", "updatedAt"];
    var dadosActualizar = {};

    var keys = Object.keys(req.body);
    for (var i = 0; i < keys.length; i++) {
      if (camposProtegidos.indexOf(keys[i]) === -1) {
        dadosActualizar[keys[i]] = req.body[keys[i]];
      }
    }

    var dadosCompletos = {
      salario_base: dadosActualizar.salario_base || vencimento.salario_base,
      subsidio_alimentacao: dadosActualizar.subsidio_alimentacao !== undefined ? dadosActualizar.subsidio_alimentacao : vencimento.subsidio_alimentacao,
      subsidio_transporte: dadosActualizar.subsidio_transporte !== undefined ? dadosActualizar.subsidio_transporte : vencimento.subsidio_transporte,
      subsidio_educacao: dadosActualizar.subsidio_educacao !== undefined ? dadosActualizar.subsidio_educacao : vencimento.subsidio_educacao,
      outros_subsidios: dadosActualizar.outros_subsidios !== undefined ? dadosActualizar.outros_subsidios : vencimento.outros_subsidios,
      desconto_irt: dadosActualizar.desconto_irt !== undefined ? dadosActualizar.desconto_irt : vencimento.desconto_irt,
      desconto_seguranca_social: dadosActualizar.desconto_seguranca_social !== undefined ? dadosActualizar.desconto_seguranca_social : vencimento.desconto_seguranca_social,
      outros_descontos: dadosActualizar.outros_descontos !== undefined ? dadosActualizar.outros_descontos : vencimento.outros_descontos,
    };

    var totais = calcularTotais(dadosCompletos);
    dadosActualizar.total_bruto = totais.total_bruto;
    dadosActualizar.total_liquido = totais.total_liquido;

    await vencimento.update(dadosActualizar);

    var actualizado = await Vencimento.findByPk(req.params.id, {
      include: [
        incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador", "iban", "banco"]),
      ],
    });

    return res.status(200).json({
      mensagem: "Vencimento actualizado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removeVencimentos = async function (req, res) {
  try {
    var vencimento = await Vencimento.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
    });
    if (!vencimento) {
      return res.status(404).json({ error: "Vencimento nao encontrado" });
    }

    await vencimento.destroy();

    return res.status(200).json({ mensagem: "Vencimento eliminado com sucesso" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== PAGAMENTOS ====================

var listPagamentos = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 15;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var estado = req.query.estado;
    var colaborador_id = req.query.colaborador_id;
    var mes = req.query.mes;
    var ano = req.query.ano;

    var where = {};
    if (estado) where.estado = estado;
    if (colaborador_id) where.colaborador_id = colaborador_id;
    if (mes) where.mes = mes;
    if (ano) where.ano = ano;

    var include = [
      incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador", "iban", "banco"]),
    ];

    if (search) {
      // Nome, numero de colaborador, NIF, BI, e-mails, telefone...
      include[0].where[Op.or] = camposColaborador(search);
    }

    var { count, rows } = await Pagamento.findAndCountAll({
      where: where,
      include: include,
      distinct: true,
      order: [["ano", "DESC"], ["mes", "DESC"]],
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
    console.log("Erro ao listar pagamentos:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var createPagamento = async function (req, res) {
  try {
    var dados = req.body;

    if (!dados.colaborador_id || !dados.mes || !dados.ano) {
      return res.status(400).json({ error: "colaborador_id, mes e ano sao obrigatorios" });
    }

    if (!(await colaboradorNaOrg(dados.colaborador_id, req.organizacao_id))) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }

    var existente = await Pagamento.findOne({
      where: { colaborador_id: dados.colaborador_id, mes: dados.mes, ano: dados.ano },
    });
    if (existente) {
      return res.status(409).json({ error: "Ja existe pagamento registado para este colaborador neste mes/ano" });
    }

    if (!dados.salario_base || dados.subsidios === undefined || dados.subsidios === "") {
      var contrato = await sequelize.query(
        "SELECT salario_base, subsidio_alimentacao, subsidio_transporte FROM contratos WHERE colaborador_id = ? AND estado = 'Activo' ORDER BY createdAt DESC LIMIT 1",
        { replacements: [dados.colaborador_id], type: sequelize.QueryTypes.SELECT }
      );
      if (!contrato || contrato.length === 0) {
        contrato = await sequelize.query(
          "SELECT salario_base, subsidio_alimentacao, subsidio_transporte FROM contratos WHERE colaborador_id = ? ORDER BY createdAt DESC LIMIT 1",
          { replacements: [dados.colaborador_id], type: sequelize.QueryTypes.SELECT }
        );
      }
      if (contrato && contrato.length > 0) {
        if (!dados.salario_base) dados.salario_base = contrato[0].salario_base;
        if (dados.subsidios === undefined || dados.subsidios === "") dados.subsidios = (parseFloat(contrato[0].subsidio_alimentacao) || 0) + (parseFloat(contrato[0].subsidio_transporte) || 0);
      } else if (!dados.salario_base) {
        return res.status(400).json({ error: "Colaborador nao possui contrato activo com salario definido" });
      }
    }

    var toNum = function (v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; };
    // Se o desconto nao for informado manualmente, aplica-se o desconto automatico dos creditos activos
    var descontosManuais = dados.descontos !== undefined && dados.descontos !== null && dados.descontos !== "";
    dados.salario_base = toNum(dados.salario_base);
    dados.subsidios = toNum(dados.subsidios);
    // Horas extras: preenchimento manual (desactivado o calculo automatico) — vazio fica 0
    dados.horas_extras = toNum(dados.horas_extras);
    dados.descontos = toNum(dados.descontos);

    var obrigatorios = calcularDescontosObrigatorios(dados.salario_base, dados.subsidios, dados.horas_extras, await temSegurancaSocial(dados.colaborador_id));
    dados.seguranca_social = obrigatorios.seguranca_social;
    dados.irt = obrigatorios.irt;

    var apenasMes = dados.apenas_mes === true || dados.apenas_mes === "true" || dados.apenas_mes === 1 || dados.apenas_mes === "1";
    var descontoFaltas = await calcularDescontoFaltas(dados.colaborador_id, parseInt(dados.mes), parseInt(dados.ano), null, apenasMes);
    dados.desconto_faltas = descontoFaltas.total;

    // Banco de horas: dividas nao compensadas nem justificadas sao descontadas
    // no fecho do mes, pelo valor/hora salario_base / 30 / 8.
    var descontoBanco = await calcularDescontoBancoHoras(dados.colaborador_id, parseInt(dados.mes), parseInt(dados.ano), apenasMes, null, dados.salario_base);
    dados.desconto_banco_horas = descontoBanco.total;

    var maxDesconto = Math.max(0, Math.round((dados.salario_base + dados.subsidios + dados.horas_extras - dados.irt - dados.seguranca_social - descontoFaltas.total - descontoBanco.total) * 100) / 100);

    var t = await sequelize.transaction();
    try {
      var descontoCreditos = 0;

      if (!descontosManuais) {
        var creditos = await calcularDescontosCreditos(dados.colaborador_id, parseInt(dados.mes), parseInt(dados.ano), maxDesconto, { transaction: t });
        dados.descontos = creditos.total;
        descontoCreditos = creditos.total;
      }

      dados.total_liquido = Math.round((dados.salario_base + dados.subsidios + dados.horas_extras - dados.descontos - dados.irt - dados.seguranca_social - descontoFaltas.total - descontoBanco.total) * 100) / 100;

      var pagamento = await Pagamento.create(dados, { transaction: t });

      if (!descontosManuais && descontoCreditos > 0) {
        await registarDescontosCreditos(dados.colaborador_id, parseInt(dados.mes), parseInt(dados.ano), pagamento.id, maxDesconto, t);
      }

      // Marca as faltas descontadas como processadas (desaparecem dos descontos pendentes)
      await marcarFaltasProcessadas(dados.colaborador_id, parseInt(dados.mes), parseInt(dados.ano), t, apenasMes);
      // Marca as dividas do banco de horas que foram descontadas
      await marcarBancoHorasDescontado(dados.colaborador_id, parseInt(dados.mes), parseInt(dados.ano), pagamento.id, apenasMes, t, dados.salario_base);

      await t.commit();

      return res.status(201).json({
        mensagem: "Pagamento criado com sucesso",
        dados: pagamento,
      });
    } catch (e) {
      await t.rollback();
      throw e;
    }
  } catch (e) {
    console.log("Erro ao criar pagamento:", e.message);
    if (e.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ error: "Ja existe pagamento registado para este colaborador neste mes/ano" });
    }
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var updatePagamento = async function (req, res) {
  try {
    var pagamento = await Pagamento.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
    });
    if (!pagamento) {
      return res.status(404).json({ error: "Pagamento nao encontrado" });
    }

    var camposProtegidos = ["id", "colaborador_id", "mes", "ano", "createdAt", "updatedAt"];
    var dadosActualizar = {};

    var keys = Object.keys(req.body);
    for (var i = 0; i < keys.length; i++) {
      if (camposProtegidos.indexOf(keys[i]) === -1) {
        dadosActualizar[keys[i]] = req.body[keys[i]];
      }
    }

    var toNum = function (v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; };

    var sb = toNum(dadosActualizar.salario_base !== undefined ? dadosActualizar.salario_base : pagamento.salario_base);
    var sub = toNum(dadosActualizar.subsidios !== undefined ? dadosActualizar.subsidios : pagamento.subsidios);
    var he = toNum(dadosActualizar.horas_extras !== undefined ? dadosActualizar.horas_extras : pagamento.horas_extras);
    var desc = toNum(dadosActualizar.descontos !== undefined ? dadosActualizar.descontos : pagamento.descontos);

    var obrigatorios = calcularDescontosObrigatorios(sb, sub, he, await temSegurancaSocial(pagamento.colaborador_id));
    dadosActualizar.seguranca_social = obrigatorios.seguranca_social;
    dadosActualizar.irt = obrigatorios.irt;

    var colId = pagamento.colaborador_id;
    var mesAtual = dadosActualizar.mes !== undefined ? parseInt(dadosActualizar.mes) : pagamento.mes;
    var anoAtual = dadosActualizar.ano !== undefined ? parseInt(dadosActualizar.ano) : pagamento.ano;
    var descontoFaltas = await calcularDescontoFaltas(colId, mesAtual, anoAtual, pagamento.id);
    dadosActualizar.desconto_faltas = descontoFaltas.total;

    var descontoBanco = await calcularDescontoBancoHoras(colId, mesAtual, anoAtual, false, pagamento.id, sb);
    dadosActualizar.desconto_banco_horas = descontoBanco.total;

    dadosActualizar.total_liquido = Math.round((sb + sub + he - desc - obrigatorios.irt - obrigatorios.seguranca_social - descontoFaltas.total - descontoBanco.total) * 100) / 100;

    await pagamento.update(dadosActualizar);

    await marcarFaltasProcessadas(colId, mesAtual, anoAtual);
    await marcarBancoHorasDescontado(colId, mesAtual, anoAtual, pagamento.id, false, undefined, sb);

    var actualizado = await Pagamento.findByPk(req.params.id, {
      include: [
        incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador", "iban", "banco"]),
      ],
    });

    return res.status(200).json({
      mensagem: "Pagamento actualizado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    console.log("Erro ao actualizar pagamento:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var recalcularFaltas = async function (req, res) {
  try {
    var pagamento = await Pagamento.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
    });
    if (!pagamento) {
      return res.status(404).json({ error: "Pagamento nao encontrado" });
    }

    var descontoFaltas = await calcularDescontoFaltas(pagamento.colaborador_id, pagamento.mes, pagamento.ano, pagamento.id);
    var descontoBanco = await calcularDescontoBancoHoras(pagamento.colaborador_id, pagamento.mes, pagamento.ano, false, pagamento.id, pagamento.salario_base);

    var sb = parseFloat(pagamento.salario_base) || 0;
    var sub = parseFloat(pagamento.subsidios) || 0;
    var he = parseFloat(pagamento.horas_extras) || 0;
    var desc = parseFloat(pagamento.descontos) || 0;
    var irt = parseFloat(pagamento.irt) || 0;
    var ss = parseFloat(pagamento.seguranca_social) || 0;
    var totalLiquido = Math.round((sb + sub + he - desc - irt - ss - descontoFaltas.total - descontoBanco.total) * 100) / 100;

    await pagamento.update({
      desconto_faltas: descontoFaltas.total,
      desconto_banco_horas: descontoBanco.total,
      total_liquido: totalLiquido,
    });

    await marcarFaltasProcessadas(pagamento.colaborador_id, pagamento.mes, pagamento.ano);
    await marcarBancoHorasDescontado(pagamento.colaborador_id, pagamento.mes, pagamento.ano, pagamento.id, false, undefined, pagamento.salario_base);

    var actualizado = await Pagamento.findByPk(req.params.id, {
      include: [
        incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador", "iban", "banco"]),
      ],
    });

    return res.status(200).json({
      mensagem: "Desconto de faltas recalculado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    console.log("Erro ao recalcular faltas:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removePagamento = async function (req, res) {
  var t = await sequelize.transaction();
  try {
    var pagamento = await Pagamento.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id"])],
      transaction: t,
    });
    if (!pagamento) {
      await t.rollback();
      return res.status(404).json({ error: "Pagamento nao encontrado" });
    }

    // Reverte os descontos de credito associados a este pagamento
    var movimentos = await CreditoMovimento.findAll({ where: { pagamento_id: pagamento.id }, transaction: t });

    for (var i = 0; i < movimentos.length; i++) {
      var m = movimentos[i];
      var credito = await Credito.findByPk(m.credito_id, { transaction: t });
      if (credito) {
        var novoPago = Math.max(0, Math.round((parseFloat(credito.valor_pago || 0) - parseFloat(m.valor_descontado || 0)) * 100) / 100);
        var novoEstado = credito.estado === "Cancelado" ? "Cancelado" : "Ativo";
        await credito.update({ valor_pago: novoPago, estado: novoEstado }, { transaction: t });
      }
      await m.destroy({ transaction: t });
    }

    // Reabre as faltas que este pagamento tinha marcado como processadas
    // (voltam a aparecer como descontos pendentes)
    await RegistoPresenca.update(
      { processada: false, processada_mes: null, processada_ano: null },
      {
        where: {
          colaborador_id: pagamento.colaborador_id,
          processada: true,
          processada_mes: pagamento.mes,
          processada_ano: pagamento.ano,
        },
        transaction: t,
      }
    );

    await pagamento.destroy({ transaction: t });
    await t.commit();
    return res.status(200).json({ mensagem: "Pagamento eliminado com sucesso" });
  } catch (e) {
    await t.rollback();
    console.log("Erro ao eliminar pagamento:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getSalarioContrato = async function (colaborador_id) {
  try {
    var contrato = await sequelize.query(
      "SELECT salario_base, subsidio_alimentacao, subsidio_transporte FROM contratos WHERE colaborador_id = ? AND estado = 'Activo' ORDER BY createdAt DESC LIMIT 1",
      { replacements: [colaborador_id], type: sequelize.QueryTypes.SELECT }
    );
    if (!contrato || contrato.length === 0) {
      contrato = await sequelize.query(
        "SELECT salario_base, subsidio_alimentacao, subsidio_transporte FROM contratos WHERE colaborador_id = ? ORDER BY createdAt DESC LIMIT 1",
        { replacements: [colaborador_id], type: sequelize.QueryTypes.SELECT }
      );
    }
    if (!contrato || contrato.length === 0) return null;
    return contrato[0];
  } catch (e) {
    console.log("Erro ao buscar salario do contrato:", e.message);
    return null;
  }
};

// ==================== GERAR PAGAMENTOS AUTOMATICOS ====================

var gerarPagamentosAutomaticos = async function (req, res) {
  var t = null;
  try {
    var { mes, ano } = req.body;
    if (!mes || !ano) {
      return res.status(400).json({ error: "mes e ano sao obrigatorios" });
    }

    // Opcional: processar a folha apenas de uma unidade de negocio
    var unidade = lerUnidadeNegocio(req.body.unidade_negocio);
    if (unidade === false) {
      return res.status(400).json({ error: "Unidade de negócio inválida. Valores permitidos: " + UNIDADES_NEGOCIO_VALIDAS.join(", ") });
    }

    // Se marcar_pago for true, os pagamentos sao criados ja como "Pago" e os
    // pendentes existentes desse mes/ano tambem sao marcados como pagos.
    var marcarPago = req.body.marcar_pago === true || req.body.marcar_pago === "true";
    var estadoPagamento = marcarPago ? "Pago" : "Pendente";
    var dataPagamento = marcarPago ? formatarDataLocal(new Date()) : null;

    // Colaboradores ativos (de todas as unidades ou so da unidade escolhida)
    var whereColaboradores = {
      estado: "Activo",
      organizacao_id: req.organizacao_id || ORG_INEXISTENTE,
    };
    if (unidade) whereColaboradores.unidade_negocio = unidade;

    var colaboradores = await Colaborador.findAll({
      where: whereColaboradores,
      attributes: ["id", "nome_completo", "numero_colaborador", "unidade_negocio"],
    });

    if (colaboradores.length === 0) {
      return res.status(400).json({
        error: unidade
          ? "Nenhum colaborador ativo na unidade de negócio " + unidade
          : "Nenhum colaborador ativo encontrado",
      });
    }

    // A transaccao so e aberta depois das validacoes: assim os "return 400"
    // acima nao deixam uma conexao presa no pool (sem commit nem rollback).
    t = await sequelize.transaction();

    var toNum = function (v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; };

    // Horas extras por colaborador (opcional): [{ colaborador_id, valor }].
    // So os colaboradores indicados recebem horas extras; os restantes ficam a 0.
    var extrasPorColaborador = {};
    var listaExtras = req.body.horas_extras_colaboradores;
    if (Array.isArray(listaExtras)) {
      listaExtras.forEach(function (item) {
        var id = item && item.colaborador_id;
        var valor = toNum(item && item.valor);
        if (id && valor > 0) extrasPorColaborador[String(id)] = valor;
      });
    }

    var criados = [];
    var ignorados = [];
    var erros = [];
    var marcadosPago = [];

    for (var i = 0; i < colaboradores.length; i++) {
      var colab = colaboradores[i];

      // Verificacao de pagamento existente
      var existente = await Pagamento.findOne({
        where: { colaborador_id: colab.id, mes: mes, ano: ano },
        transaction: t,
      });
      if (existente) {
        if (marcarPago && existente.estado === "Pendente") {
          await existente.update({ estado: "Pago", data_pagamento: dataPagamento }, { transaction: t });
          marcadosPago.push({ colaborador_id: colab.id, id: existente.id });
          continue;
        }
        ignorados.push({ colaborador_id: colab.id, motivo: "Ja existe pagamento" });
        continue;
      }

      var contrato = await getSalarioContrato(colab.id);
      if (!contrato || !contrato.salario_base) {
        erros.push({ colaborador_id: colab.id, motivo: "Sem contrato ativo com salario definido" });
        continue;
      }

      var salarioBase = toNum(contrato.salario_base);
      var subsidios = toNum(contrato.subsidio_alimentacao) + toNum(contrato.subsidio_transporte);
      // Horas extras: valor indicado no pedido para este colaborador (ou 0)
      var horasExtras = extrasPorColaborador[String(colab.id)] || 0;

      var obrigatorios = calcularDescontosObrigatorios(salarioBase, subsidios, horasExtras, await temSegurancaSocial(colab.id));
      var descontoFaltas = await calcularDescontoFaltas(colab.id, parseInt(mes), parseInt(ano));
      var descontoBanco = await calcularDescontoBancoHoras(colab.id, parseInt(mes), parseInt(ano), false, null, salarioBase);

      // Desconto automatico de creditos activos (limitado para o liquido nao ficar negativo)
      var maxDesconto = Math.max(0, Math.round((salarioBase + subsidios + horasExtras - obrigatorios.irt - obrigatorios.seguranca_social - descontoFaltas.total - descontoBanco.total) * 100) / 100);
      var creditos = await calcularDescontosCreditos(colab.id, parseInt(mes), parseInt(ano), maxDesconto, { transaction: t });
      var totalLiquido = Math.round((salarioBase + subsidios + horasExtras - obrigatorios.irt - obrigatorios.seguranca_social - descontoFaltas.total - descontoBanco.total - creditos.total) * 100) / 100;

      var pagamentoDados = {
        colaborador_id: colab.id,
        mes: parseInt(mes),
        ano: parseInt(ano),
        salario_base: salarioBase,
        subsidios: subsidios,
        horas_extras: horasExtras,
        descontos: creditos.total,
        irt: obrigatorios.irt,
        seguranca_social: obrigatorios.seguranca_social,
        desconto_faltas: descontoFaltas.total,
        desconto_banco_horas: descontoBanco.total,
        total_liquido: totalLiquido,
        estado: estadoPagamento,
        data_pagamento: dataPagamento,
      };

      try {
        var pagamento = await Pagamento.create(pagamentoDados, { transaction: t });

        // Regista os descontos de credito (movimentos + actualizacao de valor_pago/estado)
        if (creditos.total > 0) {
          await registarDescontosCreditos(colab.id, parseInt(mes), parseInt(ano), pagamento.id, maxDesconto, t);
        }

        // Marca as faltas descontadas como processadas (desaparecem dos descontos pendentes)
        await marcarFaltasProcessadas(colab.id, parseInt(mes), parseInt(ano), t);
        await marcarBancoHorasDescontado(colab.id, parseInt(mes), parseInt(ano), pagamento.id, false, t, salarioBase);

        criados.push({ colaborador_id: colab.id, total_liquido: totalLiquido, desconto_creditos: creditos.total, desconto_banco_horas: descontoBanco.total, id: pagamento.id });
      } catch (erroInterno) {
        var campos = (erroInterno.fields && Object.keys(erroInterno.fields)) || [];
        var conflitoPagamento = erroInterno.name === "SequelizeUniqueConstraintError" && campos.indexOf("credito_id") === -1;
        if (conflitoPagamento) {
          ignorados.push({ colaborador_id: colab.id, motivo: "Ja existe pagamento" });
        } else {
          await t.rollback();
          console.log("Erro ao processar pagamento de", colab.id, ":", erroInterno.message);
          return res.status(500).json({ error: "Erro ao processar pagamentos: " + erroInterno.message });
        }
      }
    }

    await t.commit();

    return res.status(200).json({
      mensagem: "Pagamentos processados com sucesso",
      dados: {
        total_colaboradores: colaboradores.length,
        criados: criados.length,
        ignorados: ignorados.length,
        erros: erros.length,
        marcados_pago: marcadosPago.length,
        pagamentos_criados: criados,
        ignorados_detalhe: ignorados,
        erros_detalhe: erros,
      },
    });
  } catch (e) {
    if (t && !t.finished) await t.rollback();
    console.log("Erro ao gerar pagamentos automaticos:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== RESUMO PDF (dados) ====================

var listarPagamentosParaResumo = async function (mes, ano, unidade_negocio, orgId) {
  var where = { mes: mes, ano: ano };
  var include = [
    incluirColaboradorDaOrg(orgId, ["id", "nome_completo", "numero_colaborador", "iban", "banco", "organizacao_id", "unidade_negocio"]),
  ];
  // Filtro opcional por unidade de negocio (vazio = todas)
  var unidade = lerUnidadeNegocio(unidade_negocio);
  if (unidade) include[0].where.unidade_negocio = unidade;
  try {
    var pagamentos = await Pagamento.findAll({
      where: where,
      include: include,
      order: [["createdAt", "ASC"]],
    });
    return pagamentos;
  } catch (e) {
    console.log("Erro ao listar pagamentos para resumo:", e.message);
    return [];
  }
};

var previewDescontoFaltas = async function (req, res) {
  try {
    var { colaborador_id, mes, ano } = req.query;
    if (!colaborador_id || !mes || !ano) {
      return res.status(400).json({ error: "colaborador_id, mes e ano sao obrigatorios" });
    }
    var apenasMes = req.query.apenas_mes === "true" || req.query.apenas_mes === "1";
    if (!(await colaboradorNaOrg(colaborador_id, req.organizacao_id))) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }
    var detalhe = await calcularDescontoFaltas(colaborador_id, parseInt(mes), parseInt(ano), null, apenasMes);
    detalhe.desconto_faltas = detalhe.total;
    return res.status(200).json({ dados: detalhe });
  } catch (e) {
    console.log("Erro ao preview desconto faltas:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var previewHorasExtras = async function (req, res) {
  try {
    var { colaborador_id, mes, ano } = req.query;
    if (!colaborador_id || !mes || !ano) {
      return res.status(400).json({ error: "colaborador_id, mes e ano sao obrigatorios" });
    }
    if (!(await colaboradorNaOrg(colaborador_id, req.organizacao_id))) {
      return res.status(404).json({ error: "Colaborador nao encontrado" });
    }
    var contrato = await getSalarioContrato(colaborador_id);
    var salarioBase = contrato && contrato.salario_base ? parseFloat(contrato.salario_base) : 0;
    var valor = await calcularValorHorasExtras(colaborador_id, parseInt(mes), parseInt(ano), salarioBase);
    return res.status(200).json({ dados: { horas_extras: valor } });
  } catch (e) {
    console.log("Erro ao preview horas extras:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { listVencimentos, getVencimento, createVencimento, updateVencimento, removeVencimentos, listPagamentos, createPagamento, updatePagamento, removePagamento, recalcularFaltas, gerarPagamentosAutomaticos, listarPagamentosParaResumo, getContratoActual, previewDescontoFaltas, previewHorasExtras };
