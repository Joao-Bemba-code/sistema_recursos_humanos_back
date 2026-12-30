var express = require("express");
var rateLimit = require("express-rate-limit");
var router = express.Router();
var controller = require("../controllers/publicoController");
var suporte = require("../controllers/suporteController");
var { authenticateOptional } = require("../protect/auth");

// Limite para o formulario publico da landing page.
var limiteDemonstracao = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Tente novamente mais tarde." },
});

// Limites do chat de suporte publico (widget na landing, login e sistema).
var limiteSuporteInicio = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiadas conversas iniciadas. Tente novamente dentro de alguns minutos." },
});
var limiteSuporteMensagem = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiadas mensagens. Aguarde alguns minutos e tente novamente." },
});
var limiteSuporteTicket = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados tickets abertos. Aguarde antes de abrir outro." },
});

router.get("/planos", controller.listarPlanos);
router.post("/demonstracao", limiteDemonstracao, controller.criarPedidoDemonstracao);

// Suporte: chat de ajuda (base de conhecimento + tickets).
// As rotas sao publicas, mas o acesso a uma conversa exige sempre o token
// secreto devolvido ao cria-la (alem do id).
router.get("/suporte/artigos", suporte.listarArtigosPublicos);
router.post("/suporte/conversas", limiteSuporteInicio, authenticateOptional, suporte.iniciarConversa);
router.get("/suporte/conversas/:id", authenticateOptional, suporte.obterConversa);
router.post("/suporte/conversas/:id/mensagens", limiteSuporteMensagem, authenticateOptional, suporte.enviarMensagem);
router.post("/suporte/conversas/:id/ticket", limiteSuporteTicket, authenticateOptional, suporte.abrirTicket);

module.exports = router;
