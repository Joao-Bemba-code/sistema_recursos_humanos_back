require("dotenv").config();
const { sequelize } = require("../config");
const { Utilizador } = require("../models");

(async () => {
  const email = process.argv[2];
  const senha = process.argv[3];
  if (!email || !senha) {
    console.log("Uso: node scripts/reset-senha.js <email> <nova_senha>");
    process.exit(1);
  }
  await sequelize.authenticate();
  const u = await Utilizador.findOne({ where: { email: String(email).trim().toLowerCase() } });
  if (!u) {
    console.log("NAO_ENCONTRADO:" + email);
    process.exit(1);
  }
  u.password = senha;
  u.must_change_password = false;
  await u.save();
  console.log("OK:" + u.email);
  process.exit(0);
})().catch((e) => {
  console.error("ERRO:" + e.message);
  process.exit(1);
});
