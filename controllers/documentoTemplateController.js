var crypto = require("crypto");
var fs = require("fs");
var path = require("path");
var { Op } = require("sequelize");
var {
  sequelize,
  DocumentoTemplate,
  DocumentoEmitido,
  Colaborador,
  ColaboradorDocumento,
  ColaboradorDocumentoEvento,
  Contrato,
  Organizacao,
  Unidade,
  Departamento,
  Cargo,
  Utilizador,
} = require("../models");
var { registarAtividade } = require("../helpers/atividade");

var CATEGORIAS = [
  { chave: "oficio", label: "Ofício / Expediente" },
  { chave: "declaracao", label: "Declaração / Certificado" },
  { chave: "comunicado", label: "Comunicado / Circular" },
  { chave: "plano", label: "Plano / Planeamento" },
  { chave: "contrato", label: "Contrato / Adenda" },
  { chave: "certificado", label: "Certificado" },
  { chave: "outro", label: "Outro" },
];

var MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

var TIPOS_CONTRATO = {
  Determinado: "contrato de trabalho a prazo determinado",
  Indeterminado: "contrato de trabalho a prazo indeterminado",
  Prestacao_Servicos: "contrato de prestação de serviços",
  Estagio: "contrato de estágio",
  Temporario: "contrato de trabalho temporário",
};

var erro = function (status, mensagem) {
  var e = new Error(mensagem);
  e.status = status;
  return e;
};

var responderErro = function (res, e, contexto) {
  var status = e.status || 500;
  if (status >= 500) console.log("Erro " + (contexto || "modelos documentais") + ":", e.message);
  return res.status(status).json({ error: status >= 500 ? "Erro interno do servidor" : e.message });
};

var texto = function (valor, limite) {
  if (valor === undefined || valor === null) return null;
  var s = String(valor).trim();
  if (!s) return null;
  return limite ? s.slice(0, limite) : s;
};

var booleano = function (valor, padrao) {
  if (valor === undefined || valor === null) return padrao;
  return valor === true || valor === 1 || valor === "1" ||
    (typeof valor === "string" && valor.toLowerCase() === "true");
};

var parseJson = function (valor, padrao) {
  if (!valor) return padrao;
  if (typeof valor === "object") return valor;
  try {
    var p = JSON.parse(valor);
    return p === null || p === undefined ? padrao : p;
  } catch (e) {
    return padrao;
  }
};

var pad = function (n, tamanho) {
  return String(n).padStart(tamanho || 2, "0");
};

var formatarDataCurta = function (valor) {
  if (!valor) return "";
  var s = String(valor).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s.slice(8, 10) + "/" + s.slice(5, 7) + "/" + s.slice(0, 4);
  }
  var d = new Date(valor);
  if (isNaN(d.getTime())) return "";
  return pad(d.getDate()) + "/" + pad(d.getMonth() + 1) + "/" + d.getFullYear();
};

var formatarDataExtenso = function (valor) {
  var s = String(valor || "").slice(0, 10);
  var d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    d = new Date(parseInt(s.slice(0, 4), 10), parseInt(s.slice(5, 7), 10) - 1, parseInt(s.slice(8, 10), 10));
  } else {
    d = new Date(valor);
  }
  if (isNaN(d.getTime())) return "";
  return d.getDate() + " de " + MESES[d.getMonth()] + " de " + d.getFullYear();
};

