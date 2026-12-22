var { Op } = require("sequelize");
var { Colaborador, Departamento, Cargo, Utilizador, Contrato, Ferias, SolicitacaoFerias, Licenca, RegistoPresenca, AvaliacaoDesempenho, InscricaoFormacao, OcorrenciaDisciplinar, Vencimento, Pagamento, PedidoColaborador, Unidade } = require("../models");
var documentoController = require("./documentoController");
var { temPermissao } = require("../protect/rbac");
var { ORG_INEXISTENTE } = require("../helpers/organizacao");
var { colaboradoresDoDepartamento, colaboradoresDaUnidade, colaboradoresSemUnidade } = require("../helpers/vinculos");
var { proximoNumeroColaborador } = require("../helpers/numeroColaborador");
var { camposColaborador } = require("../helpers/pesquisa");
var { normalizarIban, validarIban } = require("../helpers/iban");

// Unidades de negocio fixas da grafica (mesma lista do ENUM do modelo
// Colaborador e de UNIDADES_NEGOCIO_VALIDAS na folha salarial)
var UNIDADES_NEGOCIO = ["Artes Gráficas", "Formação Profissional", "Soluções Digitais"];

var unidadeInvalida = function (valor) {
  return valor !== undefined && valor !== null && valor !== "" && UNIDADES_NEGOCIO.indexOf(valor) === -1;
};

// Garante que a unidade organizacional existe na mesma organizacao.
var unidadeDaOrg = async function (unidadeId, organizacaoId) {
  if (!unidadeId) return null;
  var unidade = await Unidade.findOne({
    where: { id: unidadeId, organizacao_id: organizacaoId },
    attributes: ["id"],
  }).catch(function () { return null; });
  return unidade ? unidade.id : null;
};

