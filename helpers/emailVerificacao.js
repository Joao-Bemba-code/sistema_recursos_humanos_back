var crypto = require("crypto");
var email = require("./email");

// ==================== VERIFICACAO DE EMAIL ====================
// O token vai no link enviado por email; na base de dados fica apenas o hash
// SHA-256 (nunca o token em claro). O link expira em 24 horas.

var VALIDADE_HORAS = 24;

function gerarToken() {
  var token = crypto.randomBytes(32).toString("hex");
  return { token: token, hash: hashToken(token) };
}

function hashToken(token) {
  return crypto.createHash("sha256")
    .update("sghr-email-verify-v1:" + String(token || ""))
    .digest("hex");
}

function urlBase() {
  var url = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://www.kamgest-srh.com";
  return String(url).replace(/\/+$/, "");
}

function linkVerificacao(token) {
  return urlBase() + "/verificar-email?token=" + encodeURIComponent(token);
}

function escapar(valor) {
  return String(valor === null || valor === undefined ? "" : valor)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Envia o email de confirmacao para o endereco actual do utilizador.
// Devolve sempre { enviado, mensagem, smtp_configurado } para a API poder
// informar o administrador sem expor detalhes tecnicos.
async function enviarVerificacao(utilizador, token) {
  var link = linkVerificacao(token);
  var nome = utilizador && utilizador.nome_completo ? utilizador.nome_completo : "utilizador";
  var para = utilizador && utilizador.email ? utilizador.email : "";
  var html =
    "<div style=\"margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1f2937\">" +
    "<div style=\"max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden\">" +
    "<div style=\"padding:20px 24px;background:#0f766e;color:#ffffff;font-size:20px;font-weight:bold\">SRH - Plataforma SGHR</div>" +
    "<div style=\"padding:24px\">" +
    "<h2 style=\"margin:0 0 12px;font-size:18px\">Confirme o seu email</h2>" +
    "<p>Ol&aacute; <strong>" + escapar(nome) + "</strong>,</p>" +
    "<p>Recebemos um pedido para confirmar este endere&ccedil;o de email na plataforma SGHR. Clique no bot&atilde;o abaixo para confirmar a sua conta.</p>" +
    "<p style=\"margin:20px 0\"><a href=\"" + escapar(link) + "\" style=\"display:inline-block;padding:12px 22px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold\">Confirmar email</a></p>" +
    "<p style=\"font-size:13px;color:#6b7280\">Se o bot&atilde;o n&atilde;o funcionar, copie e abra este endere&ccedil;o no navegador:<br><span style=\"word-break:break-all\">" + escapar(link) + "</span></p>" +
    "<p style=\"font-size:13px;color:#6b7280\">Este link expira em " + VALIDADE_HORAS + " horas. Se n&atilde;o foi voc&ecirc; que pediu, ignore este email.</p>" +
    "<p style=\"margin:24px 0 0;font-size:12px;color:#6b7280\">Este email foi enviado automaticamente pela plataforma SGHR. N&atilde;o responda directamente a este endere&ccedil;o.</p>" +
    "</div></div></div>";
  var texto =
    "Olá " + nome + ",\n\n" +
    "Confirme o seu email na plataforma SGHR abrindo o link abaixo (expira em " + VALIDADE_HORAS + " horas):\n" +
    link + "\n\n" +
    "Se não pediu esta confirmação, ignore este email.\n";
  var resultado = await email.enviar(para, "Confirmar email - Plataforma SGHR", html, texto);
  resultado.smtp_configurado = email.configurado();
  return resultado;
}

// Gera um novo token, guarda o hash no utilizador e envia o email.
async function emitirEEnviar(utilizador) {
  var gerado = gerarToken();
  var expira = new Date(Date.now() + VALIDADE_HORAS * 60 * 60 * 1000);
  await utilizador.update({
    token_verificacao_email: gerado.hash,
    token_verificacao_expira: expira,
  });
  return await enviarVerificacao(utilizador, gerado.token);
}

// Dispara em segundo plano (nunca bloqueia nem rebenta a accao principal).
function emitirEmSegundoPlano(utilizador) {
  Promise.resolve()
    .then(function () { return emitirEEnviar(utilizador); })
    .catch(function (e) {
      console.log(" Aviso: não foi possível enviar o email de verificação:", e.message);
    });
}

// ==================== CODIGO OTP POR EMAIL (2FA) ====================

// Envia o codigo de 6 digitos para o email confirmado do utilizador.
async function enviarCodigoOtp(utilizador, codigo) {
  var nome = utilizador && utilizador.nome_completo ? utilizador.nome_completo : "utilizador";
  var para = utilizador && utilizador.email ? utilizador.email : "";
  var minutos = 10;
  var html =
    "<div style=\"margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1f2937\">" +
    "<div style=\"max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden\">" +
    "<div style=\"padding:20px 24px;background:#0f766e;color:#ffffff;font-size:20px;font-weight:bold\">SRH - Plataforma SGHR</div>" +
    "<div style=\"padding:24px\">" +
    "<h2 style=\"margin:0 0 12px;font-size:18px\">C&#243;digo de verifica&#231;&#227;o</h2>" +
    "<p>Ol&aacute; <strong>" + escapar(nome) + "</strong>,</p>" +
    "<p>Recebemos um pedido para entrar na sua conta SGHR. Introduza este c&oacute;digo na p&aacute;gina de verifica&ccedil;&atilde;o:</p>" +
    "<p style=\"margin:20px 0;text-align:center;font-size:32px;font-weight:bold;letter-spacing:8px;color:#0f766e\">" + escapar(codigo) + "</p>" +
    "<p style=\"font-size:13px;color:#6b7280\">O c&oacute;digo &eacute; v&aacute;lido durante " + minutos + " minutos e s&oacute; pode ser usado uma vez. N&atilde;o o partilhe com ningu&eacute;m.</p>" +
    "<p style=\"font-size:13px;color:#6b7280\">Se n&atilde;o foi voc&ecirc; que tentou entrar, ignore este email e altere a sua palavra-passe.</p>" +
    "</div></div></div>";
  var texto =
    "Olá " + nome + ",\n\n" +
    "O seu código de verificação SGHR é: " + codigo + "\n" +
    "Válido durante " + minutos + " minutos. Não partilhe este código com ninguém.\n";
  return await email.enviar(para, "Código de verificação - Plataforma SGHR", html, texto);
}

// ==================== RECUPERACAO DE PALAVRA-PASSE ====================

var VALIDADE_RECUPERACAO_MINUTOS = 30;

function gerarTokenRecuperacao() {
  var token = crypto.randomBytes(32).toString("hex");
  return { token: token, hash: hashTokenRecuperacao(token) };
}

function hashTokenRecuperacao(token) {
  return crypto.createHash("sha256")
    .update("sghr-password-reset-v1:" + String(token || ""))
    .digest("hex");
}

function linkRecuperacao(token) {
  return urlBase() + "/redefinir-senha?token=" + encodeURIComponent(token);
}

async function enviarRecuperacaoSenha(utilizador, token) {
  var link = linkRecuperacao(token);
  var nome = utilizador && utilizador.nome_completo ? utilizador.nome_completo : "utilizador";
  var para = utilizador && utilizador.email ? utilizador.email : "";
  var html =
    "<div style=\"margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1f2937\">" +
    "<div style=\"max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden\">" +
    "<div style=\"padding:20px 24px;background:#0f766e;color:#ffffff;font-size:20px;font-weight:bold\">SRH - Plataforma SGHR</div>" +
    "<div style=\"padding:24px\">" +
    "<h2 style=\"margin:0 0 12px;font-size:18px\">Recuperar a palavra-passe</h2>" +
    "<p>Ol&aacute; <strong>" + escapar(nome) + "</strong>,</p>" +
    "<p>Recebemos um pedido para criar uma nova palavra-passe para a sua conta SGHR. Clique no bot&atilde;o abaixo:</p>" +
    "<p style=\"margin:20px 0\"><a href=\"" + escapar(link) + "\" style=\"display:inline-block;padding:12px 22px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold\">Criar nova palavra-passe</a></p>" +
    "<p style=\"font-size:13px;color:#6b7280\">Se o bot&atilde;o n&atilde;o funcionar, copie e abra este endere&ccedil;o no navegador:<br><span style=\"word-break:break-all\">" + escapar(link) + "</span></p>" +
    "<p style=\"font-size:13px;color:#6b7280\">Este link expira em " + VALIDADE_RECUPERACAO_MINUTOS + " minutos e s&oacute; pode ser usado uma vez. Se n&atilde;o foi voc&ecirc; que pediu, ignore este email; a sua palavra-passe actual continua v&aacute;lida.</p>" +
    "</div></div></div>";
  var texto =
    "Olá " + nome + ",\n\n" +
    "Recebemos um pedido para recuperar a palavra-passe da sua conta SGHR.\n" +
    "Abra este link para criar uma nova palavra-passe (expira em " + VALIDADE_RECUPERACAO_MINUTOS + " minutos):\n" +
    link + "\n\n" +
    "Se não foi você que pediu, ignore este email.\n";
  return await email.enviar(para, "Recuperar palavra-passe - Plataforma SGHR", html, texto);
}

module.exports = {
  VALIDADE_HORAS: VALIDADE_HORAS,
  VALIDADE_RECUPERACAO_MINUTOS: VALIDADE_RECUPERACAO_MINUTOS,
  gerarToken: gerarToken,
  hashToken: hashToken,
  linkVerificacao: linkVerificacao,
  enviarVerificacao: enviarVerificacao,
  emitirEEnviar: emitirEEnviar,
  emitirEmSegundoPlano: emitirEmSegundoPlano,
  enviarCodigoOtp: enviarCodigoOtp,
  gerarTokenRecuperacao: gerarTokenRecuperacao,
  hashTokenRecuperacao: hashTokenRecuperacao,
  linkRecuperacao: linkRecuperacao,
  enviarRecuperacaoSenha: enviarRecuperacaoSenha,
};