var formatarMoeda = function (valor) {
  return Number(valor || 0).toLocaleString("pt-AO", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

// ---------- Valor por extenso (pt-PT) ----------
var UNIDADES = ["", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove"];
var DEZ_A_DEZANOVE = ["dez", "onze", "doze", "treze", "catorze", "quinze", "dezasseis", "dezassete", "dezoito", "dezanove"];
var DEZENAS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
var CENTENAS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];

var grupoEmPalavras = function (n) {
  if (n === 0) return "";
  if (n === 100) return "cem";
  var partes = [];
  var c = Math.floor(n / 100);
  var resto = n % 100;
  if (c) partes.push(CENTENAS[c]);
  if (resto) {
    if (resto < 10) partes.push(UNIDADES[resto]);
    else if (resto < 20) partes.push(DEZ_A_DEZANOVE[resto - 10]);
    else {
      var d = Math.floor(resto / 10);
      var u = resto % 10;
      partes.push(DEZENAS[d] + (u ? " e " + UNIDADES[u] : ""));
    }
  }
  return partes.join(" e ");
};

var inteiroEmPalavras = function (valor) {
  var n = Math.floor(Math.abs(Number(valor) || 0));
  if (n === 0) return "zero";

  var grupos = [];
  var escalas = [
    { valor: 1000000000, singular: "mil milhões", plural: "mil milhões" },
    { valor: 1000000, singular: "milhão", plural: "milhões" },
    { valor: 1000, singular: "mil", plural: "mil" },
    { valor: 1, singular: "", plural: "" },
  ];

  escalas.forEach(function (escala) {
    if (n < escala.valor) return;
    var qtd = Math.floor(n / escala.valor);
    n = n % escala.valor;
    if (!qtd) return;
    var nome = qtd === 1 ? escala.singular : escala.plural;
    var base = escala.valor === 1000 ? grupoEmPalavras(qtd) : grupoEmPalavras(qtd);
    if (escala.valor === 1000 && qtd === 1) base = "";
    grupos.push((base ? base + " " : "") + nome);
  });

  var resultado = "";
  for (var i = 0; i < grupos.length; i++) {
    if (i === 0) resultado = grupos[i];
    else {
      var ultimo = grupos[i];
      var numeroDoGrupo = 0;
      if (i === grupos.length - 1) {
        numeroDoGrupo = n;
      }
      resultado += (numeroDoGrupo > 0 && numeroDoGrupo < 100 ? " e " : " ") + ultimo;
    }
  }
  return resultado.trim();
};

var valorExtenso = function (valor, moedaSingular, moedaPlural) {
  var numero = Number(valor || 0);
  var inteiros = Math.floor(numero);
  var centimos = Math.round((numero - inteiros) * 100);
  var textoInteiro = inteiroEmPalavras(inteiros) + " " +
    (inteiros === 1 ? (moedaSingular || "kwanza") : (moedaPlural || "kwanzas"));
  if (centimos > 0) {
    textoInteiro += " e " + inteiroEmPalavras(centimos) + (centimos === 1 ? " cêntimo" : " cêntimos");
  }
  return textoInteiro;
};

// ---------- HTML ----------
var sanitizarHtml = function (valor) {
  if (valor === undefined || valor === null) return "";
  return String(valor)
    .replace(/<\s*(script|iframe|object|embed|form|input|button|meta|link|base)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|iframe|object|embed|form|input|button|meta|link|base)[^>]*\/?>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(srcdoc|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:javascript|vbscript)\s*:/gi, "")
    .replace(/\bdata\s*:\s*text\/html/gi, "")
    // O editor mostra os ficheiros locais com o token de sessao no endereco
    // (necessario para <img> autenticado). Guardamos sempre o caminho relativo
    // para nao gravar tokens no modelo; a emissao volta a autenticar/inlinar.
    .replace(/(\bsrc\s*=\s*["'])https?:\/\/[^"']*?(\/uploads\/[^"'?]+)(?:\?[^"']*)?(["'])/gi, "$1$2$3")
    .replace(/(\bsrc\s*=\s*["'])(\/uploads\/[^"'?]+)(?:\?[^"']*)?(["'])/gi, "$1$2$3");
};

var escaparHtml = function (valor) {
  return String(valor === null || valor === undefined ? "" : valor)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\r?\n/g, "<br>");
};

var normalizarMargens = function (valor) {
  var m = parseJson(valor, {});
  var padr = { top: 25, right: 20, bottom: 20, left: 20 };
  var out = {};
  ["top", "right", "bottom", "left"].forEach(function (lado) {
    var n = Math.round(Number(m[lado]));
    if (!isFinite(n)) n = padr[lado];
    out[lado] = Math.min(Math.max(n, 0), 60);
  });
  return out;
};

var normalizarTemplate = function (corpo) {
  corpo = corpo || {};
  var nome = texto(corpo.nome, 160);
  if (!nome) throw erro(400, "Indique o nome do modelo");

  var codigo = (texto(corpo.codigo, 40) || "").toUpperCase().replace(/[^A-Z0-9._-]/g, "-");
  if (!codigo) throw erro(400, "Indique o código do documento (ex.: RH-DEC)");

  var categoria = texto(corpo.categoria, 40) || "outro";
  var validas = CATEGORIAS.map(function (c) { return c.chave; });
  if (validas.indexOf(categoria) === -1) categoria = "outro";

  var html = sanitizarHtml(corpo.html);
  if (!html || !html.trim()) throw erro(400, "O corpo do documento não pode estar vazio");

  var variaveis = parseJson(corpo.variaveis, {});
  if (!variaveis || typeof variaveis !== "object" || Array.isArray(variaveis)) variaveis = {};

  var orientacao = corpo.orientacao === "landscape" ? "landscape" : "portrait";

  return {
    nome: nome,
    codigo: codigo,
    categoria: categoria,
    descricao: texto(corpo.descricao, 2000),
    html: html,
    cabecalho_html: sanitizarHtml(corpo.cabecalho_html),
    rodape_html: sanitizarHtml(corpo.rodape_html),
    margens: JSON.stringify(normalizarMargens(corpo.margens)),
    papel: "A4",
    orientacao: orientacao,
    variaveis: JSON.stringify(variaveis),
    ativo: booleano(corpo.ativo, true),
  };
};

var templateJson = function (t) {
  if (!t) return null;
  var o = t.toJSON ? t.toJSON() : t;
  o.margens = normalizarMargens(o.margens);
  o.variaveis = parseJson(o.variaveis, {});
  return o;
};

var PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

var placeholdersDe = function (html) {
  var encontrados = {};
  var ordem = [];
  var s = String(html || "");
  var m;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((m = PLACEHOLDER_RE.exec(s)) !== null) {
    var chave = m[1].toLowerCase();
    if (!encontrados[chave]) {
      encontrados[chave] = true;
      ordem.push(chave);
    }
  }
  return ordem;
};

var todasAsVariaveis = function (template) {
  var t = template || {};
  var lista = placeholdersDe(t.html)
    .concat(placeholdersDe(t.cabecalho_html))
    .concat(placeholdersDe(t.rodape_html));
  var vistos = {};
  return lista.filter(function (k) {
    if (vistos[k]) return false;
    vistos[k] = true;
    return true;
  });
};

var rotuloVariavel = function (chave, variaveis) {
  if (variaveis && variaveis[chave]) return variaveis[chave];
  var partes = String(chave).split(".");
  var ultima = partes[partes.length - 1] || chave;
  return ultima.replace(/_/g, " ").replace(/\b\w/g, function (l) { return l.toUpperCase(); });
};

var resolverCaminho = function (contexto, caminho) {
  var partes = String(caminho).toLowerCase().split(".");
  var actual = contexto;
  for (var i = 0; i < partes.length; i++) {
    if (actual === null || actual === undefined || typeof actual !== "object") return undefined;
    var chave = partes[i];
    if (Object.prototype.hasOwnProperty.call(actual, chave)) {
      actual = actual[chave];
      continue;
    }
    var encontrada = null;
    Object.keys(actual).some(function (k) {
      if (String(k).toLowerCase() === chave) { encontrada = k; return true; }
      return false;
    });
    if (encontrada === null) return undefined;
    actual = actual[encontrada];
  }
  return actual;
};

var achatarChaves = function (obj, prefixo, out) {
  out = out || {};
  if (!obj || typeof obj !== "object") return out;
  Object.keys(obj).forEach(function (k) {
    var valor = obj[k];
    var caminho = prefixo ? prefixo + "." + k : k;
    if (valor && typeof valor === "object" && !Array.isArray(valor)) achatarChaves(valor, caminho, out);
    else out[caminho.toLowerCase()] = true;
  });
  return out;
};

var construirContexto = async function (req, template, colaboradorId, opcoes) {
  opcoes = opcoes || {};
  var organizacao = null;
  if (req.organizacao_id) organizacao = await Organizacao.findByPk(req.organizacao_id);

  var colaborador = null, contrato = null, unidade = null, departamento = null, cargo = null;
  if (colaboradorId) {
    colaborador = await Colaborador.findOne({
      where: { id: colaboradorId, organizacao_id: req.organizacao_id || null },
      include: [
        { model: Departamento, as: "departamento", required: false },
        { model: Cargo, as: "cargo", required: false },
        { model: Unidade, as: "unidade", required: false },
      ],
    });
    if (!colaborador) throw erro(404, "Colaborador não encontrado");
    unidade = colaborador.unidade || null;
    departamento = colaborador.departamento || null;
    cargo = colaborador.cargo || null;
    contrato = await Contrato.findOne({
      where: { colaborador_id: colaborador.id },
      order: [["data_inicio", "DESC"]],
    });
  }

  var agora = opcoes.agora || new Date();
  var hoje = agora.getFullYear() + "-" + pad(agora.getMonth() + 1) + "-" + pad(agora.getDate());
  var utilizador = req.utilizador || {};
  var perfilNome = utilizador.perfil ? utilizador.perfil.nome : "";

  var seq = opcoes.seq || 1;
  var ano = opcoes.ano || agora.getFullYear();
  var referencia = opcoes.referencia ||
    (String(template && template.codigo || "DOC") + "-" + pad(seq, 4) + "/" + ano);
  var versao = pad((template && template.versao) || 1, 2);

  var nomeOrg = organizacao ? (organizacao.nome || organizacao.nome_curto || "") : "";
  var nomeCurto = organizacao ? (organizacao.nome_curto || organizacao.nome || "") : "";

  var ctx = {
    empresa: {
      nome: nomeOrg,
      nome_curto: nomeCurto,
      nome_grupo: nomeOrg,
      nif: organizacao ? organizacao.nif : "",
      endereco: organizacao ? organizacao.endereco : "",
      cidade: organizacao ? organizacao.cidade : "",
      provincia: organizacao ? organizacao.provincia : "",
      pais: organizacao ? organizacao.pais : "",
      telefone: organizacao ? organizacao.telefone : "",
      email: organizacao ? organizacao.email : "",
      website: organizacao ? organizacao.website : "",
      logo_url: organizacao ? (organizacao.logo_url || organizacao.logo || "") : "",
      logo: organizacao ? (organizacao.logo_url || organizacao.logo || "") : "",
      logotipo: organizacao ? (organizacao.logo_url || organizacao.logo || "") : "",
    },
    unidade: {
      nome: unidade ? unidade.nome : (colaborador ? colaborador.unidade_negocio || "" : ""),
      codigo: unidade ? (unidade.codigo || "") : "",
      responsavel: unidade ? (unidade.responsavel_nome || "") : "",
    },
    departamento: {
      nome: departamento ? departamento.nome : "",
      nome_completo: departamento ? departamento.nome : "",
      codigo: departamento ? (departamento.codigo || "") : "",
      responsavel: departamento ? (departamento.responsavel_nome || "") : "",
    },
    colaborador: {
      nome_completo: colaborador ? (colaborador.nome_completo || "") : "",
      nome_curto: colaborador ? (colaborador.nome_curto || "") : "",
      numero_colaborador: colaborador ? (colaborador.numero_colaborador || "") : "",
      matricula: colaborador ? (colaborador.numero_colaborador || "") : "",
      id_biometrico: colaborador ? (colaborador.id_biometrico || "") : "",
      bi: colaborador ? (colaborador.bi || "") : "",
      bi_numero: colaborador ? (colaborador.bi || "") : "",
      bi_validade: colaborador ? formatarDataCurta(colaborador.bi_validade) : "",
      nif: colaborador ? (colaborador.nif || "") : "",
      numero_seguranca_social: colaborador ? (colaborador.numero_seguranca_social || "") : "",
      inss_numero: colaborador ? (colaborador.numero_seguranca_social || "") : "",
      email_institucional: colaborador ? (colaborador.email_institucional || "") : "",
      email_pessoal: colaborador ? (colaborador.email_pessoal || "") : "",
      telefone: colaborador ? (colaborador.telefone || "") : "",
      data_nascimento: colaborador ? formatarDataCurta(colaborador.data_nascimento) : "",
      data_admissao: colaborador ? formatarDataCurta(colaborador.data_admissao) : "",
      data_desligamento: colaborador ? formatarDataCurta(colaborador.data_desligamento) : "",
      genero: colaborador ? (colaborador.genero || "") : "",
      estado_civil: colaborador ? (colaborador.estado_civil || "") : "",
      nacionalidade: colaborador ? (colaborador.nacionalidade || "") : "",
      habilitacoes: colaborador ? (colaborador.habilitacoes || "") : "",
      endereco: colaborador ? (colaborador.endereco || "") : "",
      cidade: colaborador ? (colaborador.cidade || "") : "",
      provincia: colaborador ? (colaborador.provincia || "") : "",
      banco: colaborador ? (colaborador.banco || "") : "",
      iban: colaborador ? (colaborador.iban || "") : "",
      conta_bancaria: colaborador ? (colaborador.conta_bancaria || "") : "",
      unidade_negocio: colaborador ? (colaborador.unidade_negocio || "") : "",
      unidade: unidade ? unidade.nome : (colaborador ? (colaborador.unidade_negocio || "") : ""),
      departamento: departamento ? departamento.nome : "",
      cargo: cargo ? (cargo.nome || "") : (contrato ? (contrato.funcao || "") : ""),
      funcao: contrato ? (contrato.funcao || "") : (cargo ? (cargo.nome || "") : ""),
      estado: colaborador ? (colaborador.estado || "") : "",
    },
    contrato: {
      numero: contrato ? (contrato.numero || "") : "",
      tipo: contrato ? (TIPOS_CONTRATO[contrato.tipo] || contrato.tipo || "") : "",
      tipo_contrato: contrato ? (TIPOS_CONTRATO[contrato.tipo] || contrato.tipo || "") : "",
      data_inicio: contrato ? formatarDataCurta(contrato.data_inicio) : "",
      data_admissao: contrato ? formatarDataCurta(contrato.data_inicio) : (colaborador ? formatarDataCurta(colaborador.data_admissao) : ""),
      data_fim: contrato ? formatarDataCurta(contrato.data_fim) : "",
      data_assinatura: contrato ? formatarDataCurta(contrato.data_assinatura) : "",
      salario_base: contrato ? formatarMoeda(contrato.salario_base) : "",
      salario_base_valor: contrato ? formatarMoeda(contrato.salario_base) : "",
      salario_base_extenso: contrato ? valorExtenso(contrato.salario_base) : "",
      subsidio_alimentacao: contrato ? formatarMoeda(contrato.subsidio_alimentacao) : "",
      subsidio_transporte: contrato ? formatarMoeda(contrato.subsidio_transporte) : "",
      moeda: contrato ? (contrato.moeda || "AOA") : "AOA",
      funcao: contrato ? (contrato.funcao || "") : (cargo ? (cargo.nome || "") : ""),
      local_trabalho: contrato ? (contrato.local_trabalho || "") : "",
      horario_trabalho: contrato ? (contrato.horario_trabalho || "") : "",
      estado: contrato ? (contrato.estado || "") : "",
    },
    documento: {
      seq: pad(seq, 4),
      numero: pad(seq, 4),
      ano: ano,
      referencia: referencia,
      revisao: versao,
      data_curta: formatarDataCurta(hoje),
      data_extenso: formatarDataExtenso(hoje),
      data_iso: hoje,
      hash_verificacao: opcoes.hash || "",
      numero_protocolo: referencia,
      tipo: template ? template.categoria : "",
      modelo: template ? template.nome : "",
      codigo: template ? template.codigo : "",
    },
    elaborador: {
      nome: utilizador.nome_completo || utilizador.username || "",
      matricula: utilizador.username || "",
      cargo: perfilNome || "",
      email: utilizador.email || "",
    },
    sistema: {
      data_hoje: formatarDataCurta(hoje),
      data_extenso: formatarDataExtenso(hoje),
      hora: pad(agora.getHours()) + ":" + pad(agora.getMinutes()),
      utilizador: utilizador.nome_completo || utilizador.username || "",
    },
    // Campos normalmente preenchidos no momento da emissao (ficam vazios se
    // nao forem indicados pelo utilizador).
    // Alias para quem escrever {{logo.empresa}} em vez de {{empresa.logo}}.
    logo: { empresa: organizacao ? (organizacao.logo_url || organizacao.logo || "") : "" },
    destinatario: { cargo: "", entidade: "", endereco: "", cidade_provincia: "" },
    aprovador: { nome: "", cargo: "", matricula: "" },
    homologador: { nome: "", cargo: "", matricula: "" },
    plano: {},
  };

  return { contexto: ctx, colaborador: colaborador, contrato: contrato, organizacao: organizacao, agora: agora, referencia: referencia, seq: seq, ano: ano };
};

var dadosPlano = function (dados) {
  dados = dados || {};
  var out = {};
  Object.keys(dados).forEach(function (k) {
    var path = String(k).toLowerCase();
    var partes = path.split(".");
    var actual = out;
    for (var i = 0; i < partes.length; i++) {
      if (i === partes.length - 1) actual[partes[i]] = dados[k];
      else {
        actual[partes[i]] = actual[partes[i]] || {};
        actual = actual[partes[i]];
      }
    }
  });
  return out;
};

var renderizarParte = function (html, contexto, dados, faltantes) {
  return String(html || "").replace(PLACEHOLDER_RE, function (todo, chave) {
    var caminho = String(chave).toLowerCase();
    var valor = resolverCaminho(contexto, caminho);
    var manual = resolverCaminho(dados || {}, caminho);
    if ((valor === undefined || valor === null || valor === "") && manual !== undefined && manual !== null) {
      valor = manual;
    }
    if (valor === undefined || valor === null || valor === "") {
      if (faltantes.indexOf(caminho) === -1) faltantes.push(caminho);
      return "";
    }
    // O logotipo da empresa nao e mostrado como URL em texto: e desenhado
    // como imagem para poder ser usado no cabecalho do documento.
    if (caminho === "empresa.logo" || caminho === "empresa.logotipo" || caminho === "logo.empresa") {
      var srcLogo = String(valor).trim();
      var altLogo = (contexto && contexto.empresa && contexto.empresa.nome) || "Logótipo";
      return '<img class="logo-empresa" src="' + escaparHtml(srcLogo) + '" alt="' + escaparHtml(altLogo) + '">';
    }
    return escaparHtml(valor);
  });
};

var cssDocumento = function (template) {
  var m = normalizarMargens(template.margens);
  var landscape = template.orientacao === "landscape";
  var largura = landscape ? "297mm" : "210mm";
  var altura = landscape ? "210mm" : "297mm";
  return "" +
    "@page { size: A4 " + (landscape ? "landscape" : "portrait") + "; margin: 0; }\n" +
    "* { box-sizing: border-box; }\n" +
    "html, body { margin: 0; padding: 0; background: #e5e7eb; color: #111111; font-family: Arial, Helvetica, sans-serif; }\n" +
    ".doc-page { width: " + largura + "; min-height: " + altura + "; margin: 0 auto; background: #ffffff; " +
    "padding: " + m.top + "mm " + m.right + "mm " + m.bottom + "mm " + m.left + "mm; position: relative; }\n" +
    ".doc-header { margin-bottom: 6mm; padding-bottom: 3mm; border-bottom: 0.3mm solid #999999; font-size: 8pt; line-height: 1.35; }\n" +
    ".doc-footer { margin-top: 8mm; padding-top: 3mm; border-top: 0.3mm solid #999999; font-size: 7.5pt; color: #444444; }\n" +
    ".doc-body { font-size: 11pt; line-height: 1.45; }\n" +
    ".doc-body h1 { font-size: 15pt; margin: 0 0 4mm; text-align: center; text-transform: uppercase; }\n" +
    ".doc-body h2 { font-size: 11.5pt; margin: 5mm 0 2mm; }\n" +
    ".doc-body p { margin: 0 0 3mm; }\n" +
    ".doc-body table { width: 100%; border-collapse: collapse; margin: 3mm 0; font-size: 9.5pt; }\n" +
    ".doc-body th, .doc-body td { border: 0.3mm solid #555555; padding: 2mm; vertical-align: top; }\n" +
    ".doc-body img, .doc-header img, .doc-footer img { max-width: 100%; height: auto; }\n" +
    ".doc-body .logo-empresa, .doc-header .logo-empresa, .doc-footer .logo-empresa { max-height: 25mm; width: auto; max-width: 100%; height: auto; }\n" +
    ".doc-body ul, .doc-body ol { margin: 0 0 3mm 5mm; padding: 0; }\n" +
    ".doc-body .assinaturas { display: flex; gap: 10mm; margin-top: 14mm; }\n" +
    ".doc-body .assinaturas > div { flex: 1; text-align: center; border-top: 0.3mm solid #333333; padding-top: 2mm; font-size: 9pt; }\n" +
    ".barra-impressao { position: sticky; top: 0; z-index: 10; display: flex; justify-content: flex-end; gap: 8px; padding: 8px 16px; background: #111827; }\n" +
    ".barra-impressao button { background: #ffffff; color: #111827; border: 0; border-radius: 6px; padding: 8px 14px; font-size: 13px; font-weight: 700; cursor: pointer; }\n" +
    ".barra-impressao span { color: #e5e7eb; font-size: 12px; align-self: center; margin-right: auto; }\n" +
    ".aviso-anulado { background: #fee2e2; color: #991b1b; text-align: center; font-weight: 700; padding: 6px; }\n" +
    "@media print { html, body { background: #ffffff; } .doc-page { margin: 0; } .barra-impressao { display: none; } }";
};

var montarHtmlFinal = function (template, contexto, dados, opcoes) {
  opcoes = opcoes || {};
  var faltantes = [];
  var cabecalho = renderizarParte(template.cabecalho_html, contexto, dados, faltantes);
  var corpo = renderizarParte(template.html, contexto, dados, faltantes);
  var rodape = renderizarParte(template.rodape_html, contexto, dados, faltantes);
  var barra = opcoes.mostrarBarra === false
    ? ""
    : "<div class=\"barra-impressao\"><span>" + escaparHtml(contexto.documento.referencia) +
      " — " + escaparHtml(template.nome || "") + "</span>" +
      "<button type=\"button\" onclick=\"window.print()\">Imprimir / Guardar PDF</button></div>";
  var aviso = opcoes.anulado ? "<div class=\"aviso-anulado\">DOCUMENTO ANULADO</div>" : "";

  return {
    html: "<!DOCTYPE html><html lang=\"pt\"><head><meta charset=\"utf-8\">" +
      "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
      "<title>" + escaparHtml(contexto.documento.referencia) + "</title>" +
      "<style>" + cssDocumento(template) + "</style></head><body>" + barra + aviso +
      "<div class=\"doc-page\">" +
      (cabecalho ? "<header class=\"doc-header\">" + cabecalho + "</header>" : "") +
      "<main class=\"doc-body\">" + corpo + "</main>" +
      (rodape ? "<footer class=\"doc-footer\">" + rodape + "</footer>" : "") +
      "</div></body></html>",
    faltantes: faltantes,
  };
};

// As imagens guardadas localmente em /uploads exigem autenticacao. No documento
// emitido (que e servido/impresso fora da sessao) sao convertidas para data URI,
// para o PDF ficar sempre com as imagens visiveis.
var MIME_IMAGEM = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};
var UPLOAD_DIR = path.join(__dirname, "..", "uploads");

var inlinarImagensLocais = function (html) {
  return String(html || "").replace(/(<img\b[^>]*\bsrc=["'])([^"']*\/uploads\/[^"']+)(["'])/gi, function (todo, antes, src, depois) {
    try {
      var semQuery = src.split("?")[0];
      var indice = semQuery.indexOf("/uploads/");
      var relativo = semQuery.slice(indice + "/uploads/".length).replace(/\.\./g, "");
      var caminho = path.join(UPLOAD_DIR, relativo);
      if (!fs.existsSync(caminho)) return todo;
      var conteudo = fs.readFileSync(caminho);
      var mime = MIME_IMAGEM[path.extname(caminho).toLowerCase()] || "image/png";
      return antes + "data:" + mime + ";base64," + conteudo.toString("base64") + depois;
    } catch (e) {
      return todo;
    }
  });
};

var proximoNumero = async function (templateId, ano, organizacaoId) {
  var where = { template_id: templateId, ano: ano };
  if (organizacaoId) where.organizacao_id = organizacaoId;
  var max = await DocumentoEmitido.max("numero_sequencial", { where: where });
  return (Number(max) || 0) + 1;
};

// Reserva do numero sequencial em definitivo. A linha da contagem fica
// bloqueada ate ao fim da transacao: dois pedidos simultaneos do mesmo
// modelo/ano recebem numeros diferentes. Se a tabela de contagem nao existir
// (base antiga), usa o maximo atual para nao bloquear a emissao.
var reservarNumero = async function (templateId, ano, organizacaoId) {
  var chave = [String(templateId), Number(ano) || new Date().getFullYear(), String(organizacaoId || "")];
  try {
    return await sequelize.transaction(async function (t) {
      await sequelize.query(
        "INSERT IGNORE INTO `documento_sequencias` " +
        "(`template_id`, `ano`, `organizacao_id`, `ultimo`, `createdAt`, `updatedAt`) " +
        "VALUES (?, ?, ?, 0, NOW(), NOW())",
        { replacements: chave, transaction: t }
      );
      var r = await sequelize.query(
        "SELECT `ultimo` FROM `documento_sequencias` " +
        "WHERE `template_id` = ? AND `ano` = ? AND `organizacao_id` = ? FOR UPDATE",
        { replacements: chave, transaction: t }
      );
      var linhas = Array.isArray(r[0]) ? r[0] : r;
      var actual = linhas && linhas.length ? Number(linhas[0].ultimo) || 0 : 0;
      var seguinte = actual + 1;
      await sequelize.query(
        "UPDATE `documento_sequencias` SET `ultimo` = ?, `updatedAt` = NOW() " +
        "WHERE `template_id` = ? AND `ano` = ? AND `organizacao_id` = ?",
        { replacements: [seguinte].concat(chave), transaction: t }
      );
      return seguinte;
    });
  } catch (e) {
    console.log(" Aviso: contagem sequencial atomica indisponivel:", e.message);
    return await proximoNumero(templateId, ano, organizacaoId);
  }
};

var referenciar = function (template, seq, ano) {
  return String(template.codigo || "DOC") + "-" + pad(seq, 4) + "/" + ano;
};

var DOCUMENTO_AUTO = [
  "seq", "numero", "ano", "referencia", "revisao", "data_curta", "data_extenso",
  "data_iso", "hash_verificacao", "numero_protocolo", "tipo", "modelo", "codigo",
];

var ehCampoManual = function (chave, baseContexto, variaveis) {
  if (variaveis && variaveis[chave]) return true;
  if (chave.indexOf("documento.") === 0) {
    return DOCUMENTO_AUTO.indexOf(chave.slice("documento.".length)) === -1;
  }
  if (/^(destinatario|aprovador|homologador|plano)\./.test(chave)) return true;
  return resolverCaminho(baseContexto, chave) === undefined;
};

var prepararRender = async function (req, template, corpo, opcoes) {
  corpo = corpo || {};
  var colaboradorId = corpo.colaborador_id || null;
  var dados = corpo.dados && typeof corpo.dados === "object" ? corpo.dados : {};
  var dadosAninhados = dadosPlano(dados);

  var ano = new Date().getFullYear();
  // opcoes.reservar: so na emissao o numero e reservado em definitivo. A
  // pre-visualizacao mostra apenas o proximo numero, sem o gastar.
  var seq;
  if (corpo.numero_sequencial) {
    seq = parseInt(corpo.numero_sequencial, 10);
  } else if (opcoes && opcoes.reservar) {
    seq = await reservarNumero(template.id, ano, req.organizacao_id);
  } else {
    seq = await proximoNumero(template.id, ano, req.organizacao_id);
  }
  var referencia = referenciar(template, seq, ano);
  var base = await construirContexto(req, template, colaboradorId, { seq: seq, ano: ano, referencia: referencia });
  var contexto = Object.assign({}, base.contexto);

  var variaveis = parseJson(template.variaveis, {});
  var manuais = todasAsVariaveis(template).filter(function (k) {
    return ehCampoManual(k, base.contexto, variaveis);
  }).map(function (k) {
    var valor = dados[k];
    if (valor === undefined || valor === null) {
      var actual = resolverCaminho(contexto, k);
      valor = actual === undefined || actual === null ? "" : actual;
    }
    return { chave: k, label: rotuloVariavel(k, variaveis), valor: valor };
  });

  // Campos manuais podem alimentar tambem destinatario/aprovador/plano.
  Object.keys(dadosAninhados).forEach(function (k) {
    contexto[k] = Object.assign({}, contexto[k] || {}, dadosAninhados[k]);
  });
  // Valores planos (ex.: documento.finalidade) entram diretamente no contexto.
  Object.keys(dados).forEach(function (k) {
    var path = String(k).toLowerCase();
    if (path.indexOf(".") === -1) return;
    var partes = path.split(".");
    var actual = contexto;
    for (var i = 0; i < partes.length - 1; i++) {
      actual[partes[i]] = actual[partes[i]] || {};
      actual = actual[partes[i]];
    }
    var ultimo = partes[partes.length - 1];
    if (actual[ultimo] === undefined || actual[ultimo] === null || actual[ultimo] === "" || String(actual[ultimo]).trim() === "") {
      actual[ultimo] = dados[k];
    }
  });

  var render = montarHtmlFinal(template, contexto, dados, { mostrarBarra: false });

  return {
    html: render.html,
    faltantes: render.faltantes,
    campos_manuais: manuais,
    contexto: contexto,
    colaborador: base.colaborador,
    referencia: referencia,
    seq: seq,
    ano: ano,
    dados: dados,
  };
};

// ==================== MODELOS ====================
var list = async function (req, res) {
  try {
    var where = {};
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var search = String(req.query.search || "").trim();
    if (search) {
      where[Op.or] = [
        { nome: { [Op.like]: "%" + search + "%" } },
        { codigo: { [Op.like]: "%" + search + "%" } },
        { descricao: { [Op.like]: "%" + search + "%" } },
      ];
    }
    if (req.query.categoria) where.categoria = req.query.categoria;
    if (req.query.ativo === "false") where.ativo = false;
    if (req.query.ativo === "true") where.ativo = true;

    var modelos = await DocumentoTemplate.findAll({
      where: where,
      order: [["updatedAt", "DESC"]],
    });
    return res.status(200).json({
      dados: modelos.map(templateJson),
      categorias: CATEGORIAS,
    });
  } catch (e) {
    return responderErro(res, e, "listar modelos");
  }
};

var get = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var modelo = await DocumentoTemplate.findOne({ where: where });
    if (!modelo) throw erro(404, "Modelo não encontrado");
    return res.status(200).json({
      dados: templateJson(modelo),
      variaveis: variaveisCatalogo(),
      categorias: CATEGORIAS,
    });
  } catch (e) {
    return responderErro(res, e, "obter modelo");
  }
};

var create = async function (req, res) {
  try {
    var dados = normalizarTemplate(req.body);
    var modelo = await DocumentoTemplate.create(Object.assign({}, dados, {
      organizacao_id: req.organizacao_id || null,
      criado_por: req.utilizador ? req.utilizador.id : null,
      atualizado_por: req.utilizador ? req.utilizador.id : null,
    }));
    await registarAtividade({
      req: req,
      accao: "modelo_documental_criado",
      modulo: "documentos_colaborador",
      entidade: "DocumentoTemplate",
      entidadeId: modelo.id,
      descricao: "Modelo documental «" + modelo.nome + "» (" + modelo.codigo + ") criado",
      visivelColaborador: false,
    });
    return res.status(201).json({ mensagem: "Modelo criado com sucesso", dados: templateJson(modelo) });
  } catch (e) {
    return responderErro(res, e, "criar modelo");
  }
};

var update = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var modelo = await DocumentoTemplate.findOne({ where: where });
    if (!modelo) throw erro(404, "Modelo não encontrado");

    var dados = normalizarTemplate(req.body);
    dados.versao = (modelo.versao || 1) + 1;
    dados.atualizado_por = req.utilizador ? req.utilizador.id : null;
    await modelo.update(dados);
    await registarAtividade({
      req: req,
      accao: "modelo_documental_atualizado",
      modulo: "documentos_colaborador",
      entidade: "DocumentoTemplate",
      entidadeId: modelo.id,
      descricao: "Modelo documental «" + modelo.nome + "» actualizado (versão " + modelo.versao + ")",
      visivelColaborador: false,
    });
    return res.status(200).json({ mensagem: "Modelo actualizado com sucesso", dados: templateJson(modelo) });
  } catch (e) {
    return responderErro(res, e, "actualizar modelo");
  }
};

var remove = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var modelo = await DocumentoTemplate.findOne({ where: where });
    if (!modelo) throw erro(404, "Modelo não encontrado");

    var emitidos = await DocumentoEmitido.count({ where: { template_id: modelo.id } });
    if (emitidos > 0) {
      throw erro(400, "Este modelo já tem documentos emitidos. Desative-o em vez de apagar, para manter o histórico.");
    }
    await modelo.destroy();
    await registarAtividade({
      req: req,
      accao: "modelo_documental_removido",
      modulo: "documentos_colaborador",
      entidade: "DocumentoTemplate",
      entidadeId: req.params.id,
      descricao: "Modelo documental «" + modelo.nome + "» removido",
      visivelColaborador: false,
    });
    return res.status(200).json({ mensagem: "Modelo removido com sucesso" });
  } catch (e) {
    return responderErro(res, e, "remover modelo");
  }
};

