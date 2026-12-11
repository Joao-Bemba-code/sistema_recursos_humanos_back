// Geracao do PDF de um pedido do colaborador (carta/declaracao ou ficha do
// pedido, conforme o tipo). O PDF junta os dados do colaborador (SGHR) e do
// pedido, mostra o estado da aprovacao e deixa o espaco de assinatura/carimbo
// de quem aprova.
var PDFDocument = require("pdfkit");
var { PedidoColaborador, Colaborador, Contrato, Organizacao, Utilizador } = require("../models");

var MARGEM = 50;
var LARGURA = 495; // 595 (A4) - 2 * 50

var ROTULOS_ESTADO = {
  pendente: "PENDENTE",
  processando: "EM ANÁLISE",
  aprovado: "APROVADO",
  rejeitado: "REJEITADO",
  cancelado: "CANCELADO",
};

var CORES_ESTADO = {
  pendente: "#b45309",
  processando: "#1d4ed8",
  aprovado: "#15803d",
  rejeitado: "#b91c1c",
  cancelado: "#57534e",
};

var TIPOS_CARTA = {
  declaracao_trabalho: "Declaração de Trabalho",
  declaracao_remuneracao: "Declaração de Remuneração",
  declaracao_vinculo: "Declaração de Vínculo Laboral",
  outra: "Declaração",
};

var TIPOS_PEDIDO = {
  ferias: "Férias",
  adiantamento: "Adiantamento",
  justificacao: "Justificação",
  aumento: "Aumento",
  dispensa: "Dispensa",
  licenca: "Licença",
  credito: "Crédito",
  carta: "Carta/Declaração",
  outro: "Outro",
};

var TIPOS_CONTRATO = {
  Determinado: "contrato de trabalho a prazo determinado",
  Indeterminado: "contrato de trabalho a prazo indeterminado",
  Prestacao_Servicos: "contrato de prestação de serviços",
  Estagio: "contrato de estágio",
  Temporario: "contrato de trabalho temporário",
};

var formatarData = function (valor) {
  if (!valor) return "—";
  var texto = String(valor);
  var d = /^\d{4}-\d{2}-\d{2}/.test(texto)
    ? new Date(texto.substring(0, 10) + "T00:00:00")
    : new Date(texto);
  if (isNaN(d.getTime())) return "—";
  return String(d.getDate()).padStart(2, "0") + "/" +
    String(d.getMonth() + 1).padStart(2, "0") + "/" + d.getFullYear();
};

