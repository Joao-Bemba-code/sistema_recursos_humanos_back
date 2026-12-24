var { Contrato, Colaborador, Unidade, Departamento } = require("../models");
var { Op } = require("sequelize");
var { orgDaSessao, incluirColaboradorDaOrg, colaboradorNaOrg } = require("../helpers/organizacao");
var { termoLike, camposColaboradorAlias } = require("../helpers/pesquisa");

// Dados da ficha do colaborador que saem nos outorgantes do contrato.
var ATRIBUTOS_COLABORADOR = [
  "id", "nome_completo", "numero_colaborador", "nacionalidade",
  "estado_civil", "bi", "bi_validade", "nif", "endereco", "cidade",
  "provincia", "habilitacoes", "genero", "data_nascimento", "telefone",
  "email_pessoal",
];
// Colaborador do contrato com a unidade organica e o departamento, para o
// contrato preencher sempre a "Unidade Organica" mesmo que o contrato nao
// tenha local_trabalho guardado.
var incluirColaboradorContrato = function (orgId, attributes) {
  var attrs = attributes || ATRIBUTOS_COLABORADOR.concat(["unidade_negocio", "unidade_id", "departamento_id"]);
  var inc = incluirColaboradorDaOrg(orgId, attrs);
  inc.include = [
    { model: Unidade, as: "unidade", attributes: ["id", "nome"], required: false },
    { model: Departamento, as: "departamento", attributes: ["id", "nome"], required: false },
  ];
  return inc;
};
var { spawn } = require("child_process");
var path = require("path");
var fs = require("fs");
var os = require("os");

exports.listar = async (req, res, next) => {
  try {
    const { page = 1, limit = 15, search = "", tipo = "", estado = "" } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const orgId = orgDaSessao(req);

    const where = {};
    if (search) {
      // Numero/funcao do contrato ou qualquer identificador do colaborador
      // (nome, numero de colaborador, NIF, BI...).
      where[Op.or] = [
        { numero: { [Op.like]: termoLike(search) } },
        { funcao: { [Op.like]: termoLike(search) } },
      ].concat(camposColaboradorAlias(search, "colaborador"));
    }
    if (tipo) where.tipo = tipo;
    if (estado) where.estado = estado;

    const { count, rows } = await Contrato.findAndCountAll({
      where,
      include: [incluirColaboradorContrato(orgId)],
      // Necessario para pesquisar por "$colaborador.campo$" com limit/offset.
      subQuery: false,
      order: [["data_inicio", "DESC"]],
      limit: parseInt(limit),
      offset,
    });

    const total_paginas = Math.ceil(count / parseInt(limit));

    res.json({
      dados: rows,
      paginacao: {
        total: count,
        pagina: parseInt(page),
        limit: parseInt(limit),
        total_paginas,
      },
    });
  } catch (e) {
    next(e);
  }
};

exports.obter = async (req, res, next) => {
  try {
    const c = await Contrato.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorContrato(orgDaSessao(req))],
    });
    if (!c) return res.status(404).json({ error: "Contrato não encontrado" });
    res.json({ dados: c });
  } catch (e) {
    next(e);
  }
};

var camposOpcionaisContrato = ["colaborador_id", "numero", "data_fim", "data_assinatura", "periodo_experimentacao", "funcao", "local_trabalho", "horario_trabalho", "motivo_rescisao", "data_rescisao", "observacoes", "documento", "subsidio_alimentacao", "subsidio_transporte"];
var camposEnumContrato = ["tipo", "estado"];

exports.criar = async (req, res, next) => {
  try {
    var dados = req.body;
    var chaves = Object.keys(dados);
    for (var i = 0; i < chaves.length; i++) {
      if (dados[chaves[i]] === "" && camposEnumContrato.indexOf(chaves[i]) !== -1) {
        delete dados[chaves[i]];
        continue;
      }
      if (dados[chaves[i]] === "" && camposOpcionaisContrato.indexOf(chaves[i]) !== -1) {
        dados[chaves[i]] = null;
      }
    }
    if (!(await colaboradorNaOrg(dados.colaborador_id, orgDaSessao(req)))) {
      return res.status(404).json({ error: "Colaborador não encontrado nesta organização" });
    }
    const c = await Contrato.create(dados);
    res.status(201).json({ dados: c, message: "Contrato criado com sucesso" });
  } catch (e) {
    next(e);
  }
};

