// Teste rapido do servico de email (SMTP).
// Uso:
//   npm run testar-email -- destino@exemplo.com
// Le as variaveis SMTP_* do .env (local) ou do ambiente (servidor).
// Nunca imprime a palavra-passe nem o conteudo completo das variaveis.

require("dotenv").config();
var email = require("../helpers/email");

var destino = String(process.argv[2] || process.env.TESTE_EMAIL_PARA || "").trim();

var mostrarConfig = function () {
  console.log("SMTP configurado:", email.configurado() ? "sim" : "nao");
  console.log("  SMTP_HOST:", process.env.SMTP_HOST || "(vazio)");
  console.log("  SMTP_PORT:", process.env.SMTP_PORT || "(padrao 587)");
  console.log("  SMTP_SECURE:", process.env.SMTP_SECURE || "(automatico)");
  console.log("  SMTP_USER:", process.env.SMTP_USER || "(vazio)");
  console.log("  SMTP_PASS:", process.env.SMTP_PASS ? "(definida)" : "(vazia)");
  console.log("  SMTP_FROM:", process.env.SMTP_FROM || process.env.EMAIL_FROM || "(padrao)");
  console.log("  APP_URL:", process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "(padrao)");
};

(async function () {
  mostrarConfig();

  if (!email.configurado()) {
    console.log("\nFalta SMTP_HOST, SMTP_USER ou SMTP_PASS. Defina essas variaveis no .env ou no painel do servidor.");
    process.exit(1);
  }

  if (!destino || destino.indexOf("@") === -1) {
    console.log("\nIndique um email de destino: npm run testar-email -- destino@exemplo.com");
    process.exit(1);
  }

  console.log("\nA enviar email de teste para " + destino + "...");
  var resultado = await email.enviar(
    destino,
    "Teste de email · Plataforma SGHR",
    "<p>Este é um email de teste do SGHR. Se o recebeu, o servidor de email está a funcionar.</p>",
    "Este é um email de teste do SGHR. Se o recebeu, o servidor de email está a funcionar."
  );

  console.log("Resultado:", resultado.enviado ? "ENVIADO" : "FALHOU");
  console.log("Detalhe:", resultado.mensagem || "(sem detalhes)");
  process.exit(resultado.enviado ? 0 : 1);
})().catch(function (e) {
  console.log("Erro inesperado:", e.message);
  process.exit(1);
});
