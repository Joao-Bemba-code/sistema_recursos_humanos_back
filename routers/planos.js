var express = require("express");
var router = express.Router();
var controller = require("../controllers/planoController");
var { authenticate } = require("../protect/auth");
var { requireSuperAdmin } = require("../protect/rbac");

// Planos comerciais: apenas o super-admin da plataforma.
router.use(authenticate);
router.use(requireSuperAdmin);
router.get("/", controller.listar);
router.post("/", controller.criar);
router.put("/:id", controller.actualizar);
router.delete("/:id", controller.remover);

module.exports = router;
