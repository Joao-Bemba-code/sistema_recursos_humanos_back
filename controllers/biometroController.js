var { Op, fn, col } = require("sequelize");
var { PicagemBiometrico, Colaborador, RegistoPresenca, Feriado, EscalaSemanal, Utilizador, Perfil, Notificacao } = require("../models");
var { ORG_INEXISTENTE, incluirColaboradorDaOrg } = require("../helpers/organizacao");
var { sincronizarPresenca, removerMovimentosDoRegisto } = require("../helpers/bancoHoras");
var notificacaoController = require("./notificacaoController");

// Horario de trabalho por omissao (configuravel por env): entrada 08:00, saida
// 16:00. Serve de FALLBACK para colaboradores sem escala semanal propria (ver
// escalaDoDia). Ha uma TOLERANCIA de entrada (por omissao 15 min): quem entra
// ate 15 min depois da hora esperada (ou seja, ate as 08:15) ainda conta como
// "Presente"; so depois disso fica "Atrasado" (e a folha salarial desconta o
// atraso minuto a minuto).
// A saida esperada prolonga o tempo do atraso (ex.: entra 08:20 -> sai 16:20).
// Enquanto o dia de hoje esta a decorrer (ja tem entrada, ainda sem saida) o
// estado e "Em_Curso" — nao e Presente nem Atrasado, porque ainda pode mudar.
var HORARIO_ENTRADA = (process.env.HORARIO_ENTRADA || "08:00").slice(0, 5);
var HORARIO_SAIDA = (process.env.HORARIO_SAIDA || "16:00").slice(0, 5);
// Almoco: saida as 12:00 e volta as 13:00. Configuravel por env, com os valores
// pedidos para o SGHR. Estes horarios NAO sao descontados de horas_trabalhadas:
// servem apenas para identificar/gravar as picagens do meio do dia.
var HORARIO_SAIDA_ALMOCO = (process.env.HORARIO_SAIDA_ALMOCO || "12:00").slice(0, 5);
var HORARIO_ENTRADA_ALMOCO = (process.env.HORARIO_ENTRADA_ALMOCO || "13:00").slice(0, 5);
// Uma picagem dentro desta margem em relacao ao almoco esperado (por omissao
// 11:00-14:00) e' sempre do almoco: nunca pode ser gravada como SAIDA final.
// Assim, a volta do almoco (ex.: 12:55) deixa de aparecer na coluna "Saida".
var MARGEM_ALMOCO_SAIDA = parseInt(process.env.MARGEM_ALMOCO_SAIDA_MINUTOS || "60", 10);
if (isNaN(MARGEM_ALMOCO_SAIDA) || MARGEM_ALMOCO_SAIDA < 0) MARGEM_ALMOCO_SAIDA = 60;
var TOLERANCIA_MINUTOS = parseInt(process.env.TOLERANCIA_ENTRADA || "15", 10);
if (isNaN(TOLERANCIA_MINUTOS) || TOLERANCIA_MINUTOS < 0) TOLERANCIA_MINUTOS = 15;
// Separacao minima (minutos) entre a entrada e a seguinte picagem para essa
// picagem contar como SAIDA. Sem isto, duas picagens seguidas de manha
// (ex.: 07:55 e 08:03) eram lidas como entrada + saida.
var MINUTOS_SAIDA = parseInt(process.env.MINUTOS_SAIDA || "60", 10);
if (isNaN(MINUTOS_SAIDA) || MINUTOS_SAIDA < 1) MINUTOS_SAIDA = 60;
// Janela de ruido para escolher a ENTRADA: uma picagem so conta como entrada
// se nao estiver mais de 6 horas ANTES da hora esperada do turno. Assim, a
// saida de um turno nocturno (ex.: 04:15) nao e lida como entrada do dia.
var JANELA_ENTRADA_ANTES = 6 * 60;
// Marcador de versao devolvido nas respostas da API. Permite confirmar (num
// deploy em producao) que a versao com escalas/turnos ja esta activa.
var VERSAO_ALGORITMO = "escalas-turnos-multidia-v4";

// A contagem de assiduidade DESTES ids comeca no dia da primeira picagem de
// cada um: foram cadastrados no aparelho sexta 6/11, depois de a janela de
// faltas ja ter aberto (dia 1 do mes anterior), por isso nao podem ter faltas
// nem atrasos em dias em que ainda nao podiam picar. Para os restantes a
// contagem continua como sempre. Ajustavel pela variavel de ambiente
// BIOMETRO_IDS_DESDE_PRIMEIRA_PICAGEM (ex.: 12,13,14).
var IDS_DESDE_PRIMEIRA_PICAGEM = (process.env.BIOMETRO_IDS_DESDE_PRIMEIRA_PICAGEM || "12,13,14")
  .split(",")
  .map(function (s) {
    var t = String(s).trim();
    return /^\d+$/.test(t) ? t.replace(/^0+(?=\d)/, "") : t;
  })
  .filter(Boolean);

// Converte "HH:MM" (ou "HH:MM:SS") em minutos desde a meia-noite — ignora os
// segundos, para a tolerancia ser contada por minuto inteiro (08:40:15 = 08:40).
var paraMinutos = function (hora) {
  if (!hora) return null;
  var partes = String(hora).split(":");
  var h = parseInt(partes[0], 10);
  var m = parseInt(partes[1], 10);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
};

// Converte minutos em "HH:MM"
var deMinutos = function (minutos) {
  var h = Math.floor(minutos / 60) % 24;
  var m = minutos % 60;
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
};

// O dia ainda esta a decorrer? (estado provisorio: tem entrada, ainda sem saida)
// Nos turnos de varios dias, "hoje" pode estar entre o inicio e o fim do turno.
var diaEmCurso = function (data, temSaida, dataFim) {
  if (temSaida) return false;
  var hoje = dataLocal(new Date());
  if (!data) return true;
  var fim = dataFim || data;
  return hoje >= data && hoje <= fim;
};

// Converte "dias_descanso" da ficha ("0,6" = domingo+sabado) num mapa
// {0:true, 6:true} (numeracao do JS getDay: 0=domingo ... 6=sabado).
// Texto vazio, nulo ou invalido cai no padrao: sabado e domingo.
var diasDescansoDoColaborador = function (texto) {
  var dias = {};
  var partes = String(texto || "").split(",");
  for (var i = 0; i < partes.length; i++) {
    var n = parseInt(partes[i].trim(), 10);
    if (!isNaN(n) && n >= 0 && n <= 6) dias[n] = true;
  }
  if (Object.keys(dias).length === 0) { dias[0] = true; dias[6] = true; }
  return dias;
};

// Fallback de horario para colaboradores SEM escala semanal na base:
// usa o dias_descanso da ficha + horario global. Devolve {entrada, saida}
// ou null se esse dia da semana e' descanso.
var escalaFallback = function (colab, diaSemana) {
  var descanso = diasDescansoDoColaborador(colab.dias_descanso);
  if (descanso[diaSemana]) return null;
  return {
    entrada: HORARIO_ENTRADA,
    saida: HORARIO_SAIDA,
    saida_almoco: HORARIO_SAIDA_ALMOCO,
    entrada_almoco: HORARIO_ENTRADA_ALMOCO,
  };
};

// Numero de dias que o turno dura (0 = turno do proprio dia; 1 = saida no dia
// seguinte, como um turno nocturno; 2 = saida dois dias depois, etc.).
// Turnos nocturnos antigos (20:00-04:00) nao tinham duracao gravada: quando a
// hora de saida e' menor que a de entrada, conta como 1 dia.
var diasDoTurno = function (escala) {
  if (!escala) return 0;
  var d = Number(escala.duracao_dias) || 0;
  if (d > 0) return d;
  var e = paraMinutos(escala.entrada);
  var s = paraMinutos(escala.saida);
  if (e !== null && s !== null && s < e) return 1;
  return 0;
};

// Converte uma linha da escala (com os campos novos) no horario usado pelo
// biometro.
var escalaDaLinha = function (linha) {
  var temAlmoco = linha.tem_almoco !== false;
  return {
    entrada: linha.hora_entrada || null,
    saida: linha.hora_saida || null,
    duracao_dias: Number(linha.duracao_dias) || 0,
    tem_almoco: temAlmoco,
    saida_almoco: temAlmoco ? (linha.hora_saida_almoco || HORARIO_SAIDA_ALMOCO) : null,
    entrada_almoco: temAlmoco ? (linha.hora_entrada_almoco || HORARIO_ENTRADA_ALMOCO) : null,
  };
};

var somarDias = function (dataStr, n) {
  var d = new Date(dataStr + "T00:00:00");
  d.setDate(d.getDate() + (Number(n) || 0));
  return dataLocal(d);
};

var diferencaDias = function (a, b) {
  if (!a || !b) return 0;
  var da = new Date(String(a).slice(0, 10) + "T00:00:00");
  var db = new Date(String(b).slice(0, 10) + "T00:00:00");
  return Math.round((da - db) / (24 * 60 * 60 * 1000));
};

