var { Op } = require("sequelize");
var { Aviso, ComunicacaoAnexo, ComunicacaoComentario, Utilizador, Colaborador, Departamento, Cargo, Unidade, Seccao, UnidadeSeccao, Notificacao } = require("../models");
var { perfisUtilizador, fundirPermissoes, temPermissao } = require("../protect/rbac");
var { vinculosDoColaborador } = require("../helpers/vinculos");
var notificacaoController = require("./notificacaoController");
var { validarTextoComentario, extrairMencoes, filtrarMencionados } = require("../helpers/mencoes");
var { obterIdsDestinatarios, linkDoComunicado } = require("../helpers/destinatariosComunicado");

// Limites dos anexos (guardados na BD em base64): ate 8 ficheiros, cada um
// ate ~10MB depois de codificado em base64.
var MAX_ANEXOS = 8;
var MAX_ANEXO_B64 = 14 * 1024 * 1024;

var isGestor = function (req) {
  if (!req.utilizador) return false;
  var perfis = perfisUtilizador(req.utilizador);
  var fundido = fundirPermissoes(perfis);
  if (fundido.nivel >= 4) return true;
  // Matriz de permissoes: quem pode criar/actualizar comunicados e gestor
  if (fundido.permissoes.comunicados &&
    (fundido.permissoes.comunicados.indexOf("create") !== -1 ||
     fundido.permissoes.comunicados.indexOf("update") !== -1)) {
    return true;
  }
  var rolesPermitidas = ["Administrador Geral", "Director Geral", "Director de Recursos Humanos", "Técnico de RH"];
  return perfis.some(function (p) {
    return p && rolesPermitidas.indexOf(p.nome) !== -1;
  });
};

var incluirAnexos = [
  { model: Utilizador, as: "criador", attributes: ["id", "nome_completo", "email"] },
  { model: Departamento, as: "departamento", attributes: ["id", "nome"] },
  { model: Cargo, as: "cargo", attributes: ["id", "nome"] },
  { model: Colaborador, as: "colaborador_destino", attributes: ["id", "nome_completo", "nome_curto"] },
  { model: Unidade, as: "unidade", attributes: ["id", "nome"], required: false },
  { model: ComunicacaoAnexo, as: "anexos", attributes: ["id", "nome", "tipo", "tamanho", "createdAt"] },
];

// Limpa os campos de destinatario conforme o visivel_para escolhido, para
// nunca ficarem alvos pendurados de uma opcao anterior.
var limparDestinatarios = function (dados, visivelPara) {
  if (visivelPara !== "Departamento") dados.departamento_id = null;
  if (visivelPara !== "Cargo") dados.cargo_id = null;
  if (visivelPara !== "Perfil") dados.colaborador_id = null;
  if (visivelPara !== "Unidade") dados.unidade_id = null;
  return dados;
};

// Valida que a opcao escolhida tem o alvo preenchido.
var validarDestino = function (visivelPara, dados) {
  if (visivelPara === "Departamento" && !dados.departamento_id) {
    return "Indique o departamento de destino";
  }
  if (visivelPara === "Cargo" && !dados.cargo_id) {
    return "Indique o cargo de destino";
  }
  if (visivelPara === "Perfil" && !dados.colaborador_id) {
    return "Indique o colaborador de destino";
  }
  if (visivelPara === "Unidade" && !dados.unidade_id) {
    return "Indique a unidade de destino";
  }
  return null;
};

// Normaliza "dados" (pode vir como data URI "data:...;base64,XXXX" ou base64 puro)
var extrairBase64 = function (dados) {
  if (typeof dados !== "string") return "";
  var pos = dados.indexOf("base64,");
  if (pos !== -1) {
    return dados.slice(pos + "base64,".length);
  }
  return dados;
};

var ehImagem = function (anexo) {
  if (!anexo) return false;
  var tipo = String(anexo.tipo || "").toLowerCase();
  if (tipo.indexOf("image/") === 0) return true;
  return /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)$/i.test(String(anexo.nome || ""));
};

var anexoValido = function (anexo) {
  if (!anexo || !anexo.nome || !anexo.dados) return false;
  var b64 = extrairBase64(anexo.dados);
  return !!b64 && b64.length <= MAX_ANEXO_B64;
};

// Um comunicado pode ficar sem texto quando tem pelo menos uma imagem valida.
var temImagemValida = function (anexos) {
  if (!Array.isArray(anexos)) return false;
  for (var i = 0; i < anexos.length && i < MAX_ANEXOS; i++) {
    if (ehImagem(anexos[i]) && anexoValido(anexos[i])) return true;
  }
  return false;
};