var duplicar = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var modelo = await DocumentoTemplate.findOne({ where: where });
    if (!modelo) throw erro(404, "Modelo não encontrado");

    var sufixo = "COPIA";
    var baseCodigo = String(modelo.codigo || "DOC").slice(0, 30).replace(/-+$/g, "");
    var novoCodigo = baseCodigo + "-" + sufixo;
    var existente = await DocumentoTemplate.count({
      where: { organizacao_id: modelo.organizacao_id, codigo: novoCodigo },
    });
    if (existente > 0) novoCodigo = baseCodigo + "-COPIA-" + Date.now().toString(36).toUpperCase().slice(-4);

    var copia = await DocumentoTemplate.create({
      organizacao_id: modelo.organizacao_id,
      nome: String(modelo.nome).slice(0, 150) + " (cópia)",
      codigo: novoCodigo,
      categoria: modelo.categoria,
      descricao: modelo.descricao,
      html: modelo.html,
      cabecalho_html: modelo.cabecalho_html,
      rodape_html: modelo.rodape_html,
      margens: modelo.margens,
      papel: modelo.papel,
      orientacao: modelo.orientacao,
      variaveis: modelo.variaveis,
      ativo: false,
      versao: 1,
      criado_por: req.utilizador ? req.utilizador.id : null,
      atualizado_por: req.utilizador ? req.utilizador.id : null,
    });
    return res.status(201).json({ mensagem: "Modelo duplicado", dados: templateJson(copia) });
  } catch (e) {
    return responderErro(res, e, "duplicar modelo");
  }
};

