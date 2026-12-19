// Marca como "troca obrigatoria" as contas que ainda usam a palavra-passe
// publica antiga (colaborador123). Nao altera palavras-passe nem apaga contas:
// ao entrar, a pessoa passa pelo ecra de troca antes de ver dados.
//
// Uso: node scripts/forcar-troca-senha-padrao.js
var bcrypt = require("bcryptjs");
var { Utilizador } = require("../models");

var SENHA_PUBLICA = "colaborador123";

(async function () {
  var utilizadores = await Utilizador.findAll({ attributes: ["id", "email", "password", "must_change_password"] });
  var marcados = [];
  for (var i = 0; i < utilizadores.length; i++) {
    var u = utilizadores[i];
    if (u.must_change_password) continue;
    var igual = false;
    try {
      igual = await bcrypt.compare(SENHA_PUBLICA, u.password || "");
    } catch (e) {
      igual = false;
    }
    if (!igual) continue;
    await u.update({ must_change_password: true });
    marcados.push(u.email);
  }
  console.log("Contas verificadas:", utilizadores.length);
  console.log("Contas marcadas para troca:", marcados.length);
  marcados.forEach(function (email) { console.log(" -", email); });
  process.exit(0);
})().catch(function (e) {
  console.log("Erro:", e.message);
  process.exit(1);
});
