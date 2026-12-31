var nodemailer = require("nodemailer");

// Servico de email da plataforma. Usado para enviar as credenciais da conta
// de demonstracao ao email informado no pedido da landing page.
// Configuracao por variaveis de ambiente (nunca por codigo):
//   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS,
//   SMTP_FROM (ou EMAIL_FROM), SMTP_REPLY_TO
// Se SMTP_HOST nao estiver definido, o envio e ignorado com aviso: a accao
// principal (criar conta) nunca e bloqueada por falta de configuracao.

var configurado = function () {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
};

var transporte = null;
var obterTransporte = function () {
  if (transporte) return transporte;
  var porta = parseInt(process.env.SMTP_PORT, 10) || 587;
  transporte = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: porta,
    secure: String(process.env.SMTP_SECURE || "").toLowerCase() === "true" || porta === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    // Exige sempre ligacao cifrada (STARTTLS em 587/2525, TLS directo em 465)
    // e nunca aceita certificados invalidos.
    requireTLS: true,
    tls: {
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
  return transporte;
};

// Remove quebras de linha e caracteres de controlo de cabecalhos de email
// (assunto, remetente, reply-to) para impedir header injection.
var limparCabecalho = function (valor) {
  return String(valor === null || valor === undefined ? "" : valor)
    .replace(/[\r\n]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
};

// Valida um endereco de email simples antes de o usar como destino.
var emailValido = function (endereco) {
  var texto = limparCabecalho(endereco);
  return texto.length > 3 && texto.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(texto);
};

var escapar = function (valor) {
  return String(valor === null || valor === undefined ? "" : valor)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
};

var moldura = function (titulo, conteudo) {
  return "<div style=\"margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1f2937\">" +
    "<div style=\"max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden\">" +
    "<div style=\"padding:20px 24px;background:#0f766e;color:#ffffff;font-size:20px;font-weight:bold\">SRH · Plataforma SGHR</div>" +
    "<div style=\"padding:24px\"><h2 style=\"margin:0 0 12px;font-size:18px\">" + escapar(titulo) + "</h2>" +
    conteudo +
    "<p style=\"margin:24px 0 0;font-size:12px;color:#6b7280\">Este email foi enviado automaticamente pela plataforma SGHR. Não responda directamente a este endereço.</p>" +
    "</div></div></div>";
};

// Envio generico. Devolve sempre { enviado, mensagem } para a API poder
// informar o administrador sem expor detalhes tecnicos ao utilizador final.
var enviar = async function (para, assunto, html, texto) {
  if (!para) return { enviado: false, mensagem: "Sem endereço de destino." };
  if (!emailValido(para)) return { enviado: false, mensagem: "Endereço de destino inválido." };
  if (!configurado()) {
    console.log(" Aviso: SMTP nao configurado; email nao enviado para " + limparCabecalho(para));
    return { enviado: false, mensagem: "Serviço de email não configurado no servidor." };
  }
  try {
    var remetente = limparCabecalho(process.env.SMTP_FROM || process.env.EMAIL_FROM || "Plataforma SGHR <nao-responder@kamgest-srh.com>");
    var opcoes = {
      from: remetente,
      to: limparCabecalho(para),
      subject: limparCabecalho(assunto),
      html: html,
      text: texto || "",
    };
    if (process.env.SMTP_REPLY_TO) opcoes.replyTo = limparCabecalho(process.env.SMTP_REPLY_TO);
    var info = await obterTransporte().sendMail(opcoes);
    return { enviado: true, mensagem: "Email enviado (" + info.messageId + ").", messageId: info.messageId };
  } catch (e) {
    console.log(" Erro ao enviar email:", e.message);
    return { enviado: false, mensagem: "Não foi possível enviar o email: " + e.message };
  }
};

// Credenciais da conta criada a partir de um pedido de demonstracao.
var enviarCredenciaisDemo = async function (dados) {
  var nome = dados.nome || dados.empresa || "utilizador";
  var email = dados.email;
  var password = dados.password;
  var url = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://www.kamgest-srh.com";
  var dias = parseInt(dados.dias, 10) || 7;
  var fim = dados.data_fim || "";

  var html = moldura(
    "A sua conta de demonstração está pronta",
    "<p>Olá <strong>" + escapar(nome) + "</strong>,</p>" +
    "<p>Criámos uma conta de demonstração para <strong>" + escapar(dados.empresa || nome) + "</strong> com <strong>" + dias + " dias</strong> de uso" + (fim ? " (até " + escapar(fim) + ")" : "") + ".</p>" +
    "<div style=\"margin:20px 0;padding:16px;background:#f3f4f6;border:1px solid #e5e7eb;border-radius:8px\">" +
    "<p style=\"margin:0 0 8px;font-size:13px;color:#6b7280\">Acesso em</p>" +
    "<p style=\"margin:0 0 16px;font-size:15px\"><a href=\"" + escapar(url) + "/login\">" + escapar(url) + "/login</a></p>" +
    "<p style=\"margin:0 0 8px;font-size:13px;color:#6b7280\">Email / utilizador</p>" +
    "<p style=\"margin:0 0 16px;font-size:15px;font-weight:bold\">" + escapar(email) + "</p>" +
    "<p style=\"margin:0 0 8px;font-size:13px;color:#6b7280\">Palavra-passe temporária</p>" +
    "<p style=\"margin:0;font-size:16px;font-weight:bold;letter-spacing:1px\">" + escapar(password) + "</p>" +
    "</div>" +
    "<p style=\"font-size:14px\">Por segurança, será-lhe pedido que altere esta palavra-passe no primeiro acesso. Guarde estas credenciais num local seguro.</p>"
  );

  var texto =
    "Olá " + nome + ",\n\n" +
    "Criámos a sua conta de demonstração (" + dias + " dias" + (fim ? ", até " + fim : "") + ").\n" +
    "Acesso: " + url + "/login\n" +
    "Email: " + email + "\n" +
    "Palavra-passe temporária: " + password + "\n\n" +
    "Deverá alterar a palavra-passe no primeiro acesso.\n";

  return enviar(email, "Credenciais da sua conta de demonstração · Plataforma SGHR", html, texto);
};

module.exports = { configurado, enviar, enviarCredenciaisDemo, limparCabecalho, emailValido };
