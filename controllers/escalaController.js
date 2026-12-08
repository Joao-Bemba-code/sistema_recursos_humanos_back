var { Op } = require("sequelize");
var { Colaborador, EscalaSemanal } = require("../models");
var { ORG_INEXISTENTE } = require("../helpers/organizacao");
var biometroController = require("./biometroController");

// Valida "HH:MM" (ou vazio/nulo = descanso). Devolve a hora normalizada,
// false se o formato e invalido, null se vazio.
var validarHora = function (texto) {
  if (texto === null || texto === undefined || texto === "") return null;
  var s = String(texto);
  if (!/^\d{2}:\d{2}$/.test(s)) return false;
  var partes = s.split(":");
  var h = parseInt(partes[0], 10);
  var m = parseInt(partes[1], 10);
  if (isNaN(h) || isNaN(m) || h > 23 || m > 59) return false;
  return s;
};

// Normaliza a duracao do turno. 0 = turno do proprio dia (inclui nocturno que
// passa da meia-noite); 2 = entrada hoje e saida dois dias depois, etc.
var validarDuracao = function (valor) {
  if (valor === null || valor === undefined || valor === "") return 0;
  var n = parseInt(valor, 10);
  if (isNaN(n) || n < 0 || n > 6) return false;
  return n;
};

var booleanDe = function (valor, omissao) {
  if (valor === null || valor === undefined || valor === "") return omissao;
  if (typeof valor === "boolean") return valor;
  var s = String(valor).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "sim") return true;
  if (s === "false" || s === "0" || s === "nao" || s === "não") return false;
  return omissao;
};

// Linha tal como a API devolve: os campos de almoco no formato do biometro.
var linhaCompleta = function (linha, fallback) {
  var temAlmoco = linha ? linha.tem_almoco !== false : true;
  return {
    hora_entrada: linha ? (linha.hora_entrada || null) : (fallback ? fallback.entrada : null),
    hora_saida: linha ? (linha.hora_saida || null) : (fallback ? fallback.saida : null),
    duracao_dias: linha ? (Number(linha.duracao_dias) || 0) : 0,
    tem_almoco: linha ? temAlmoco : false,
    hora_saida_almoco: linha
      ? (temAlmoco ? (linha.hora_saida_almoco || null) : null)
      : (fallback && fallback.saida_almoco ? fallback.saida_almoco : null),
    hora_entrada_almoco: linha
      ? (temAlmoco ? (linha.hora_entrada_almoco || null) : null)
      : (fallback && fallback.entrada_almoco ? fallback.entrada_almoco : null),
  };
};