// Horario do colaborador para um dia da semana (0=domingo ... 6=sabado):
// se ele tem escala semanal gravada, ela e' a autoridade (dia sem linha ou sem
// horas = descanso); senao cai no fallback (dias_descanso + horario global).
var escalaDoDia = function (colab, mapaEscalas, diaSemana) {
  var linhas = mapaEscalas[colab.id];
  if (linhas && Object.keys(linhas).length > 0) {
    var linha = linhas[diaSemana];
    if (!linha || (!linha.hora_entrada && !linha.hora_saida)) return null;
    return escalaDaLinha(linha);
  }
  return escalaFallback(colab, diaSemana);
};

// Horario que cobre uma DATA concreta, ja a contar turnos de varios dias:
//   origem "inicio"  -> o turno comeca neste dia (tem registo proprio)
//   origem "meio"    -> dia do meio de um turno comecado antes (sem registo)
//   origem "fim"     -> dia em que o turno comecado antes termina (sem registo)
//   origem "normal"  -> colaborador sem escala (fallback de um dia)
// Devolve null quando a data e' descanso (e nao esta coberta por nenhum turno).
var escalaNaData = function (colab, mapaEscalas, dataStr) {
  var linhas = mapaEscalas[colab.id];
  if (!linhas || Object.keys(linhas).length === 0) {
    var dia = new Date(dataStr + "T00:00:00").getDay();
    var fb = escalaFallback(colab, dia);
    if (!fb) return null;
    var diasFb = diasDoTurno(fb);
    return {
      origem: "normal",
      escala: fb,
      dataInicio: dataStr,
      dataFim: somarDias(dataStr, diasFb),
      dias: diasFb,
    };
  }

  var base = new Date(dataStr + "T00:00:00");

  // Prioridade 1: dia coberto por um turno de varios dias comecado antes. Um
  // turno explicito (duracao_dias > 0) "manda" sobre a linha do proprio dia,
  // para nunca haver dois turnos sobrepostos. Turnos nocturnos antigos
  // (duracao 0) NAO entram aqui: nesses, cada dia tem a sua propria linha.
  for (var k = 1; k <= 6; k++) {
    var anterior = new Date(base);
    anterior.setDate(anterior.getDate() - k);
    var linhaAnt = linhas[anterior.getDay()];
    if (!linhaAnt || (!linhaAnt.hora_entrada && !linhaAnt.hora_saida)) continue;
    var diasAnt = Number(linhaAnt.duracao_dias) || 0;
    if (diasAnt > 0 && diasAnt >= k) {
      var escalaAnt = escalaDaLinha(linhaAnt);
      var inicio = dataLocal(anterior);
      escalaAnt.dataInicio = inicio;
      escalaAnt.dataFim = somarDias(inicio, diasAnt);
      return {
        origem: k === diasAnt ? "fim" : "meio",
        escala: escalaAnt,
        dataInicio: inicio,
        dataFim: escalaAnt.dataFim,
        dias: diasAnt,
      };
    }
  }

  // Prioridade 2: hoje comeca um turno (linha propria com horas).
  var linhaHoje = linhas[base.getDay()];
  if (linhaHoje && (linhaHoje.hora_entrada || linhaHoje.hora_saida)) {
    var escalaHoje = escalaDaLinha(linhaHoje);
    var diasHoje = diasDoTurno(escalaHoje);
    escalaHoje.dataInicio = dataStr;
    escalaHoje.dataFim = somarDias(dataStr, diasHoje);
    return {
      origem: "inicio",
      escala: escalaHoje,
      dataInicio: dataStr,
      dataFim: escalaHoje.dataFim,
      dias: diasHoje,
    };
  }

  return null;
};

// Carrega as escalas semanais de um conjunto de colaboradores:
// mapa colabId -> { diaSemana -> {hora_entrada, hora_saida} }
var carregarMapaEscalas = async function (colaboradores) {
  var mapa = {};
  if (!colaboradores || colaboradores.length === 0) return mapa;
  var ids = colaboradores.map(function (c) { return c.id; });
  var linhas = await EscalaSemanal.findAll({
    where: { colaborador_id: { [Op.in]: ids } },
  });
  for (var i = 0; i < linhas.length; i++) {
    var l = linhas[i];
    if (!mapa[l.colaborador_id]) mapa[l.colaborador_id] = {};
    mapa[l.colaborador_id][l.dia_semana] = {
      hora_entrada: l.hora_entrada || null,
      hora_saida: l.hora_saida || null,
      duracao_dias: Number(l.duracao_dias) || 0,
      tem_almoco: l.tem_almoco !== false,
      hora_saida_almoco: l.hora_saida_almoco || null,
      hora_entrada_almoco: l.hora_entrada_almoco || null,
    };
  }
  return mapa;
};

// O turno passa da meia-noite? (hora de entrada depois da hora de saida,
// ex.: 20:00-04:00) — nesse caso a saida pode estar no dia seguinte.
var turnoNocturno = function (escala) {
  if (!escala || !escala.entrada || !escala.saida) return false;
  var e = paraMinutos(escala.entrada);
  var s = paraMinutos(escala.saida);
  if (e === null || s === null) return false;
  return s < e;
};

// Classifica o estado:
//   - sem hora de entrada                -> Ausente
//   - dia de hoje ainda sem hora de saida -> Em_Curso (provisorio, pode mudar)
//   - entrada depois da hora esperada do turno + tolerancia -> Atrasado
//   - resto                              -> Presente
var classificarEstado = function (horaEntrada, temSaida, data, escala) {
  var minutosEntrada = paraMinutos(horaEntrada);
  if (minutosEntrada === null) return "Ausente";
  if (diaEmCurso(data, temSaida, escala && escala.dataFim)) return "Em_Curso";
  var minutosLimite = paraMinutos(escala && escala.entrada ? escala.entrada : HORARIO_ENTRADA);
  if (minutosLimite === null) return "Presente";
  return minutosEntrada > minutosLimite + TOLERANCIA_MINUTOS ? "Atrasado" : "Presente";
};

// Observacao automatica: indica o atraso e a saida esperada (prolongamento),
// com base no horario do proprio colaborador (ou o global como fallback).
var observacaoAutomatica = function (horaEntrada, temSaida, data, escala) {
  var minutosEntrada = paraMinutos(horaEntrada);
  var minutosLimite = paraMinutos(escala && escala.entrada ? escala.entrada : HORARIO_ENTRADA);
  var minutosSaida = paraMinutos(escala && escala.saida ? escala.saida : HORARIO_SAIDA);
  if (minutosEntrada === null) return "Falta automática: sem picagem no biómetro";
  if (diaEmCurso(data, temSaida, escala && escala.dataFim)) return "Registo automático do biómetro — em curso (ainda sem hora de saída)";
  if (minutosLimite === null || minutosSaida === null) return "Registo automático do biómetro";
  if (minutosEntrada <= minutosLimite + TOLERANCIA_MINUTOS) return "Registo automático do biómetro";
  var atraso = minutosEntrada - (minutosLimite + TOLERANCIA_MINUTOS);
  var jornada = minutosSaida - minutosLimite + diasDoTurno(escala) * 24 * 60;
  if (jornada < 0) jornada += 24 * 60;
  var saidaEsperada = deMinutos(minutosEntrada + jornada);
  return "Registo automático do biómetro — Atraso de " + atraso + " min (saída esperada " + saidaEsperada + ")";
};

// A observacao foi escrita pelo biometro (pode ser reescrita) ou pelo RH (nao se toca)?
// Inclui o texto do "Ausente" automatico ("Falta automática: sem picagem no
// biometro"): quando a picagem chega depois (atraso do aparelho/ponte) e o
// registo passa a Presente/Atrasado, a observacao tem de ser actualizada —
// senao ficava a dizer "sem picagem" num registo que ja tem picagem.
var ehObservacaoAutomatica = function (texto) {
  if (!texto) return true;
  var s = String(texto);
  return s.indexOf("automático do biómetro") !== -1 || s.indexOf("Falta automática") !== -1;
};

// ==================== ALERTA NO SISTEMA (SINO) ====================
// Quando o biometro classifica um dia como Atrasado, avisa o colaborador e a
// equipa de RH da mesma organizacao pelo canal normal de notificacoes (o mesmo
// das tarefas/formacoes). Um aviso por (colaborador, data) e por destinatario:
// a reclassificacao pode correr varias vezes no mesmo dia e nao pode duplicar.
var TITULO_ALERTA_ATRASO = "Atraso registado no biómetro";
var LINK_ALERTA_ATRASO = "/dashboard/faltas";
var PERFIS_RH_ALERTA = [
  "Administrador Geral", "Director Geral", "Director de Recursos Humanos", "Técnico de RH",
];

