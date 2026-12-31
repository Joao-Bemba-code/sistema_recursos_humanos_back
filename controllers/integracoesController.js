var {
  Colaborador,
  Contrato,
  Departamento,
  Cargo,
  Unidade,
  Organizacao,
  ChaveApi,
} = require("../models");
var chaves = require("../helpers/integracaoChaves");
var docsAcesso = require("../helpers/docsAcesso");

// ==================== INTEGRACOES (API externa) ====================
// Rotas de leitura para outros sistemas (ex.: sistema central de RH) e gestao
// das chaves de API no painel da plataforma. O isolamento entre organizacoes
// e garantido pela chave: a organizacao vem sempre de req.organizacao_id
// (definido a partir da chave), nunca do pedido.

var ESTADOS_COLABORADOR = ["Activo", "Inactivo", "Suspenso", "Aposentado", "Desligado"];
var LIMITE_MAXIMO = 200;
var LIMITE_PADRAO = 50;

function texto(valor, max) {
  if (typeof valor !== "string") return "";
  return valor.trim().slice(0, max);
}

// Apenas os campos necessarios para listar colaboradores. Dados sensiveis
// (NIF, BI, IBAN, conta bancaria, salarios, morada, data de nascimento, etc.)
// nunca sao devolvidos por esta API.
function contratoPublico(c) {
  if (!c) return null;
  return {
    id: c.id,
    numero: c.numero || null,
    funcao: c.funcao || null,
    tipo: c.tipo || null,
    data_inicio: c.data_inicio || null,
    data_fim: c.data_fim || null,
    estado: c.estado || null,
  };
}

function colaboradorPublico(c) {
  var contrato = (c.contratos && c.contratos[0]) || null;
  var funcao = contrato ? (contrato.funcao || null) : null;
  var unidadeNegocio = c.unidade_negocio || null;

  // Fallbacks para os dados que o SIGRAF consome: quando a ficha nao tem
  // cargo/unidade associados, usa a funcao do contrato activo e a unidade de
  // negocio (Artes Graficas / Formacao Profissional / Solucoes Digitais).
  var cargo = c.cargo
    ? { id: c.cargo.id, nome: c.cargo.nome || funcao || null }
    : (funcao ? { id: null, nome: funcao } : null);
  var unidade = c.unidade
    ? { id: c.unidade.id, nome: c.unidade.nome || unidadeNegocio || null }
    : (unidadeNegocio ? { id: null, nome: unidadeNegocio } : null);

  return {
    id: c.id,
    numero_colaborador: c.numero_colaborador || null,
    nome_completo: c.nome_completo || null,
    nome_curto: c.nome_curto || null,
    email_institucional: c.email_institucional || null,
    telefone: c.telefone || null,
    tipo_colaborador: c.tipo_colaborador || null,
    estado: c.estado || null,
    data_admissao: c.data_admissao || null,
    data_desligamento: c.data_desligamento || null,
    departamento: c.departamento ? { id: c.departamento.id, nome: c.departamento.nome || null } : null,
    cargo: cargo,
    unidade: unidade,
    unidade_negocio: unidadeNegocio,
    contrato: contratoPublico(contrato),
    numero_contrato: contrato ? (contrato.numero || null) : null,
    funcao: funcao,
    criado_em: c.createdAt || null,
    atualizado_em: c.updatedAt || null,
  };
}

function includeColaborador() {
  return [
    { model: Departamento, as: "departamento", attributes: ["id", "nome"], required: false },
    { model: Cargo, as: "cargo", attributes: ["id", "nome"], required: false },
    { model: Unidade, as: "unidade", attributes: ["id", "nome"], required: false },
    {
      model: Contrato,
      as: "contratos",
      attributes: ["id", "numero", "funcao", "tipo", "data_inicio", "data_fim", "estado"],
      where: { estado: "Activo" },
      required: false,
      separate: true,
      order: [["data_inicio", "DESC"]],
      limit: 1,
    },
  ];
}

function inteiroPositivo(valor, padrao) {
  var n = Number(valor);
  if (!isFinite(n) || n < 1) return padrao;
  return Math.trunc(n);
}

// ==================== API DE INTEGRACAO (chave de API) ====================