exports.actualizar = async (req, res, next) => {
  try {
    const c = await Contrato.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(orgDaSessao(req), ["id"])],
    });
    if (!c) return res.status(404).json({ error: "Contrato não encontrado" });

    if (req.body && req.body.colaborador_id !== undefined &&
        String(req.body.colaborador_id) !== String(c.colaborador_id) &&
        !(await colaboradorNaOrg(req.body.colaborador_id, orgDaSessao(req)))) {
      return res.status(404).json({ error: "Colaborador não encontrado nesta organização" });
    }

    var camposProtegidos = ["id", "createdAt", "updatedAt"];
    var dadosActualizar = {};

    var chaves = Object.keys(req.body);
    for (var i = 0; i < chaves.length; i++) {
      if (camposProtegidos.indexOf(chaves[i]) !== -1) continue;
      var valor = req.body[chaves[i]];
      if (valor === "" && camposEnumContrato.indexOf(chaves[i]) !== -1) continue;
      if (valor === "" && camposOpcionaisContrato.indexOf(chaves[i]) !== -1) { dadosActualizar[chaves[i]] = null; continue; }
      if (valor === undefined) continue;
      dadosActualizar[chaves[i]] = valor;
    }

    await c.update(dadosActualizar);
    res.json({ dados: c, message: "Contrato actualizado com sucesso" });
  } catch (e) {
    next(e);
  }
};

exports.eliminar = async (req, res, next) => {
  try {
    const c = await Contrato.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorDaOrg(orgDaSessao(req), ["id"])],
    });
    if (!c) return res.status(404).json({ error: "Contrato não encontrado" });
    await c.destroy();
    res.json({ message: "Contrato eliminado com sucesso" });
  } catch (e) {
    next(e);
  }
};

exports.stats = async (req, res, next) => {
  try {
    // Isolamento: so contam os contratos de colaboradores da organizacao.
    const comOrg = () => [incluirColaboradorDaOrg(orgDaSessao(req), ["id"])];

    const total = await Contrato.count({ include: comOrg() });
    const activos = await Contrato.count({ where: { estado: "Activo" }, include: comOrg() });
    const expirados = await Contrato.count({ where: { estado: "Expirado" }, include: comOrg() });
    const rescindidos = await Contrato.count({ where: { estado: "Rescindido" }, include: comOrg() });

    const por_tipo = await Contrato.findAll({
      attributes: ["tipo", [require("sequelize").fn("COUNT", "Contrato.id"), "total"]],
      include: comOrg(),
      group: ["tipo"],
    });

    res.json({
      dados: { total, activos, expirados, rescindidos, por_tipo },
    });
  } catch (e) {
    next(e);
  }
};

// Preenche um modelo DOCX da organizacao com os dados do contrato e do
// colaborador (mesmo motor da minuta padrao). Devolve o buffer do DOCX
// gerado, ou null quando nao foi possivel.
var preencherModeloOrgDocx = function (buffer, contrato, colab) {
  return new Promise(function (resolve) {
    var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "contrato-org-"));
    var entrada = path.join(tmpDir, "modelo.docx");
    var saida = path.join(tmpDir, "contrato.docx");
    var acabou = false;
    var terminar = function (resultado) {
      if (acabou) return;
      acabou = true;
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      resolve(resultado);
    };
    try { fs.writeFileSync(entrada, buffer); } catch (e) { terminar(null); return; }

    var scriptPath = path.join(__dirname, "..", "templates", "gerar_contrato_docx.py");
    var pyCmd = process.platform === "win32" ? "python" : "python3";
    var py = spawn(pyCmd, [scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
    var stderr = "";
    py.stderr.on("data", function (d) { stderr += d.toString(); });
    py.on("error", function () { terminar(null); });
    py.on("close", function (code) {
      if (code !== 0 || !fs.existsSync(saida)) {
        console.error("preencherModeloOrgDocx stderr:", stderr.slice(0, 300));
        return terminar(null);
      }
      try { terminar(fs.readFileSync(saida)); } catch (e) { terminar(null); }
    });
    py.stdin.write(JSON.stringify({
      template: entrada,
      output: saida,
      contrato: contrato.toJSON ? contrato.toJSON() : contrato,
      colaborador: colab ? (colab.toJSON ? colab.toJSON() : colab) : {},
    }));
    py.stdin.end();
  });
};