var temConteudo = function (conteudo) {
  return String(conteudo || "").trim().length > 0;
};

// Avisa as pessoas que podem ver o comunicado. O link inclui o id para que
// cada comunicado gere uma unica notificacao por dispositivo/utilizador.
var notificarComunicado = async function (aviso, req) {
  try {
    if (!aviso || !aviso.publicado) return;
    var ids = await obterIdsDestinatarios(aviso, req.utilizador.organizacao_id);
    if (!ids.length) return;

    var link = linkDoComunicado(aviso.id);
    var urgente = aviso.tipo === "Urgente";
    var titulo = urgente ? "Comunicado urgente" : "Novo comunicado";
    var mensagem = String(aviso.titulo || "Comunicado").slice(0, 120);
    if (aviso.tipo && aviso.tipo !== "Geral") mensagem += " (" + aviso.tipo + ")";

    for (var i = 0; i < ids.length; i++) {
      if (ids[i] === req.utilizador.id) continue;
      var jaExiste = await Notificacao.count({
        where: { utilizador_id: ids[i], link: link },
      });
      if (jaExiste > 0) continue;
      await notificacaoController.create({
        organizacao_id: req.utilizador.organizacao_id,
        utilizador_id: ids[i],
        titulo: titulo,
        mensagem: mensagem,
        tipo: urgente ? "warning" : "info",
        link: link,
        modulo: "comunicados",
      });
    }
  } catch (e) {
    console.log("Aviso: nao foi possivel notificar o comunicado:", e.message);
  }
};

var criarAnexos = async function (comunicadoId, anexos) {
  if (!Array.isArray(anexos) || anexos.length === 0) return 0;
  var criados = 0;
  for (var i = 0; i < anexos.length && i < MAX_ANEXOS; i++) {
    var a = anexos[i];
    if (!anexoValido(a)) continue;
    var b64 = extrairBase64(a.dados);
    await ComunicacaoAnexo.create({
      comunicado_id: comunicadoId,
      nome: String(a.nome).slice(0, 255),
      tipo: a.tipo ? String(a.tipo).slice(0, 150) : null,
      tamanho: a.tamanho ? parseInt(a.tamanho, 10) : null,
      dados: b64,
    });
    criados++;
  }
  return criados;
};

