var path = require("path");
var { Colaborador, ColaboradorDocumento, ColaboradorDocumentoEvento, DocumentoEmitido, Utilizador } = require("../models");
var { lerBufferDeUrl, nomeDeReferencia, responderComFicheiro } = require("../helpers/ficheiros");
var { fundirPermissoes, perfisUtilizador, temPermissao } = require("../protect/rbac");
var { registarAtividade } = require("../helpers/atividade");

// Categorias do modulo de Gestao Documental (agrupadas por pastas).
// Mantem compatibilidade com categorias antigas (fotografia/curriculo/bi/certificado/contrato/outro).
var GRUPOS_DOCUMENTAIS = [
  { chave: "identificacao_admissao", label: "Identifica??o e Admiss?o", categorias: ["fotografia", "bi", "nif", "numero_inss", "certificado_habilitacoes", "registo_criminal", "curriculo", "passaporte", "visto_trabalho", "carta_conducao", "exame_medico"] },
  { chave: "contratual", label: "Contratual", categorias: ["contrato", "adenda_contrato", "termo_confidencialidade", "descricao_funcoes"] },
  { chave: "assiduidade_ferias", label: "Assiduidade e F?rias", categorias: ["mapa_ferias", "pedido_dispensa", "justificacao_falta", "atestado_medico"] },
  { chave: "salarial_fiscal", label: "Processamento Salarial e Fiscal", categorias: ["recibo_vencimento", "comprovativo_irt", "mapa_inss"] },
  { chave: "avaliacao_formacao", label: "Avalia??o e Forma??o", categorias: ["avaliacao_desempenho", "certificado_formacao", "registo_disciplinar"] },
  { chave: "desvinculacao", label: "Desvincula??o", categorias: ["carta_demissao", "termo_quitacao", "certificado_trabalho", "declaracao_inss"] },
];

var CATEGORIA_LABEL = {
  fotografia: "Fotografia",
  bi: "Bilhete de Identidade (BI)",
  nif: "NIF",
  numero_inss: "N?mero do INSS",
  certificado_habilitacoes: "Certificado de Habilita??es",
  registo_criminal: "Registo Criminal",
  curriculo: "Curr?culo (CV)",
  passaporte: "Passaporte",
  visto_trabalho: "Visto de Trabalho",
  carta_conducao: "Carta de Condu??o",
  exame_medico: "Exame M?dico Peri?dico",
  contrato: "Contrato de Trabalho Assinado",
  adenda_contrato: "Adenda Contratual",
  termo_confidencialidade: "Termo de Confidencialidade",
  descricao_funcoes: "Descri??o de Fun??es",
  mapa_ferias: "Mapa de F?rias",
  pedido_dispensa: "Pedido de Dispensa",
  justificacao_falta: "Justifica??o de Falta",
  atestado_medico: "Atestado M?dico",
  recibo_vencimento: "Recibo de Vencimento",
  comprovativo_irt: "Comprovativo de Entrega do IRT",
  mapa_inss: "Mapa de Pagamento do INSS",
  avaliacao_desempenho: "Avalia??o de Desempenho",
  certificado_formacao: "Certificado de Forma??o",
  registo_disciplinar: "Registo Disciplinar",
  carta_demissao: "Carta de Demiss?o / Aviso Pr?vio",
  termo_quitacao: "Termo de Quita??o",
  certificado_trabalho: "Certificado de Trabalho",
  declaracao_inss: "Declara??o para o INSS",
  // compatibilidade com registos antigos
  certificado: "Certificado de Habilita??es ou Forma??o",
  outro: "Outro documento",
};

var CATEGORIAS_FIXAS = [];
GRUPOS_DOCUMENTAIS.forEach(function (g) {
  g.categorias.forEach(function (c) { if (CATEGORIAS_FIXAS.indexOf(c) === -1) CATEGORIAS_FIXAS.push(c); });
});
if (CATEGORIAS_FIXAS.indexOf("certificado") === -1) CATEGORIAS_FIXAS.push("certificado"); // legado
var CATEGORIAS = CATEGORIAS_FIXAS.concat(["outro"]);
var ESTADOS = ["Em falta", "Por conferir", "Validado", "A corrigir"];

var MIME_POR_EXTENSAO = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

var erro = function (status, mensagem) {
  var e = new Error(mensagem);
  e.status = status;
  return e;
};

var responderErro = function (res, e, contexto) {
  var status = e.status || 500;
  if (status >= 500) {
    console.log("Erro " + (contexto || "documentos") + ":", e.message);
  }
  return res.status(status).json({ error: status >= 500 ? "Erro interno do servidor" : e.message });
};

var categoriaValida = function (categoria) {
  return CATEGORIAS.indexOf(categoria) !== -1;
};

var estadoValido = function (estado) {
  return ESTADOS.indexOf(estado) !== -1;
};

