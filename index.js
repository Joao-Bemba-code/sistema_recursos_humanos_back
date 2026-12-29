var express = require("express");
var fileUpload = require("express-fileupload");
var dotenv = require("dotenv");
dotenv.config();

var segredo = String(process.env.SECRET || "");
if (segredo.length < 32 || /django-insecure|secret|password|changeme/i.test(segredo)) {
  console.error("SECRET fraco. Defina SECRET com pelo menos 32 caracteres aleatorios (ex.: openssl rand -base64 48).");
  process.exit(1);
}

var cors = require("cors");
var helmet = require("helmet");
var morgan = require("morgan");
var rateLimit = require("express-rate-limit");
var path = require("path");
var { sanitizeBody } = require("./middlewars/sanitizer");
var errorHandler = require("./middlewars/errorHandler");
var { authenticate, authenticateFlexivel } = require("./protect/auth");
var { exigirModuloPlano } = require("./protect/planoModulos");

var authRoutes = require("./routers/auth");
var userRoutes = require("./routers/users");
var perfilRoutes = require("./routers/perfis");
var organizacaoRoutes = require("./routers/organizacoes");
var plataformaRoutes = require("./routers/plataforma");
var colaboradorRoutes = require("./routers/colaboradores");
var departamentoRoutes = require("./routers/departamentos");
var seccaoRoutes = require("./routers/seccoes");
var unidadeRoutes = require("./routers/unidades");
var contratoRoutes = require("./routers/contratos");
var uploadRoutes = require("./routers/upload");
var feriasRoutes = require("./routers/ferias");
var assiduidadeRoutes = require("./routers/assiduidade");
var bancoHorasRoutes = require("./routers/bancoHoras");
var formacaoRoutes = require("./routers/formacao");
var avaliacaoRoutes = require("./routers/avaliacao");
var folhaSalarialRoutes = require("./routers/folhaSalarial");
var notificacaoRoutes = require("./routers/notificacoes");
var pedidoRoutes = require("./routers/pedidos");
var portalRoutes = require("./routers/portal");
var faltasRoutes = require("./routers/faltas");
var pdfRoutes = require("./routers/pdf");
var excelRoutes = require("./routers/excel");
var ocorrenciaRoutes = require("./routers/ocorrencias");
var processosDisciplinaresRoutes = require("./routers/processosDisciplinares");
var comunicacaoRoutes = require("./routers/comunicacoes");
var creditoRoutes = require("./routers/creditos");
var biometroRoutes = require("./routers/biometro");
var feriadoRoutes = require("./routers/feriados");
var escalaRoutes = require("./routers/escalas");
var ficheiroRoutes = require("./routers/ficheiros");
var tarefaRoutes = require("./routers/tarefas");
var chatRoutes = require("./routers/chat");
var atividadeRoutes = require("./routers/atividade");
var mapaAssiduidadeRoutes = require("./routers/mapaAssiduidade");
var documentoRoutes = require("./routers/documentos");
var publicoRoutes = require("./routers/publico");
var auditoria = require("./middlewars/auditoria");
var auditoriaRoutes = require("./routers/auditoria");
var planoRoutes = require("./routers/planos");

// CORREÃ‡ÃƒO: ImportaÃ§Ã£o protegida do mÃ³dulo seed para evitar o crash MODULE_NOT_FOUND
var seed = null;
try {
  seed = require("./seed");
} catch (e) {
  console.log("âš ï¸ Aviso: O mÃ³dulo de seed nÃ£o foi encontrado ou falhou ao carregar.");
}

var migrations = require("./migrations");
var { sequelize, syncDatabase, Ficheiro } = require("./models");

process.on("unhandledRejection", function (err) {
  console.log("Unhandled rejection:", err.message);
});

process.on("uncaughtException", function (err) {
  console.log("Uncaught exception:", err.message);
});