exports.gerarDocumento = async (req, res, next) => {
  try {
    var contrato = await Contrato.findOne({
      where: { id: req.params.id },
      include: [incluirColaboradorContrato(orgDaSessao(req))],
    });
    if (!contrato) return res.status(404).json({ error: "Contrato não encontrado" });

    var colab = contrato.colaborador || null;
    if (!colab && contrato.colaborador_id) {
      colab = await Colaborador.findByPk(contrato.colaborador_id, {
        include: [
          { model: Unidade, as: "unidade", attributes: ["id", "nome"], required: false },
          { model: Departamento, as: "departamento", attributes: ["id", "nome"], required: false },
        ],
      });
    }

    var { Organizacao } = require("../models");
    var org = await Organizacao.findByPk(orgDaSessao(req));
    if (org && org.modelo_contrato_url) {
      var { lerBufferDeUrl, nomeDeReferencia } = require("../helpers/ficheiros");
      var nomeModelo = nomeDeReferencia(org.modelo_contrato_url, org.modelo_contrato_nome || "modelo_contrato");
      var buffer = await lerBufferDeUrl(org.modelo_contrato_url);
      if (buffer) {
        var ext = path.extname(nomeModelo).toLowerCase();
        // Modelo DOCX: usa o modelo da organizacao preenchido com os dados.
        if (ext === ".docx") {
          var preenchido = await preencherModeloOrgDocx(buffer, contrato, colab);
          if (preenchido) {
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
            res.setHeader("Content-Disposition", 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(nomeModelo));
            return res.send(preenchido);
          }
        }
        // PDF (ou DOCX sem preenchimento possivel): envia o ficheiro tal como foi carregado.
        var mime = ext === ".pdf" ? "application/pdf"
          : ext === ".doc" ? "application/msword"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        res.setHeader("Content-Type", mime);
        res.setHeader("Content-Disposition", 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(nomeModelo));
        return res.send(buffer);
      }
      return res.redirect(org.modelo_contrato_url);
    }

    var tipo = req.query.tipo || contrato.tipo || "Indeterminado";
    var templatePath = path.join(__dirname, "..", "templates", "Minutas_Padrao_Contratos_Trabalho_Kamatambu.docx");
    if (!fs.existsSync(templatePath)) {
      return res.status(500).json({ error: "Modelo de contrato não encontrado no servidor" });
    }

    var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "contrato-"));
    var safeNumero = String(contrato.numero || "contrato").replace(/[^a-zA-Z0-9_-]/g, "_");
    var outPath = path.join(tmpDir, "contrato_" + safeNumero + ".docx");
    var scriptPath = path.join(__dirname, "..", "templates", "gerar_contrato_docx.py");

    var payload = {
      template: templatePath,
      output: outPath,
      contrato: contrato.toJSON ? contrato.toJSON() : contrato,
      colaborador: colab ? (colab.toJSON ? colab.toJSON() : colab) : {},
      org: {},
    };
    payload.contrato.tipo = tipo;

    var pyCmd = process.platform === "win32" ? "python" : "python3";
    var py = spawn(pyCmd, [scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
    var stdout = "";
    var stderr = "";
    py.stdout.on("data", function (d) { stdout += d.toString(); });
    py.stderr.on("data", function (d) { stderr += d.toString(); });

    py.on("error", function (err) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      return next(err);
    });

    py.stdin.write(JSON.stringify(payload));
    py.stdin.end();

    py.on("close", function (code) {
      if (code !== 0 || !fs.existsSync(outPath)) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
        console.error("gerarDocumento python stderr:", stderr);
        return res.status(500).json({ error: "Falha ao gerar documento do contrato", detalhe: stderr.slice(0, 500) });
      }
      var filename = "Contrato_" + safeNumero + ".docx";
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", 'attachment; filename="' + filename + '"');
      var stream = fs.createReadStream(outPath);
      stream.on("end", function () {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      });
      stream.on("error", function (e) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
        next(e);
      });
      stream.pipe(res);
    });
  } catch (e) {
    next(e);
  }
};