var alertarAtraso = async function (registo, colab) {
  try {
    if (!registo || registo.estado !== "Atrasado") return;
    var orgId = colab && colab.organizacao_id;
    if (!orgId) return;

    var data = dataLocal(registo.data);
    var minutos = 0;
    var encontrado = String(registo.observacoes || "").match(/Atraso de (\d+) min/);
    if (encontrado) minutos = parseInt(encontrado[1], 10);

    var nome = (colab.nome_completo || "Colaborador").trim();
    var numero = colab.numero_colaborador ? String(colab.numero_colaborador) + " — " : "";
    var mensagem = numero + nome + " ficou com atraso em " + data +
      (minutos > 0 ? " (" + minutos + " min após a tolerância de " + TOLERANCIA_MINUTOS + " min)" : "") +
      ". Ver faltas e atrasos.";

    var destinatarios = [];
    if (colab.utilizador_id) destinatarios.push(colab.utilizador_id);

    var utilizadores = await Utilizador.findAll({
      where: { organizacao_id: orgId },
      attributes: ["id", "perfil_id", "super_admin"],
      include: [
        { model: Perfil, as: "perfil", attributes: ["nome"], required: false },
        { model: Perfil, as: "perfis_extra", attributes: ["nome"], required: false, through: { attributes: [] } },
      ],
    });
    utilizadores.forEach(function (u) {
      var perfis = [];
      if (u.perfil && u.perfil.nome) perfis.push(u.perfil.nome);
      (u.perfis_extra || []).forEach(function (p) {
        if (p && p.nome) perfis.push(p.nome);
      });
      if (perfis.some(function (p) { return PERFIS_RH_ALERTA.indexOf(p) !== -1; })) {
        destinatarios.push(u.id);
      }
    });

    var unicos = {};
    for (var di = 0; di < destinatarios.length; di++) {
      var uid = destinatarios[di];
      if (!uid || unicos[uid]) continue;
      unicos[uid] = true;
      var jaExiste = await Notificacao.findOne({
        where: {
          organizacao_id: orgId,
          utilizador_id: uid,
          titulo: TITULO_ALERTA_ATRASO,
          mensagem: mensagem,
        },
      });
      if (jaExiste) continue;
      await notificacaoController.create({
        organizacao_id: orgId,
        utilizador_id: uid,
        titulo: TITULO_ALERTA_ATRASO,
        mensagem: mensagem,
        tipo: "warning",
        link: LINK_ALERTA_ATRASO,
        modulo: "faltas",
      });
    }
  } catch (e) {
    console.log("Aviso: alerta de atraso não criado:", e.message);
  }
};

// Descobre a entrada e a saida de um dia a partir das picagens.
// As picagens chegam por lotes (por vezes so uma), por isso nao se pode assumir
// que a ultima do lote e' a saida: so passa a saida se estiver pelo menos
// MINUTOS_SAIDA depois da entrada.
// picagens: [{hora:"HH:MM:SS", tipo, ts:Date, dataStr:"YYYY-MM-DD"}] ordenadas
// por ts. Em turnos nocturnos a lista inclui as picagens da madrugada do dia
// seguinte (antes das 12:00): essas contam como saida, nunca como entrada.
// NOTA: o tipo do aparelho (0=entrada, 1=saida) NAO e' usado — nos ZKTeco
// testados devolve sempre 1, mesmo nas picagens de entrada da manha.
// Picagens do almoco (saida 12:00 / volta 13:00). So aceita picagens dentro de
// JANELA_ALMOCO do horario esperado, para uma picagem isolada (ex.: 10:00) nao
// virar "almoco" por engano. Se nao houver candidatos, mantem os valores ja
// gravados — o comportamento antigo (so entrada/saida) fica intacto.
var JANELA_ALMOCO = 3 * 60;

// O almoco das 12:00/13:00 e' horario de DIAS UTEIS: sabado e domingo nao
// recebem horario de almoco automatico pela ponte. A data chega como
// "YYYY-MM-DD" local. Sem data conhecida, mantem-se o comportamento anterior.
var ehDiaUtil = function (dataStr) {
  var partes = typeof dataStr === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(dataStr) : null;
  if (!partes) return true;
  var diaSemana = new Date(
    parseInt(partes[1], 10), parseInt(partes[2], 10) - 1, parseInt(partes[3], 10)
  ).getDay();
  return diaSemana >= 1 && diaSemana <= 5;
};

// Janela em que uma picagem e' do almoco e, por isso, NUNCA pode ser a saida
// final do dia. So existe em dias uteis e em turnos que nao passam da meia-noite.
// Devolve minutos desde a meia-noite (por omissao 11:00-14:00).
var janelaAlmoco = function (escala, dataStr) {
  if (escala && escala.tem_almoco === false) return null;
  if (!ehDiaUtil(dataStr) || turnoNocturno(escala)) return null;
  var esperadaSaida = paraMinutos((escala && escala.saida_almoco) || HORARIO_SAIDA_ALMOCO);
  var esperadaEntrada = paraMinutos((escala && escala.entrada_almoco) || HORARIO_ENTRADA_ALMOCO);
  if (esperadaSaida === null || esperadaEntrada === null) return null;
  return {
    inicio: esperadaSaida - MARGEM_ALMOCO_SAIDA,
    fim: esperadaEntrada + MARGEM_ALMOCO_SAIDA,
    esperadaSaida: esperadaSaida,
    esperadaEntrada: esperadaEntrada,
  };
};

var atribuirAlmoco = function (entrada, saida, lista, escala, dataStr, offsetSaida, saidaActual, entradaActual) {
  var resultado = { saida_almoco: saidaActual || null, entrada_almoco: entradaActual || null };
  // Fim de semana / turno nocturno: nao ha almoco automatico. Nao apaga nada
  // que ja esteja gravado (por exemplo, um ajuste feito à mão no painel).
  var janela = janelaAlmoco(escala, dataStr);
  if (!janela || !entrada) return resultado;
  var mEntrada = paraMinutos(entrada);
  // Sem saida final (as picagens da tarde ainda nao chegaram) usa-se o fim do
  // dia como limite: a saida 11:57 e a volta 12:55 continuam a ser reconhecidas.
  var mSaida = saida ? paraMinutos(saida) + (offsetSaida || 0) : 24 * 60;
  if (mEntrada === null || mSaida === null || mSaida <= mEntrada) return resultado;
  var esperadaSaida = janela.esperadaSaida;
  var esperadaEntrada = janela.esperadaEntrada;

  var candidatos = [];
  for (var i = 0; i < lista.length; i++) {
    var p = lista[i];
    var m = paraMinutos(p.hora);
    if (m === null) continue;
    var off = (p.dataStr && dataStr ? Math.max(0, diferencaDias(p.dataStr, dataStr)) : 0) * 1440;
    var eff = m + off;
    if (eff <= mEntrada || eff >= mSaida) continue;
    if (Math.abs(eff - esperadaSaida) > JANELA_ALMOCO && Math.abs(eff - esperadaEntrada) > JANELA_ALMOCO) continue;
    candidatos.push({ minutos: eff, hora: p.hora });
  }
  if (candidatos.length === 0) return resultado;

  candidatos.sort(function (a, b) { return a.minutos - b.minutos; });
  var unicos = [];
  for (var c = 0; c < candidatos.length; c++) {
    if (unicos.length === 0 || candidatos[c].minutos - unicos[unicos.length - 1].minutos >= 2) {
      unicos.push(candidatos[c]);
    }
  }

  var melhorSaida = -1;
  var melhorDist = Infinity;
  for (var s = 0; s < unicos.length; s++) {
    var dist = Math.abs(unicos[s].minutos - esperadaSaida);
    if (dist < melhorDist) { melhorDist = dist; melhorSaida = s; }
  }
  if (melhorSaida === -1 || melhorDist > JANELA_ALMOCO) return resultado;
  resultado.saida_almoco = unicos[melhorSaida].hora;

  if (unicos.length >= 2) {
    var melhorVolta = -1;
    melhorDist = Infinity;
    for (var v = melhorSaida + 1; v < unicos.length; v++) {
      var dv = Math.abs(unicos[v].minutos - esperadaEntrada);
      if (dv < melhorDist) { melhorDist = dv; melhorVolta = v; }
    }
    if (melhorVolta !== -1 && melhorDist <= JANELA_ALMOCO) {
      resultado.entrada_almoco = unicos[melhorVolta].hora;
    }
  } else if (Math.abs(unicos[0].minutos - esperadaEntrada) < Math.abs(unicos[0].minutos - esperadaSaida)) {
    // Uma unica picagem, mais perto das 13:00: e' a volta do almoco.
    resultado.saida_almoco = null;
    resultado.entrada_almoco = unicos[0].hora;
  }
  return resultado;
};