var texto = function (valor, limite) {
  if (valor === undefined || valor === null) return null;
  var s = String(valor).trim();
  if (!s) return null;
  return limite ? s.slice(0, limite) : s;
};

var booleano = function (valor) {
  return valor === true || valor === 1 || valor === "1" ||
    (typeof valor === "string" && valor.toLowerCase() === "true");
};

// Gestores (RH/admin) podem ver e descarregar documentos de qualquer
// colaborador da organizacao. Os restantes ficam limitados aos seus.
var podeGerirDocumentos = function (req) {
  if (!req.utilizador) return false;
  return fundirPermissoes(perfisUtilizador(req.utilizador)).nivel >= 4 ||
    temPermissao(req.utilizador, "documentos_colaborador", "update") ||
    temPermissao(req.utilizador, "documentos_colaborador", "delete");
};

var registarAtividadeDocumento = function (req, doc, accao, descricao, publica, visivel) {
  return registarAtividade({
    req: req,
    accao: accao,
    modulo: "documentos_colaborador",
    entidade: "ColaboradorDocumento",
    entidadeId: doc.id,
    colaboradorId: doc.colaborador_id,
    organizacaoId: doc.organizacao_id || req.organizacao_id || null,
    descricao: descricao,
    descricaoPublica: publica !== undefined ? publica : descricao,
    visivelColaborador: visivel !== false,
  });
};

var descricaoDocumento = function (doc) {
  var categoria = CATEGORIA_LABEL[doc.categoria] || doc.categoria || "Documento";
  return categoria + (doc.ficheiro_nome ? " — " + doc.ficheiro_nome : "");
};

// Aceita apenas referencias internas ou URLs http(s). Evita javascript: e
// caminhos estranhos guardados por engano.
var urlPermitida = function (url) {
  if (!url) return false;
  return /^https?:\/\//i.test(url) ||
    url.indexOf("/uploads/") === 0 ||
    /^\/api\/ficheiros\/[0-9a-fA-F-]{36}$/.test(url) ||
    /^\/api\/documentos\/emitidos\/[0-9a-fA-F-]{36}\/ficheiro$/.test(url);
};

// Documentos gerados pelo banco de modelos ficam guardados em documentos_emitidos.
// A ficha do colaborador aponta para esta rota e o HTML e servido aqui, sem
// expor o conteudo diretamente na base de dados ao frontend.
var RE_EMITIDO = /^\/api\/documentos\/emitidos\/([0-9a-fA-F-]{36})\/ficheiro$/;

var lerDocumentoEmitido = async function (url, organizacaoId) {
  var m = String(url || "").match(RE_EMITIDO);
  if (!m) return null;
  var where = { id: m[1] };
  if (organizacaoId) where.organizacao_id = organizacaoId;
  var emitido = await DocumentoEmitido.findOne({ where: where });
  if (!emitido) return null;
  var html = emitido.html || "<p>Documento sem conteúdo.</p>";
  if (emitido.estado === "anulado") {
    html = html.replace("<body>", "<body><div style=\"background:#fee2e2;color:#991b1b;text-align:center;font-weight:700;padding:6px\">DOCUMENTO ANULADO</div>");
  }
  return {
    buffer: Buffer.from(html, "utf8"),
    nome: String(emitido.referencia || "documento").replace(/[^A-Za-z0-9._-]/g, "-") + ".html",
    tipo: "text/html; charset=utf-8",
  };
};

var obterColaborador = async function (req, id) {
  var colaborador = await Colaborador.findByPk(id);
  if (!colaborador) throw erro(404, "Colaborador não encontrado");
  if (colaborador.organizacao_id && req.organizacao_id && String(colaborador.organizacao_id) !== String(req.organizacao_id)) {
    throw erro(404, "Colaborador não encontrado");
  }
  return colaborador;
};

var registarEvento = async function (doc, acao, anterior, novo, utilizadorId, motivo, urlAnterior) {
  try {
    await ColaboradorDocumentoEvento.create({
      documento_id: doc.id,
      colaborador_id: doc.colaborador_id,
      organizacao_id: doc.organizacao_id || null,
      acao: acao,
      estado_anterior: anterior || null,
      estado_novo: novo || null,
      ficheiro_url: doc.ficheiro_url || null,
      ficheiro_url_anterior: urlAnterior || null,
      ficheiro_nome: doc.ficheiro_nome || null,
      motivo: motivo || null,
      utilizador_id: utilizadorId || null,
    });
  } catch (e) {
    console.log("Aviso: nao foi possivel registar evento do documento:", e.message);
  }
};

// Mantem as colunas antigas da ficha sincronizadas (avatares, PDF, etc.).
var sincronizarLegado = async function (colaborador, categoria, url) {
  if (categoria !== "fotografia" && categoria !== "curriculo") return;
  var valor = url || null;
  var actual = colaborador[categoria] || null;
  if (String(actual || "") === String(valor || "")) return;
  var dados = {};
  dados[categoria] = valor;
  try {
    await colaborador.update(dados);
  } catch (e) {
    console.log("Aviso: nao foi possivel sincronizar " + categoria + " do colaborador:", e.message);
  }
};

