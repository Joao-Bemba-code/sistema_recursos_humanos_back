var express = require("express");
var router = express.Router();
var organizacaoController = require("../controllers/organizacaoController");
var { requireModuloOuRole, requireSuperAdmin } = require("../protect/rbac");
var { exigirModuloPlano } = require("../protect/planoModulos");
var { Organizacao } = require("../models");
var { guardarFicheiro, urlDoFicheiro, apagarFicheiroDeUrl } = require("../helpers/ficheiros");

// Configuracoes (organizacao): matriz de permissoes no modulo "configuracoes"
// + perfis classicos como alternativa.
// Listar/editar: cada conta ve apenas a sua organizacao (o super-admin ve
// todas). Criar e desactivar passam a ser actos exclusivos da plataforma.
router.get("/", requireModuloOuRole("configuracoes", "read", "Administrador Geral", "Director Geral"), organizacaoController.list);
router.get("/:id", requireModuloOuRole("configuracoes", "read", "Administrador Geral", "Director Geral"), organizacaoController.getById);
router.post("/", requireSuperAdmin, organizacaoController.create);
router.put("/:id", exigirModuloPlano("configuracoes"), requireModuloOuRole("configuracoes", "update", "Administrador Geral", "Director Geral"), organizacaoController.update);
router.delete("/:id", requireSuperAdmin, organizacaoController.remove);

router.post("/:id/logo", exigirModuloPlano("configuracoes"), requireModuloOuRole("configuracoes", "update", "Administrador Geral", "Director Geral"), async function (req, res) {
  try {
    var org = await Organizacao.findByPk(req.params.id);
    // So o dono da organizacao (ou o super-admin) pode trocar o logo.
    var podeEditar = org && (req.utilizador.super_admin || String(org.id) === String(req.utilizador.organizacao_id));
    if (!podeEditar) return res.status(404).json({ error: "Organizacao nao encontrada" });

    if (!req.files || !req.files.logo) {
      return res.status(400).json({ error: "Nenhum ficheiro enviado" });
    }

    var guardado = await guardarFicheiro({
      file: req.files.logo,
      pasta: "logos",
      organizacao_id: org.id,
      carregado_por: req.utilizador.id,
    });

    // O logo antigo (Cloudinary ou disco) deixa de ser usado
    if (org.logo_url) {
      await apagarFicheiroDeUrl(org.logo_url);
    }

    var logoUrl = urlDoFicheiro(guardado) + "?v=" + Date.now();
    await org.update({ logo_url: logoUrl });

    return res.status(200).json({ mensagem: "Logo atualizado com sucesso", dados: { logo_url: logoUrl } });
  } catch (e) {
    var limite = /demasiado grande/i.test(e.message);
    console.log("Erro ao upload logo:", e.message);
    return res.status(limite ? 413 : 500).json({ error: limite ? e.message : "Erro ao fazer upload do logo" });
  }
});

// Modelo de contrato passou para a Gestao Documental: usa a permissao desse
// modulo (com os perfis classicos como alternativa).
router.post("/:id/modelo-contrato", exigirModuloPlano("documentos_colaborador"), requireModuloOuRole("documentos_colaborador", "update", "Administrador Geral", "Director Geral"), async function (req, res) {
  try {
    var org = await Organizacao.findByPk(req.params.id);
    var podeEditar = org && (req.utilizador.super_admin || String(org.id) === String(req.utilizador.organizacao_id));
    if (!podeEditar) return res.status(404).json({ error: "Organizacao nao encontrada" });

    var ficheiro = (req.files && (req.files.modelo || req.files.ficheiro || req.files.documento)) || null;
    if (!ficheiro) {
      return res.status(400).json({ error: "Nenhum ficheiro enviado" });
    }

    var guardado = await guardarFicheiro({
      file: ficheiro,
      pasta: "contratos_modelos",
      organizacao_id: org.id,
      carregado_por: req.utilizador.id,
    });

    if (org.modelo_contrato_url) {
      await apagarFicheiroDeUrl(org.modelo_contrato_url);
    }

    var modeloUrl = urlDoFicheiro(guardado);
    var modeloNome = guardado.nome || ficheiro.name || "modelo_contrato";
    await org.update({ modelo_contrato_url: modeloUrl, modelo_contrato_nome: modeloNome });

    return res.status(200).json({
      mensagem: "Modelo de contrato atualizado com sucesso",
      dados: { modelo_contrato_url: modeloUrl, modelo_contrato_nome: modeloNome },
    });
  } catch (e) {
    var limite = /demasiado grande/i.test(e.message);
    console.log("Erro ao upload modelo contrato:", e.message);
    return res.status(limite ? 413 : 500).json({ error: limite ? e.message : "Erro ao fazer upload do modelo de contrato" });
  }
});

router.delete("/:id/modelo-contrato", exigirModuloPlano("documentos_colaborador"), requireModuloOuRole("documentos_colaborador", "update", "Administrador Geral", "Director Geral"), async function (req, res) {
  try {
    var org = await Organizacao.findByPk(req.params.id);
    var podeEditar = org && (req.utilizador.super_admin || String(org.id) === String(req.utilizador.organizacao_id));
    if (!podeEditar) return res.status(404).json({ error: "Organizacao nao encontrada" });

    if (org.modelo_contrato_url) {
      await apagarFicheiroDeUrl(org.modelo_contrato_url);
    }
    await org.update({ modelo_contrato_url: null, modelo_contrato_nome: null });

    return res.status(200).json({ mensagem: "Modelo de contrato removido com sucesso" });
  } catch (e) {
    console.log("Erro ao remover modelo contrato:", e.message);
    return res.status(500).json({ error: "Erro ao remover o modelo de contrato" });
  }
});

module.exports = router;