var atribuirHorarios = function (entradaActual, saidaActual, picagens, escala, dataStr, saidaAlmocoActual, entradaAlmocoActual) {
  var entrada = entradaActual || null;
  var saida = saidaActual || null;
  var janela = janelaAlmoco(escala, dataStr);
  var diasTurno = diasDoTurno(escala);

  var minutosEsperada = escala && escala.entrada ? paraMinutos(escala.entrada) : paraMinutos(HORARIO_ENTRADA);

  // O algoritmo antigo gravava a volta do almoco (ex.: 12:55) como saida final.
  // Se a saida guardada esta na janela do almoco, limpa-se para que a mesma
  // picagem possa ser reclassificada como "Volta Almoco" pela atribuirAlmoco().
  if (saida && janela) {
    var mSaidaGravada = paraMinutos(saida);
    if (mSaidaGravada !== null && mSaidaGravada >= janela.inicio && mSaidaGravada <= janela.fim) {
      saida = null;
    }
  }

  // Entrada guardada muito fora da janela do turno (ex.: saida do turno
  // nocturno anterior gravada pelo algoritmo antigo): re-descobre.
  if (entrada && minutosEsperada !== null) {
    var mEnt0 = paraMinutos(entrada);
    if (mEnt0 !== null) {
      var dif0 = mEnt0 - minutosEsperada;
      if (dif0 < -JANELA_ENTRADA_ANTES || dif0 > 12 * 60) entrada = null;
    }
  }

  // offset da saida ja guardada (dias do turno; fallback para a comparacao de
  // horas nos turnos antigos sem duracao gravada)
  var offsetSaida = 0;
  if (saida && entrada) {
    var mS0 = paraMinutos(saida);
    var mE0 = paraMinutos(entrada);
    if (mS0 !== null && mE0 !== null && mS0 < mE0) offsetSaida = 1440;
    if (diasTurno > 0) offsetSaida = diasTurno * 1440;
  }

  var lista = picagens.slice().sort(function (a, b) { return a.ts - b.ts; });

  for (var i = 0; i < lista.length; i++) {
    var p = lista[i];
    var minutos = paraMinutos(p.hora);
    if (minutos === null) continue;
    var offsetDia = (p.dataStr && dataStr ? Math.max(0, diferencaDias(p.dataStr, dataStr)) : 0) * 1440;
    var minutosEff = minutos + offsetDia;

    if (!entrada) {
      // Entrada: ignora picagens muito antes da hora esperada (saida do turno
      // nocturno anterior). Sem escala (fallback global), aceita a primeira.
      if (minutosEsperada !== null && minutosEff < minutosEsperada - JANELA_ENTRADA_ANTES) continue;
      entrada = p.hora;
      continue;
    }
    var minutosEntrada = paraMinutos(entrada);
    if (minutosEntrada === null) continue;

    if (minutosEff < minutosEntrada) {
      // Picagem mais cedo do que a entrada actual: so reajusta a entrada para
      // tras dentro do proprio dia (a madrugada seguinte e' saida, nao entrada).
      if (!offsetDia) { entrada = p.hora; }
      continue;
    }

    // Picagem na janela do almoco (11:00-14:00 por omissao) e' sempre
    // "Saida Almoco"/"Volta Almoco" — nunca a saida final do dia.
    if (janela && minutosEff >= janela.inicio && minutosEff <= janela.fim) continue;

    var minutosSaidaEff = saida ? paraMinutos(saida) + offsetSaida : null;
    if (minutosSaidaEff !== null && minutosEff <= minutosSaidaEff) continue;

    if (minutosEff - minutosEntrada >= MINUTOS_SAIDA) {
      saida = p.hora;
      offsetSaida = offsetDia;
    }
  }

  var almoco = atribuirAlmoco(
    entrada, saida, lista, escala, dataStr, offsetSaida,
    saidaAlmocoActual, entradaAlmocoActual
  );

  return {
    entrada: entrada,
    saida: saida,
    saida_almoco: almoco.saida_almoco,
    entrada_almoco: almoco.entrada_almoco,
  };
};


// Formata uma Date para "HH:MM:SS" (hora local do servidor)
var horaLocal = function (d) {
  var h = String(d.getHours()).padStart(2, "0");
  var m = String(d.getMinutes()).padStart(2, "0");
  var s = String(d.getSeconds()).padStart(2, "0");
  return h + ":" + m + ":" + s;
};

