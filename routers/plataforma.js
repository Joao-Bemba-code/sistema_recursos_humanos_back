var express = require("express");
var rateLimit = require("express-rate-limit");
var router = express.Router();
var controller = require("../controllers/plataformaController");
var suporte = require("../controllers/suporteController");
var integracoes = require("../controllers/integracoesController");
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

// Limite mais apertado para accoes sensiveis do painel (criar contas, repor
// palavras-passe, converter pedidos).
var limiteSensivel = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Aguarde alguns minutos e tente novamente." },
});

// Login publico e exclusivo da plataforma (nao e o login das organizacoes).
router.post("/login", limiteLogin, authController.loginPlataforma);

// Painel da plataforma: so contas com super_admin = true.
// Nao pertence a nenhuma organizacao e nao expoe dados de nenhuma delas
// (apenas contagens agregadas).
router.use(authenticate);
router.get("/resumo", requireSuperAdmin, controller.resumo);
router.get("/organizacoes", requireSuperAdmin, controller.listar);
router.post("/organizacoes", limiteSensivel, requireSuperAdmin, controller.criar);
router.put("/organizacoes/:id", limiteSensivel, requireSuperAdmin, controller.actualizar);
router.post("/organizacoes/:id/estado", limiteSensivel, requireSuperAdmin, controller.alterarEstado);
router.post("/organizacoes/:id/logo", limiteSensivel, requireSuperAdmin, controller.carregarLogo);
router.post("/organizacoes/:id/modelo-contrato", limiteSensivel, requireSuperAdmin, controller.carregarModeloContrato);
router.delete("/organizacoes/:id/modelo-contrato", limiteSensivel, requireSuperAdmin, controller.removerModeloContrato);
// Repor a palavra-passe de uma conta da organizacao (suporte).
router.get("/organizacoes/:id/utilizadores", requireSuperAdmin, controller.listarUtilizadores);
router.post("/organizacoes/:id/utilizadores/:utilizadorId/senha", limiteSensivel, requireSuperAdmin, controller.reporSenha);
// Pedidos de demonstracao da landing page (apenas super-admin).
router.get("/demonstracoes", requireSuperAdmin, controller.listarDemonstracoes);
router.patch("/demonstracoes/:id", limiteSensivel, requireSuperAdmin, controller.actualizarDemonstracao);
// Converter pedido em conta de teste de 7 dias + envio de credenciais por email.
router.post("/demonstracoes/:id/converter", limiteSensivel, requireSuperAdmin, controller.converterDemonstracao);
router.post("/demonstracoes/:id/reenviar", limiteSensivel, requireSuperAdmin, controller.reenviarCredenciais);
router.post("/demonstracoes/:id/reactivar", limiteSensivel, requireSuperAdmin, controller.reactivarTeste);
// Metricas agregadas para os graficos do painel.
router.get("/metricas", requireSuperAdmin, controller.metricas);
// Modulos disponiveis para configurar os planos.
router.get("/modulos", requireSuperAdmin, controller.modulos);

// Suporte: base de conhecimento (artigos) e tickets do widget de ajuda.
router.get("/suporte/artigos", requireSuperAdmin, suporte.listarArtigosAdmin);
router.post("/suporte/artigos", limiteSensivel, requireSuperAdmin, suporte.criarArtigo);
router.put("/suporte/artigos/:id", limiteSensivel, requireSuperAdmin, suporte.actualizarArtigo);
router.delete("/suporte/artigos/:id", limiteSensivel, requireSuperAdmin, suporte.eliminarArtigo);
router.get("/suporte/tickets", requireSuperAdmin, suporte.listarTickets);
router.get("/suporte/tickets/:id", requireSuperAdmin, suporte.obterTicket);
router.post("/suporte/tickets/:id/mensagens", limiteSensivel, requireSuperAdmin, suporte.responderTicket);
router.patch("/suporte/tickets/:id", limiteSensivel, requireSuperAdmin, suporte.actualizarTicket);
router.post("/suporte/tickets/:id/artigo", limiteSensivel, requireSuperAdmin, suporte.criarArtigoDeTicket);

// Integracoes: chaves de API para outros sistemas lerem colaboradores.
router.get("/integracoes/meta", requireSuperAdmin, integracoes.meta);
router.get("/integracoes/chaves", requireSuperAdmin, integracoes.listarChaves);
router.post("/integracoes/chaves", limiteSensivel, requireSuperAdmin, integracoes.criarChave);
router.delete("/integracoes/chaves/:id", limiteSensivel, requireSuperAdmin, integracoes.revogarChave);
// A documentacao da API e restrita: o painel pede aqui um token curto (2 min)
// para abrir o Swagger numa nova aba; o token e trocado por cookie HttpOnly.
router.post("/integracoes/docs-token", limiteSensivel, requireSuperAdmin, integracoes.gerarTokenDocs);

// Seguranca das contas: lista quem tem email por confirmar / sem 2FA e permite
// ao dono da plataforma confirmar emails ou repor o 2FA de qualquer conta.
router.get("/seguranca/contas", requireSuperAdmin, controller.listarContasSeguranca);
router.post("/seguranca/contas/:utilizadorId/verificar-email", limiteSensivel, requireSuperAdmin, controller.verificarEmailConta);
router.post("/seguranca/contas/:utilizadorId/repor-2fa", limiteSensivel, requireSuperAdmin, controller.repor2faConta);

module.exports = router;