var app = express();
app.disable("x-powered-by");
var port = process.env.PORT || 8000;

// Seguranca
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));
var origensPermitidas = String(process.env.CORS_ORIGINS || process.env.ALLOWED_ORIGINS ||
  "https://kamgest-srh.com,https://www.kamgest-srh.com,https://apikamgest.store,https://www.apikamgest.store")
  .split(",")
  .map(function (s) { return s.trim(); })
  .filter(Boolean);

var origemAutorizada = function (origin) {
  if (!origin) return true; // pedidos sem Origin (app, curl, servidor)
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return origensPermitidas.indexOf(origin) !== -1;
};

app.use(cors({
  origin: function (origin, callback) {
    if (origemAutorizada(origin)) return callback(null, true);
    return callback(new Error("Origem nao autorizada"));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "x-bridge-token", "x-health-token"],
  exposedHeaders: ["Content-Disposition"],
  maxAge: 86400,
}));

// File upload
app.use(fileUpload({
  limits: { fileSize: 10 * 1024 * 1024 },
  abortOnLimit: true,
  createParentPath: true,
}));

// Body parsing (25mb para suportar anexos de comunicados em base64)
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

// Sanitizacao
app.use(sanitizeBody);

// Auditoria: regista automaticamente todas as escritas (quem, o quÃª, quando e IP).
// E instalado antes das rotas para capturar tambem pedidos que falhem.
app.use(auditoria.middleware);

// Logging: nunca escrever tokens de autenticacao nos logs.
morgan.token("safe-url", function (req) {
  return String(req.originalUrl || req.url || "").replace(/([?&]token=)[^&]*/gi, "$1[REDACTADO]");
});
app.use(morgan(":method :safe-url :status :response-time ms"));

// Uploads legados em disco: exigem autenticacao (header ou ?token= para <img>/<a>).
// Alem disso, cada ficheiro so pode ser lido pelo super-admin da plataforma ou
// por utilizadores da organizacao dona do ficheiro (isolamento entre orgs).
app.use("/uploads", authenticateFlexivel, async function (req, res, next) {
  try {
    var caminhoRelativo = String(req.path || "").split("?")[0];
    try { caminhoRelativo = decodeURIComponent(caminhoRelativo); } catch (e) { /* manter */ }
    var url = "/uploads" + caminhoRelativo;
    var registo = await Ficheiro.findOne({ where: { url: url } });
    if (!registo) registo = await Ficheiro.findOne({ where: { caminho_antigo: url } });
    if (registo) {
      var utilizador = req.utilizador;
      if (!utilizador) {
        return res.status(401).json({ error: "AutenticaÃ§Ã£o necessÃ¡ria" });
      }
      var dono = registo.organizacao_id ? String(registo.organizacao_id) : null;
      var permitido = utilizador.super_admin === true || (!!dono && String(utilizador.organizacao_id) === dono);
      if (!permitido) {
        return res.status(403).json({ error: "Sem permissÃ£o para aceder a este ficheiro" });
      }
    }
  } catch (e) {
    // Falha ao consultar o registo: nao bloquear ficheiros antigos sem registo.
  }
  return next();
}, express.static(path.join(__dirname, "uploads"), {
  dotfiles: "deny",
  index: false,
  setHeaders: function (res) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    res.set("Pragma", "no-cache");
    res.set("X-Content-Type-Options", "nosniff");
    // O token pode ir no endereco (?token=) para <img>/<a>. Nao deixar que
    // esse endereco siga no cabecalho Referer para outros sites.
    res.set("Referrer-Policy", "no-referrer");
  },
}));

// LOG de rotas (sem tokens)
app.use(function (req, res, next) {
  console.log(" " + req.method + " " + String(req.originalUrl || req.url).replace(/([?&]token=)[^&]*/gi, "$1[REDACTADO]"));
  next();
});