var formatarMoeda = function (valor) {
  return Number(valor || 0).toLocaleString("pt-AO", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

var dadosDoPedido = function (pedido) {
  var dados = pedido.dados || {};
  if (typeof dados === "string") {
    try { dados = JSON.parse(dados); } catch (e) { dados = {}; }
  }
  return dados || {};
};

var nomeOrganizacao = function (organizacao) {
  if (!organizacao) return "GRUPO KAMATAMBU";
  return organizacao.nome_curto || organizacao.nome || "GRUPO KAMATAMBU";
};

var gerarPdfPedido = async function (req, res, opcoes) {
  opcoes = opcoes || {};
  var tipoEsperado = opcoes.tipoEsperado || null;
  try {
    var filtro = {
      id: req.params.id,
      organizacao_id: req.utilizador.organizacao_id,
    };
    if (tipoEsperado) filtro.tipo = tipoEsperado;
    var pedido = await PedidoColaborador.findOne({
      where: filtro,
      include: [
        {
          model: Colaborador,
          as: "colaborador",
          attributes: ["id", "nome_completo", "numero_colaborador", "data_admissao", "unidade_negocio", "nif"],
        },
      ],
    });

    if (!pedido) {
      return res.status(404).json({
        error: tipoEsperado === "carta" ? "Pedido de carta não encontrado" : "Pedido não encontrado",
      });
    }

    // O colaborador so descarrega os seus proprios pedidos.
    var perfilNome = req.utilizador.perfil ? req.utilizador.perfil.nome : "";
    if (perfilNome === "Colaborador") {
      var meuRegisto = await Colaborador.findOne({
        where: { utilizador_id: req.utilizador.id, organizacao_id: req.utilizador.organizacao_id },
        attributes: ["id"],
      });
      if (!meuRegisto || String(meuRegisto.id) !== String(pedido.colaborador_id)) {
        return res.status(403).json({ error: "Sem permissão sobre este pedido" });
      }
    }

    var eCarta = pedido.tipo === "carta";
    var dados = dadosDoPedido(pedido);
    var colaborador = pedido.colaborador || {};
    var contrato = await Contrato.findOne({
      where: { colaborador_id: pedido.colaborador_id },
      order: [["data_inicio", "DESC"]],
    });
    var organizacao = await Organizacao.findByPk(req.utilizador.organizacao_id);

    var aprovador = null;
    if (pedido.responded_by) {
      aprovador = await Utilizador.findByPk(pedido.responded_by, {
        attributes: ["id", "nome_completo"],
      });
    }

    var tipoCarta = TIPOS_CARTA[dados.tipo_carta] ? dados.tipo_carta : "outra";
    var tituloCarta = TIPOS_CARTA[tipoCarta];
    var tipoPedidoLabel = TIPOS_PEDIDO[pedido.tipo] || pedido.tipo;
    var tituloDocumento = eCarta ? tituloCarta.toUpperCase() : "FICHA DE PEDIDO";
    var estadoPedido = ROTULOS_ESTADO[pedido.estado] || String(pedido.estado || "—").toUpperCase();
    var corEstado = CORES_ESTADO[pedido.estado] || "#444444";
    var numeroColaborador = String(colaborador.numero_colaborador || "colaborador").replace(/[^A-Za-z0-9-]/g, "");

    var nomeArquivo = eCarta
      ? "carta-" + tipoCarta.replace(/_/g, "-") + "-" + numeroColaborador + ".pdf"
      : "pedido-" + String(pedido.tipo || "pedido").replace(/[^A-Za-z0-9-]/g, "") + "-" + numeroColaborador + ".pdf";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=\"" + nomeArquivo + "\"");
    res.setHeader("Cache-Control", "no-store");

    var doc = new PDFDocument({ size: "A4", margin: MARGEM, bufferPages: true });
    doc.pipe(res);

    // ---------- Cabecalho da organizacao ----------
    var nomeOrg = nomeOrganizacao(organizacao);
    doc.font("Helvetica-Bold").fontSize(14).fillColor("#111111")
      .text(nomeOrg, MARGEM, 46, { width: LARGURA, align: "center" });

    var linhasContacto = [];
    if (organizacao) {
      var local = [organizacao.endereco, organizacao.cidade, organizacao.provincia].filter(Boolean).join(" · ");
      if (local) linhasContacto.push(local);
      var docs = [];
      if (organizacao.nif) docs.push("NIF: " + organizacao.nif);
      if (organizacao.telefone) docs.push("Tel.: " + organizacao.telefone);
      if (organizacao.email) docs.push(organizacao.email);
      if (docs.length) linhasContacto.push(docs.join("  |  "));
    }
    if (linhasContacto.length === 0) {
      linhasContacto.push("Departamento de Recursos Humanos");
    }
    doc.font("Helvetica").fontSize(7.5).fillColor("#555555")
      .text(linhasContacto.join("\n"), MARGEM, 64, { width: LARGURA, align: "center", lineGap: 1 });

    var yLinha = 64 + linhasContacto.length * 10 + 10;
    doc.moveTo(MARGEM, yLinha).lineTo(MARGEM + LARGURA, yLinha)
      .lineWidth(1).strokeColor("#222222").stroke();

    // ---------- Titulo e referencia ----------
    var y = yLinha + 22;
    doc.font("Helvetica-Bold").fontSize(13).fillColor("#111111")
      .text(tituloDocumento, MARGEM, y, { width: LARGURA, align: "center" });
    y += 18;
    doc.font("Helvetica").fontSize(8).fillColor("#555555")
      .text(
        "Ref.ª: " + (eCarta ? "CARTA/" : "PEDIDO/") + numeroColaborador + "/" +
        String(pedido.id).substring(0, 8).toUpperCase() +
        "   |   Pedido: " + pedido.id + "   |   Data do pedido: " + formatarData(pedido.createdAt),
        MARGEM, y, { width: LARGURA, align: "center" }
      );

    // Carimbo do estado (canto superior direito).
    var larguraCarimbo = 118;
    var xCarimbo = MARGEM + LARGURA - larguraCarimbo;
    doc.roundedRect(xCarimbo, yLinha + 8, larguraCarimbo, 20, 3)
      .lineWidth(1).strokeColor(corEstado).stroke();
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(corEstado)
      .text("ESTADO: " + estadoPedido, xCarimbo, yLinha + 14, { width: larguraCarimbo, align: "center" });

    // ---------- Dados do colaborador ----------
    y += 26;
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#111111")
      .text("1. IDENTIFICAÇÃO DO COLABORADOR", MARGEM, y, { width: LARGURA });

    y += 12;
    var colunas = [260, 120, 115];
    var rotulos = ["NOME COMPLETO", "N.º COLABORADOR", "DATA DE ADMISSÃO"];
    var valores = [
      colaborador.nome_completo || "—",
      colaborador.numero_colaborador || "—",
      formatarData(colaborador.data_admissao || (contrato && contrato.data_inicio)),
    ];
    var x = MARGEM;
    for (var i = 0; i < colunas.length; i++) {
      doc.rect(x, y, colunas[i], 13).lineWidth(0.5).strokeColor("#444444").stroke();
      doc.font("Helvetica-Bold").fontSize(6.5).fillColor("#333333")
        .text(rotulos[i], x + 3, y + 3, { width: colunas[i] - 6, align: "center" });
      x += colunas[i];
    }
    y += 13;
    x = MARGEM;
    for (var j = 0; j < colunas.length; j++) {
      doc.rect(x, y, colunas[j], 18).lineWidth(0.5).strokeColor("#444444").stroke();
      doc.font("Helvetica").fontSize(8).fillColor("#111111")
        .text(String(valores[j] == null || valores[j] === "" ? "—" : valores[j]), x + 3, y + 5, { width: colunas[j] - 6, align: "center" });
      x += colunas[j];
    }

    y += 18;
    var colunas2 = [LARGURA / 2, LARGURA / 2];
    var rotulos2 = ["FUNÇÃO / CARGO", "UNIDADE / LOCAL DE TRABALHO"];
    var valores2 = [
      (contrato && contrato.funcao) || "—",
      colaborador.unidade_negocio || (contrato && contrato.local_trabalho) || "—",
    ];
    x = MARGEM;
    for (var k = 0; k < colunas2.length; k++) {
      doc.rect(x, y, colunas2[k], 13).lineWidth(0.5).strokeColor("#444444").stroke();
      doc.font("Helvetica-Bold").fontSize(6.5).fillColor("#333333")
        .text(rotulos2[k], x + 3, y + 3, { width: colunas2[k] - 6, align: "center" });
      x += colunas2[k];
    }
    y += 13;
    x = MARGEM;
    for (var m = 0; m < colunas2.length; m++) {
      doc.rect(x, y, colunas2[m], 18).lineWidth(0.5).strokeColor("#444444").stroke();
      doc.font("Helvetica").fontSize(8).fillColor("#111111")
        .text(String(valores2[m] == null || valores2[m] === "" ? "—" : valores2[m]), x + 3, y + 5, { width: colunas2[m] - 6, align: "center" });
      x += colunas2[m];
    }

    // ---------- Corpo ----------
    y += 32;
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#111111")
      .text(eCarta ? "2. DECLARAÇÃO" : "2. DADOS DO PEDIDO", MARGEM, y, { width: LARGURA });

    y += 14;
    var nome = colaborador.nome_completo || "o(a) colaborador(a)";
    var funcao = (contrato && contrato.funcao) || "colaborador(a)";
    var admissao = formatarData(colaborador.data_admissao || (contrato && contrato.data_inicio));
    var tipoContrato = TIPOS_CONTRATO[(contrato && contrato.tipo) || ""] || "contrato de trabalho";
    var paragrafos = [];

    if (eCarta) {
      var destinatario = (dados.destinatario || "").trim();
      doc.font("Helvetica").fontSize(10).fillColor("#111111")
        .text(destinatario ? "Exmo(a). Sr(a). " + destinatario + "," : "A quem possa interessar,", MARGEM, y, { width: LARGURA });
      y += 20;

      if (tipoCarta === "declaracao_remuneracao") {
        paragrafos.push(
          "Para os devidos efeitos, declara-se que " + nome + ", titular do n.º de colaborador " +
          (colaborador.numero_colaborador || "—") + ", exerce funções de " + funcao +
          " nesta organização desde " + admissao + ", ao abrigo de " + tipoContrato + "."
        );
        if (contrato) {
          paragrafos.push(
            "O(A) referido(a) colaborador(a) aufere uma remuneração mensal de Kz " +
            formatarMoeda(contrato.salario_base) + " (salário base)" +
            (Number(contrato.subsidio_alimentacao || 0) > 0
              ? ", acrescida de subsídio de alimentação no valor de Kz " + formatarMoeda(contrato.subsidio_alimentacao)
              : "") +
            (Number(contrato.subsidio_transporte || 0) > 0
              ? " e subsídio de transporte no valor de Kz " + formatarMoeda(contrato.subsidio_transporte)
              : "") +
            ", paga em " + (contrato.moeda || "AOA") + "."
          );
        }
      } else if (tipoCarta === "declaracao_vinculo") {
        paragrafos.push(
          "Para os devidos efeitos, declara-se que " + nome + ", titular do n.º de colaborador " +
          (colaborador.numero_colaborador || "—") + ", se encontra vinculado(a) a esta organização desde " +
          admissao + ", exercendo as funções de " + funcao + ", ao abrigo de " + tipoContrato +
          (contrato && contrato.data_fim ? ", com termo previsto em " + formatarData(contrato.data_fim) : "") + "."
        );
      } else if (tipoCarta === "declaracao_trabalho") {
        paragrafos.push(
          "Para os devidos efeitos, declara-se que " + nome + ", titular do n.º de colaborador " +
          (colaborador.numero_colaborador || "—") + ", presta serviço nesta organização desde " + admissao +
          ", exercendo as funções de " + funcao + ", ao abrigo de " + tipoContrato + "."
        );
      } else {
        paragrafos.push(
          "Para os devidos efeitos, declara-se, no âmbito do pedido submetido por " + nome +
          " (n.º de colaborador " + (colaborador.numero_colaborador || "—") + "), o seguinte:"
        );
        if (pedido.descricao) paragrafos.push(pedido.descricao);
      }

      if (dados.finalidade) {
        paragrafos.push("A presente declaração é emitida com a finalidade de: " + dados.finalidade + ".");
      }
    } else {
      paragrafos.push(
        "Pedido submetido por " + nome + ", n.º de colaborador " +
        (colaborador.numero_colaborador || "—") + ", com o título «" + (pedido.titulo || "—") + "»."
      );
      paragrafos.push("Tipo de pedido: " + tipoPedidoLabel + ".");
      if (pedido.descricao) paragrafos.push("Descrição: " + pedido.descricao);
      if (dados.data_inicio) paragrafos.push("Data de início: " + formatarData(dados.data_inicio) + ".");
      if (dados.data_fim) paragrafos.push("Data de fim: " + formatarData(dados.data_fim) + ".");
      if (dados.numero_dias) paragrafos.push("Número de dias: " + dados.numero_dias + ".");
      if (dados.dias) paragrafos.push("Total de dias: " + dados.dias + ".");
      if (dados.tipo_ferias) paragrafos.push("Tipo de férias: " + dados.tipo_ferias + ".");
      if (dados.data) paragrafos.push("Data do pedido: " + formatarData(dados.data) + ".");
      if (dados.tipo && pedido.tipo === "justificacao") paragrafos.push("Tipo de justificação: " + dados.tipo + ".");
      if (dados.valor) paragrafos.push("Valor solicitado: Kz " + formatarMoeda(dados.valor) + ".");
      if (dados.parcelas) paragrafos.push("Número de parcelas: " + dados.parcelas + ".");
      if (dados.prestacao_mensal) paragrafos.push("Prestação mensal: Kz " + formatarMoeda(dados.prestacao_mensal) + ".");
      paragrafos.push("Comprovativo anexado: " + (pedido.documento ? "Sim" : "Não") + ".");
    }

    doc.font("Helvetica").fontSize(10).fillColor("#111111");
    for (var p = 0; p < paragrafos.length; p++) {
      doc.text(paragrafos[p], MARGEM, y, { width: LARGURA, align: "justify", lineGap: 3 });
      y = doc.y + 10;
    }

    doc.text(
      eCarta
        ? "Por ser verdade, é emitida a presente declaração em " +
          formatarData(pedido.estado === "aprovado" ? (pedido.responded_at || new Date()) : new Date()) +
          ", para os devidos efeitos legais."
        : "O presente documento comprova o pedido registado no SGHR e o estado da respetiva aprovação.",
      MARGEM, y, { width: LARGURA, align: "justify", lineGap: 3 }
    );
    y = doc.y + 26;

    // ---------- Aprovacao e assinatura ----------
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#111111")
      .text("3. APROVAÇÃO E ASSINATURA", MARGEM, y, { width: LARGURA });
    y += 14;

    var estadoAprovado = pedido.estado === "aprovado";
    var estadoRejeitado = pedido.estado === "rejeitado";
    var dataDecisao = formatarData(pedido.responded_at);
    var textoDecisao = "";

    if (estadoAprovado) {
      textoDecisao = "Pedido aprovado" + (aprovador ? " por " + aprovador.nome_completo : "") + " em " + dataDecisao + ".";
    } else if (estadoRejeitado) {
      textoDecisao = "Pedido rejeitado" + (aprovador ? " por " + aprovador.nome_completo : "") + " em " + dataDecisao + ".";
    } else {
      textoDecisao = "Documento pendente de aprovação. Só é válido após assinatura e carimbo do responsável.";
    }

    doc.font(estadoAprovado ? "Helvetica-Bold" : "Helvetica").fontSize(8.5)
      .fillColor(estadoAprovado ? "#15803d" : estadoRejeitado ? "#b91c1c" : "#555555")
      .text(textoDecisao, MARGEM, y, { width: LARGURA });
    y += 14;

    if (pedido.comentario) {
      doc.font("Helvetica").fontSize(8).fillColor("#555555")
        .text("Observações: " + pedido.comentario, MARGEM, y, { width: LARGURA });
      y = doc.y + 8;
    }

    // Caixas de assinatura.
    var alturaAssinatura = 34;
    doc.rect(MARGEM, y, LARGURA * 0.62, alturaAssinatura).lineWidth(0.5).strokeColor("#444444").stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor("#555555")
      .text("ASSINATURA E CARIMBO DO RESPONSÁVEL", MARGEM + 4, y + alturaAssinatura - 12, { width: LARGURA * 0.62 - 8 });
    doc.rect(MARGEM + LARGURA * 0.62, y, LARGURA * 0.38, alturaAssinatura).lineWidth(0.5).strokeColor("#444444").stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor("#555555")
      .text("DATA: " + (estadoAprovado || estadoRejeitado ? dataDecisao : "__ / __ / ______"), MARGEM + LARGURA * 0.62 + 6, y + alturaAssinatura - 12, { width: LARGURA * 0.38 - 12 });

    if (aprovador && (estadoAprovado || estadoRejeitado)) {
      doc.font("Helvetica").fontSize(8).fillColor("#333333")
        .text(aprovador.nome_completo, MARGEM + 4, y + 6, { width: LARGURA * 0.62 - 8 });
    }

    // ---------- Rodape ----------
    doc.font("Helvetica").fontSize(6.5).fillColor("#777777")
      .text(
        "Documento gerado pelo SGHR em " + formatarData(new Date()) +
        "  |  " + nomeOrg + "  |  Ref.ª do pedido: " + pedido.id,
        MARGEM, 778, { width: LARGURA, align: "center" }
      );

    doc.end();
  } catch (e) {
    console.log("Erro ao gerar PDF do pedido:", e.message);
    if (!res.headersSent) {
      return res.status(500).json({ error: "Erro ao gerar o PDF do pedido" });
    }
    res.end();
  }
};

// Mantem a rota /carta limitada a pedidos do tipo carta (compatibilidade).
var gerarCarta = async function (req, res) {
  return gerarPdfPedido(req, res, { tipoEsperado: "carta" });
};

module.exports = { gerarCarta, gerarPdfPedido };
