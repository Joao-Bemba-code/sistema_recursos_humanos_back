var express = require("express");
var rateLimit = require("express-rate-limit");
var router = express.Router();
var controller = require("../controllers/integracoesController");
var { autenticarChaveApi } = require("../protect/chaveApi");

// API de integracao para outros sistemas (ex.: sistema central de RH).
// Autenticacao por chave de API (cabecalho X-API-Key ou Authorization: Bearer).
// Cada chave so da acesso aos dados da sua organizacao.

var limiteIntegracao = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Aguarde um minuto e tente novamente." },
});

router.use(limiteIntegracao);

router.get("/v1/colaboradores", autenticarChaveApi("colaboradores:ler"), controller.listarColaboradores);
router.get("/v1/colaboradores/:id", autenticarChaveApi("colaboradores:ler"), controller.obterColaborador);

module.exports = router;
