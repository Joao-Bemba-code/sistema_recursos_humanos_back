var { PedidoDemonstracao } = require("../models");

var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function texto(valor, max) {
  if (typeof valor !== "string") return "";
  return valor.trim().slice(0, max);
}

// POST /api/publico/demonstracao
// Recebe o formulario da landing page. Rota publica (sem sessao), protegida
// por limite de pedidos no router.
exports.criarPedidoDemonstracao = async function (req, res) {
  try {
    var body = req.body || {};
    var nome = texto(body.nome, 200);
    var empresa = texto(body.empresa, 200);
    var email = texto(body.email, 200).toLowerCase();
    var telefone = texto(body.telefone, 50);
    var mensagem = texto(body.mensagem, 4000);
    var origem = texto(body.origem, 100) || "landing";

    if (nome.length < 2) return res.status(400).json({ error: "Indique o seu nome completo." });
    if (empresa.length < 2) return res.status(400).json({ error: "Indique o nome da empresa." });
    if (!EMAIL_REGEX.test(email)) return res.status(400).json({ error: "Indique um e-mail valido." });
    if (mensagem.length < 8) return res.status(400).json({ error: "Descreva brevemente o que precisa." });
    if (body.consentimento !== true) {
      return res.status(400).json({ error: "E necessario autorizar o contacto para enviar o pedido." });
    }

    var pedido = await PedidoDemonstracao.create({
      nome: nome,
      empresa: empresa,
      email: email,
      telefone: telefone || null,
      mensagem: mensagem,
      consentimento: true,
      estado: "Novo",
      origem: origem,
    });

    return res.status(201).json({ ok: true, id: pedido.id });
  } catch (e) {
    console.log("Erro ao registar pedido de demonstracao:", e.message);
    return res.status(500).json({ error: "Nao foi possivel enviar o pedido. Tente novamente." });
  }
};