// Converte o item recebido do formulario. So inclui as chaves que vieram no
// pedido, para uma actualizacao de estado nao apagar tipo/descricao.
var dataValida = function (valor) {
  var s = texto(valor, 20);
  if (!s) return null;
  // aceita YYYY-MM-DD (input date) e ISO completo
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var d = new Date(s);
  if (isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
};

var normalizarItem = function (item) {
  item = item || {};
  var out = { categoria: texto(item.categoria, 30) || "" };
  if (item.id) out.id = String(item.id);
  if (item.tipo_documento !== undefined) out.tipo_documento = texto(item.tipo_documento, 150);
  if (item.descricao !== undefined) out.descricao = texto(item.descricao, 2000);
  if (item.ficheiro_url !== undefined) out.ficheiro_url = texto(item.ficheiro_url, 500);
  if (item.ficheiro_nome !== undefined) out.ficheiro_nome = texto(item.ficheiro_nome, 255);
  if (item.ficheiro_tipo !== undefined) out.ficheiro_tipo = texto(item.ficheiro_tipo, 150);
  if (item.ficheiro_tamanho !== undefined) out.ficheiro_tamanho = parseInt(item.ficheiro_tamanho, 10) || null;
  if (item.data_emissao !== undefined) out.data_emissao = dataValida(item.data_emissao);
  if (item.data_validade !== undefined) out.data_validade = dataValida(item.data_validade);
  if (item.numero_referencia !== undefined) out.numero_referencia = texto(item.numero_referencia, 120);
  if (item.estado !== undefined) out.estado = texto(item.estado, 30);
  if (item.permite_download !== undefined) out.permite_download = booleano(item.permite_download);
  if (item.motivo_correcao !== undefined || item.motivo !== undefined) {
    out.motivo_correcao = texto(item.motivo_correcao || item.motivo, 2000);
  }
  return out;
};

var criarDocumento = async function (colaborador, item, utilizador, req) {
  if (!categoriaValida(item.categoria)) {
    throw erro(400, "Categoria de documento inválida");
  }
  if (!item.ficheiro_url) {
    throw erro(400, "Carregue o ficheiro do documento");
  }
  if (!urlPermitida(item.ficheiro_url)) {
    throw erro(400, "Referência de ficheiro inválida");
  }

  var estado = item.estado && estadoValido(item.estado) ? item.estado : "Por conferir";
  if (estado === "Em falta") estado = "Por conferir";
  if (estado === "A corrigir" && !item.motivo_correcao) {
    throw erro(400, "Indique o motivo da correção");
  }

  var agora = new Date();
  var doc = await ColaboradorDocumento.create({
    colaborador_id: colaborador.id,
    organizacao_id: colaborador.organizacao_id || null,
    categoria: item.categoria,
    tipo_documento: item.tipo_documento,
    descricao: item.descricao,
    ficheiro_url: item.ficheiro_url,
    ficheiro_nome: item.ficheiro_nome,
    ficheiro_tipo: item.ficheiro_tipo,
    ficheiro_tamanho: item.ficheiro_tamanho,
    data_emissao: item.data_emissao || null,
    data_validade: item.data_validade || null,
    numero_referencia: item.numero_referencia || null,
    estado: estado,
    motivo_correcao: estado === "A corrigir" ? item.motivo_correcao : null,
    carregado_por: utilizador ? utilizador.id : null,
    carregado_em: agora,
    validado_por: estado === "Validado" && utilizador ? utilizador.id : null,
    validado_em: estado === "Validado" ? agora : null,
    permite_download: item.permite_download !== false,
  });

  await registarEvento(doc, "carregado", null, estado, utilizador ? utilizador.id : null, doc.motivo_correcao, null);
  await registarAtividadeDocumento(
    req,
    doc,
    "documento_carregado",
    "Documento " + descricaoDocumento(doc) + " carregado para " + (colaborador.nome_completo || "colaborador"),
    "Foi carregado um novo documento seu: " + descricaoDocumento(doc)
  );
  await sincronizarLegado(colaborador, doc.categoria, doc.ficheiro_url);
  return doc;
};

var actualizarDocumento = async function (colaborador, doc, item, utilizador, req) {
  var estadoAnterior = doc.estado;
  var urlAnterior = doc.ficheiro_url;
  var dados = {};

  if (item.tipo_documento !== undefined && doc.categoria === "outro") dados.tipo_documento = item.tipo_documento;
  if (item.descricao !== undefined && doc.categoria === "outro") dados.descricao = item.descricao;
  if (item.data_emissao !== undefined) dados.data_emissao = item.data_emissao;
  if (item.data_validade !== undefined) dados.data_validade = item.data_validade;
  if (item.numero_referencia !== undefined) dados.numero_referencia = item.numero_referencia;
  var downloadAnterior = doc.permite_download !== false;
  if (item.permite_download !== undefined) dados.permite_download = item.permite_download;

  var substituiu = false;
  if (item.ficheiro_url && item.ficheiro_url !== doc.ficheiro_url) {
    if (!urlPermitida(item.ficheiro_url)) throw erro(400, "Referência de ficheiro inválida");
    var agora = new Date();
    dados.ficheiro_url = item.ficheiro_url;
    dados.ficheiro_nome = item.ficheiro_nome;
    dados.ficheiro_tipo = item.ficheiro_tipo;
    dados.ficheiro_tamanho = item.ficheiro_tamanho;
    dados.carregado_por = utilizador ? utilizador.id : null;
    dados.carregado_em = agora;
    dados.estado = "Por conferir";
    dados.motivo_correcao = null;
    dados.validado_por = null;
    dados.validado_em = null;
    substituiu = true;
  }

  var novoEstado = item.estado && estadoValido(item.estado) ? item.estado : null;
  if (novoEstado && novoEstado !== "Em falta" && novoEstado !== (substituiu ? "Por conferir" : estadoAnterior)) {
    if (novoEstado === "A corrigir" && !item.motivo_correcao) {
      throw erro(400, "Indique o motivo da correção");
    }
    dados.estado = novoEstado;
    dados.motivo_correcao = novoEstado === "A corrigir" ? item.motivo_correcao : null;
    if (novoEstado === "Validado") {
      dados.validado_por = utilizador ? utilizador.id : null;
      dados.validado_em = new Date();
    } else {
      dados.validado_por = null;
      dados.validado_em = null;
    }
  }

  if (Object.keys(dados).length > 0) {
    await doc.update(dados);
  }

  if (substituiu) {
    await registarEvento(doc, "substituido", estadoAnterior, doc.estado, utilizador ? utilizador.id : null, null, urlAnterior);
    await sincronizarLegado(colaborador, doc.categoria, doc.ficheiro_url);
  }

  if (dados.estado && dados.estado !== (substituiu ? "Por conferir" : estadoAnterior)) {
    var acao = dados.estado === "Validado" ? "validado" : dados.estado === "A corrigir" ? "corrigir" : "estado";
    await registarEvento(doc, acao, substituiu ? "Por conferir" : estadoAnterior, dados.estado, utilizador ? utilizador.id : null, dados.motivo_correcao || null, null);
    await registarAtividadeDocumento(
      req,
      doc,
      "documento_" + acao,
      "Documento " + descricaoDocumento(doc) + " passou para " + dados.estado,
      "O estado do seu documento " + descricaoDocumento(doc) + " passou para " + dados.estado
    );
  }

  if (item.permite_download !== undefined && dados.permite_download !== downloadAnterior) {
    var liberou = !!dados.permite_download;
    await registarEvento(
      doc,
      liberou ? "download_permitido" : "download_bloqueado",
      null,
      null,
      utilizador ? utilizador.id : null,
      liberou ? "Download permitido" : "Download bloqueado",
      null
    );
    await registarAtividadeDocumento(
      req,
      doc,
      liberou ? "download_permitido" : "download_bloqueado",
      "Download " + (liberou ? "permitido" : "bloqueado") + " em " + descricaoDocumento(doc),
      "O download do seu documento " + descricaoDocumento(doc) + " foi " + (liberou ? "permitido" : "bloqueado")
    );
  }

  return doc;
};

// Aplica uma lista de documentos vinda do formulario (criar/editar
// colaborador). Itens sem id e sem ficheiro sao ignorados (slots "Em falta").
var aplicarDocumentos = async function (colaborador, lista, utilizador, req) {
  if (!Array.isArray(lista) || lista.length === 0) return 0;
  var aplicados = 0;

  for (var i = 0; i < lista.length; i++) {
    var item = normalizarItem(lista[i]);
    if (!item.categoria || !categoriaValida(item.categoria)) {
      throw erro(400, "Categoria de documento inválida");
    }
    if (item.categoria !== "outro" && CATEGORIAS_FIXAS.indexOf(item.categoria) === -1) {
      throw erro(400, "Categoria de documento inválida");
    }

    if (item.id) {
      var existente = await ColaboradorDocumento.findOne({
        where: { id: item.id, colaborador_id: colaborador.id },
      });
      if (existente) {
        await actualizarDocumento(colaborador, existente, item, utilizador, req);
        aplicados++;
        continue;
      }
      // ID enviado pelo frontend mas não encontrado (registo apagado/stale).
      // Se não houver ficheiro, ignora; se houver, faz upsert por categoria abaixo.
      if (!item.ficheiro_url) continue;
      delete item.id;
    }

    if (!item.ficheiro_url) continue;

    if (item.categoria !== "outro") {
      var docFixo = await ColaboradorDocumento.findOne({
        where: { colaborador_id: colaborador.id, categoria: item.categoria },
      });
      if (docFixo) {
        await actualizarDocumento(colaborador, docFixo, item, utilizador, req);
        aplicados++;
        continue;
      }
    }

    await criarDocumento(colaborador, item, utilizador, req);
    aplicados++;
  }

  return aplicados;
};

var nomesUtilizadores = async function (ids) {
  var unicos = [];
  ids.forEach(function (id) {
    if (id && unicos.indexOf(String(id)) === -1) unicos.push(String(id));
  });
  if (unicos.length === 0) return {};
  var utilizadores = await Utilizador.findAll({
    where: { id: unicos },
    attributes: ["id", "nome_completo", "username", "email"],
  });
  var mapa = {};
  utilizadores.forEach(function (u) {
    mapa[u.id] = u.nome_completo || u.username || u.email || "Utilizador";
  });
  return mapa;
};

var calcularEstadoValidade = function (dataValidade) {
  if (!dataValidade) return { estado_validade: "sem_data", dias_para_expirar: null };
  var hoje = new Date();
  var base = new Date(Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()));
  var partes = String(dataValidade).slice(0, 10).split("-");
  if (partes.length !== 3) return { estado_validade: "sem_data", dias_para_expirar: null };
  var alvo = new Date(Date.UTC(parseInt(partes[0], 10), parseInt(partes[1], 10) - 1, parseInt(partes[2], 10)));
  if (isNaN(alvo.getTime())) return { estado_validade: "sem_data", dias_para_expirar: null };
  var dias = Math.round((alvo - base) / 86400000);
  if (dias < 0) return { estado_validade: "expirado", dias_para_expirar: dias };
  if (dias <= 30) return { estado_validade: "a_expirar", dias_para_expirar: dias };
  return { estado_validade: "valido", dias_para_expirar: dias };
};