var preview = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var modelo = await DocumentoTemplate.findOne({ where: where });
    if (!modelo) throw erro(404, "Modelo não encontrado");

    var r = await prepararRender(req, modelo, req.body);
    return res.status(200).json({
      dados: {
        html: inlinarImagensLocais(r.html),
        faltantes: r.faltantes,
        campos_manuais: r.campos_manuais,
        referencia: r.referencia,
        numero_sequencial: r.seq,
        ano: r.ano,
        contexto: r.contexto,
      },
    });
  } catch (e) {
    return responderErro(res, e, "pré-visualizar modelo");
  }
};

var emitir = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var modelo = await DocumentoTemplate.findOne({ where: where });
    if (!modelo) throw erro(404, "Modelo não encontrado");

    var r = await prepararRender(req, modelo, req.body, { reservar: true });
    var agora = new Date();
    var utilizadorId = req.utilizador ? req.utilizador.id : null;

    var emitido = await DocumentoEmitido.create({
      organizacao_id: req.organizacao_id || null,
      template_id: modelo.id,
      template_nome: modelo.nome,
      template_codigo: modelo.codigo,
      categoria: modelo.categoria,
      colaborador_id: r.colaborador ? r.colaborador.id : null,
      colaborador_nome: r.colaborador ? r.colaborador.nome_completo : null,
      numero_sequencial: r.seq,
      ano: r.ano,
      referencia: r.referencia,
      dados: JSON.stringify(r.dados),
      html: r.html,
      estado: "emitido",
      emitido_por: utilizadorId,
      emitido_em: agora,
    });

    var hash = crypto.createHash("sha256")
      .update(String(emitido.id) + "|" + r.referencia + "|" + agora.toISOString())
      .digest("hex").toUpperCase().slice(0, 16);
    var final = await prepararRender(req, modelo, Object.assign({}, req.body, { numero_sequencial: r.seq }));
    var contextoComHash = Object.assign({}, final.contexto, {
      documento: Object.assign({}, final.contexto.documento, { hash_verificacao: hash }),
    });
    var htmlFinal = inlinarImagensLocais(montarHtmlFinal(modelo, contextoComHash, final.dados, { mostrarBarra: false }).html);

    await emitido.update({ hash_verificacao: hash, html: htmlFinal });

    var anexoId = null;
    if (r.colaborador) {
      var hoje = agora.getFullYear() + "-" + pad(agora.getMonth() + 1) + "-" + pad(agora.getDate());
      var anexo = await ColaboradorDocumento.create({
        colaborador_id: r.colaborador.id,
        organizacao_id: r.colaborador.organizacao_id || req.organizacao_id || null,
        categoria: "outro",
        tipo_documento: modelo.nome,
        descricao: "Emitido do modelo " + modelo.codigo + " (" + r.referencia + ")",
        ficheiro_url: "/api/documentos/emitidos/" + emitido.id + "/ficheiro",
        ficheiro_nome: r.referencia.replace(/[^A-Za-z0-9._-]/g, "-") + ".html",
        ficheiro_tipo: "text/html",
        ficheiro_tamanho: Buffer.byteLength(htmlFinal, "utf8"),
        data_emissao: hoje,
        estado: "Validado",
        carregado_por: utilizadorId,
        carregado_em: agora,
        validado_por: utilizadorId,
        validado_em: agora,
        permite_download: true,
      });
      anexoId = anexo.id;
      await emitido.update({ colaborador_documento_id: anexoId });
      await ColaboradorDocumentoEvento.create({
        documento_id: anexo.id,
        colaborador_id: r.colaborador.id,
        organizacao_id: anexo.organizacao_id,
        acao: "carregado",
        estado_novo: "Validado",
        ficheiro_url: anexo.ficheiro_url,
        ficheiro_nome: anexo.ficheiro_nome,
        utilizador_id: utilizadorId,
      }).catch(function () {});
    }

    await registarAtividade({
      req: req,
      accao: "documento_emitido",
      modulo: "documentos_colaborador",
      entidade: "DocumentoEmitido",
      entidadeId: emitido.id,
      colaboradorId: r.colaborador ? r.colaborador.id : null,
      descricao: "Documento «" + modelo.nome + "» emitido com a referência " + r.referencia +
        (r.colaborador ? " para " + r.colaborador.nome_completo : ""),
      descricaoPublica: "Foi emitido um documento seu: " + modelo.nome + " (" + r.referencia + ")",
    });

    return res.status(201).json({
      mensagem: "Documento emitido com sucesso",
      dados: {
        id: emitido.id,
        referencia: r.referencia,
        numero_sequencial: r.seq,
        ano: r.ano,
        hash_verificacao: hash,
        html: htmlFinal,
        colaborador_id: r.colaborador ? r.colaborador.id : null,
        colaborador_documento_id: anexoId,
        faltantes: final.faltantes,
      },
    });
  } catch (e) {
    return responderErro(res, e, "emitir documento");
  }
};

