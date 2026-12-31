// Ajuda de emergencia para o dono do servidor: repor o 2FA ou confirmar o
// email de uma conta que ficou sem acesso (ex.: perdeu o telemovel).
// So funciona com acesso ao servidor/BD; nao esta exposto na API.
//
// Uso:
//   node scripts/repor-seguranca.js --email=conta@exemplo.ao --acao=repor-2fa
//   node scripts/repor-seguranca.js --email=conta@exemplo.ao --acao=verificar-email
//   node scripts/repor-seguranca.js --acao=listar
//
// Acoes:
//   repor-2fa        desliga o 2FA e remove os dispositivos confiaveis
//   verificar-email  marca o email como confirmado (desbloqueia contas novas)
//   listar           mostra contas por confirmar / sem 2FA

var { sequelize, Utilizador, DispositivoConfiavel } = require("../models");

var obterArg = function (nome) {
  var prefixo = "--" + nome + "=";
  var args = process.argv.slice(2);
  for (var i = 0; i < args.length; i++) {
    if (args[i].indexOf(prefixo) === 0) return args[i].slice(prefixo.length);
  }
  return null;
};

var main = async function () {
  var acao = String(obterArg("acao") || "").trim().toLowerCase();
  var email = String(obterArg("email") || "").trim().toLowerCase();

  if (acao === "listar") {
    var contas = await Utilizador.findAll({
      attributes: ["nome_completo", "email", "username", "super_admin", "email_verificado",
        "email_verificacao_obrigatoria", "dois_fatores_activo"],
      order: [["email", "ASC"]],
    });
    contas.forEach(function (u) {
      console.log(
        (u.email || "") + " | " + (u.username || "") +
        " | email_confirmado=" + (u.email_verificado ? "sim" : "nao") +
        (u.email_verificacao_obrigatoria ? " (obrigatorio)" : "") +
        " | 2fa=" + (u.dois_fatores_activo ? "activo" : "inactivo") +
        (u.super_admin ? " | SUPER-ADMIN" : "")
      );
    });
    await sequelize.close();
    process.exit(0);
  }

  if (!email) {
    console.log("Indique --email=... (ou use --acao=listar).");
    await sequelize.close();
    process.exit(1);
  }
  var utilizador = await Utilizador.findOne({ where: { email: email } });
  if (!utilizador) {
    console.log("Conta nao encontrada: " + email);
    await sequelize.close();
    process.exit(1);
  }

  if (acao === "repor-2fa") {
    await utilizador.update({
      dois_fatores_activo: false,
      dois_fatores_segredo: null,
      dois_fatores_pendente: null,
      dois_fatores_pendente_em: null,
      dois_fatores_codigos: null,
      dois_fatores_activado_em: null,
      dois_fatores_email_codigo: null,
      dois_fatores_email_expira: null,
      dois_fatores_email_tentativas: 0,
      dois_fatores_email_envio_em: null,
      dois_fatores_desafio_hash: null,
      dois_fatores_desafio_ambito: null,
      dois_fatores_desafio_expira: null,
      // Encerra as sessoes abertas do utilizador.
      sessao_versao: (Number(utilizador.sessao_versao) || 0) + 1,
    });
    try {
      await DispositivoConfiavel.destroy({ where: { utilizador_id: utilizador.id } });
    } catch (e) { /* tabela pode nao existir ainda */ }
    console.log("2FA reposto para " + utilizador.email + ". No proximo login sera pedido configurar novamente.");
  } else if (acao === "verificar-email") {
    await utilizador.update({
      email_verificado: true,
      email_verificado_em: new Date(),
      email_verificacao_obrigatoria: false,
      token_verificacao_email: null,
      token_verificacao_expira: null,
    });
    console.log("Email marcado como confirmado para " + utilizador.email + ".");
  } else {
    console.log("Acao invalida. Use --acao=repor-2fa, --acao=verificar-email ou --acao=listar.");
    await sequelize.close();
    process.exit(1);
  }

  await sequelize.close();
  process.exit(0);
};

main().catch(async function (e) {
  console.log("Erro:", e.message);
  try { await sequelize.close(); } catch (e2) { /* ignore */ }
  process.exit(1);
});
