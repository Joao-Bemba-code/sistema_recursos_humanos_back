var express = require("express");
var rateLimit = require("express-rate-limit");
var router = express.Router();
var controller = require("../controllers/publicoController");

// Limite para o formulario publico da landing page.
var limiteDemonstracao = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Tente novamente mais tarde." },
});

router.get("/planos", controller.listarPlanos);
router.post("/demonstracao", limiteDemonstracao, controller.criarPedidoDemonstracao);

module.exports = router;