// ==================== EMITIDOS ====================
var listarEmitidos = async function (req, res) {
  try {
    var where = {};
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    if (req.query.template_id) where.template_id = req.query.template_id;
    if (req.query.colaborador_id) where.colaborador_id = req.query.colaborador_id;
    if (req.query.estado) where.estado = req.query.estado;
    var search = String(req.query.search || "").trim();
    if (search) {
      where[Op.or] = [
        { referencia: { [Op.like]: "%" + search + "%" } },
        { colaborador_nome: { [Op.like]: "%" + search + "%" } },
        { template_nome: { [Op.like]: "%" + search + "%" } },
      ];
    }

    var pagina = Math.max(parseInt(req.query.page || "1", 10) || 1, 1);
    var limite = Math.min(Math.max(parseInt(req.query.limit || "20", 10) || 20, 1), 100);
    var resultado = await DocumentoEmitido.findAndCountAll({
      where: where,
      attributes: { exclude: ["html"] },
      order: [["emitido_em", "DESC"]],
      limit: limite,
      offset: (pagina - 1) * limite,
    });

    var ids = [];
    resultado.rows.forEach(function (r) { if (r.emitido_por) ids.push(r.emitido_por); });
    var nomes = {};
    if (ids.length) {
      var utilizadores = await Utilizador.findAll({ where: { id: ids }, attributes: ["id", "nome_completo", "username"] });
      utilizadores.forEach(function (u) { nomes[u.id] = u.nome_completo || u.username; });
    }

    return res.status(200).json({
      dados: resultado.rows.map(function (r) {
        var o = r.toJSON();
        o.emitido_por_nome = r.emitido_por ? (nomes[r.emitido_por] || "Utilizador") : null;
        return o;
      }),
      paginacao: {
        total: resultado.count,
        pagina: pagina,
        limite: limite,
        total_paginas: Math.max(Math.ceil((resultado.count || 0) / limite), 1),
      },
    });
  } catch (e) {
    return responderErro(res, e, "listar emitidos");
  }
};