// Opcoes de destinatarios para o formulario de comunicados: colaboradores
// activos (com cargo e departamento), cargos (com os departamentos onde ha
// colaboradores com esse cargo) e departamentos da organizacao.
var destinatarios = async function (req, res) {
  try {
    var orgId = req.utilizador.organizacao_id;

    var colaboradores = await Colaborador.findAll({
      where: { organizacao_id: orgId, estado: "Activo" },
      attributes: ["id", "nome_completo", "nome_curto", "cargo_id", "departamento_id", "unidade_id"],
      include: [
        { model: Cargo, as: "cargo", attributes: ["id", "nome"] },
        { model: Departamento, as: "departamento", attributes: ["id", "nome"] },
        { model: Unidade, as: "unidade", attributes: ["id", "nome"], required: false },
      ],
      order: [["nome_completo", "ASC"]],
    });

    var cargos = await Cargo.findAll({
      attributes: ["id", "nome"],
      where: { activo: true },
      order: [["nome", "ASC"]],
    });

    // Departamentos onde ha colaboradores com cada cargo (para mostrar ao lado
    // do nome do cargo: "Cargo — Departamento").
    var deptsPorCargo = {};
    colaboradores.forEach(function (c) {
      if (!c.cargo_id || !c.departamento_id) return;
      if (!deptsPorCargo[c.cargo_id]) deptsPorCargo[c.cargo_id] = {};
      if (c.departamento) deptsPorCargo[c.cargo_id][c.departamento_id] = c.departamento.nome;
    });

    var departamentos = await Departamento.findAll({
      where: { organizacao_id: orgId },
      attributes: ["id", "nome"],
      order: [["nome", "ASC"]],
    });

    var unidades = await Unidade.findAll({
      where: { organizacao_id: orgId },
      attributes: ["id", "nome", "codigo"],
      include: [{
        model: Seccao,
        as: "seccoes",
        attributes: ["id", "nome", "departamento_id"],
        through: { attributes: [] },
        include: [{ model: Departamento, as: "departamento", attributes: ["id", "nome"] }],
      }],
      order: [["nome", "ASC"]],
    });

    return res.status(200).json({
      colaboradores: colaboradores.map(function (c) {
        return {
          id: c.id,
          nome: c.nome_completo || c.nome_curto || "",
          cargo: c.cargo ? c.cargo.nome : "",
          departamento: c.departamento ? c.departamento.nome : "",
          unidade: c.unidade ? c.unidade.nome : "",
          unidade_id: c.unidade_id || null,
        };
      }),
      cargos: cargos.map(function (cg) {
        var nomes = [];
        if (deptsPorCargo[cg.id]) {
          Object.keys(deptsPorCargo[cg.id]).forEach(function (k) {
            if (deptsPorCargo[cg.id][k]) nomes.push(deptsPorCargo[cg.id][k]);
          });
        }
        return { id: cg.id, nome: cg.nome, departamentos: nomes };
      }),
      departamentos: departamentos,
      unidades: unidades,
    });
  } catch (e) {
    console.log("Erro ao listar destinatarios:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var list = async function (req, res) {
  try {
    var page = parseInt(req.query.page) || 1;
    var limit = parseInt(req.query.limit) || 15;
    var offset = (page - 1) * limit;
    var search = req.query.search || "";
    var tipo = req.query.tipo;
    var publicado = req.query.publicado;
    var gestor = isGestor(req);

    var where = {
      organizacao_id: req.utilizador.organizacao_id,
    };

    if (!gestor) {
      where.publicado = true;
      where[Op.and] = where[Op.and] || [];

      // Janela de validade (sem data de fim = sempre visivel)
      var dataActual = new Date();
      where[Op.and].push({
        [Op.or]: [
          { data_fim: null },
          { data_fim: { [Op.gte]: dataActual } },
        ],
      });

      // Visibilidade: so aparecem os comunicados "Todos" e os destinados ao
      // departamento/cargo/perfil do colaborador que esta a ver. Comunicados
      // antigos com destino escolhido mas sem alvo definido ficam visiveis
      // para todos (nunca desaparecem).
      var meuColab = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
      });
      var alternativas = [
        { visivel_para: "Todos" },
        { visivel_para: { [Op.in]: ["Departamento", "Cargo", "Perfil", "Unidade"] }, departamento_id: null, cargo_id: null, colaborador_id: null, unidade_id: null },
      ];
      if (meuColab) {
        // Departamentos e unidades do colaborador: coluna directa, seccao em
        // que esta inscrito e seccoes a que a sua unidade esta vinculada.
        var vinculos = await vinculosDoColaborador(meuColab.id, req.utilizador.organizacao_id);
        vinculos.departamentos.forEach(function (departamentoId) {
          alternativas.push({ visivel_para: "Departamento", departamento_id: departamentoId });
        });
        if (meuColab.cargo_id) {
          alternativas.push({ visivel_para: "Cargo", cargo_id: meuColab.cargo_id });
        }
        vinculos.unidades.forEach(function (unidadeId) {
          alternativas.push({ visivel_para: "Unidade", unidade_id: unidadeId });
        });
        alternativas.push({ visivel_para: "Perfil", colaborador_id: meuColab.id });
      }
      where[Op.and].push({ [Op.or]: alternativas });
    } else {
      if (publicado !== undefined) {
        where.publicado = publicado === "true" || publicado === "1";
      }
    }

    if (search) {
      where[Op.and] = where[Op.and] || [];
      where[Op.and].push({
        [Op.or]: [
          { titulo: { [Op.like]: "%" + search + "%" } },
          { conteudo: { [Op.like]: "%" + search + "%" } },
        ],
      });
    }

    if (tipo) {
      where.tipo = tipo;
    }

    // Filtro por unidade (gestores): ver comunicados dirigidos a uma unidade.
    if (gestor && req.query.unidade_id) {
      where.unidade_id = req.query.unidade_id;
    }

    // Filtro por departamento (gestores): comunicados dirigidos ao departamento
    // ou a unidades que pertencem a sectores desse departamento.
    if (gestor && req.query.departamento_id) {
      var deptId = req.query.departamento_id;
      var seccoesDept = await Seccao.findAll({
        where: { organizacao_id: req.utilizador.organizacao_id, departamento_id: deptId },
        attributes: ["id"],
      });
      var idsSeccaoDept = seccoesDept.map(function (s) { return s.id; });
      var idsUnidadeDept = [];
      if (idsSeccaoDept.length > 0) {
        var ligacoesDept = await UnidadeSeccao.findAll({
          where: { seccao_id: { [Op.in]: idsSeccaoDept } },
          attributes: ["unidade_id"],
        });
        ligacoesDept.forEach(function (l) {
          if (l.unidade_id && idsUnidadeDept.indexOf(l.unidade_id) === -1) idsUnidadeDept.push(l.unidade_id);
        });
      }
      var alvosDept = [{ departamento_id: deptId }];
      if (idsUnidadeDept.length > 0) alvosDept.push({ unidade_id: { [Op.in]: idsUnidadeDept } });
      where[Op.and] = where[Op.and] || [];
      where[Op.and].push({ [Op.or]: alvosDept });
    }

    var { count, rows } = await Aviso.findAndCountAll({
      where: where,
      include: incluirAnexos,
      order: [["createdAt", "DESC"]],
      limit: limit,
      offset: offset,
      distinct: true,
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
    console.log("Erro ao listar comunicados:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var get = async function (req, res) {
  try {
    var aviso = await Aviso.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
      include: incluirAnexos,
    });

    if (!aviso) {
      return res.status(404).json({ error: "Comunicado nao encontrado" });
    }

    if (!aviso.publicado && !isGestor(req)) {
      return res.status(403).json({ error: "Comunicado nao disponivel" });
    }

    return res.status(200).json({ dados: aviso });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var create = async function (req, res) {
  try {
    var dados = req.body;

    if (!dados.titulo || !String(dados.titulo).trim()) {
      return res.status(400).json({ error: "titulo e obrigatorio" });
    }
    if (!temConteudo(dados.conteudo) && !temImagemValida(dados.anexos)) {
      return res.status(400).json({ error: "Escreva o conteudo ou adicione uma imagem ao comunicado" });
    }

    var anexos = dados.anexos;
    var payload = {};
    Object.keys(dados).forEach(function (k) {
      if (k !== "anexos") payload[k] = dados[k];
    });

    payload = limparDestinatarios(payload, payload.visivel_para || "Todos");
    var erroDestino = validarDestino(payload.visivel_para || "Todos", payload);
    if (erroDestino) {
      return res.status(400).json({ error: erroDestino });
    }

    payload.organizacao_id = req.utilizador.organizacao_id;
    payload.criado_por = req.utilizador.id;
    if (!temConteudo(payload.conteudo)) payload.conteudo = "";

    var aviso = await Aviso.create(payload);

    var criados = await criarAnexos(aviso.id, anexos);

    await notificarComunicado(aviso, req);

    var resultado = await Aviso.findByPk(aviso.id, { include: incluirAnexos });

    return res.status(201).json({
      mensagem: criados > 0 ? "Comunicado criado com sucesso (" + criados + " anexo(s))" : "Comunicado criado com sucesso",
      dados: resultado,
    });
  } catch (e) {
    console.log("Erro ao criar comunicado:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var update = async function (req, res) {
  try {
    var aviso = await Aviso.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
    });

    if (!aviso) {
      return res.status(404).json({ error: "Comunicado nao encontrado" });
    }

    var eraPublicado = aviso.publicado;
    var camposProtegidos = ["id", "organizacao_id", "criado_por", "createdAt", "updatedAt", "anexos", "anexos_remover"];
    var dadosActualizar = {};

    var keys = Object.keys(req.body);
    for (var i = 0; i < keys.length; i++) {
      if (camposProtegidos.indexOf(keys[i]) === -1) {
        dadosActualizar[keys[i]] = req.body[keys[i]];
      }
    }

    // Limpa/valida os destinatarios conforme a opcao final (a nova ou a que
    // ja estava no registo).
    var visivelFinal = dadosActualizar.visivel_para || aviso.visivel_para || "Todos";
    dadosActualizar = limparDestinatarios(dadosActualizar, visivelFinal);
    var erroDestino = validarDestino(visivelFinal, Object.assign(
      { departamento_id: aviso.departamento_id, cargo_id: aviso.cargo_id, colaborador_id: aviso.colaborador_id, unidade_id: aviso.unidade_id },
      dadosActualizar
    ));
    if (erroDestino) {
      return res.status(400).json({ error: erroDestino });
    }

    var conteudoFinal = Object.prototype.hasOwnProperty.call(dadosActualizar, "conteudo")
      ? dadosActualizar.conteudo
      : aviso.conteudo;
    if (!temConteudo(conteudoFinal)) {
      var removerValidacao = Array.isArray(req.body.anexos_remover) ? req.body.anexos_remover : [];
      var anexosActuais = await ComunicacaoAnexo.findAll({
        where: { comunicado_id: aviso.id },
        attributes: ["id", "nome", "tipo"],
      });
      var existeImagem = anexosActuais.some(function (a) {
        return removerValidacao.indexOf(a.id) === -1 && ehImagem(a);
      });
      if (!existeImagem && !temImagemValida(req.body.anexos)) {
        return res.status(400).json({ error: "Escreva o conteudo ou adicione uma imagem ao comunicado" });
      }
    }
    if (Object.prototype.hasOwnProperty.call(dadosActualizar, "conteudo") && !temConteudo(dadosActualizar.conteudo)) {
      dadosActualizar.conteudo = "";
    }

    await aviso.update(dadosActualizar);

    // Remover anexos pedidos
    var remover = req.body.anexos_remover;
    if (Array.isArray(remover) && remover.length > 0) {
      await ComunicacaoAnexo.destroy({
        where: { comunicado_id: aviso.id, id: { [Op.in]: remover } },
      });
    }

    // Adicionar novos anexos
    await criarAnexos(aviso.id, req.body.anexos);

    if (!eraPublicado && aviso.publicado) await notificarComunicado(aviso, req);

    var resultado = await Aviso.findByPk(aviso.id, { include: incluirAnexos });

    return res.status(200).json({
      mensagem: "Comunicado actualizado com sucesso",
      dados: resultado,
    });
  } catch (e) {
    console.log("Erro ao actualizar comunicado:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var remove = async function (req, res) {
  try {
    var aviso = await Aviso.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
    });

    if (!aviso) {
      return res.status(404).json({ error: "Comunicado nao encontrado" });
    }

    await ComunicacaoAnexo.destroy({ where: { comunicado_id: aviso.id } });
    await aviso.destroy();

    return res.status(200).json({ mensagem: "Comunicado eliminado com sucesso" });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var togglePublicado = async function (req, res) {
  try {
    var aviso = await Aviso.findOne({
      where: {
        id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
    });

    if (!aviso) {
      return res.status(404).json({ error: "Comunicado nao encontrado" });
    }

    var eraPublicado = aviso.publicado;
    await aviso.update({ publicado: !eraPublicado });

    if (!eraPublicado && aviso.publicado) await notificarComunicado(aviso, req);

    return res.status(200).json({
      mensagem: aviso.publicado ? "Comunicado publicado" : "Comunicado despublicado",
      dados: aviso,
    });
  } catch (e) {
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

// Download de anexo: o comunicado pode ser visivel para todos, mas o ficheiro
// so e entregue a quem tem "Comunicados -> Download" no perfil.
// O ficheiro vem da BD, nao do disco.
var downloadAnexo = async function (req, res) {
  try {
    var anexo = await ComunicacaoAnexo.findOne({
      where: { id: req.params.anexoId, comunicado_id: req.params.id },
      include: [
        { model: Aviso, as: "comunicado", attributes: ["id", "organizacao_id", "publicado", "titulo"] },
      ],
    });

    if (!anexo || !anexo.comunicado) {
      return res.status(404).json({ error: "Anexo nao encontrado" });
    }

    if (anexo.comunicado.organizacao_id !== req.utilizador.organizacao_id) {
      return res.status(404).json({ error: "Anexo nao encontrado" });
    }

    if (!anexo.comunicado.publicado && !isGestor(req)) {
      return res.status(403).json({ error: "Comunicado nao disponivel" });
    }

    // A permissao de download de anexos e controlada por perfil na matriz de
    // Comunicados -> Download, independentemente dos documentos de colaborador.
    if (!temPermissao(req.utilizador, "comunicados", "download")) {
      return res.status(403).json({
        error: "O seu perfil não permite descarregar anexos de comunicados",
        modulo: "comunicados",
        operacao: "download",
      });
    }

    var b64 = extrairBase64(anexo.dados);
    var buffer = Buffer.from(b64, "base64");

    res.setHeader("Content-Type", anexo.tipo || "application/octet-stream");
    res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(anexo.nome || "anexo"));
    res.setHeader("Content-Length", buffer.length);
    return res.send(buffer);
  } catch (e) {
    console.log("Erro ao descarregar anexo:", e.message);
    return res.status(500).json({ error: "Erro ao descarregar anexo" });
  }
};

// Carrega o comunicado se pertencer a organizacao e for visivel para quem pede.
// Devolve { aviso } ou { status, mensagem }.
var carregarComunicadoVisivel = async function (req) {
  var aviso = await Aviso.findOne({
    where: { id: req.params.id, organizacao_id: req.utilizador.organizacao_id },
  });
  if (!aviso) return { status: 404, mensagem: "Comunicado não encontrado" };
  if (!aviso.publicado && !isGestor(req)) {
    return { status: 403, mensagem: "Comunicado não disponível" };
  }
  return { aviso: aviso };
};

// ==================== COMENTARIOS ====================

var listarComentarios = async function (req, res) {
  try {
    var carregado = await carregarComunicadoVisivel(req);
    if (carregado.status) return res.status(carregado.status).json({ error: carregado.mensagem });

    var comentarios = await ComunicacaoComentario.findAll({
      where: { comunicado_id: carregado.aviso.id, organizacao_id: req.utilizador.organizacao_id },
      include: [{ model: Utilizador, as: "utilizador", attributes: ["id", "nome_completo", "fotografia"] }],
      order: [["createdAt", "ASC"]],
    });
    return res.status(200).json({ dados: comentarios });
  } catch (e) {
    console.log("Erro ao listar comentários:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var criarComentario = async function (req, res) {
  try {
    var carregado = await carregarComunicadoVisivel(req);
    if (carregado.status) return res.status(carregado.status).json({ error: carregado.mensagem });

    var texto = req.body && typeof req.body.texto === "string" ? req.body.texto.trim() : "";
    var erroTexto = validarTextoComentario(texto);
    if (erroTexto) return res.status(400).json({ error: erroTexto });

    var comentario = await ComunicacaoComentario.create({
      comunicado_id: carregado.aviso.id,
      organizacao_id: req.utilizador.organizacao_id,
      utilizador_id: req.utilizador.id,
      texto: texto,
    });

    // Notifica as pessoas mencionadas no comentario (@username ou @email).
    var mencoes = extrairMencoes(texto);
    var mencionados = [];
    if (mencoes.length > 0) {
      try {
        var candidatos = await Utilizador.findAll({
          where: { organizacao_id: req.utilizador.organizacao_id },
          attributes: ["id", "nome_completo", "username", "email"],
        });
        mencionados = filtrarMencionados(candidatos, mencoes, req.utilizador.id);
        var link = linkDoComunicado(carregado.aviso.id);
        var autor = (req.utilizador && req.utilizador.nome_completo) || "Alguém";
        for (var i = 0; i < mencionados.length; i++) {
          await notificacaoController.create({
            organizacao_id: req.utilizador.organizacao_id,
            utilizador_id: mencionados[i].id,
            titulo: "Foi mencionado num comentário",
            mensagem: autor + " mencionou-o em: " + String(carregado.aviso.titulo || "Comunicado").slice(0, 80),
            tipo: "info",
            link: link,
            modulo: "comunicados",
          });
        }
      } catch (e) {
        console.log("Aviso: nao foi possivel notificar menções:", e.message);
      }
    }

    var criado = await ComunicacaoComentario.findByPk(comentario.id, {
      include: [{ model: Utilizador, as: "utilizador", attributes: ["id", "nome_completo", "fotografia"] }],
    });
    return res.status(201).json({
      mensagem: "Comentário publicado",
      dados: criado,
      mencoes: mencionados.map(function (u) {
        return { id: u.id, nome_completo: u.nome_completo, username: u.username };
      }),
    });
  } catch (e) {
    console.log("Erro ao criar comentário:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

var removerComentario = async function (req, res) {
  try {
    var comentario = await ComunicacaoComentario.findOne({
      where: {
        id: req.params.comentarioId,
        comunicado_id: req.params.id,
        organizacao_id: req.utilizador.organizacao_id,
      },
    });
    if (!comentario) return res.status(404).json({ error: "Comentário não encontrado" });

    // So o autor ou um gestor de comunicados pode eliminar.
    if (String(comentario.utilizador_id) !== String(req.utilizador.id) && !isGestor(req)) {
      return res.status(403).json({ error: "Sem permissão para eliminar este comentário" });
    }

    await comentario.destroy();
    return res.status(200).json({ mensagem: "Comentário eliminado" });
  } catch (e) {
    console.log("Erro ao eliminar comentário:", e.message);
    return res.status(500).json({ error: "Erro interno do servidor" });
  }
};

module.exports = {
  list, get, create, update, remove, togglePublicado, downloadAnexo, destinatarios,
  listarComentarios, criarComentario, removerComentario,
};
