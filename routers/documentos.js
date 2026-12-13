var express = require("express");
var router = express.Router();
var documentoController = require("../controllers/documentoController");
var modeloController = require("../controllers/documentoTemplateController");
var { requireModulo } = require("../protect/rbac");

var ler = requireModulo("documentos_colaborador", "read");
var criar = requireModulo("documentos_colaborador", "create");
var atualizar = requireModulo("documentos_colaborador", "update");
var apagar = requireModulo("documentos_colaborador", "delete");

// Resumo geral da gestao documental (documentos anexados aos colaboradores)
router.get("/resumo", ler, documentoController.resumo);

// ==================== BANCO DE MODELOS ====================
// Rotas fixas antes de /templates/:id para nao serem apanhadas pelo parametro.
router.get("/templates/variaveis", ler, modeloController.variaveis);
router.get("/templates", ler, modeloController.list);
router.post("/templates/base", criar, modeloController.criarModelosBase);
router.post("/templates", criar, modeloController.create);
router.get("/templates/:id", ler, modeloController.get);
router.put("/templates/:id", atualizar, modeloController.update);
router.delete("/templates/:id", apagar, modeloController.remove);
router.post("/templates/:id/duplicar", criar, modeloController.duplicar);
router.post("/templates/:id/preview", ler, modeloController.preview);
router.post("/templates/:id/emitir", criar, modeloController.emitir);

// ==================== DOCUMENTOS EMITIDOS ====================
router.get("/emitidos", ler, modeloController.listarEmitidos);
router.get("/emitidos/:id/ficheiro", ler, modeloController.ficheiroEmitido);
router.get("/emitidos/:id", ler, modeloController.getEmitido);
router.post("/emitidos/:id/anular", apagar, modeloController.anular);

module.exports = router;