// Limite geral por IP para evitar sobrecarga do servidor.
// Ajustavel com RATE_LIMIT_MAX e RATE_LIMIT_WINDOW_MS no .env.
var limitePedidos = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 5 * 60 * 1000,
  limit: Number(process.env.RATE_LIMIT_MAX) || 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados pedidos. Aguarde alguns minutos e tente novamente." },
});
app.use("/api", limitePedidos);
app.use("/auth", limitePedidos);

// Rotas publicas
app.use("/auth", authRoutes);
app.use("/api/publico", publicoRoutes);

// Rotas protegidas
app.use("/api/users", authenticate, exigirModuloPlano("utilizadores"), userRoutes);
app.use("/api/perfis", authenticate, exigirModuloPlano("utilizadores"), perfilRoutes);
// A autenticacao da plataforma e feita dentro do proprio router, porque o
// login (/api/plataforma/login) tem de ser publico.
app.use("/api/plataforma", plataformaRoutes);
app.use("/api/auditoria", auditoriaRoutes);
app.use("/api/planos", planoRoutes);
// As rotas de organizacoes aplicam o plano por rota: o GET e identidade da
// propria org (usado por varios modulos) e as escritas exigem "configuracoes".
app.use("/api/organizacoes", authenticate, organizacaoRoutes);
app.use("/api/colaboradores", authenticate, exigirModuloPlano("colaboradores"), colaboradorRoutes);
app.use("/api/departamentos", authenticate, exigirModuloPlano("departamentos"), departamentoRoutes);
app.use("/api/seccoes", authenticate, exigirModuloPlano("departamentos"), seccaoRoutes);
app.use("/api/unidades", authenticate, exigirModuloPlano("departamentos"), unidadeRoutes);
app.use("/api/contratos", authenticate, exigirModuloPlano("contratos"), contratoRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/ferias", authenticate, exigirModuloPlano("ferias"), feriasRoutes);
app.use("/api/assiduidade", authenticate, exigirModuloPlano("assiduidade"), assiduidadeRoutes);
app.use("/api/banco-horas", authenticate, exigirModuloPlano("assiduidade"), bancoHorasRoutes);
app.use("/api/formacao", authenticate, exigirModuloPlano("formacao"), formacaoRoutes);
app.use("/api/avaliacao", authenticate, exigirModuloPlano("avaliacao"), avaliacaoRoutes);
app.use("/api/folha-salarial", authenticate, exigirModuloPlano("folha_salarial"), folhaSalarialRoutes);
app.use("/api/notificacoes", authenticate, notificacaoRoutes);
app.use("/api/pedidos", authenticate, exigirModuloPlano("pedidos"), pedidoRoutes);
app.use("/api/portal", authenticate, exigirModuloPlano("portal"), portalRoutes);
app.use("/api/faltas", authenticate, exigirModuloPlano("faltas"), faltasRoutes);
app.use("/api/pdf", authenticate, pdfRoutes);
app.use("/api/excel", authenticate, excelRoutes);
app.use("/api/ocorrencias", authenticate, exigirModuloPlano("advertencias"), ocorrenciaRoutes);
app.use("/api/processos-disciplinares", authenticate, exigirModuloPlano("processos_disciplinares"), processosDisciplinaresRoutes);
app.use("/api/comunicados", authenticate, exigirModuloPlano("comunicados"), comunicacaoRoutes);
app.use("/api/creditos", authenticate, exigirModuloPlano("creditos"), creditoRoutes);
app.use("/api/biometro", biometroRoutes);
app.use("/api/feriados", authenticate, feriadoRoutes);
app.use("/api/escalas", authenticate, exigirModuloPlano("assiduidade"), escalaRoutes);
app.use("/api/ficheiros", ficheiroRoutes);
app.use("/api/tarefas", authenticate, exigirModuloPlano("tarefas"), tarefaRoutes);
app.use("/api/chat", authenticate, exigirModuloPlano("mensagens"), chatRoutes);
app.use("/api/chat/chamadas", authenticate, exigirModuloPlano("mensagens"), require("./routers/chamadas"));
app.use("/api/atividades", authenticate, exigirModuloPlano("atividades"), atividadeRoutes);
app.use("/api/documentos", authenticate, exigirModuloPlano("documentos_colaborador"), documentoRoutes);
app.use("/api/mapa-assiduidade", authenticate, exigirModuloPlano("assiduidade"), mapaAssiduidadeRoutes);

// Health check
app.get("/health", function (req, res) {
  res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// Diagnostico minimo da BD: apenas estado, sem host, schema, tabelas ou colunas.
// Se HEALTH_TOKEN estiver definido, exige esse token (header ou ?token=).
app.get("/health/db", async function (req, res) {
  var token = process.env.HEALTH_TOKEN || process.env.HEALTH_TOKEN_DATABASE;
  var fornecido = req.headers["x-health-token"] || (req.query && req.query.token);
  if (token && String(fornecido || "") !== String(token)) {
    return res.status(403).json({ ligacao: "nao_autorizado" });
  }

  try {
    await sequelize.authenticate();
    return res.status(200).json({ ligacao: "ok" });
  } catch (e) {
    console.log("Falha na ligacao BD (health):", e.message);
    return res.status(503).json({ ligacao: "erro" });
  }
});

// Rota de teste
app.get("/test", function (req, res) {
  res.status(200).json({ msg: "API de Recursos Humanos a funcionar!" });
});

app.get("/", function (req, res) {
  res.status(200).json({
    msg: "API Sistema de GestÃ£o de Recursos Humanos",
    versao: "1.0.0",
  });
});

// 404
app.use(function (req, res) {
  console.log("Rota nao encontrada: " + req.method + " " + String(req.originalUrl || req.url).replace(/([?&]token=)[^&]*/gi, "$1[REDACTADO]"));
  res.status(404).json({ error: "Rota nÃ£o encontrada" });
});

// Error handler
app.use(errorHandler);

// Iniciar servidor
app.listen(port, async function () {
  console.log("=================================");
  console.log(" SGHR v1.0.0 - CENFFOR");
  console.log(" Server on porta " + port);
  console.log("=================================");

  // As migracoes correm sempre que o index arranca (deploy incluido).
  // Sao idempotentes: so acrescentam colunas/indices que ainda nao existem.
  console.log(" A executar migracoes automaticas no arranque...");
  try {
    await migrations();
    console.log(" Migracoes automaticas concluidas!");
  } catch (e) {
    console.log(" Erro nas migracoes (continuando):", e.message);
  }

  try {
    await syncDatabase();
  } catch (e) {
    console.log(" Erro ao sincronizar colunas (continuando):", e.message);
  }

  // Migracao dos ficheiros do disco (uploads/) para o Cloudinary - garante
  // que os documentos existentes sobrevivem aos deploys do Render.
  try {
    var { importarUploadsParaBD } = require("./helpers/ficheiros");
    await importarUploadsParaBD();
  } catch (e) {
    console.log(" Erro na migracao de ficheiros (continuando):", e.message);
  }

  try {
    // CORREÃ‡ÃƒO: ExecuÃ§Ã£o condicional e segura do seed
    if (seed && typeof seed === "function") {
      await seed();
      console.log(" Seeds executadas com sucesso!");
    } else if (seed && typeof seed.seed === "function") {
      await seed.seed();
      console.log(" Seeds executadas com sucesso!");
    } else {
      console.log(" Ficheiro de seed ignorado (nÃ£o definido ou sem funÃ§Ã£o vÃ¡lida).");
    }

  } catch (e) {
    console.log(" Erro ao iniciar:", e.message);
  }

  setInterval(function () {
    sequelize.query("SELECT 1").catch(function (err) {
      console.log("Keepalive error:", err.message);
    });
  }, 300000);
});