var listarDocumentos = async function (colaboradorId, organizacaoId) {
  var where = { colaborador_id: colaboradorId };
  if (organizacaoId) where.organizacao_id = organizacaoId;

  var documentos = await ColaboradorDocumento.findAll({
    where: where,
    order: [["createdAt", "ASC"]],
  });

  var eventos = await ColaboradorDocumentoEvento.findAll({
    where: { colaborador_id: colaboradorId },
    order: [["createdAt", "ASC"]],
  });

  var idsUtilizadores = [];
  documentos.forEach(function (d) {
    if (d.carregado_por) idsUtilizadores.push(d.carregado_por);
    if (d.validado_por) idsUtilizadores.push(d.validado_por);
  });
  eventos.forEach(function (ev) {
    if (ev.utilizador_id) idsUtilizadores.push(ev.utilizador_id);
  });
  var nomes = await nomesUtilizadores(idsUtilizadores);

  var eventosPorDoc = {};
  eventos.forEach(function (ev) {
    var chave = String(ev.documento_id);
    if (!eventosPorDoc[chave]) eventosPorDoc[chave] = [];
    eventosPorDoc[chave].push({
      id: ev.id,
      acao: ev.acao,
      estado_anterior: ev.estado_anterior,
      estado_novo: ev.estado_novo,
      ficheiro_nome: ev.ficheiro_nome,
      motivo: ev.motivo,
      utilizador_id: ev.utilizador_id,
      utilizador_nome: ev.utilizador_id ? (nomes[ev.utilizador_id] || "Utilizador") : null,
      createdAt: ev.createdAt,
    });
  });

  return documentos.map(function (d) {
    var o = d.toJSON();
    o.carregado_por_nome = d.carregado_por ? (nomes[d.carregado_por] || "Utilizador") : null;
    o.validado_por_nome = d.validado_por ? (nomes[d.validado_por] || "Utilizador") : null;
    o.categoria_label = CATEGORIA_LABEL[d.categoria] || d.categoria;
    var validade = calcularEstadoValidade(o.data_validade);
    o.estado_validade = validade.estado_validade;
    o.dias_para_expirar = validade.dias_para_expirar;
    o.eventos = eventosPorDoc[String(d.id)] || [];
    return o;
  });
};

