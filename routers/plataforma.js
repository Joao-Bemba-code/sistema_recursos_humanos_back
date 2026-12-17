var express = require("express");
var rateLimit = require("express-rate-limit");
var router = express.Router();
var controller = require("../controllers/plataformaController");
var authController = require("../controllers/authController");
var { authenticate } = require("../protect/auth");
var { requireSuperAdmin } = require("../protect/rbac");

var limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiadas tentativas. Tente novamente mais tarde." },
});

// Login publico e exclusivo da plataforma (nao e o login das organizacoes).
router.post("/login", limiteLogin, authController.loginPlataforma);

// Painel da plataforma: so contas com super_admin = true.
// Nao pertence a nenhuma organizacao e nao expoe dados de nenhuma delas
// (apenas contagens agregadas).
router.use(authenticate);
router.get("/resumo", requireSuperAdmin, controller.resumo);
router.get("/organizacoes", requireSuperAdmin, controller.listar);
router.post("/organizacoes", requireSuperAdmin, controller.criar);
router.put("/organizacoes/:id", requireSuperAdmin, controller.actualizar);
router.post("/organizacoes/:id/estado", requireSuperAdmin, controller.alterarEstado);
router.post("/organizacoes/:id/logo", requireSuperAdmin, controller.carregarLogo);
router.post("/organizacoes/:id/modelo-contrato", requireSuperAdmin, controller.carregarModeloContrato);
router.delete("/organizacoes/:id/modelo-contrato", requireSuperAdmin, controller.removerModeloContrato);
// Repor a palavra-passe de uma conta da organizacao (suporte).
router.get("/organizacoes/:id/utilizadores", requireSuperAdmin, controller.listarUtilizadores);
router.post("/organizacoes/:id/utilizadores/:utilizadorId/senha", requireSuperAdmin, controller.reporSenha);
// Pedidos de demonstracao da landing page (apenas super-admin).
router.get("/demonstracoes", requireSuperAdmin, controller.listarDemonstracoes);
router.patch("/demonstracoes/:id", requireSuperAdmin, controller.actualizarDemonstracao);

module.exports = router;