// Lista todos os colaboradores com a escala semanal de 7 dias (0=domingo ...
// 6=sabado). Quem ainda nao tem escala gravada mostra o fallback (dias_descanso
// da ficha + horario global 08:00/16:00) com a flag tem_escala=false.
var list = async function (req, res) {
  try {
    var where = { organizacao_id: req.organizacao_id || ORG_INEXISTENTE };

    var colaboradores = await Colaborador.findAll({
      where: where,
      attributes: ["id", "nome_completo", "numero_colaborador", "id_biometrico", "estado", "dias_descanso"],
      order: [["nome_completo", "ASC"]],
    });

    var ids = colaboradores.map(function (c) { return c.id; });
    var porColab = {};
    if (ids.length > 0) {
      var linhas = await EscalaSemanal.findAll({ where: { colaborador_id: { [Op.in]: ids } } });
      for (var i = 0; i < linhas.length; i++) {
        if (!porColab[linhas[i].colaborador_id]) porColab[linhas[i].colaborador_id] = {};
        porColab[linhas[i].colaborador_id][linhas[i].dia_semana] = linhas[i];
      }
    }

    var dados = colaboradores.map(function (c) {
      var linhasColab = porColab[c.id] || {};
      var temEscala = Object.keys(linhasColab).length > 0;
      var dias = [];
      for (var d = 0; d < 7; d++) {
        if (temEscala) {
          var linha = linhasColab[d];
          var campos = linhaCompleta(linha, null);
          dias.push({
            dia_semana: d,
            hora_entrada: campos.hora_entrada,
            hora_saida: campos.hora_saida,
            duracao_dias: campos.duracao_dias,
            tem_almoco: campos.tem_almoco,
            hora_saida_almoco: campos.hora_saida_almoco,
            hora_entrada_almoco: campos.hora_entrada_almoco,
          });
        } else {
          var fb = biometroController.escalaFallback(c, d);
          var padrao = linhaCompleta(null, fb);
          dias.push({
            dia_semana: d,
            hora_entrada: padrao.hora_entrada,
            hora_saida: padrao.hora_saida,
            duracao_dias: 0,
            tem_almoco: !!fb,
            hora_saida_almoco: padrao.hora_saida_almoco,
            hora_entrada_almoco: padrao.hora_entrada_almoco,
          });
        }
      }
      return {
        colaborador_id: c.id,
        nome_completo: c.nome_completo,
        numero_colaborador: c.numero_colaborador,
        id_biometrico: c.id_biometrico,
        estado: c.estado,
        tem_escala: temEscala,
        dias: dias,
      };
    });

    return res.status(200).json({ dados: dados });
  } catch (e) {
    console.log("Erro ao listar escalas:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Guarda a escala semanal de um colaborador: body { dias: [{dia_semana,
// hora_entrada, hora_saida, duracao_dias, tem_almoco, hora_saida_almoco,
// hora_entrada_almoco}] }. As duas horas preenchidas = dia de trabalho
// (pode passar da meia-noite, ex.: 20:00-04:00); as duas vazias = descanso.
// duracao_dias > 0 transforma o dia no inicio de um turno de varios dias.
// Depois de guardar, reclassifica o mes corrente: "Ausente" automaticos de
// dias que passaram a ser descanso (ou dias do meio de um turno) sao removidos.
var update = async function (req, res) {
  try {
    var colab = await Colaborador.findOne({
      where: {
        id: req.params.colaboradorId,
        organizacao_id: req.organizacao_id || ORG_INEXISTENTE,
      },
    });
    if (!colab) {
      return res.status(404).json({ error: "Colaborador não encontrado" });
    }

    var dias = req.body && req.body.dias;
    if (!Array.isArray(dias) || dias.length === 0 || dias.length > 7) {
      return res.status(400).json({ error: "Envie a escala em 'dias' (até 7 dias da semana)" });
    }

    var vistos = {};
    var normalizado = [];
    for (var i = 0; i < dias.length; i++) {
      var d = dias[i];
      var diaSemana = parseInt(d.dia_semana, 10);
      if (isNaN(diaSemana) || diaSemana < 0 || diaSemana > 6) {
        return res.status(400).json({ error: "dia_semana tem de ser 0 (domingo) a 6 (sábado)" });
      }
      if (vistos[diaSemana]) {
        return res.status(400).json({ error: "Dia da semana repetido na escala" });
      }
      vistos[diaSemana] = true;
      var entrada = validarHora(d.hora_entrada);
      var saida = validarHora(d.hora_saida);
      if (entrada === false || saida === false) {
        return res.status(400).json({ error: "Horas inválidas. Use o formato HH:MM (ex.: 08:00)" });
      }
      if ((entrada === null) !== (saida === null)) {
        return res.status(400).json({ error: "Preencha as duas horas ou nenhuma (nenhuma = dia de descanso)" });
      }
      var descanso = entrada === null && saida === null;
      var duracao = descanso ? 0 : validarDuracao(d.duracao_dias);
      if (duracao === false) {
        return res.status(400).json({ error: "Duração inválida. Use um número de dias entre 0 e 6." });
      }
      var temAlmoco = booleanDe(d.tem_almoco, true);
      var saidaAlmoco = null;
      var entradaAlmoco = null;
      if (!descanso && temAlmoco) {
        saidaAlmoco = validarHora(d.hora_saida_almoco);
        entradaAlmoco = validarHora(d.hora_entrada_almoco);
        if (saidaAlmoco === false || entradaAlmoco === false) {
          return res.status(400).json({ error: "Horas de almoço inválidas. Use o formato HH:MM (ex.: 12:00)" });
        }
        if ((saidaAlmoco === null) !== (entradaAlmoco === null)) {
          return res.status(400).json({ error: "Preencha as duas horas de almoço ou nenhuma (nenhuma = 12:00 e 13:00)" });
        }
      }
      normalizado.push({
        dia_semana: diaSemana,
        hora_entrada: entrada,
        hora_saida: saida,
        duracao_dias: duracao,
        tem_almoco: descanso ? false : temAlmoco,
        hora_saida_almoco: descanso ? null : saidaAlmoco,
        hora_entrada_almoco: descanso ? null : entradaAlmoco,
      });
    }

    // Um turno de varios dias ocupa os dias seguintes (a semana repete). Nao
    // pode haver outro turno dentro desses dias: o dia coberto nao tem registo
    // proprio. Isto evita escalas sobrepostas que baralhavam o biometro.
    var porDia = {};
    for (var pi = 0; pi < normalizado.length; pi++) {
      porDia[normalizado[pi].dia_semana] = normalizado[pi];
    }
    for (var ni = 0; ni < normalizado.length; ni++) {
      var turno = normalizado[ni];
      if (!turno.hora_entrada || !turno.duracao_dias) continue;
      for (var k = 1; k <= turno.duracao_dias; k++) {
        var alvo = (turno.dia_semana + k) % 7;
        var ocupado = porDia[alvo];
        if (ocupado && (ocupado.hora_entrada || ocupado.hora_saida)) {
          return res.status(400).json({
            error: "O turno de " + ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"][turno.dia_semana] +
              " dura " + turno.duracao_dias + " dia(s) e cobre " +
              ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"][alvo] +
              ". Deixa esse dia como descanso ou reduz a duração do turno.",
          });
        }
      }
    }

    // Substitui a escala: apaga as linhas actuais e grava so os dias de trabalho
    // (dias de descanso ficam sem linha — a ausencia de linha = descanso).
    await EscalaSemanal.destroy({ where: { colaborador_id: colab.id } });
    for (var j = 0; j < normalizado.length; j++) {
      if (normalizado[j].hora_entrada === null && normalizado[j].hora_saida === null) continue;
      await EscalaSemanal.create({
        colaborador_id: colab.id,
        dia_semana: normalizado[j].dia_semana,
        hora_entrada: normalizado[j].hora_entrada,
        hora_saida: normalizado[j].hora_saida,
        duracao_dias: normalizado[j].duracao_dias,
        tem_almoco: normalizado[j].tem_almoco,
        hora_saida_almoco: normalizado[j].hora_saida_almoco,
        hora_entrada_almoco: normalizado[j].hora_entrada_almoco,
      });
    }

    // Reclassifica o mes corrente: dias que passaram a ser descanso perdem o
    // "Ausente" automatico; dias que passaram a ser trabalho ganham-no (via
    // proximo sync, se nao tiverem picagem).
    var resultado = { actualizados: 0, removidos: 0 };
    try {
      resultado = await biometroController.reclassificarAutomaticos();
    } catch (reclassErr) {
      console.log("Aviso ao reclassificar apos guardar escala:", reclassErr.message);
    }

    return res.status(200).json({
      mensagem: "Escala guardada com sucesso",
      reclassificados: resultado.actualizados,
      ausentes_removidos: resultado.removidos,
    });
  } catch (e) {
    console.log("Erro ao guardar escala:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { list, update };