// Checklist completo (fixos em "Em falta" quando ainda nao existem) usado na
// ficha e no PDF.
var listarChecklist = async function (colaboradorId, organizacaoId) {
  var docs = await listarDocumentos(colaboradorId, organizacaoId);
  var fixos = CATEGORIAS_FIXAS.map(function (categoria) {
    var encontrado = null;
    for (var i = 0; i < docs.length; i++) {
      if (docs[i].categoria === categoria) { encontrado = docs[i]; break; }
    }
    return encontrado || {
      id: null,
      categoria: categoria,
      categoria_label: CATEGORIA_LABEL[categoria],
      estado: "Em falta",
      ficheiro_url: null,
      ficheiro_nome: null,
      carregado_em: null,
      carregado_por_nome: null,
      validado_em: null,
      validado_por_nome: null,
      motivo_correcao: null,
      eventos: [],
    };
  });
  var outros = docs.filter(function (d) { return d.categoria === "outro"; });
  return fixos.concat(outros);
};

// ==================== HANDLERS HTTP ====================

var list = async function (req, res) {
  try {
    await obterColaborador(req, req.params.id);
    var docs = await listarDocumentos(req.params.id, req.organizacao_id);
    return res.status(200).json({
      dados: docs,
      categorias: CATEGORIAS.map(function (c) { return { chave: c, label: CATEGORIA_LABEL[c] || c }; }),
      grupos: GRUPOS_DOCUMENTAIS.map(function (g) {
        return {
          chave: g.chave,
          label: g.label,
          categorias: g.categorias.map(function (c) { return { chave: c, label: CATEGORIA_LABEL[c] || c }; }),
        };
      }),
      estados: ESTADOS,
    });
  } catch (e) {
    return responderErro(res, e, "listar documentos");
  }
};

