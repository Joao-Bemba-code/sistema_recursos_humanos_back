var express = require("express");
var router = express.Router();
var documentoController = require("../controllers/documentoController");
var { requireModulo } = require("../protect/rbac");

router.get("/resumo", requireModulo("documentos_colaborador", "read"), documentoController.resumo);

module.exports = router;
