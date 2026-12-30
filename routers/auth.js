var express = require("express");
var rateLimit = require("express-rate-limit");
var router = express.Router();
var authController = require("../controllers/authController");
var { authenticate } = require("../protect/auth");
var { requireModuloOuRole } = require("../protect/rbac");
var { authValidation } = require("../validators");

// Limite anti-forca-bruta nos logins publicos.
// 10 tentativas falhadas por IP em 15 minutos; um login valido nao conta.
var limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiadas tentativas. Tente novamente mais tarde." },
});

// Limite para confirmar/reenviar email (evita abuso do envio de emails).
var limiteEmail = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Aguarde alguns minutos e tente novamente." },
});

// Limite para accoes sensiveis da conta (2FA, dispositivos).
var limiteSeguranca = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Aguarde alguns minutos e tente novamente." },
});

router.post("/login", limiteLogin, authValidation, authController.login);
// Criar contas exige a mesma permissao da gestao de utilizadores (matriz ou
// perfis classicos de RH); nao basta estar autenticado.
router.post("/register", authenticate, requireModuloOuRole("utilizadores", "create", "Administrador Geral", "Director Geral", "Director de Recursos Humanos"), authValidation, authController.register);
router.get("/profile", authenticate, authController.getProfile);
router.put("/change-password", authenticate, authController.changePassword);
// Alterar o proprio email (painel). Pede a palavra-passe actual e envia link
// de confirmacao para o novo endereco.
router.put("/change-email", authenticate, limiteEmail, authController.alterarMeuEmail);

// ==================== RECUPERAR PALAVRA-PASSE ====================
// Pedido publico: envia link apenas para contas com email confirmado.
router.post("/recuperar-senha", limiteEmail, authController.recuperarSenha);
// Confirma se o token do link de recuperacao ainda e valido (expirado/uso unico).
router.post("/redefinir-senha/validar", limiteEmail, authController.validarTokenRecuperacao);
// Define a nova palavra-passe a partir do token recebido por email.
router.post("/redefinir-senha", limiteLogin, authController.redefinirSenha);

// ==================== 2FA ====================
// Concluir o login com codigo da aplicacao autenticadora (ou recuperacao).
router.post("/2fa/verificar", limiteLogin, authController.verificar2fa);
// Pedir codigo OTP de 6 digitos por email (metodo principal do 2FA).
router.post("/2fa/enviar-email", limiteEmail, authController.enviarCodigo2faEmail);
// Com sessao aberta: pedir codigo por email para uma accao da conta.
router.post("/2fa/enviar-codigo", authenticate, limiteEmail, authController.enviarCodigo2faSessao);
// Activar o 2FA por email: iniciar (envia codigo) e confirmar (valida codigo).
router.post("/2fa/email/iniciar", authenticate, limiteEmail, authController.iniciar2faEmail);
router.post("/2fa/email/confirmar", authenticate, limiteLogin, authController.confirmar2faEmail);
// Configuracao e gestao (precisa de sessao).
router.post("/2fa/configurar", authenticate, limiteSeguranca, authController.configurar2fa);
router.post("/2fa/activar", authenticate, limiteSeguranca, authController.activar2fa);
router.post("/2fa/desativar", authenticate, limiteSeguranca, authController.desativar2fa);
router.post("/2fa/codigos-recuperacao", authenticate, limiteSeguranca, authController.regenerarCodigosRecuperacao);
router.get("/2fa/dispositivos", authenticate, authController.listarDispositivos);
router.delete("/2fa/dispositivos/:id", authenticate, limiteSeguranca, authController.revogarDispositivo);
router.delete("/2fa/dispositivos", authenticate, limiteSeguranca, authController.revogarTodosDispositivos);

// ==================== VERIFICACAO DE EMAIL ====================
router.post("/verificar-email", limiteEmail, authController.confirmarEmail);
router.post("/verificar-email/reenviar", limiteEmail, authController.reenviarVerificacao);
router.post("/email/reenviar-verificacao", authenticate, limiteEmail, authController.reenviarVerificacaoAutenticado);

module.exports = router;