var list = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 20;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var estado = req.query.estado;
    var departamento_id = req.query.departamento_id;
    var tipo = req.query.tipo_colaborador;
    var unidade_negocio = req.query.unidade_negocio;
    var unidade_id = req.query.unidade_id;

    var where = {};
    var condicoes = [];
    // Sem organizacao na sessao nao devolve colaboradores de ninguem.
    where.organizacao_id = req.organizacao_id || ORG_INEXISTENTE;

    if (search) {
      // Qualquer identificador da pessoa: nome, numero de colaborador, NIF,
      // BI, seguranca social, e-mails, telefone ou id biometrico.
      condicoes.push({ [Op.or]: camposColaborador(search) });
    }

    if (estado) {
      where.estado = estado;
    } else {
      where.estado = { [Op.ne]: "Desligado" };
    }
    if (departamento_id) {
      // Pessoas vinculadas ao departamento: pela seccao, pelas unidades
      // vinculadas ao departamento ou pela coluna directa.
      var idsDepartamento = await colaboradoresDoDepartamento(departamento_id, where.organizacao_id);
      condicoes.push({ id: { [Op.in]: idsDepartamento } });
    }
    if (tipo) where.tipo_colaborador = tipo;
    // "sem_unidade" filtra os colaboradores ainda sem unidade de negocio
    if (unidade_negocio === "sem_unidade") {
      where.unidade_negocio = { [Op.eq]: null };
    } else if (unidade_negocio) {
      where.unidade_negocio = unidade_negocio;
    }
    // Filtro pela unidade organizacional (unidades): inclui as pessoas
    // inscritas nas seccoes a que a unidade esta vinculada, e nao apenas
    // aquelas que ficaram gravadas na coluna unidade_id.
    if (unidade_id === "sem_unidade") {
      var idsSemUnidade = await colaboradoresSemUnidade(where.organizacao_id);
      condicoes.push({ id: { [Op.in]: idsSemUnidade } });
    } else if (unidade_id) {
      var idsUnidade = await colaboradoresDaUnidade(unidade_id, where.organizacao_id);
      condicoes.push({ id: { [Op.in]: idsUnidade } });
    }

    if (condicoes.length) where[Op.and] = condicoes;

    var { count, rows } = await Colaborador.findAndCountAll({
      where: where,
      include: [
        { model: Departamento, as: "departamento", attributes: ["id", "nome"] },
        { model: Cargo, as: "cargo", attributes: ["id", "nome"] },
        { model: Unidade, as: "unidade", attributes: ["id", "nome"], required: false },
      ],
      order: [["nome_completo", "ASC"]],
      limit: limit,
      offset: offset,
    });

    // Funcao para relatorios: vem do contrato (preferindo o activo). O cargo
    // continua a ser o recurso de reserva quando o contrato nao tem funcao.
    var funcaoPorColaborador = {};
    var idsLista = rows.map(function (r) { return r.id; });
    if (idsLista.length > 0) {
      var contratosLista = await Contrato.findAll({
        where: { colaborador_id: { [Op.in]: idsLista } },
        attributes: ["colaborador_id", "funcao", "estado", "createdAt"],
        order: [["createdAt", "DESC"]],
      });
      contratosLista.forEach(function (ct) {
        if (!ct.funcao) return;
        var actual = funcaoPorColaborador[ct.colaborador_id];
        if (!actual || (ct.estado === "Activo" && actual.estado !== "Activo")) {
          funcaoPorColaborador[ct.colaborador_id] = ct;
        }
      });
    }
    rows.forEach(function (r) {
      var ct = funcaoPorColaborador[r.id];
      r.dataValues.funcao = (ct && ct.funcao) || (r.cargo && r.cargo.nome) || null;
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
    console.log("Erro ao listar colaboradores:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var getById = async function (req, res) {
  try {
    var colaborador = await Colaborador.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
      include: [
        { model: Departamento, as: "departamento" },
        { model: Cargo, as: "cargo" },
        { model: Unidade, as: "unidade", required: false },
        { model: Utilizador, as: "utilizador", attributes: ["id", "email", "username"] },
      ],
    });

    if (!colaborador) {
      return res.status(404).json({ error: "Colaborador não encontrado" });
    }

    return res.status(200).json({ dados: colaborador });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Numeracao POR ORGANIZACAO: cada org comeca em COL-00001 e nao continua a
// sequencia das outras. O UNICO agora e composto (organizacao_id, numero),
// por isso numeros iguais em orgs diferentes sao legitimos.
var generateNumero = async function (organizacaoId) {
  var usados = await Colaborador.findAll({
    where: { organizacao_id: organizacaoId || ORG_INEXISTENTE },
    attributes: ["numero_colaborador"],
    raw: true,
  });
  return proximoNumeroColaborador(usados.map(function (linha) {
    return linha.numero_colaborador;
  }));
};

var create = async function (req, res) {
  try {
    if (!req.organizacao_id) {
      return res.status(403).json({ error: "Conta sem organizacao associada" });
    }
    var dados = req.body;
    dados.organizacao_id = req.organizacao_id;

    // Documentos vem aninhados no formulario, mas nao sao colunas da tabela.
    var documentos = Array.isArray(dados.documentos) ? dados.documentos : [];
    delete dados.documentos;

    // Rascunho: permite guardar sem data de admissao; nao conta como activo.
    var rascunho = dados.rascunho === true || dados.rascunho === "true";
    dados.rascunho = rascunho;
    if (rascunho) {
      dados.estado = "Inactivo";
    } else if (!dados.data_admissao) {
      return res.status(400).json({ error: "Preencha a Data de Admissão para concluir o registo" });
    }

    if (documentos.length > 0 &&
      !temPermissao(req.utilizador, "documentos_colaborador", "create") &&
      !temPermissao(req.utilizador, "documentos_colaborador", "update")) {
      return res.status(403).json({ error: "Sem permissão para anexar documentos" });
    }

    var camposOpcionais = ["nome_completo", "nome_curto", "data_nascimento", "data_admissao", "genero", "estado_civil", "nacionalidade", "nif", "bi", "bi_validade", "email_pessoal", "email_institucional", "telefone", "telefone_emergencia", "endereco", "cidade", "provincia", "fotografia", "numero_seguranca_social", "conta_bancaria", "banco", "iban", "habilitacoes", "formacao_academica", "curriculo", "utilizador_id", "data_desligamento", "motivo_desligamento", "observacoes", "id_biometrico", "dias_descanso", "unidade_negocio", "unidade_id"];
    var chaves = Object.keys(dados);
    for (var i = 0; i < chaves.length; i++) {
      if (dados[chaves[i]] === "" && camposOpcionais.indexOf(chaves[i]) !== -1) {
        dados[chaves[i]] = null;
      }
    }

    // IBAN: guarda sem espacos nem pontos e confere o tamanho. Antes o valor
    // com separadores excedia a coluna e o ultimo digito perdia-se.
    if (dados.iban !== undefined && dados.iban !== null) {
      var ibanCriacao = normalizarIban(dados.iban);
      var erroIbanCriacao = validarIban(ibanCriacao);
      if (erroIbanCriacao) {
        return res.status(400).json({ error: erroIbanCriacao });
      }
      dados.iban = ibanCriacao || null;
    }

    if (unidadeInvalida(dados.unidade_negocio)) {
      return res.status(400).json({ error: "Unidade de negócio inválida. Valores permitidos: " + UNIDADES_NEGOCIO.join(", ") });
    }

    if (dados.unidade_id) {
      var unidadeCriacao = await unidadeDaOrg(dados.unidade_id, req.organizacao_id);
      if (!unidadeCriacao) {
        return res.status(400).json({ error: "Unidade inválida para esta organização" });
      }
      dados.unidade_id = unidadeCriacao;
    }

    // Dias de descanso: numeros de 0 (domingo) a 6 (sabado) separados por virgula
    if (dados.dias_descanso !== undefined && dados.dias_descanso !== null && String(dados.dias_descanso).trim() !== "") {
      var partesDescanso = String(dados.dias_descanso).split(",");
      var descansoValido = true;
      for (var di = 0; di < partesDescanso.length; di++) {
        var nDia = parseInt(partesDescanso[di].trim(), 10);
        if (isNaN(nDia) || nDia < 0 || nDia > 6) { descansoValido = false; break; }
      }
      if (!descansoValido) {
        return res.status(400).json({ error: "Dias de descanso inválidos. Use números de 0 (domingo) a 6 (sábado) separados por vírgula, ex.: 0,6" });
      }
    }

    // ID biometrico nao pode estar repetido entre colaboradores
    if (dados.id_biometrico) {
      var existenteBio = await Colaborador.findOne({
        where: { id_biometrico: dados.id_biometrico, organizacao_id: req.organizacao_id },
      });
      if (existenteBio) {
        return res.status(409).json({ error: "Esse ID biométrico já está atribuído a " + (existenteBio.nome_completo || "outro colaborador") });
      }
    }

    var numeroFornecido = !!dados.numero_colaborador;
    if (!numeroFornecido) {
      dados.numero_colaborador = await generateNumero(req.organizacao_id);
    }

    // A numeracao e por organizacao. Se dois pedidos da mesma org chegarem ao
    // mesmo tempo, o indice unico composto pode rejeitar o numero calculado;
    // nesse caso tentamos o seguinte.
    // Quando o numero veio do formulario/API, nao o substituimos: devolvemos o
    // conflito para o utilizador escolher outro.
    var colaborador = null;
    for (var tentativa = 0; tentativa < 5 && !colaborador; tentativa++) {
      try {
        colaborador = await Colaborador.create(dados);
      } catch (eNumero) {
        var coluna = eNumero && eNumero.fields && eNumero.fields.numero_colaborador;
        var erroNoNumero = (eNumero.errors || []).some(function (item) {
          return item.path === "numero_colaborador";
        });
        var eConflitoNumero = eNumero.name === "SequelizeUniqueConstraintError" &&
          (coluna || erroNoNumero);
        if (numeroFornecido || !eConflitoNumero || tentativa === 4) {
          throw eNumero;
        }
        dados.numero_colaborador = await generateNumero(req.organizacao_id);
      }
    }

    if (documentos.length > 0) {
      await documentoController.aplicarDocumentos(colaborador, documentos, req.utilizador, req);
    }

    return res.status(201).json({
      mensagem: "Colaborador criado com sucesso",
      dados: colaborador,
    });
  } catch (e) {
    console.log("Erro ao criar colaborador:", e.message);
    if (e.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ error: "Número de colaborador já existe" });
    }
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var update = async function (req, res) {
  try {
    var colaborador = await Colaborador.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!colaborador) {
      return res.status(404).json({ error: "Colaborador não encontrado" });
    }

    var camposProtegidos = ["id", "organizacao_id", "numero_colaborador", "createdAt", "updatedAt", "documentos", "rascunho"];
    var camposEnum = ["genero", "estado_civil", "tipo_colaborador", "estado"];
    var camposData = ["data_nascimento", "bi_validade", "data_admissao", "data_desligamento"];
    var camposOpcionais = ["nome_completo", "nome_curto", "data_nascimento", "data_admissao", "genero", "estado_civil", "nacionalidade", "nif", "bi", "bi_validade", "email_pessoal", "email_institucional", "telefone", "telefone_emergencia", "endereco", "cidade", "provincia", "fotografia", "numero_seguranca_social", "conta_bancaria", "banco", "iban", "habilitacoes", "formacao_academica", "curriculo", "utilizador_id", "data_desligamento", "motivo_desligamento", "observacoes", "id_biometrico", "dias_descanso", "unidade_negocio", "unidade_id"];
    var dadosActualizar = {};

    var documentos = Array.isArray(req.body.documentos) ? req.body.documentos : [];

    var keys = Object.keys(req.body);
    for (var i = 0; i < keys.length; i++) {
      if (camposProtegidos.indexOf(keys[i]) !== -1) continue;
      var valor = req.body[keys[i]];
      if (valor === "" && camposEnum.indexOf(keys[i]) !== -1) continue;
      if (valor === "" && camposOpcionais.indexOf(keys[i]) !== -1) { dadosActualizar[keys[i]] = null; continue; }
      if (valor === undefined) continue;
      dadosActualizar[keys[i]] = valor;
    }

    // IBAN: guarda sem espacos nem pontos e confere o tamanho.
    if (dadosActualizar.iban !== undefined) {
      var ibanActualizacao = normalizarIban(dadosActualizar.iban);
      var erroIbanActualizacao = validarIban(ibanActualizacao);
      if (erroIbanActualizacao) {
        return res.status(400).json({ error: erroIbanActualizacao });
      }
      dadosActualizar.iban = ibanActualizacao || null;
    }

    // Concluir um rascunho: exige a data de admissao. Guardar como rascunho
    // mantem o colaborador fora dos activos.
    var fecharRascunho = false;
    if (req.body.rascunho !== undefined) {
      var rascunho = req.body.rascunho === true || req.body.rascunho === "true";
      dadosActualizar.rascunho = rascunho;
      if (rascunho) {
        dadosActualizar.estado = "Inactivo";
      } else {
        fecharRascunho = true;
      }
    }
    if (fecharRascunho && !(dadosActualizar.data_admissao || colaborador.data_admissao)) {
      return res.status(400).json({ error: "Preencha a Data de Admissão para concluir o registo" });
    }

    if (documentos.length > 0 &&
      !temPermissao(req.utilizador, "documentos_colaborador", "update") &&
      !temPermissao(req.utilizador, "documentos_colaborador", "create")) {
      return res.status(403).json({ error: "Sem permissão para alterar documentos" });
    }

    if (unidadeInvalida(dadosActualizar.unidade_negocio)) {
      return res.status(400).json({ error: "Unidade de negócio inválida. Valores permitidos: " + UNIDADES_NEGOCIO.join(", ") });
    }

    if (dadosActualizar.unidade_id) {
      var unidadeActualizacao = await unidadeDaOrg(dadosActualizar.unidade_id, req.organizacao_id);
      if (!unidadeActualizacao) {
        return res.status(400).json({ error: "Unidade inválida para esta organização" });
      }
      dadosActualizar.unidade_id = unidadeActualizacao;
    }

    // Dias de descanso: numeros de 0 (domingo) a 6 (sabado) separados por virgula
    if (dadosActualizar.dias_descanso !== undefined && dadosActualizar.dias_descanso !== null && String(dadosActualizar.dias_descanso).trim() !== "") {
      var partesDescanso = String(dadosActualizar.dias_descanso).split(",");
      var descansoValido = true;
      for (var di = 0; di < partesDescanso.length; di++) {
        var nDia = parseInt(partesDescanso[di].trim(), 10);
        if (isNaN(nDia) || nDia < 0 || nDia > 6) { descansoValido = false; break; }
      }
      if (!descansoValido) {
        return res.status(400).json({ error: "Dias de descanso inválidos. Use números de 0 (domingo) a 6 (sábado) separados por vírgula, ex.: 0,6" });
      }
    }

    // ID biometrico nao pode estar repetido entre colaboradores
    if (dadosActualizar.id_biometrico) {
      var existenteBio = await Colaborador.findOne({
        where: { id_biometrico: dadosActualizar.id_biometrico, organizacao_id: req.organizacao_id, id: { [Op.ne]: colaborador.id } },
      });
      if (existenteBio) {
        return res.status(409).json({ error: "Esse ID biométrico já está atribuído a " + (existenteBio.nome_completo || "outro colaborador") });
      }
    }

    await colaborador.update(dadosActualizar);

    if (documentos.length > 0) {
      await documentoController.aplicarDocumentos(colaborador, documentos, req.utilizador, req);
    }

    var actualizado = await Colaborador.findByPk(req.params.id, {
      include: [
        { model: Departamento, as: "departamento" },
        { model: Cargo, as: "cargo" },
        { model: Unidade, as: "unidade", required: false },
      ],
    });

    return res.status(200).json({
      mensagem: "Colaborador actualizado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    console.log("Erro ao actualizar colaborador:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor", detalhe: e.message });
  }
};

var updateStatus = async function (req, res) {
  try {
    var colaborador = await Colaborador.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!colaborador) {
      return res.status(404).json({ error: "Colaborador não encontrado" });
    }

    var estadosValidos = ["Activo", "Inactivo", "Suspenso", "Aposentado", "Desligado"];
    var { estado } = req.body;

    if (!estado || estadosValidos.indexOf(estado) === -1) {
      return res.status(400).json({ error: "Estado inválido. Valores permitidos: " + estadosValidos.join(", ") });
    }

    await colaborador.update({ estado: estado });

    var actualizado = await Colaborador.findByPk(req.params.id, {
      include: [
        { model: Departamento, as: "departamento", attributes: ["id", "nome"] },
        { model: Cargo, as: "cargo", attributes: ["id", "nome"] },
      ],
    });

    return res.status(200).json({
      mensagem: "Estado do colaborador actualizado com sucesso",
      dados: actualizado,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var remove = async function (req, res) {
  try {
    var colaborador = await Colaborador.findOne({
      where: { id: req.params.id, organizacao_id: req.organizacao_id || ORG_INEXISTENTE },
    });
    if (!colaborador) {
      return res.status(404).json({ error: "Colaborador não encontrado" });
    }

    var modelosDependentes = [
      Contrato, Ferias, SolicitacaoFerias, Licenca, RegistoPresenca,
      AvaliacaoDesempenho, InscricaoFormacao, OcorrenciaDisciplinar,
      Vencimento, Pagamento, PedidoColaborador,
    ];

    for (var i = 0; i < modelosDependentes.length; i++) {
      var Modelo = modelosDependentes[i];
      if (!Modelo) continue;
      try {
        await Modelo.destroy({ where: { colaborador_id: colaborador.id } });
      } catch (depErr) {
        console.log("Aviso: nao foi possivel apagar registos de " + Modelo.name + ":", depErr.message);
      }
    }

    await colaborador.destroy();

    return res.status(200).json({ mensagem: "Colaborador eliminado com sucesso" });
  } catch (e) {
    console.log("Erro ao eliminar colaborador:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var stats = async function (req, res) {
  try {
    var orgFilter = " AND organizacao_id = ?";
    var params = [req.organizacao_id || ORG_INEXISTENTE];

    var sql = "SELECT " +
      "COUNT(*) AS total, " +
      "SUM(CASE WHEN estado = 'Activo' THEN 1 ELSE 0 END) AS activos, " +
      "SUM(CASE WHEN tipo_colaborador = 'Interno' AND estado = 'Activo' THEN 1 ELSE 0 END) AS internos, " +
      "SUM(CASE WHEN tipo_colaborador = 'Externo' AND estado = 'Activo' THEN 1 ELSE 0 END) AS externos, " +
      "SUM(CASE WHEN tipo_colaborador = 'Formador_Interno' AND estado = 'Activo' THEN 1 ELSE 0 END) AS formadores_internos, " +
      "SUM(CASE WHEN tipo_colaborador = 'Formador_Externo' AND estado = 'Activo' THEN 1 ELSE 0 END) AS formadores_externos " +
      "FROM colaboradores WHERE (rascunho = 0 OR rascunho IS NULL)" + orgFilter;

    var [result] = await Colaborador.sequelize.query(sql, { replacements: params });

    var row = result[0] || {};
    var total = parseInt(row.total) || 0;
    var activos = parseInt(row.activos) || 0;

    return res.status(200).json({
      dados: {
        total: total,
        activos: activos,
        inactivos: total - activos,
        internos: parseInt(row.internos) || 0,
        externos: parseInt(row.externos) || 0,
        formadores_internos: parseInt(row.formadores_internos) || 0,
        formadores_externos: parseInt(row.formadores_externos) || 0,
      },
    });
  } catch (e) {
    console.log("Erro no stats:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = { list, getById, create, update, updateStatus, remove, stats };
