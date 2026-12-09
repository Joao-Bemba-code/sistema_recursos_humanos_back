// Lista colaboradores com IBAN inconsistente. NAO altera nada na base de dados.
//
// Mostra os IBAN que:
//   - tem espacos, pontos ou outros separadores guardados;
//   - nao tem 25 caracteres (IBAN de Angola: AO06 + 21);
//   - nao comecam pelo codigo do pais + 2 digitos.
//
// Uso:
//   node scripts/verificar-ibans.js

var { sequelize } = require("../config");
var { normalizarIban, validarIban } = require("../helpers/iban");

var executar = async function () {
  try {
    var resultado = await sequelize.query(
      "SELECT `id`, `numero_colaborador`, `nome_completo`, `iban`, `organizacao_id` " +
      "FROM `colaboradores` WHERE `iban` IS NOT NULL AND `iban` <> '' ORDER BY `nome_completo`"
    );
    var linhas = Array.isArray(resultado[0]) ? resultado[0] : resultado;

    var problemas = [];
    for (var i = 0; i < linhas.length; i++) {
      var linha = linhas[i];
      var normalizado = normalizarIban(linha.iban);
      var erro = validarIban(normalizado);
      var temSeparadores = normalizado !== linha.iban;
      if (erro || temSeparadores) {
        problemas.push({ linha: linha, normalizado: normalizado, erro: erro });
      }
    }

    console.log("Colaboradores com IBAN: " + linhas.length);
    console.log("Colaboradores com problema: " + problemas.length);
    if (problemas.length === 0) {
      console.log("Nenhum IBAN inconsistente encontrado.");
      return;
    }
    console.log("");
    for (var j = 0; j < problemas.length; j++) {
      var p = problemas[j];
      console.log("- " + (p.linha.numero_colaborador || "?") + " | " + (p.linha.nome_completo || "?"));
      console.log("  Guardado: " + JSON.stringify(p.linha.iban));
      console.log("  Limpo:    " + JSON.stringify(p.normalizado) + " (" + p.normalizado.length + " caracteres)");
      console.log("  Problema: " + (p.erro || "tem separadores guardados"));
    }
    console.log("");
    console.log("Corrija estes registos no ecra Colaboradores > Financeiro. O IBAN e validado ao guardar.");
  } catch (e) {
    console.log("Erro ao verificar IBAN:", e.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
};

executar();