var getEmitido = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var emitido = await DocumentoEmitido.findOne({ where: where });
    if (!emitido) throw erro(404, "Documento emitido não encontrado");

    var o = emitido.toJSON();
    o.dados = parseJson(o.dados, {});
    return res.status(200).json({ dados: o });
  } catch (e) {
    return responderErro(res, e, "obter emitido");
  }
};

var ficheiroEmitido = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var emitido = await DocumentoEmitido.findOne({ where: where });
    if (!emitido) throw erro(404, "Documento emitido não encontrado");

    var html = emitido.html || "<p>Documento sem conteúdo.</p>";
    if (emitido.estado === "anulado") {
      html = html.replace("<body>", "<body><div class=\"aviso-anulado\">DOCUMENTO ANULADO</div>");
    }
    var nome = String(emitido.referencia || "documento").replace(/[^A-Za-z0-9._-]/g, "-") + ".html";
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Disposition", "inline; filename*=UTF-8''" + encodeURIComponent(nome));
    res.setHeader("Cache-Control", "private, no-store");
    return res.send(html);
  } catch (e) {
    return responderErro(res, e, "servir emitido");
  }
};

var anular = async function (req, res) {
  try {
    var where = { id: req.params.id };
    if (req.organizacao_id) where.organizacao_id = req.organizacao_id;
    var emitido = await DocumentoEmitido.findOne({ where: where });
    if (!emitido) throw erro(404, "Documento emitido não encontrado");
    if (emitido.estado === "anulado") throw erro(400, "Este documento já está anulado");

    var motivo = texto(req.body && (req.body.motivo || req.body.motivo_anulacao), 2000);
    if (!motivo) throw erro(400, "Indique o motivo da anulação");

    await emitido.update({
      estado: "anulado",
      anulado_por: req.utilizador ? req.utilizador.id : null,
      anulado_em: new Date(),
      motivo_anulacao: motivo,
    });

    if (emitido.colaborador_documento_id) {
      await ColaboradorDocumento.destroy({ where: { id: emitido.colaborador_documento_id } }).catch(function () {});
      await emitido.update({ colaborador_documento_id: null });
    }

    await registarAtividade({
      req: req,
      accao: "documento_emitido_anulado",
      modulo: "documentos_colaborador",
      entidade: "DocumentoEmitido",
      entidadeId: emitido.id,
      colaboradorId: emitido.colaborador_id,
      descricao: "Documento emitido " + emitido.referencia + " anulado. Motivo: " + motivo,
      descricaoPublica: "O documento " + emitido.referencia + " foi anulado",
    });

    return res.status(200).json({ mensagem: "Documento anulado com sucesso" });
  } catch (e) {
    return responderErro(res, e, "anular emitido");
  }
};

