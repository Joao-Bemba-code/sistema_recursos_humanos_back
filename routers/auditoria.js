var express = require("express");
var router = express.Router();
var controller = require("../controllers/auditoriaController");
var { authenticate } = require("../protect/auth");

// Consulta de auditoria. O controller isola por organizacao (super-admin ve
// tudo; administrador de org ve apenas os eventos da sua organizacao).
router.use(authenticate);
router.get("/", controller.listar);
router.get("/resumo", controller.resumo);
router.get("/exportar", controller.exportar);

module.exports = router;