// Formata uma Date para "YYYY-MM-DD" (data local do servidor)
// Aceita tambem o texto "YYYY-MM-DD" devolvido pelas colunas DATEONLY
var dataLocal = function (d) {
  if (!(d instanceof Date)) {
    d = new Date(String(d).slice(0, 10) + "T00:00:00");
  }
  if (isNaN(d.getTime())) return null;
  var y = d.getFullYear();
  var m = String(d.getMonth() + 1).padStart(2, "0");
  var dia = String(d.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + dia;
};

// Inicio da janela de assiduidade: dia 1 do mes anterior. O sistema mantem
// completo o mes actual E o anterior (presencas, atrasos e faltas), para um
// mes nunca ficar a meio quando a ponte esteve parada ou o mes virou.
var inicioJanelaAssiduidade = function (hoje) {
  var h = hoje || new Date();
  return dataLocal(new Date(h.getFullYear(), h.getMonth() - 1, 1));
};

// Chave normalizada do id do biometro. O id vem de duas origens diferentes (a
// ficha do colaborador, escrita a mao, e o aparelho, que devolve o numero do
// utilizador), por vezes com espacos ou zeros a esquerda ("12", " 12", "012").
// Sem normalizar, a mesma pessoa parecia "sem mapeamento" e os dias dela
// ficavam sem presenca (entravam como falta). Nao e numerico puro: aceita o
// que for, so remove espacos e zeros a esquerda quando for so digitos.
var chaveBio = function (id) {
  var s = String(id === null || id === undefined ? "" : id).trim();
  if (/^\d+$/.test(s)) s = s.replace(/^0+(?=\d)/, "");
  return s;
};

// Chave "id|data" para comparar dias (aceita Date ou "YYYY-MM-DD" do DATEONLY)
var chaveDia = function (id, data) {
  return id + "|" + (dataLocal(data) || String(data));
};

// Primeira picagem gravada de cada id do biometro: mapa chaveBio -> "YYYY-MM-DD".
// A assiduidade so pode comecar a contar quando a pessoa comeca a passar o dedo:
// quem e cadastrado no aparelho hoje nao pode ter faltas por nao picar na
// semana passada. Dias antes da primeira picagem ficam de fora das faltas e os
// "Ausente" automaticos ja criados para esses dias sao retirados.
var primeiraPicagemPorBio = async function (listaIds) {
  var mapa = {};
  if (!listaIds || listaIds.length === 0) return mapa;
  var primeiras = await PicagemBiometrico.findAll({
    attributes: ["id_biometrico", [fn("MIN", col("data_hora")), "primeira"]],
    where: { id_biometrico: { [Op.in]: listaIds } },
    group: ["id_biometrico"],
  });
  for (var i = 0; i < primeiras.length; i++) {
    var v = primeiras[i].get ? primeiras[i].get("primeira") : primeiras[i].primeira;
    var dStr = dataLocal(v);
    if (dStr) mapa[chaveBio(primeiras[i].id_biometrico)] = dStr;
  }
  return mapa;
};

// "HH:MM" a partir de qualquer representacao de hora ("7:04:42", "07:04",
// "07:04:00"). O MySQL/TiDB devolve as colunas TIME por vezes sem o zero a
// esquerda, o que fazia o comparador da reclassificacao achar que a hora tinha
// mudado e regravar o mesmo registo em todos os ciclos.
var horaTexto = function (hora) {
  var m = paraMinutos(hora);
  return m === null ? "" : deMinutos(m);
};

// Comparacao numerica das horas trabalhadas (a BD devolve DECIMAL como texto
// "8.00" e o calculo devolve o numero 8 — eram sempre diferentes).
var mesmasHoras = function (a, b) {
  var vazioA = a === null || a === undefined || a === "";
  var vazioB = b === null || b === undefined || b === "";
  if (vazioA || vazioB) return vazioA && vazioB;
  return Math.abs(Number(a) - Number(b)) < 0.011;
};

// Horas trabalhadas entre a entrada e a saida. `dias` = numero de dias do
// turno (0/omissao mantem o comportamento antigo, incluindo a passagem da
// meia-noite inferida pela hora). Num turno de varios dias (ex.: Seg 08:00 ->
// Qua 08:00) as horas incluem os dias todos.
var calcularHorasTrabalhadas = function (horaEntrada, horaSaida, dias) {
  if (!horaEntrada || !horaSaida) return null;
  var entrada = new Date("1970-01-01T" + horaEntrada);
  var saida = new Date("1970-01-01T" + horaSaida);
  var diff = (saida - entrada) / (1000 * 60 * 60);
  if (dias === undefined || dias === null) {
    if (diff < 0) diff += 24;
  } else {
    var n = Number(dias) || 0;
    if (n === 0 && diff < 0) n = 1;
    diff += n * 24;
  }
  return Math.round(diff * 100) / 100;
};

// Sincroniza um lote de picagens vindas da ponte do biometro.
// Autenticacao: token da ponte (x-bridge-token) ou JWT com modulo assiduidade (feito no router).
var sincronizar = async function (req, res) {
  try {
    var picagens = req.body && req.body.picagens;
    if (!Array.isArray(picagens)) {
      return res.status(400).json({ error: "Esperado um array 'picagens'" });
    }
    if (picagens.length > 10000) {
      return res.status(400).json({ error: "Lote demasiado grande (maximo 10000 picagens)" });
    }

    var recebidas = picagens.length;
    var novas = 0;
    var duplicadas = 0;
    var semMapeamento = 0;
    var idsNovos = [];

    // 1) Guardar picagens (dedup pela chave unica id_biometrico + data_hora)
    for (var i = 0; i < picagens.length; i++) {
      var p = picagens[i];
      var idBio = (p.id_biometrico || p.userId || "").toString().trim();
      var dataHora = new Date(p.data_hora || p.recordTime);
      if (!idBio || isNaN(dataHora.getTime())) {
        continue;
      }
      try {
        var nova = await PicagemBiometrico.create({
          id_biometrico: idBio,
          colaborador_id: null,
          data_hora: dataHora,
          tipo: p.tipo !== undefined && p.tipo !== null ? parseInt(p.tipo, 10) : null,
          raw: (JSON.stringify(p) || "").slice(0, 490),
          processada: false,
        });
        novas++;
        idsNovos.push(nova.id);
      } catch (e) {
        if (e.name === "SequelizeUniqueConstraintError") {
          duplicadas++;
        } else {
          console.log("Erro ao guardar picagem:", e.message);
        }
      }
    }

    // Janela de assiduidade: do dia 1 do mes anterior ate hoje. Assim o mes
    // que acabou de virar fica completo (presencas e faltas) mesmo quando a
    // ponte esteve parada ou picagens antigas so chegaram agora.
    var janelaDesde = inicioJanelaAssiduidade();

    // Lote vazio: a ponte so quer que o servidor reclassifique os estados
    // (tolerancia de entrada / "Em curso" do dia de hoje), sem picagens novas.
    // Alem da reclassificacao, preenche os "Ausente" em falta na janela.
    if (novas === 0) {
      var resultadoReclass = await reclassificarAutomaticos(janelaDesde);
      var colabsReclass = await Colaborador.findAll({
        where: { id_biometrico: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: "" }] } },
        attributes: ["id", "organizacao_id", "utilizador_id", "nome_completo", "numero_colaborador", "id_biometrico", "estado", "data_admissao", "data_desligamento", "dias_descanso"],
      });
      var mapaEscalasReclass = await carregarMapaEscalas(colabsReclass);
      var ausentesReclass = await marcarAusentesAutomaticos(colabsReclass, mapaEscalasReclass, janelaDesde);
      return res.status(200).json({
        mensagem: "Nenhuma picagem nova",
        recebidas: recebidas,
        novas: 0,
        duplicadas: duplicadas,
        sem_mapeamento: 0,
        registos_criados: resultadoReclass.criados,
        registos_actualizados: 0,
        ausentes_criados: ausentesReclass,
        reclassificados: resultadoReclass.actualizados,
        ausentes_removidos: resultadoReclass.removidos,
        versao_algoritmo: VERSAO_ALGORITMO,
      });
    }

    // 2) Mapear id_biometrico -> colaborador
    var colaboradores = await Colaborador.findAll({
      where: { id_biometrico: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: "" }] } },
      attributes: ["id", "organizacao_id", "utilizador_id", "nome_completo", "numero_colaborador", "id_biometrico", "estado", "data_admissao", "data_desligamento", "dias_descanso"],
    });
    var mapa = {};
    for (var j = 0; j < colaboradores.length; j++) {
      mapa[chaveBio(colaboradores[j].id_biometrico)] = colaboradores[j];
    }
    var mapaEscalas = await carregarMapaEscalas(colaboradores);

    // 3) Processar picagens por (colaborador, data)
    var registosCriados = 0;
    var registosActualizados = 0;

    // Nao sao so as picagens deste lote: entram tambem as que estao gravadas e
    // ainda por processar. Acontece quando a pessoa e cadastrada no aparelho
    // antes de o id ser posto na ficha: as picagens chegam, ficam guardadas sem
    // dono e, quando o id e inserido, nada as voltava a processar — os dias
    // ficavam em falta. O servidor trata dos repetidos, por isso reprocessar
    // e seguro (e marca processada=true no fim de cada grupo).
    var desdeData = new Date(janelaDesde + "T00:00:00");
    var selecaoPendentes = null;
    if (Object.keys(mapa).length > 0) {
      selecaoPendentes = {
        id_biometrico: { [Op.in]: Object.keys(mapa) },
        processada: false,
        data_hora: { [Op.gte]: desdeData },
      };
    }
    var ondePicagens = selecaoPendentes
      ? { [Op.or]: [{ id: { [Op.in]: idsNovos } }, selecaoPendentes] }
      : { id: { [Op.in]: idsNovos } };
    var novasPicagens = await PicagemBiometrico.findAll({ where: ondePicagens, order: [["data_hora", "ASC"]] });
    var grupos = {}; // chave: colabId|data -> { datas: [Date...], ids: [picagem ids] }
    for (var k = 0; k < novasPicagens.length; k++) {
      var np = novasPicagens[k];
      var colab = mapa[chaveBio(np.id_biometrico)];
      if (!colab) {
        if (idsNovos.indexOf(np.id) !== -1) semMapeamento++;
        continue;
      }
      np.colaborador_id = colab.id;
      var chave = colab.id + "|" + dataLocal(np.data_hora);
      if (!grupos[chave]) grupos[chave] = { colab: colab, data: dataLocal(np.data_hora), datas: [], tipos: [], ids: [] };
      grupos[chave].datas.push(new Date(np.data_hora));
      grupos[chave].tipos.push(np.tipo === null || np.tipo === undefined ? null : parseInt(np.tipo, 10));
      grupos[chave].ids.push(np.id);
    }

    var chavesGrupo = Object.keys(grupos);
    // Linha de diagnostico no Render: "pendentes" sao as picagens gravadas ainda
    // sem registo de presenca, "grupos" os dias que vao ser tratados. Se aqui o
    // numero for 0 havendo picagens no aparelho, o id da ficha nao bate certo.
    console.log("Biometro " + VERSAO_ALGORITMO + ": pendentes=" + novasPicagens.length + " grupos=" + chavesGrupo.length + " novos=" + novas);
    for (var g = 0; g < chavesGrupo.length; g++) {
      var grupo = grupos[chavesGrupo[g]];
      grupo.datas.sort(function (a, b) { return a - b; });

      var picagensOrdenadas = grupo.datas.map(function (d, indice) {
        return { hora: horaLocal(d), tipo: grupo.tipos[indice], ts: d, dataStr: dataLocal(d) };
      });

      var contextoGrupo = escalaNaData(grupo.colab, mapaEscalas, grupo.data);
      var escalaGrupo = contextoGrupo ? contextoGrupo.escala : null;
      var dataRegisto = grupo.data;
      var coberto = contextoGrupo && (contextoGrupo.origem === "meio" || contextoGrupo.origem === "fim");

      // Picagem num dia do meio/fim de um turno de varios dias: pertence ao
      // registo unico do dia de INICIO (entrada no 1.o dia, saida no ultimo).
      if (coberto) dataRegisto = contextoGrupo.dataInicio;

      var existente = await RegistoPresenca.findOne({
        where: { colaborador_id: grupo.colab.id, data: dataRegisto },
      });

      // Sem registo de inicio nao ha como saber a entrada: a picagem e' ruido.
      if (coberto && !existente) {
        await PicagemBiometrico.update({ processada: true, colaborador_id: grupo.colab.id }, { where: { id: { [Op.in]: grupo.ids } } });
        continue;
      }

      // Entrada, almoco e saida do dia, juntando as picagens novas com o que ja existe
      var horarios = atribuirHorarios(
        existente ? existente.hora_entrada : null,
        existente ? existente.hora_saida : null,
        picagensOrdenadas,
        escalaGrupo,
        dataRegisto,
        existente ? existente.hora_saida_almoco : null,
        existente ? existente.hora_entrada_almoco : null
      );
      var entrada = horarios.entrada;
      var saida = horarios.saida;
      var diasTurno = diasDoTurno(escalaGrupo);

      // Sem entrada valida e sem registo: a picagem e' ruido (ex.: saida de um
      // turno nocturno que chegou de madrugada). Nao cria registo falso.
      if (!existente && !entrada) {
        await PicagemBiometrico.update({ processada: true, colaborador_id: grupo.colab.id }, { where: { id: { [Op.in]: grupo.ids } } });
        continue;
      }

      if (!existente) {
        var novoRegisto = await RegistoPresenca.create({
          colaborador_id: grupo.colab.id,
          data: dataRegisto,
          hora_entrada: entrada,
          hora_saida: saida,
          hora_saida_almoco: horarios.saida_almoco,
          hora_entrada_almoco: horarios.entrada_almoco,
          horas_trabalhadas: calcularHorasTrabalhadas(entrada, saida, diasTurno),
          horas_extras: 0,
          estado: classificarEstado(entrada, !!saida, dataRegisto, escalaGrupo),
          metodo: "Biometrico",
          observacoes: observacaoAutomatica(entrada, !!saida, dataRegisto, escalaGrupo),
        });
        try { await sincronizarPresenca(novoRegisto); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
        registosCriados++;
        await alertarAtraso(novoRegisto, grupo.colab);
      } else {
        // Registo corrigido a mao pelo RH (metodo Manual ou ajustado_manual): o
        // biometro nao lhe toca mais, para nao voltar a trocar o que o RH corrigiu
        // (ex.: esqueceu-se de meter o dedo e o RH passou a entrada a mao).
        if (existente.metodo === "Manual" || existente.ajustado_manual) {
          await PicagemBiometrico.update({ processada: true, colaborador_id: grupo.colab.id }, { where: { id: { [Op.in]: grupo.ids } } });
          continue;
        }
        // Sem entrada valida, nao regride um registo existente (a picagem pode
        // ser a saida de um turno nocturno, processada pela reclassificacao).
        if (!entrada) {
          await PicagemBiometrico.update({ processada: true, colaborador_id: grupo.colab.id }, { where: { id: { [Op.in]: grupo.ids } } });
          continue;
        }
        // Estado automatico: Ausente/Atrasado/Presente/Em_Curso sao recalculados pelo
        // biometro; estados manuais como Licenca/Ferias sao preservados.
        var novoEstado = existente.estado;
        if (existente.estado === "Ausente" || existente.estado === "Atrasado" || existente.estado === "Presente" || existente.estado === "Em_Curso") {
          novoEstado = classificarEstado(entrada, !!saida, dataRegisto, escalaGrupo);
        }
        var novaObs = existente.observacoes;
        if (ehObservacaoAutomatica(novaObs)) {
          novaObs = observacaoAutomatica(entrada, !!saida, dataRegisto, escalaGrupo);
        }
        await existente.update({
          hora_entrada: entrada,
          hora_saida: saida,
          hora_saida_almoco: horarios.saida_almoco,
          hora_entrada_almoco: horarios.entrada_almoco,
          horas_trabalhadas: calcularHorasTrabalhadas(entrada, saida, diasTurno),
          metodo: existente.metodo === "Biometrico" ? "Biometrico" : existente.metodo,
          estado: novoEstado,
          observacoes: novaObs,
        });
        try { await sincronizarPresenca(existente); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
        registosActualizados++;
        await alertarAtraso(existente, grupo.colab);
      }

      await PicagemBiometrico.update({ processada: true, colaborador_id: grupo.colab.id }, { where: { id: { [Op.in]: grupo.ids } } });
    }

    // 4) Reclassificar os registos da janela (tolerancia / "Em curso") e criar
    // os registos em falta a partir de picagens ja gravadas.
    // Isto VE PRIMEIRO que marcar as faltas: um dia em que a pessoa passou o
    // dedo tem de virar Presente/Atrasado antes de o sistema procurar dias sem
    // picagem. Na ordem antiga, o "Ausente" era criado primeiro e o dia ficava
    // marcado como falta mesmo tendo picagens gravadas.
    var resultadoReclass = await reclassificarAutomaticos(janelaDesde);

    // 5) "Ausente" automatico: colaboradores mapeados, activos, dias de trabalho
    // (segundo a escala/descanso de cada um) sem nenhuma picagem e sem registo
    var ausentesCriados = await marcarAusentesAutomaticos(colaboradores, mapaEscalas, janelaDesde);

    return res.status(200).json({
      mensagem: "Picagens sincronizadas",
      recebidas: recebidas,
      novas: novas,
      duplicadas: duplicadas,
      sem_mapeamento: semMapeamento,
      registos_criados: registosCriados,
      registos_actualizados: registosActualizados,
      ausentes_criados: ausentesCriados,
      reclassificados: resultadoReclass.actualizados,
      ausentes_removidos: resultadoReclass.removidos,
      versao_algoritmo: VERSAO_ALGORITMO,
    });
  } catch (e) {
    console.log("Erro ao sincronizar picagens:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Cria o registo "Ausente" (metodo Biometrico) para TODOS os dias da janela
// (por omissao do dia 1 do mes actual ate hoje) em que o colaborador deveria
// trabalhar (segundo a escala semanal ou o dias_descanso) e nao tem picagem nem
// registo de presenca. O sincronizador passa a janela desde o dia 1 do mes
// anterior, para o mes que virou nao ficar com faltas por preencher.
// Ficam de fora: os dias de descanso e os feriados. Quem esta escalado para
// trabalhar ao sabado e marcado Ausente se nao picar.
// No DIA DE HOJE so marca depois de passar a hora esperada + tolerancia (para
// nao aparecer "Ausente" a quem ainda nem chegou o turno — sobretudo turnos
// nocturnos, que comecam as 20:00).
// Registo corrigido a mao pelo RH conta como existente e nunca e mexido.
var marcarAusentesAutomaticos = async function (colaboradores, mapaEscalas, desdeStr) {
  if (!colaboradores || colaboradores.length === 0) return 0;

  var hoje = new Date();
  var hojeStr = dataLocal(hoje);
  var agoraMinutos = hoje.getHours() * 60 + hoje.getMinutes();

  var desde = desdeStr || dataLocal(new Date(hoje.getFullYear(), hoje.getMonth(), 1));
  var diasJanela = [];
  var dia = new Date(desde + "T00:00:00");
  while (dia <= hoje) {
    diasJanela.push(dataLocal(dia));
    dia.setDate(dia.getDate() + 1);
  }
  if (diasJanela.length === 0) return 0;

  var inicioJanela = diasJanela[0];
  var fimJanela = diasJanela[diasJanela.length - 1];

  if (!mapaEscalas) {
    mapaEscalas = await carregarMapaEscalas(colaboradores);
  }

  // Feriados inteiros da janela: ninguem e marcado Ausente. Meios-dias festivos
  // (ex.: 24 e 31/12 ate as 12h00) mantem a manha como expediente normal.
  var feriados = await Feriado.findAll({
    attributes: ["data", "meio_dia"],
    where: { data: { [Op.gte]: inicioJanela, [Op.lte]: fimJanela } },
  });
  var datasFeriado = {};
  for (var f = 0; f < feriados.length; f++) {
    if (!feriados[f].meio_dia) datasFeriado[dataLocal(feriados[f].data)] = true;
  }

  // 1) Uma consulta: picagens da janela (para saber quem passou o dedo)
  // Os ids sao comparados normalizados (ver chaveBio) e a consulta leva tambem
  // as formas normais, para apanhar "012" gravado com zero a esquerda.
  var idsProcurar = {};
  for (var ic = 0; ic < colaboradores.length; ic++) {
    var bruto = String(colaboradores[ic].id_biometrico === null || colaboradores[ic].id_biometrico === undefined ? "" : colaboradores[ic].id_biometrico);
    if (bruto) idsProcurar[bruto] = true;
    if (chaveBio(bruto)) idsProcurar[chaveBio(bruto)] = true;
  }
  var listaIdsProcurar = Object.keys(idsProcurar);
  if (listaIdsProcurar.length === 0) return 0;
  var picagensMes = await PicagemBiometrico.findAll({
    attributes: ["id_biometrico", "data_hora"],
    where: {
      id_biometrico: { [Op.in]: listaIdsProcurar },
      data_hora: { [Op.gte]: new Date(inicioJanela + "T00:00:00"), [Op.lte]: new Date(fimJanela + "T23:59:59") },
    },
  });
  var comPicagem = {};
  for (var p = 0; p < picagensMes.length; p++) {
    comPicagem[chaveDia(chaveBio(picagensMes[p].id_biometrico), picagensMes[p].data_hora)] = true;
  }

  // A contagem de faltas so comeca no dia da primeira picagem de cada um:
  // antes disso a pessoa ainda nao estava a picar no aparelho (foi cadastrada
  // depois), por isso nao pode estar em falta.
  var primeiraDe = await primeiraPicagemPorBio(listaIdsProcurar);

  // 2) Uma consulta: registos de presenca ja existentes na janela
  var registosMes = await RegistoPresenca.findAll({
    attributes: ["colaborador_id", "data"],
    where: {
      colaborador_id: { [Op.in]: colaboradores.map(function (c) { return c.id; }) },
      data: { [Op.between]: [inicioJanela, fimJanela] },
    },
  });
  var comRegisto = {};
  for (var r = 0; r < registosMes.length; r++) {
    comRegisto[chaveDia(registosMes[r].colaborador_id, registosMes[r].data)] = true;
  }

  // 3) Criar os "Ausente" em falta
  var criados = 0;
  for (var i = 0; i < colaboradores.length; i++) {
    var colab = colaboradores[i];
    if (colab.estado !== "Activo") continue;

    var admissao = colab.data_admissao ? dataLocal(colab.data_admissao) : null;
    var desligamento = colab.data_desligamento ? dataLocal(colab.data_desligamento) : null;

    for (var j = 0; j < diasJanela.length; j++) {
      var dataStr = diasJanela[j];
      // Nao marcar antes da admissao nem depois do desligamento
      if (admissao && dataStr < admissao) continue;
      if (desligamento && dataStr > desligamento) continue;
      // Feriado: nunca marca ausente
      if (datasFeriado[dataStr]) continue;
      // Dia de descanso do colaborador (escala semanal ou dias_descanso). Nos
      // turnos de varios dias, os dias do meio e o dia de saida nao sao faltas:
      // o turno inteiro e um unico registo no dia de inicio.
      var contextoDia = escalaNaData(colab, mapaEscalas, dataStr);
      if (!contextoDia) continue;
      if (contextoDia.origem === "meio" || contextoDia.origem === "fim") continue;
      var escalaDia = contextoDia.escala;
      // Antes da primeira picagem nao ha falta — mas so para os ids da lista
      // IDS_DESDE_PRIMEIRA_PICAGEM (quem foi cadastrado no aparelho a meio do mes)
      var primeiraDoColab = primeiraDe[chaveBio(colab.id_biometrico)];
      if (primeiraDoColab && dataStr < primeiraDoColab && IDS_DESDE_PRIMEIRA_PICAGEM.indexOf(chaveBio(colab.id_biometrico)) !== -1) continue;
      // Dia de hoje: so marca depois de passar a hora do turno + tolerancia
      if (dataStr === hojeStr) {
        var minutosLimiteHoje = paraMinutos(escalaDia.entrada || HORARIO_ENTRADA) + TOLERANCIA_MINUTOS;
        if (agoraMinutos < minutosLimiteHoje) continue;
      }
      if (comRegisto[chaveDia(colab.id, dataStr)]) continue;
      if (comPicagem[chaveDia(chaveBio(colab.id_biometrico), dataStr)]) continue;

      try {
        await RegistoPresenca.create({
          colaborador_id: colab.id,
          data: dataStr,
          hora_entrada: null,
          hora_saida: null,
          horas_trabalhadas: null,
          horas_extras: 0,
          estado: "Ausente",
          metodo: "Biometrico",
          observacoes: "Falta automática: sem picagem no biómetro",
        });
        comRegisto[chaveDia(colab.id, dataStr)] = true;
        criados++;
      } catch (e) {
        if (e.name !== "SequelizeUniqueConstraintError") {
          console.log("Erro ao marcar ausente automatico:", e.message);
        }
      }
    }
  }

  return criados;
};

// Recalcula o estado dos registos biometricos dentro da janela (por omissao o
// mes actual) para reflectir a tolerancia de entrada, as escalas/turnos de cada
// colaborador e o estado provisorio "Em curso" do dia de hoje. Tambem recupera
// as horas de saida dos turnos nocturnos (a picagem de saida chega de madrugada,
// no dia seguinte). Dias com picagens mas SEM registo de presenca sao criados
// aqui (ex.: picagens que chegaram quando a API antiga nao as processou).
// Correccoes do RH (ajustado_manual, metodo Manual) e estados manuals como
// Licenca/Ferias/Fim_semana nunca sao tocados.
var reclassificarAutomaticos = async function (desdeStr) {
  var hoje = new Date();
  var desde = desdeStr || dataLocal(new Date(hoje.getFullYear(), hoje.getMonth(), 1));
  var desdeSql = desde + "T00:00:00";

  // Colaboradores mapeados no biometro (para escalas e criacao de registos)
  var cols = await Colaborador.findAll({
    attributes: ["id", "organizacao_id", "utilizador_id", "nome_completo", "numero_colaborador", "dias_descanso", "id_biometrico", "estado", "data_admissao", "data_desligamento"],
    where: { id_biometrico: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: "" }] } },
  });
  var colabById = {};
  for (var ci = 0; ci < cols.length; ci++) {
    colabById[cols[ci].id] = cols[ci];
  }
  var colabIdPorBio = {};
  var idsParaPrimeira = {};
  for (var cm = 0; cm < cols.length; cm++) {
    colabIdPorBio[chaveBio(cols[cm].id_biometrico)] = cols[cm].id;
    var brutoP = String(cols[cm].id_biometrico === null || cols[cm].id_biometrico === undefined ? "" : cols[cm].id_biometrico);
    if (brutoP) idsParaPrimeira[brutoP] = true;
    if (chaveBio(brutoP)) idsParaPrimeira[chaveBio(brutoP)] = true;
  }
  var primeiraDeReclass = await primeiraPicagemPorBio(Object.keys(idsParaPrimeira));
  var mapaEscalas = await carregarMapaEscalas(cols);

  var registos = await RegistoPresenca.findAll({
    attributes: ["id", "colaborador_id", "data", "hora_entrada", "hora_saida", "hora_saida_almoco", "hora_entrada_almoco", "horas_trabalhadas", "estado", "observacoes", "processada"],
    where: {
      metodo: "Biometrico",
      ajustado_manual: { [Op.or]: [false, null] },
      data: { [Op.gte]: desde },
    },
  });

  // Picagens da janela inteira (o aparelho pode estar num fuso diferente do
  // servidor, por isso o limite superior e o fim do dia corrente).
  // As picagens sao gravadas com a hora "de parede" do aparelho, portanto uma
  // picagem das 16:18 em Luanda fica como 16:18 UTC no servidor, ate ~1h no
  // futuro. Por isso o limite superior NAO pode ser "agora" (isso descartava
  // as picagens da tarde, e era por isso que as horas de saida nunca eram
  // reconstruidas). Usa-se o fim do dia corrente.
  var fimDoDia = new Date(dataLocal(hoje) + "T23:59:59.999");
  var picagensPorDia = {};
  // Todas as picagens da janela (sem filtro pelo id da ficha): a correspondencia
  // e feita aqui em JS, com o id normalizado e, se falhar, com o colaborador ja
  // associado. Assim um id escrito "012" na ficha e "12" no aparelho (ou com um
  // espaco) nao deixa o dia sem presenca. O limite protege de um historico
  // enorme; a janela sao dois meses de picagens.
  var picagens = await PicagemBiometrico.findAll({
    attributes: ["id_biometrico", "colaborador_id", "data_hora", "tipo"],
    where: {
      data_hora: { [Op.gte]: new Date(desdeSql), [Op.lte]: fimDoDia },
    },
    order: [["data_hora", "ASC"]],
    limit: 30000,
  });
  picagens.forEach(function (p) {
    // Pelo id normalizado; se o id da ficha nao bater certo, aproveita o
    // colaborador ja associado a picagem (o sincronizador preenche-o).
    var colabId = colabIdPorBio[chaveBio(p.id_biometrico)] || p.colaborador_id;
    if (!colabId || !colabById[colabId]) return;
    var chave = colabId + "|" + dataLocal(p.data_hora);
    if (!picagensPorDia[chave]) picagensPorDia[chave] = [];
    picagensPorDia[chave].push({
      hora: horaLocal(p.data_hora),
      tipo: p.tipo === null || p.tipo === undefined ? null : parseInt(p.tipo, 10),
      ts: new Date(p.data_hora),
      dataStr: dataLocal(p.data_hora),
    });
  });

  var registosPorDia = {};
  registos.forEach(function (r) {
    registosPorDia[r.colaborador_id + "|" + dataLocal(r.data)] = r;
  });

  // 1) Criar os registos em falta: dia com picagens e sem registo nenhum.
  // Sem entrada valida a picagem e' ruido (ex.: saida de turno nocturno) — nao
  // cria registo falso.
  var criados = 0;
  var chavesPicagens = Object.keys(picagensPorDia);
  for (var ck = 0; ck < chavesPicagens.length; ck++) {
    var chave = chavesPicagens[ck];
    if (registosPorDia[chave]) continue;
    var partesChave = chave.split("|");
    // O id do colaborador e um UUID: transformar em numero dava NaN e este
    // passo nunca criava os registos em falta (os dias com picagem gravada
    // ficavam sem presenca nenhuma).
    var colabId = partesChave[0];
    var dataStr = partesChave.slice(1).join("|");
    var colab = colabById[colabId];
    if (!colab) continue;

    var contexto = escalaNaData(colab, mapaEscalas, dataStr);
    var escala = contexto ? contexto.escala : escalaDoDia(colab, mapaEscalas, new Date(dataStr + "T00:00:00").getDay());
    // Dia do meio/fim de um turno de varios dias: o registo unico vive no dia
    // de inicio, por isso nao se cria aqui um registo separado.
    if (contexto && (contexto.origem === "meio" || contexto.origem === "fim")) continue;

    var lista = [];
    var dataFimTurno = contexto ? contexto.dataFim : dataStr;
    var diasTurno = contexto ? contexto.dias : 0;
    var cursor = new Date(dataStr + "T00:00:00");
    var limite = new Date((dataFimTurno || dataStr) + "T00:00:00");
    while (cursor <= limite) {
      var cursorStr = dataLocal(cursor);
      var doDia = picagensPorDia[colabId + "|" + cursorStr] || [];
      var diaOffset = diferencaDias(cursorStr, dataStr);
      for (var pd = 0; pd < doDia.length; pd++) {
        // Turnos nocturnos antigos (sem duracao explicita): da madrugada do dia
        // seguinte so entram as picagens antes do meio-dia (o resto pertence ao
        // dia novo).
        if (diaOffset === 1 && (Number(escala && escala.duracao_dias) || 0) === 0 && paraMinutos(doDia[pd].hora) !== null && paraMinutos(doDia[pd].hora) >= 12 * 60) continue;
        lista.push(doDia[pd]);
      }
      cursor.setDate(cursor.getDate() + 1);
    }

    var horariosNovos = atribuirHorarios(null, null, lista, escala, dataStr, null, null);
    if (!horariosNovos.entrada) continue;

    try {
      var registoNovo = await RegistoPresenca.create({
        colaborador_id: colabId,
        data: dataStr,
        hora_entrada: horariosNovos.entrada,
        hora_saida: horariosNovos.saida,
        hora_saida_almoco: horariosNovos.saida_almoco,
        hora_entrada_almoco: horariosNovos.entrada_almoco,
        horas_trabalhadas: calcularHorasTrabalhadas(horariosNovos.entrada, horariosNovos.saida, diasTurno),
        horas_extras: 0,
        estado: classificarEstado(horariosNovos.entrada, !!horariosNovos.saida, dataStr, escala),
        metodo: "Biometrico",
        observacoes: observacaoAutomatica(horariosNovos.entrada, !!horariosNovos.saida, dataStr, escala),
      });
      criados++;
      await alertarAtraso(registoNovo, colab);
    } catch (e) {
      if (e.name !== "SequelizeUniqueConstraintError") {
        console.log("Erro ao criar registo em falta na reclassificacao:", e.message);
      }
    }
  }

  // 2) Aplicar entrada/saida + estado + observacao nos registos existentes
  var actualizados = 0;
  for (var r = 0; r < registos.length; r++) {
    var registo = registos[r];
    var data = dataLocal(registo.data);

    var colabReg = colabById[registo.colaborador_id] || { dias_descanso: null };
    var contextoReg = escalaNaData(colabReg, mapaEscalas, data);
    // Registo num dia do meio/fim de um turno: o registo unico e' o do dia de
    // inicio. Nao se reclassifica este (o passo 3 limpa os automaticos antigos).
    if (contextoReg && (contextoReg.origem === "meio" || contextoReg.origem === "fim")) continue;
    var escala = contextoReg ? contextoReg.escala : escalaDoDia(colabReg, mapaEscalas, new Date(data + "T00:00:00").getDay());
    var diasTurnoReg = contextoReg ? contextoReg.dias : 0;

    // Picagens do dia + restantes dias do turno (madrugada do dia seguinte nos
    // turnos nocturnos; todos os dias nos turnos de varios dias).
    var listaPicagens = [];
    var dataFimReg = contextoReg ? contextoReg.dataFim : data;
    var cursorReg = new Date(data + "T00:00:00");
    var limiteReg = new Date((dataFimReg || data) + "T00:00:00");
    while (cursorReg <= limiteReg) {
      var cursorRegStr = dataLocal(cursorReg);
      var doDiaReg = picagensPorDia[registo.colaborador_id + "|" + cursorRegStr] || [];
      var offsetReg = diferencaDias(cursorRegStr, data);
      for (var pr = 0; pr < doDiaReg.length; pr++) {
        if (offsetReg === 1 && (Number(escala && escala.duracao_dias) || 0) === 0 && paraMinutos(doDiaReg[pr].hora) !== null && paraMinutos(doDiaReg[pr].hora) >= 12 * 60) continue;
        listaPicagens.push(doDiaReg[pr]);
      }
      cursorReg.setDate(cursorReg.getDate() + 1);
    }

    var horarios = atribuirHorarios(
      registo.hora_entrada,
      registo.hora_saida,
      listaPicagens,
      escala,
      data,
      registo.hora_saida_almoco,
      registo.hora_entrada_almoco
    );
    var entrada = horarios.entrada;
    var saida = horarios.saida;
    var temSaida = !!saida;

    var novoEstado = registo.estado;
    if (registo.estado === "Ausente" || registo.estado === "Atrasado" || registo.estado === "Presente" || registo.estado === "Em_Curso") {
      novoEstado = classificarEstado(entrada, temSaida, data, escala);
    }
    var novaObs = ehObservacaoAutomatica(registo.observacoes)
      ? observacaoAutomatica(entrada, temSaida, data, escala)
      : registo.observacoes;
    // Sem saida final (ex.: chegaram so as picagens da manha/almoco) as horas
    // ficam em branco ate a picagem de saida — nao se mantem as horas erradas
    // que o algoritmo antigo calculou usando a volta do almoco como saida.
    var novasHoras = calcularHorasTrabalhadas(entrada, saida, diasTurnoReg);

    if (
      novoEstado === registo.estado &&
      novaObs === registo.observacoes &&
      horaTexto(entrada) === horaTexto(registo.hora_entrada) &&
      horaTexto(saida) === horaTexto(registo.hora_saida) &&
      horaTexto(horarios.saida_almoco) === horaTexto(registo.hora_saida_almoco) &&
      horaTexto(horarios.entrada_almoco) === horaTexto(registo.hora_entrada_almoco) &&
      mesmasHoras(novasHoras, registo.horas_trabalhadas)
    ) {
      continue;
    }
    await registo.update({
      hora_entrada: entrada,
      hora_saida: saida,
      hora_saida_almoco: horarios.saida_almoco,
      hora_entrada_almoco: horarios.entrada_almoco,
      horas_trabalhadas: novasHoras,
      estado: novoEstado,
      observacoes: novaObs,
    });
    try { await sincronizarPresenca(registo); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
    actualizados++;
    await alertarAtraso(registo, colabReg);
  }

  // 3) Limpar "Ausente" automaticos que ja nao deviam existir: dias que passaram
  // a ser feriado (o RH acrescentou retroactivo) ou dia de descanso do colaborador
  // (mudou a escala/ficha). So toca os automaticos: sem hora de entrada, nunca
  // corrigidos a mao e ainda nao processados na folha.
  var removidos = 0;

  // 3.0) Turno de varios dias: um dia que passou a ser "meio" ou "fim" do turno
  // deixa de ter registo proprio. Remove presencas/faltas automaticas antigas
  // desse dia (ex.: a escala mudou de normal para turno de 2 dias). Registos
  // corrigidos a mao ou ja processados na folha nunca sao tocados.
  for (var rc = 0; rc < registos.length; rc++) {
    var regC = registos[rc];
    var colabC = colabById[regC.colaborador_id];
    if (!colabC) continue;
    if (regC.ajustado_manual || regC.processada || regC.justificado) continue;
    if (regC.metodo !== "Biometrico") continue;
    if (["Ausente", "Presente", "Atrasado", "Em_Curso"].indexOf(regC.estado) === -1) continue;
    var ctxC = escalaNaData(colabC, mapaEscalas, dataLocal(regC.data));
    if (!ctxC || (ctxC.origem !== "meio" && ctxC.origem !== "fim")) continue;
    await regC.destroy();
    try { await removerMovimentosDoRegisto(regC.id, regC.colaborador_id); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
    regC.__removido = true;
    removidos++;
  }

  var feriadosTodos = await Feriado.findAll({ attributes: ["data", "meio_dia"] });
  var datasFeriadoTodos = {};
  for (var ft = 0; ft < feriadosTodos.length; ft++) {
    if (!feriadosTodos[ft].meio_dia) datasFeriadoTodos[dataLocal(feriadosTodos[ft].data)] = true;
  }

  for (var r2 = 0; r2 < registos.length; r2++) {
    var reg = registos[r2];
    if (reg.__removido) continue;
    if (reg.estado !== "Ausente" || reg.hora_entrada || reg.processada) continue;
    var dataReg = dataLocal(reg.data);
    if (datasFeriadoTodos[dataReg]) {
      await reg.destroy();
      try { await removerMovimentosDoRegisto(reg.id, reg.colaborador_id); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
      removidos++;
      continue;
    }
    var colabReg2 = colabById[reg.colaborador_id];
    if (colabReg2) {
      // Falta automatica antes da primeira picagem: nao faz sentido (a pessoa
      // ainda nao estava a picar no aparelho) — retira-se. So para os ids da
      // lista IDS_DESDE_PRIMEIRA_PICAGEM; os restantes ficam como sempre.
      var primeiraReg = primeiraDeReclass[chaveBio(colabReg2.id_biometrico)];
      if (primeiraReg && dataReg < primeiraReg && IDS_DESDE_PRIMEIRA_PICAGEM.indexOf(chaveBio(colabReg2.id_biometrico)) !== -1) {
        await reg.destroy();
        try { await removerMovimentosDoRegisto(reg.id, reg.colaborador_id); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
        removidos++;
        continue;
      }
      var contextoReg2 = escalaNaData(colabReg2, mapaEscalas, dataReg);
      if (!contextoReg2 || contextoReg2.origem === "meio" || contextoReg2.origem === "fim") {
        await reg.destroy();
        try { await removerMovimentosDoRegisto(reg.id, reg.colaborador_id); } catch (bancoErr) { console.log("Aviso banco horas:", bancoErr.message); }
        removidos++;
      }
    }
  }

  return { actualizados: actualizados, removidos: removidos, criados: criados };
};

// Lista colaboradores com mapeamento biometrico (para a ponte e para o admin)
var mapeamento = async function (req, res) {
  try {
    var todos = req.query.todos === "1" || req.query.todos === "true";
    var where = todos ? {} : { id_biometrico: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: "" }] } };
    where.organizacao_id = req.organizacao_id || ORG_INEXISTENTE;

    var colaboradores = await Colaborador.findAll({
      where: where,
      attributes: ["id", "nome_completo", "numero_colaborador", "id_biometrico", "estado"],
      order: [["nome_completo", "ASC"]],
    });

    return res.status(200).json({ dados: colaboradores });
  } catch (e) {
    console.log("Erro ao listar mapeamento biometrico:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Lista picagens recebidas (diagnostico / admin)
var picagens = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 30;
    var offset = (page - 1) * limit;
    var id_biometrico = req.query.id_biometrico;

    var where = {};
    if (id_biometrico) where.id_biometrico = id_biometrico;

    var { count, rows } = await PicagemBiometrico.findAndCountAll({
      where: where,
      include: [incluirColaboradorDaOrg(req.organizacao_id, ["id", "nome_completo", "numero_colaborador"])],
      distinct: true,
      order: [["data_hora", "DESC"]],
      limit: limit,
      offset: offset,
    });

    return res.status(200).json({
      dados: rows,
      paginacao: { total: count, pagina: page, limite: limit, total_paginas: Math.ceil(count / limit) },
    });
  } catch (e) {
    console.log("Erro ao listar picagens:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = {
  sincronizar,
  mapeamento,
  picagens,
  reclassificarAutomaticos,
  marcarAusentesAutomaticos,
  escalaFallback,
  escalaDoDia,
  escalaNaData,
  diasDoTurno,
  // Funcoes puras exportadas para testar a regra da tolerancia de 15 minutos
  // e o prolongamento da saida esperada sem precisar de base de dados.
  paraMinutos,
  classificarEstado,
  observacaoAutomatica,
  atribuirHorarios,
  atribuirAlmoco,
  calcularHorasTrabalhadas,
  TOLERANCIA_MINUTOS,
  HORARIO_SAIDA_ALMOCO,
  HORARIO_ENTRADA_ALMOCO,
};