var create = async function (req, res) {
  try {
    var colaborador = await obterColaborador(req, req.params.id);
    var item = normalizarItem(req.body);
    var doc = await criarDocumento(colaborador, item, req.utilizador, req);
    var lista = await listarDocumentos(colaborador.id, req.organizacao_id);
    var criado = lista.filter(function (d) { return String(d.id) === String(doc.id); })[0] || doc;
    return res.status(201).json({ mensagem: "Documento carregado com sucesso", dados: criado });
  } catch (e) {
    return responderErro(res, e, "criar documento");
  }
};

var update = async function (req, res) {
  try {
    var colaborador = await obterColaborador(req, req.params.id);
    var doc = await ColaboradorDocumento.findOne({
      where: { id: req.params.docId, colaborador_id: colaborador.id },
    });
    if (!doc) throw erro(404, "Documento não encontrado");

    var item = normalizarItem(req.body);
    await actualizarDocumento(colaborador, doc, item, req.utilizador, req);

    var lista = await listarDocumentos(colaborador.id, req.organizacao_id);
    var actualizado = lista.filter(function (d) { return String(d.id) === String(doc.id); })[0] || doc;
    return res.status(200).json({ mensagem: "Documento actualizado com sucesso", dados: actualizado });
  } catch (e) {
    return responderErro(res, e, "actualizar documento");
  }
};

var remove = async function (req, res) {
  try {
    var colaborador = await obterColaborador(req, req.params.id);
    var doc = await ColaboradorDocumento.findOne({
      where: { id: req.params.docId, colaborador_id: colaborador.id },
    });
    if (!doc) throw erro(404, "Documento não encontrado");

    await registarEvento(doc, "removido", doc.estado, "Em falta", req.utilizador ? req.utilizador.id : null, null, doc.ficheiro_url);
    await registarAtividadeDocumento(
      req,
      doc,
      "documento_removido",
      "Documento " + descricaoDocumento(doc) + " removido",
      "O documento " + descricaoDocumento(doc) + " deixou de estar disponível"
    );
    var categoria = doc.categoria;
    await doc.destroy();
    await sincronizarLegado(colaborador, categoria, null);

    return res.status(200).json({ mensagem: "Documento removido com sucesso" });
  } catch (e) {
    return responderErro(res, e, "remover documento");
  }
};

// Entrega o anexo apenas a quem tem permissao de leitura. Nunca expoe o URL
// directo do Cloudinary no ecra.
var ficheiro = async function (req, res) {
  try {
    var colaborador = await obterColaborador(req, req.params.id);
    var doc = await ColaboradorDocumento.findOne({
      where: { id: req.params.docId, colaborador_id: colaborador.id },
    });
    if (!doc || !doc.ficheiro_url) throw erro(404, "Documento não encontrado");

    var emitido = await lerDocumentoEmitido(doc.ficheiro_url, req.organizacao_id);
    if (emitido) {
      res.setHeader("Content-Type", emitido.tipo);
      res.setHeader("Content-Disposition", "inline; filename*=UTF-8''" + encodeURIComponent(emitido.nome));
      res.setHeader("Content-Length", emitido.buffer.length);
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(emitido.buffer);
    }

    var buffer = await lerBufferDeUrl(doc.ficheiro_url);
    if (!buffer) throw erro(404, "Conteúdo do documento indisponível");

    var nome = doc.ficheiro_nome || nomeDeReferencia(doc.ficheiro_url, "documento");
    var ext = path.extname(nome).toLowerCase();
    var tipo = doc.ficheiro_tipo || MIME_POR_EXTENSAO[ext] || "application/octet-stream";

    res.setHeader("Content-Type", tipo);
    res.setHeader("Content-Disposition", "inline; filename*=UTF-8''" + encodeURIComponent(nome));
    res.setHeader("Content-Length", buffer.length);
    res.setHeader("Cache-Control", "private, no-store");
    return res.send(buffer);
  } catch (e) {
    return responderErro(res, e, "servir documento");
  }
};