// ==================== CATALOGO DE VARIAVEIS ====================
var variaveisCatalogo = function () {
  return [
    {
      grupo: "Empresa",
      itens: [
        { chave: "empresa.nome", label: "Nome da empresa", exemplo: "KAMATAMBU, Lda." },
        { chave: "empresa.nome_curto", label: "Nome curto", exemplo: "KAMATAMBU" },
        { chave: "empresa.nome_grupo", label: "Nome do grupo", exemplo: "Grupo KAMATAMBU" },
        { chave: "empresa.nif", label: "NIF", exemplo: "500000000" },
        { chave: "empresa.endereco", label: "Endereço", exemplo: "Rua ..., Luanda" },
        { chave: "empresa.cidade", label: "Cidade", exemplo: "Luanda" },
        { chave: "empresa.provincia", label: "Província", exemplo: "Luanda" },
        { chave: "empresa.telefone", label: "Telefone", exemplo: "+244 ..." },
        { chave: "empresa.email", label: "E-mail", exemplo: "geral@empresa.ao" },
        { chave: "empresa.website", label: "Website", exemplo: "https://..." },
        { chave: "empresa.logo", label: "Logótipo da empresa (imagem)", exemplo: "insere o logótipo configurado" },
        { chave: "empresa.logo_url", label: "URL do logótipo", exemplo: "https://..." },
      ],
    },
    {
      grupo: "Unidade e departamento",
      itens: [
        { chave: "unidade.nome", label: "Unidade", exemplo: "Sede - Luanda" },
        { chave: "unidade.codigo", label: "Código da unidade", exemplo: "LUA" },
        { chave: "departamento.nome", label: "Departamento", exemplo: "Recursos Humanos" },
        { chave: "departamento.nome_completo", label: "Departamento (completo)", exemplo: "Recursos Humanos" },
        { chave: "departamento.codigo", label: "Código do departamento", exemplo: "RH" },
        { chave: "departamento.responsavel", label: "Responsável do departamento", exemplo: "..." },
      ],
    },
    {
      grupo: "Colaborador",
      itens: [
        { chave: "colaborador.nome_completo", label: "Nome completo", exemplo: "João Silva" },
        { chave: "colaborador.numero_colaborador", label: "N.º de colaborador", exemplo: "COL-00001" },
        { chave: "colaborador.matricula", label: "Matrícula", exemplo: "COL-00001" },
        { chave: "colaborador.bi", label: "N.º do BI", exemplo: "000000000LA000" },
        { chave: "colaborador.nif", label: "NIF", exemplo: "000000000" },
        { chave: "colaborador.numero_seguranca_social", label: "N.º do INSS", exemplo: "000000000" },
        { chave: "colaborador.cargo", label: "Cargo", exemplo: "Técnico de RH" },
        { chave: "colaborador.departamento", label: "Departamento", exemplo: "Recursos Humanos" },
        { chave: "colaborador.unidade", label: "Unidade", exemplo: "Sede - Luanda" },
        { chave: "colaborador.data_admissao", label: "Data de admissão", exemplo: "15/01/2024" },
        { chave: "colaborador.email_institucional", label: "E-mail institucional", exemplo: "..." },
        { chave: "colaborador.telefone", label: "Telefone", exemplo: "+244 ..." },
        { chave: "colaborador.endereco", label: "Endereço", exemplo: "..." },
        { chave: "colaborador.cidade", label: "Cidade", exemplo: "Luanda" },
        { chave: "colaborador.provincia", label: "Província", exemplo: "Luanda" },
        { chave: "colaborador.estado", label: "Estado", exemplo: "Activo" },
        { chave: "colaborador.iban", label: "IBAN", exemplo: "AO06..." },
        { chave: "colaborador.banco", label: "Banco", exemplo: "..." },
      ],
    },
    {
      grupo: "Contrato",
      itens: [
        { chave: "contrato.numero", label: "N.º do contrato", exemplo: "CTR-0001" },
        { chave: "contrato.tipo_contrato", label: "Tipo de contrato", exemplo: "contrato de trabalho a prazo indeterminado" },
        { chave: "contrato.data_inicio", label: "Início do contrato", exemplo: "15/01/2024" },
        { chave: "contrato.data_fim", label: "Fim do contrato", exemplo: "—" },
        { chave: "contrato.salario_base", label: "Salário base", exemplo: "520.000,00" },
        { chave: "contrato.salario_base_valor", label: "Salário base (valor)", exemplo: "520.000,00" },
        { chave: "contrato.salario_base_extenso", label: "Salário por extenso", exemplo: "quinhentos e vinte mil kwanzas" },
        { chave: "contrato.subsidio_alimentacao", label: "Subsídio de alimentação", exemplo: "..." },
        { chave: "contrato.subsidio_transporte", label: "Subsídio de transporte", exemplo: "..." },
        { chave: "contrato.funcao", label: "Função", exemplo: "Técnico de RH" },
        { chave: "contrato.local_trabalho", label: "Local de trabalho", exemplo: "Luanda" },
        { chave: "contrato.horario_trabalho", label: "Horário", exemplo: "08:00 - 16:00" },
      ],
    },
    {
      grupo: "Documento (automático)",
      itens: [
        { chave: "documento.seq", label: "Número sequencial", exemplo: "0001" },
        { chave: "documento.ano", label: "Ano", exemplo: "2026" },
        { chave: "documento.referencia", label: "Referência completa", exemplo: "RH-DEC-0001/2026" },
        { chave: "documento.numero_protocolo", label: "N.º de protocolo", exemplo: "RH-OF-0001/2026" },
        { chave: "documento.revisao", label: "Revisão", exemplo: "01" },
        { chave: "documento.data_curta", label: "Data (curta)", exemplo: "13/12/2026" },
        { chave: "documento.data_extenso", label: "Data (extenso)", exemplo: "13 de Dezembro de 2026" },
        { chave: "documento.hash_verificacao", label: "Código de verificação", exemplo: "A1B2C3D4E5F6" },
      ],
    },
    {
      grupo: "Documento (preencher na emissão)",
      itens: [
        { chave: "documento.assunto", label: "Assunto", exemplo: "Pedido de declaração" },
        { chave: "documento.corpo_texto", label: "Corpo / teor", exemplo: "..." },
        { chave: "documento.paragrafo_complementar", label: "Parágrafo complementar", exemplo: "..." },
        { chave: "documento.finalidade", label: "Finalidade", exemplo: "efeitos bancários" },
        { chave: "documento.validade_dias", label: "Validade (dias)", exemplo: "30" },
        { chave: "documento.data_validade", label: "Data de validade", exemplo: "12/01/2027" },
        { chave: "documento.publico_alvo", label: "Público-alvo", exemplo: "Todos os colaboradores" },
        { chave: "documento.data_vigencia", label: "Vigência", exemplo: "13/12/2026" },
        { chave: "documento.ref_externa", label: "Referência externa", exemplo: "V/Ref.ª ..." },
        { chave: "destinatario.cargo", label: "Cargo do destinatário", exemplo: "Exmo.(a) Senhor(a) Director(a)" },
        { chave: "destinatario.entidade", label: "Entidade do destinatário", exemplo: "Banco ..." },
        { chave: "destinatario.endereco", label: "Endereço do destinatário", exemplo: "Rua ..." },
        { chave: "destinatario.cidade_provincia", label: "Cidade/Província do destinatário", exemplo: "Luanda" },
        { chave: "aprovador.nome", label: "Nome do aprovador", exemplo: "..." },
        { chave: "aprovador.cargo", label: "Cargo do aprovador", exemplo: "Director(a) de RH" },
        { chave: "aprovador.matricula", label: "Matrícula do aprovador", exemplo: "..." },
        { chave: "homologador.nome", label: "Nome do homologador", exemplo: "..." },
        { chave: "homologador.cargo", label: "Cargo do homologador", exemplo: "Director(a) Geral" },
        { chave: "homologador.matricula", label: "Matrícula do homologador", exemplo: "..." },
      ],
    },
    {
      grupo: "Sistema",
      itens: [
        { chave: "elaborador.nome", label: "Nome de quem emite", exemplo: "..." },
        { chave: "elaborador.matricula", label: "Matrícula de quem emite", exemplo: "..." },
        { chave: "elaborador.cargo", label: "Cargo de quem emite", exemplo: "..." },
        { chave: "sistema.data_hoje", label: "Data de hoje", exemplo: "13/12/2026" },
        { chave: "sistema.hora", label: "Hora", exemplo: "14:30" },
      ],
    },
  ];
};

var variaveis = function (req, res) {
  return res.status(200).json({ dados: variaveisCatalogo(), categorias: CATEGORIAS });
};

// ==================== MODELOS BASE ====================
var CABECALHO_BASE = "<div style=\"text-align:center\">\n" +
  "<div style=\"font-size:14pt;font-weight:bold\">{{empresa.nome}}</div>\n" +
  "<div>{{unidade.codigo}} | {{departamento.nome}} · GESTÃO DE PESSOAS</div>\n" +
  "<div>REF.: {{documento.referencia}} · Emissão: {{documento.data_curta}} · Rev.: {{documento.revisao}}</div>\n" +
  "</div>";

var RODAPE_BASE = "<div>Documento emitido pelo sistema KAM-R.H 1.0 — {{empresa.nome}} · {{documento.referencia}} · Código de verificação: {{documento.hash_verificacao}}</div>";