// GET /api/integracoes/v1/colaboradores
// Lista paginada dos colaboradores da organizacao dona da chave.
exports.listarColaboradores = async function (req, res) {
  try {
    var organizacaoId = req.organizacao_id;
    if (!organizacaoId) {
      return res.status(401).json({ error: "Chave de API invalida" });
    }

    var query = (req && req.query) || {};
    var where = { organizacao_id: organizacaoId };

    var estado = texto(query.estado, 30);
    if (estado) {
      if (ESTADOS_COLABORADOR.indexOf(estado) === -1) {
        return res.status(400).json({ error: "Estado invalido. Use: " + ESTADOS_COLABORADOR.join(", ") });
      }
      where.estado = estado;
    }

    var atualizadoDesde = texto(query.atualizado_desde, 40);
    if (atualizadoDesde) {
      var data = new Date(atualizadoDesde);
      if (isNaN(data.getTime())) {
        return res.status(400).json({ error: "Parametro atualizado_desde invalido (use data ISO 8601)." });
      }
      where.updatedAt = { [require("sequelize").Op.gte]: data };
    }

    var pagina = inteiroPositivo(query.pagina, 1);
    var limite = Math.min(LIMITE_MAXIMO, inteiroPositivo(query.limite, LIMITE_PADRAO));
    var offset = (pagina - 1) * limite;

    var total = await Colaborador.count({ where: where });
    var lista = await Colaborador.findAll({
      where: where,
      include: includeColaborador(),
      order: [["nome_completo", "ASC"], ["id", "ASC"]],
      limit: limite,
      offset: offset,
    });

    var org = req.chaveApi && req.chaveApi.organizacao;
    return res.status(200).json({
      organizacao: {
        id: organizacaoId,
        nome: org ? org.nome : null,
      },
      paginacao: {
        pagina: pagina,
        limite: limite,
        total: total,
        total_paginas: Math.ceil(total / limite),
      },
      dados: (lista || []).map(colaboradorPublico),
    });
  } catch (e) {
    console.log("Erro ao listar colaboradores (integracao):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// GET /api/integracoes/v1/colaboradores/:id
// So devolve colaboradores da organizacao dona da chave; um id de outra
// organizacao responde 404 (nao revela sequer que existe).
exports.obterColaborador = async function (req, res) {
  try {
    var organizacaoId = req.organizacao_id;
    if (!organizacaoId) {
      return res.status(401).json({ error: "Chave de API invalida" });
    }
    var id = String((req.params && req.params.id) || "").trim();
    if (!id) return res.status(404).json({ error: "Colaborador nao encontrado" });

    var c = await Colaborador.findOne({
      where: { id: id, organizacao_id: organizacaoId },
      include: includeColaborador(),
    });
    if (!c) return res.status(404).json({ error: "Colaborador nao encontrado" });

    var org = req.chaveApi && req.chaveApi.organizacao;
    return res.status(200).json({
      organizacao: { id: organizacaoId, nome: org ? org.nome : null },
      dados: colaboradorPublico(c),
    });
  } catch (e) {
    console.log("Erro ao obter colaborador (integracao):", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// ==================== GESTAO DE CHAVES (painel da plataforma) ====================

function chaveAdmin(chave) {
  if (!chave) return null;
  var out = {
    id: chave.id,
    organizacao_id: chave.organizacao_id,
    nome: chave.nome,
    prefixo: chave.prefixo,
    scopes: chaves.scopesDe(chave),
    estado: chaves.estadoChave(chave),
    expira_em: chave.expira_em || null,
    revogada_em: chave.revogada_em || null,
    ultima_utilizacao_em: chave.ultima_utilizacao_em || null,
    criado_por: chave.criado_por || null,
    createdAt: chave.createdAt || null,
    updatedAt: chave.updatedAt || null,
  };
  if (chave.organizacao) {
    out.organizacao = { id: chave.organizacao.id, nome: chave.organizacao.nome };
  }
  return out;
}

// GET /api/plataforma/integracoes/chaves
exports.listarChaves = async function (req, res) {
  try {
    var query = (req && req.query) || {};
    var where = {};
    var orgId = texto(query.organizacao_id, 40);
    if (orgId) where.organizacao_id = orgId;
    var lista = await ChaveApi.findAll({
      where: where,
      include: [{ model: Organizacao, as: "organizacao", attributes: ["id", "nome"], required: false }],
      order: [["createdAt", "DESC"]],
    });
    return res.status(200).json({ dados: (lista || []).map(chaveAdmin) });
  } catch (e) {
    console.log("Erro ao listar chaves de API:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// POST /api/plataforma/integracoes/chaves
// Cria uma chave para uma organizacao. A chave completa so e devolvida nesta
// resposta; na BD fica apenas o hash.
exports.criarChave = async function (req, res) {
  try {
    var body = (req && req.body) || {};
    var organizacaoId = texto(body.organizacao_id, 40);
    if (!organizacaoId) return res.status(400).json({ error: "Escolha a organizacao." });

    var org = await Organizacao.findByPk(organizacaoId);
    if (!org) return res.status(404).json({ error: "Organizacao nao encontrada" });

    var nome = texto(body.nome, 120);
    if (nome.length < 2) return res.status(400).json({ error: "Indique um nome para a chave (minimo 2 caracteres)." });

    var scopesPedidos = body.scopes === undefined || body.scopes === null || body.scopes === ""
      ? ["colaboradores:ler"]
      : chaves.normalizarScopes(body.scopes);
    if (!scopesPedidos.length) {
      return res.status(400).json({ error: "Escolha pelo menos uma permissao valida." });
    }

    var expiraEm = null;
    if (body.expira_em) {
      var data = new Date(body.expira_em);
      if (isNaN(data.getTime())) return res.status(400).json({ error: "Data de expiracao invalida." });
      if (data.getTime() <= Date.now()) return res.status(400).json({ error: "A data de expiracao tem de ser no futuro." });
      expiraEm = data;
    }

    var gerada = chaves.gerarChave();
    var criada = await ChaveApi.create({
      organizacao_id: org.id,
      nome: nome,
      prefixo: gerada.prefixo,
      hash_chave: gerada.hash,
      scopes: scopesPedidos.join(","),
      expira_em: expiraEm,
      criado_por: (req.utilizador && req.utilizador.id) || null,
    });
    if (!criada.organizacao) criada.organizacao = { id: org.id, nome: org.nome };

    return res.status(201).json({
      dados: chaveAdmin(criada),
      chave: gerada.chave,
      aviso: "Guarde esta chave agora. Por seguranca, nao volta a ser mostrada.",
    });
  } catch (e) {
    console.log("Erro ao criar chave de API:", e.message);
    return res.status(500).json({ error: "Nao foi possivel criar a chave de API." });
  }
};

// DELETE /api/plataforma/integracoes/chaves/:id
// Revoga a chave imediatamente (deixa de funcionar). O registo mantem-se para
// auditoria.
exports.revogarChave = async function (req, res) {
  try {
    var chave = await ChaveApi.findByPk(req.params.id);
    if (!chave) return res.status(404).json({ error: "Chave nao encontrada" });
    if (!chave.revogada_em) {
      await chave.update({ revogada_em: new Date() });
    }
    return res.status(200).json({ dados: chaveAdmin(chave) });
  } catch (e) {
    console.log("Erro ao revogar chave de API:", e.message);
    return res.status(500).json({ error: "Nao foi possivel revogar a chave." });
  }
};

// GET /api/plataforma/integracoes/meta (catalogo de scopes para o painel)
exports.meta = async function (req, res) {
  return res.status(200).json({ scopes: chaves.SCOPES_DISPONIVEIS });
};

// POST /api/plataforma/integracoes/docs-token
// Gera um token curto (2 min) para abrir a documentacao restrita numa nova
// aba. So chega aqui quem ja passou por authenticate + requireSuperAdmin.
exports.gerarTokenDocs = async function (req, res) {
  try {
    var gerado = docsAcesso.gerarTokenBootstrap((req && req.utilizador) || {});
    if (res && typeof res.set === "function") res.set("Cache-Control", "no-store");
    return res.status(200).json({
      token: gerado.token,
      expira_em: gerado.expira_em,
      validade_segundos: gerado.validade_segundos,
    });
  } catch (e) {
    console.log("Erro ao gerar token da documentacao:", e.message);
    return res.status(500).json({ error: "Nao foi possivel abrir a documentacao." });
  }
};

exports._interno = { colaboradorPublico: colaboradorPublico, chaveAdmin: chaveAdmin };