// Download controlado pela permissao do perfil ("Documentos de Colaborador"
// -> Download), verificada no servidor mesmo que o botao esteja escondido
// na interface. Nunca se entrega o URL directo.
var download = async function (req, res) {
  try {
    var colaborador = await obterColaborador(req, req.params.id);
    var doc = await ColaboradorDocumento.findOne({
      where: { id: req.params.docId, colaborador_id: colaborador.id },
    });
    if (!doc || !doc.ficheiro_url) throw erro(404, "Documento não encontrado");

    if (!podeGerirDocumentos(req)) {
      var meuColaborador = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id },
        attributes: ["id"],
      });
      if (!meuColaborador || String(meuColaborador.id) !== String(colaborador.id)) {
        throw erro(404, "Documento não encontrado");
      }
    }

    if (!temPermissao(req.utilizador, "documentos_colaborador", "download")) {
      await registarAtividadeDocumento(
        req,
        doc,
        "download_bloqueado_tentativa",
        "Tentativa de download bloqueada por permissão do perfil em " + descricaoDocumento(doc),
        null,
        false
      );
      throw erro(403, "O seu perfil não permite descarregar documentos");
    }

    var nome = doc.ficheiro_nome || nomeDeReferencia(doc.ficheiro_url, "documento");

    var emitido = await lerDocumentoEmitido(doc.ficheiro_url, req.organizacao_id);
    if (emitido) {
      res.setHeader("Content-Type", emitido.tipo);
      res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(emitido.nome));
      res.setHeader("Content-Length", emitido.buffer.length);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(emitido.buffer);
    } else {
      var enviado = await responderComFicheiro(res, doc.ficheiro_url, nome);
      if (!enviado) throw erro(404, "Conteúdo do documento indisponível");
    }

    await registarEvento(
      doc,
      "descarregado",
      doc.estado,
      doc.estado,
      req.utilizador ? req.utilizador.id : null,
      null,
      null
    );
    await registarAtividadeDocumento(
      req,
      doc,
      "documento_descarregado",
      "Documento " + descricaoDocumento(doc) + " descarregado",
      "O documento " + descricaoDocumento(doc) + " foi descarregado",
      false
    );
  } catch (e) {
    return responderErro(res, e, "descarregar documento");
  }
};