var MODELOS_BASE = [
  {
    nome: "Declaração de Trabalho",
    codigo: "RH-DEC",
    categoria: "declaracao",
    descricao: "Declaração de serviço e vínculo laboral para fins bancários, consulares ou institucionais.",
    html: "<h1>Declaração de Serviço e Vínculo Laboral</h1>\n" +
      "<h2>1. Identificação da entidade empregadora e do colaborador</h2>\n" +
      "<p><strong>Entidade empregadora:</strong> {{empresa.nome}} — <strong>NIF:</strong> {{empresa.nif}}</p>\n" +
      "<p><strong>Nome completo:</strong> {{colaborador.nome_completo}} — <strong>N.º mecanográfico:</strong> {{colaborador.numero_colaborador}}</p>\n" +
      "<p><strong>Bilhete de Identidade:</strong> {{colaborador.bi}} — <strong>NIF / INSS:</strong> {{colaborador.nif}} / {{colaborador.numero_seguranca_social}}</p>\n" +
      "<p><strong>Cargo:</strong> {{colaborador.cargo}} — <strong>Departamento / Unidade:</strong> {{colaborador.departamento}} ({{unidade.codigo}})</p>\n" +
      "<h2>2. Texto declarativo oficial</h2>\n" +
      "<p>Para os devidos efeitos e a pedido do(a) interessado(a), a {{empresa.nome}}, pessoa coletiva com o NIF n.º {{empresa.nif}}, com sede em {{empresa.endereco}}, declara que o(a) Senhor(a) <strong>{{colaborador.nome_completo}}</strong>, acima devidamente identificado(a), é colaborador(a) efetivo(a) desta instituição desde {{contrato.data_admissao}}, sob regime de {{contrato.tipo_contrato}}.</p>\n" +
      "<p>Mais se declara que exerce atualmente a função de {{colaborador.cargo}}, afeto(a) ao departamento de {{colaborador.departamento}}, auferindo uma remuneração base mensal ilíquida de {{contrato.salario_base}} Kz ({{contrato.salario_base_extenso}}), sujeita aos descontos legais em vigor na República de Angola.</p>\n" +
      "<p>A presente declaração destina-se exclusivamente para efeitos de <strong>{{documento.finalidade}}</strong> e tem a validade improrrogável de {{documento.validade_dias}} dias a contar da data da sua emissão.</p>\n" +
      "<p>Por ser verdade e me ter sido solicitado, mandei passar a presente declaração que vai por mim assinada e autenticada com o carimbo a óleo em uso nesta instituição.</p>\n" +
      "<p>{{empresa.cidade}}, aos {{documento.data_extenso}}.</p>\n" +
      "<p><strong>Código de validação:</strong> {{documento.hash_verificacao}} — Documento emitido eletronicamente. Qualquer rasura ou alteração invalida o presente documento.</p>\n" +
      "<div class=\"assinaturas\">\n<div>{{elaborador.nome}}<br>Conferido por: Recursos Humanos<br>({{elaborador.matricula}})<br>{{documento.data_curta}}</div>\n<div>{{aprovador.nome}}<br>{{aprovador.cargo}}<br>({{aprovador.matricula}})<br>Homologado em {{documento.data_curta}}</div>\n</div>",
    variaveis: {
      "documento.finalidade": "Finalidade",
      "documento.validade_dias": "Validade (dias)",
      "aprovador.nome": "Nome do aprovador",
      "aprovador.cargo": "Cargo do aprovador",
      "aprovador.matricula": "Matrícula do aprovador",
    },
  },
  {
    nome: "Ofício Institucional",
    codigo: "RH-OF",
    categoria: "oficio",
    descricao: "Comunicação externa formal com controlo de protocolo, destinatário institucional e assunto.",
    html: "<h1>Ofício Institucional</h1>\n" +
      "<p><strong>Exmo.(a) Senhor(a)</strong><br>{{destinatario.cargo}}<br>{{destinatario.entidade}}<br>{{destinatario.endereco}} · {{destinatario.cidade_provincia}}</p>\n" +
      "<p><strong>N/Ref.ª:</strong> {{documento.numero_protocolo}} — <strong>V/Ref.ª:</strong> {{documento.ref_externa}}</p>\n" +
      "<p><strong>Local e Data:</strong> {{empresa.cidade}}, {{documento.data_extenso}}</p>\n" +
      "<h2>1. Assunto e objeto da comunicação</h2>\n" +
      "<p><strong>Assunto:</strong> {{documento.assunto}}</p>\n" +
      "<h2>2. Teor do expediente oficial</h2>\n" +
      "<p>Excelentíssimo(a) Senhor(a),</p>\n" +
      "<p>Com os nossos melhores cumprimentos, serve o presente expediente para {{documento.corpo_texto}}.</p>\n" +
      "<p>{{documento.paragrafo_complementar}}</p>\n" +
      "<p>Sem outro assunto de momento, reiteramos a nossa elevada estima e consideração institucional, permanecendo ao inteiro dispor de V. Ex.ª para quaisquer esclarecimentos adicionais.</p>\n" +
      "<p>Atentamente,</p>\n" +
      "<div class=\"assinaturas\">\n<div>{{elaborador.nome}}<br>Técnico(a) de R.H. ({{elaborador.matricula}})<br>Elaborado em {{documento.data_curta}}</div>\n<div>{{aprovador.nome}}<br>{{aprovador.cargo}}<br>({{aprovador.matricula}})<br>Assinado em {{documento.data_curta}}</div>\n</div>\n" +
      "<p style=\"font-size:8pt\">CONTROLO DE PROTOCOLO: este ofício só possui validade institucional quando registado no livro de saída com número sequencial ativo. A 2.ª via carimbada pelo destinatário deve ser digitalizada e anexada ao registo {{documento.numero_protocolo}} no prazo máximo de 48 horas.</p>",
    variaveis: {
      "destinatario.cargo": "Cargo do destinatário",
      "destinatario.entidade": "Entidade",
      "destinatario.endereco": "Endereço",
      "destinatario.cidade_provincia": "Cidade/Província",
      "documento.ref_externa": "Referência externa",
      "documento.assunto": "Assunto",
      "documento.corpo_texto": "Corpo do ofício",
      "documento.paragrafo_complementar": "Parágrafo complementar",
      "aprovador.nome": "Nome do aprovador",
      "aprovador.cargo": "Cargo do aprovador",
      "aprovador.matricula": "Matrícula do aprovador",
    },
  },
  {
    nome: "Comunicado Interno",
    codigo: "RH-COM",
    categoria: "comunicado",
    descricao: "Norma de divulgação interna com público-alvo, prazos e diretrizes operacionais.",
    html: "<h1>Comunicado Interno</h1>\n" +
      "<p><strong>Emissor:</strong> Direção de Recursos Humanos ({{unidade.codigo}})<br><strong>Público-alvo:</strong> {{documento.publico_alvo}}<br><strong>Vigência / efeitos:</strong> {{documento.data_vigencia}}</p>\n" +
      "<h2>1. Objeto do comunicado</h2>\n" +
      "<p><strong>Assunto:</strong> {{documento.assunto}}</p>\n" +
      "<p>{{documento.corpo_texto}}</p>\n" +
      "<h2>2. Diretrizes operacionais e cronograma</h2>\n" +
      "<table><thead><tr><th>Eixo / área</th><th>Orientação obrigatória e procedimento</th><th>Prazo / responsável</th></tr></thead><tbody>\n" +
      "<tr><td>1. Âmbito geral</td><td>{{documento.diretriz_1}}</td><td>{{documento.prazo_1}}</td></tr>\n" +
      "<tr><td>2. Procedimento R.H.</td><td>{{documento.diretriz_2}}</td><td>{{documento.prazo_2}}</td></tr>\n" +
      "<tr><td>3. Exceções e suporte</td><td>{{documento.diretriz_3}}</td><td>{{documento.prazo_3}}</td></tr>\n" +
      "</tbody></table>\n" +
      "<p style=\"font-size:9pt\">OBRIGATORIEDADE DE LEITURA: o presente comunicado entra em vigor na data da sua publicação. Todos os colaboradores abrangidos devem registar a confirmação de leitura no Portal do Colaborador no prazo de 48 horas, não podendo ser alegado desconhecimento das diretrizes acima.</p>\n" +
      "<div class=\"assinaturas\">\n<div>{{elaborador.nome}}<br>Gestão Documental R.H. ({{elaborador.matricula}})<br>Publicado em {{documento.data_curta}}</div>\n<div>{{aprovador.nome}}<br>{{aprovador.cargo}}<br>({{aprovador.matricula}})<br>Aprovado em {{documento.data_curta}}</div>\n</div>",
    variaveis: {
      "documento.publico_alvo": "Público-alvo",
      "documento.data_vigencia": "Vigência",
      "documento.assunto": "Assunto",
      "documento.corpo_texto": "Corpo do comunicado",
      "documento.diretriz_1": "Diretriz 1",
      "documento.prazo_1": "Prazo 1",
      "documento.diretriz_2": "Diretriz 2",
      "documento.prazo_2": "Prazo 2",
      "documento.diretriz_3": "Diretriz 3",
      "documento.prazo_3": "Prazo 3",
      "aprovador.nome": "Nome do aprovador",
      "aprovador.cargo": "Cargo do aprovador",
      "aprovador.matricula": "Matrícula do aprovador",
    },
  },
];

var criarModelosBase = async function (req, res) {
  try {
    var criados = 0;
    for (var i = 0; i < MODELOS_BASE.length; i++) {
      var base = MODELOS_BASE[i];
      var existente = await DocumentoTemplate.findOne({
        where: { organizacao_id: req.organizacao_id || null, codigo: base.codigo },
      });
      if (existente) continue;
      await DocumentoTemplate.create({
        organizacao_id: req.organizacao_id || null,
        nome: base.nome,
        codigo: base.codigo,
        categoria: base.categoria,
        descricao: base.descricao,
        html: base.html,
        cabecalho_html: CABECALHO_BASE,
        rodape_html: RODAPE_BASE,
        margens: JSON.stringify({ top: 25, right: 20, bottom: 20, left: 20 }),
        papel: "A4",
        orientacao: "portrait",
        variaveis: JSON.stringify(base.variaveis || {}),
        ativo: true,
        versao: 1,
        criado_por: req.utilizador ? req.utilizador.id : null,
        atualizado_por: req.utilizador ? req.utilizador.id : null,
      });
      criados++;
    }
    return res.status(201).json({
      mensagem: criados > 0 ? criados + " modelo(s) base criado(s)" : "Os modelos base já existem",
      criados: criados,
    });
  } catch (e) {
    return responderErro(res, e, "criar modelos base");
  }
};

module.exports = {
  CATEGORIAS,
  list,
  get,
  create,
  update,
  remove,
  duplicar,
  preview,
  emitir,
  listarEmitidos,
  getEmitido,
  ficheiroEmitido,
  anular,
  variaveis,
  criarModelosBase,
  normalizarTemplate,
  construirContexto,
  prepararRender,
  variaveisCatalogo,
};