// Resumo geral de gestao documental (expirados / a expirar / em falta por conferir)
// Escalavel: pagina colaboradores e calcula contagens por pagina + totais/alertas globais.
var resumo = async function (req, res) {
  try {
    var { Op } = require("sequelize");
    var pagina = Math.max(parseInt(req.query.page || "1", 10) || 1, 1);
    var limite = Math.min(Math.max(parseInt(req.query.limit || "20", 10) || 20, 1), 100);
    var offset = (pagina - 1) * limite;
    var search = String(req.query.search || "").trim();
    var filtro = String(req.query.filtro || "todos").trim(); // todos|expirado|a_expirar|pendentes

    var whereColab = {};
    if (req.organizacao_id) whereColab.organizacao_id = req.organizacao_id;
    if (search) {
      whereColab[Op.or] = [
        { nome_completo: { [Op.like]: "%" + search + "%" } },
        { numero_colaborador: { [Op.like]: "%" + search + "%" } },
      ];
    }

    var whereDocBase = {};
    if (req.organizacao_id) whereDocBase.organizacao_id = req.organizacao_id;

    // Totais globais leves (count/queries indexadas), sem carregar tudo em memoria
    var totalColaboradores = await Colaborador.count({ where: req.organizacao_id ? { organizacao_id: req.organizacao_id } : {} });
    var totalDocumentos = await ColaboradorDocumento.count({ where: whereDocBase });
    var porConferir = await ColaboradorDocumento.count({ where: Object.assign({ estado: "Por conferir" }, whereDocBase) });
    var aCorrigir = await ColaboradorDocumento.count({ where: Object.assign({ estado: "A corrigir" }, whereDocBase) });

    // Alertas globais: apenas documentos com data_validade (conjunto muito menor que todos os docs)
    var docsComValidade = await ColaboradorDocumento.findAll({
      where: Object.assign({ data_validade: { [Op.ne]: null } }, whereDocBase),
      attributes: ["id", "colaborador_id", "categoria", "tipo_documento", "data_validade"],
      include: [{ model: Colaborador, as: "colaborador", attributes: ["id", "nome_completo", "numero_colaborador"] }],
      order: [["data_validade", "ASC"]],
      limit: 500,
    });

    var alertas = [];
    var expiradosTotal = 0;
    var aExpirarTotal = 0;
    docsComValidade.forEach(function (d) {
      var o = d.toJSON();
      var v = calcularEstadoValidade(o.data_validade);
      if (v.estado_validade === "expirado") {
        expiradosTotal++;
        alertas.push({ tipo: "expirado", colaborador_id: o.colaborador_id, colaborador_nome: (o.colaborador && o.colaborador.nome_completo) || "", documento: CATEGORIA_LABEL[o.categoria] || o.tipo_documento || o.categoria, data_validade: o.data_validade, dias: v.dias_para_expirar });
      } else if (v.estado_validade === "a_expirar") {
        aExpirarTotal++;
        alertas.push({ tipo: "a_expirar", colaborador_id: o.colaborador_id, colaborador_nome: (o.colaborador && o.colaborador.nome_completo) || "", documento: CATEGORIA_LABEL[o.categoria] || o.tipo_documento || o.categoria, data_validade: o.data_validade, dias: v.dias_para_expirar });
      }
    });
    alertas.sort(function (a, b) { return (a.dias || 0) - (b.dias || 0); });

    // Lista paginada de colaboradores
    var resultado = await Colaborador.findAndCountAll({
      where: whereColab,
      attributes: ["id", "nome_completo", "numero_colaborador", "estado"],
      order: [["nome_completo", "ASC"]],
      limit: limite,
      offset: offset,
      distinct: true,
    });
    var colaboradores = resultado.rows || [];
    var ids = colaboradores.map(function (c) { return c.id; });

    var docsPagina = ids.length === 0 ? [] : await ColaboradorDocumento.findAll({
      where: Object.assign({ colaborador_id: { [Op.in]: ids } }, whereDocBase),
      attributes: ["id", "colaborador_id", "estado", "data_validade", "ficheiro_url", "categoria", "tipo_documento"],
    });

    var porColab = {};
    colaboradores.forEach(function (c) {
      porColab[String(c.id)] = { colaborador: c.toJSON(), total: 0, validados: 0, por_conferir: 0, a_corrigir: 0, expirados: 0, a_expirar: 0, sem_validade: 0, pendencias: [] };
    });
    docsPagina.forEach(function (d) {
      var o = d.toJSON();
      var bucket = porColab[String(o.colaborador_id)];
      if (!bucket) return;
      bucket.total++;
      if (o.estado === "Validado") bucket.validados++;
      if (o.estado === "Por conferir") {
        bucket.por_conferir++;
        if (bucket.pendencias.length < 4) bucket.pendencias.push({ tipo: "por_conferir", nome: CATEGORIA_LABEL[o.categoria] || o.tipo_documento || o.categoria });
      }
      if (o.estado === "A corrigir") {
        bucket.a_corrigir++;
        if (bucket.pendencias.length < 4) bucket.pendencias.push({ tipo: "a_corrigir", nome: CATEGORIA_LABEL[o.categoria] || o.tipo_documento || o.categoria });
      }
      if (o.data_validade) {
        var vv = calcularEstadoValidade(o.data_validade);
        if (vv.estado_validade === "expirado") {
          bucket.expirados++;
          if (bucket.pendencias.length < 4) bucket.pendencias.push({ tipo: "expirado", nome: CATEGORIA_LABEL[o.categoria] || o.tipo_documento || o.categoria });
        } else if (vv.estado_validade === "a_expirar") {
          bucket.a_expirar++;
          if (bucket.pendencias.length < 4) bucket.pendencias.push({ tipo: "a_expirar", nome: CATEGORIA_LABEL[o.categoria] || o.tipo_documento || o.categoria });
        }
      } else if (o.ficheiro_url) {
        bucket.sem_validade++;
      }
    });

    var lista = Object.keys(porColab).map(function (k) { return porColab[k]; });
    if (filtro === "expirado") lista = lista.filter(function (x) { return x.expirados > 0; });
    if (filtro === "a_expirar") lista = lista.filter(function (x) { return x.a_expirar > 0; });
    if (filtro === "pendentes") lista = lista.filter(function (x) { return x.por_conferir > 0 || x.a_corrigir > 0; });

    return res.status(200).json({
      dados: {
        totais: { colaboradores: totalColaboradores, documentos: totalDocumentos, expirados: expiradosTotal, a_expirar: aExpirarTotal, por_conferir: porConferir, a_corrigir: aCorrigir },
        alertas: alertas.slice(0, 200),
        colaboradores: lista,
        paginacao: { total: resultado.count, pagina: pagina, limit: limite, total_paginas: Math.max(Math.ceil((resultado.count || 0) / limite), 1) },
      },
    });
  } catch (e) {
    return responderErro(res, e, "resumo documentos");
  }
};
module.exports = {
  CATEGORIAS_FIXAS,
  CATEGORIAS,
  CATEGORIA_LABEL,
  GRUPOS_DOCUMENTAIS,
  ESTADOS,
  list,
  create,
  update,
  remove,
  ficheiro,
  download,
  resumo,
  aplicarDocumentos,
  listarDocumentos,
  listarChecklist,
  sincronizarLegado,
  calcularEstadoValidade,
};
