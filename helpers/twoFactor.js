var crypto = require("crypto");
var jwt = require("jsonwebtoken");

// ==================== VERIFICACAO EM DOIS PASSOS (2FA / TOTP) ====================
//
// Codigos de 6 digitos gerados por uma aplicacao autenticadora no telemovel
// (Google Authenticator, Authy, Microsoft Authenticator, etc.). Nao depende de
// email nem de SMS, por isso funciona mesmo para contas cujo email nao recebe
// mensagens.
//
// - Segredo TOTP e guardado cifrado (AES-256-GCM) com chave derivada do SECRET.
// - Codigos de recuperacao sao guardados apenas como HMAC-SHA256 (uso unico).
// - Desafio pos-palavra-passe e um JWT curto (5 min) com "uid" (NUNCA "id",
//   para nao poder ser confundido com um token de sessao pelo middleware).
// - Dispositivos confiaveis usam um token aleatorio cujo hash fica na BD.

var EMISSOR = "SGHR";
var ALFABETO_BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
var ALFABETO_RECUPERACAO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var PASSOS_TOTP = 30;
var JANELA_TOTP = 1; // aceita +-30 segundos de diferenca de relogio
var VALIDADE_DESAFIO = "5m";
var VALIDADE_DISPOSITIVO_DIAS = 14;
var QTD_CODIGOS_RECUPERACAO = 10;

function base32Encode(buffer) {
  var bits = 0;
  var valor = 0;
  var saida = "";
  for (var i = 0; i < buffer.length; i++) {
    valor = (valor << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      saida += ALFABETO_BASE32[(valor >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) saida += ALFABETO_BASE32[(valor << (5 - bits)) & 31];
  return saida;
}

function base32Decode(texto) {
  var limpo = String(texto || "").toUpperCase().replace(/[\s=]/g, "");
  var bits = 0;
  var valor = 0;
  var bytes = [];
  for (var i = 0; i < limpo.length; i++) {
    var idx = ALFABETO_BASE32.indexOf(limpo[i]);
    if (idx === -1) return null;
    valor = (valor << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((valor >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function gerarSegredo() {
  return base32Encode(crypto.randomBytes(20));
}

function uriOtpauth(segredo, conta, emissor) {
  var quem = String(conta || "conta");
  var de = String(emissor || EMISSOR);
  return "otpauth://totp/" + encodeURIComponent(de) + ":" + encodeURIComponent(quem) +
    "?secret=" + encodeURIComponent(segredo) +
    "&issuer=" + encodeURIComponent(de) +
    "&algorithm=SHA1&digits=6&period=" + PASSOS_TOTP;
}

function gerarCodigoNoPasso(segredo, passo) {
  var chave = base32Decode(segredo);
  if (!chave || !chave.length) return null;
  var contador = Number(passo);
  var buffer = Buffer.alloc(8);
  var alto = Math.floor(contador / 4294967296);
  var baixo = contador >>> 0;
  buffer.writeUInt32BE(alto >>> 0, 0);
  buffer.writeUInt32BE(baixo, 4);
  var hmac = crypto.createHmac("sha1", chave).update(buffer).digest();
  var offset = hmac[hmac.length - 1] & 15;
  var bin = ((hmac[offset] & 127) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  var codigo = bin % 1000000;
  return String(codigo).padStart(6, "0");
}

function gerarCodigo(segredo, agoraMs) {
  var passo = Math.floor((agoraMs === undefined ? Date.now() : agoraMs) / (PASSOS_TOTP * 1000));
  return gerarCodigoNoPasso(segredo, passo);
}

function compararIguaisSeguro(a, b) {
  var bufA = Buffer.from(String(a || ""), "utf8");
  var bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch (e) {
    return false;
  }
}

function verificarCodigo(segredo, codigo, agoraMs) {
  var limpo = String(codigo || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(limpo)) return false;
  var base = agoraMs === undefined ? Date.now() : agoraMs;
  var passo = Math.floor(base / (PASSOS_TOTP * 1000));
  var valido = false;
  for (var delta = -JANELA_TOTP; delta <= JANELA_TOTP; delta++) {
    if (passo + delta < 0) continue;
    var esperado = gerarCodigoNoPasso(segredo, passo + delta);
    if (esperado && compararIguaisSeguro(esperado, limpo)) valido = true;
  }
  return valido;
}

// ---------- Cifra do segredo TOTP (AES-256-GCM) ----------

function chaveCifra() {
  return crypto.createHash("sha256").update("sghr-2fa-v1:" + String(process.env.SECRET || "")).digest();
}

function encriptarSegredo(segredo) {
  var iv = crypto.randomBytes(12);
  var cipher = crypto.createCipheriv("aes-256-gcm", chaveCifra(), iv);
  var cifrado = Buffer.concat([cipher.update(String(segredo || ""), "utf8"), cipher.final()]);
  var tag = cipher.getAuthTag();
  return "v1." + iv.toString("base64url") + "." + tag.toString("base64url") + "." + cifrado.toString("base64url");
}

function desencriptarSegredo(valor) {
  try {
    var partes = String(valor || "").split(".");
    if (partes.length !== 4 || partes[0] !== "v1") return null;
    var iv = Buffer.from(partes[1], "base64url");
    var tag = Buffer.from(partes[2], "base64url");
    var cifrado = Buffer.from(partes[3], "base64url");
    var decipher = crypto.createDecipheriv("aes-256-gcm", chaveCifra(), iv);
    decipher.setAuthTag(tag);
    var claro = Buffer.concat([decipher.update(cifrado), decipher.final()]);
    return claro.toString("utf8");
  } catch (e) {
    return null;
  }
}

// ---------- Codigos de recuperacao (uso unico) ----------

function gerarCodigosRecuperacao(quantidade) {
  var total = quantidade || QTD_CODIGOS_RECUPERACAO;
  var codigos = [];
  for (var i = 0; i < total; i++) {
    var bytes = crypto.randomBytes(10);
    var texto = "";
    for (var j = 0; j < 10; j++) {
      texto += ALFABETO_RECUPERACAO[bytes[j] % ALFABETO_RECUPERACAO.length];
    }
    codigos.push(texto.slice(0, 5) + "-" + texto.slice(5));
  }
  return codigos;
}

function normalizarCodigoRecuperacao(codigo) {
  return String(codigo || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function hashCodigoRecuperacao(codigo) {
  return crypto.createHmac("sha256", "sghr-recovery-v1:" + String(process.env.SECRET || ""))
    .update(normalizarCodigoRecuperacao(codigo))
    .digest("hex");
}

function hashesDeCodigos(codigos) {
  return JSON.stringify((codigos || []).map(hashCodigoRecuperacao));
}

function contarCodigosRecuperacao(codigosJson) {
  try {
    var lista = JSON.parse(codigosJson || "[]");
    return Array.isArray(lista) ? lista.length : 0;
  } catch (e) {
    return 0;
  }
}

// Valida e consome um codigo de recuperacao. Devolve sempre o JSON actualizado
// em "restantes" (sem o codigo usado). Nunca lanca erro por JSON invalido.
function usarCodigoRecuperacao(codigosJson, codigo) {
  var lista;
  try {
    lista = JSON.parse(codigosJson || "[]");
  } catch (e) {
    lista = [];
  }
  if (!Array.isArray(lista)) lista = [];
  var normalizado = normalizarCodigoRecuperacao(codigo);
  if (normalizado.length < 8) return { valido: false, restantes: JSON.stringify(lista) };
  var alvo = hashCodigoRecuperacao(codigo);
  var indice = -1;
  for (var i = 0; i < lista.length; i++) {
    if (compararIguaisSeguro(String(lista[i] || ""), alvo)) {
      indice = i;
      break;
    }
  }
  if (indice === -1) return { valido: false, restantes: JSON.stringify(lista) };
  var restantes = lista.slice();
  restantes.splice(indice, 1);
  return { valido: true, restantes: JSON.stringify(restantes) };
}

// ---------- Desafio temporario entre palavra-passe e codigo ----------

function gerarDesafio2fa(utilizador, ambito) {
  return jwt.sign(
    {
      tipo: "2fa_desafio",
      uid: utilizador && utilizador.id,
      ambito: ambito === "plataforma" ? "plataforma" : "org",
    },
    process.env.SECRET,
    { algorithm: "HS256", expiresIn: VALIDADE_DESAFIO }
  );
}

function verificarDesafio2fa(token, ambito) {
  if (!token) return null;
  try {
    var dados = jwt.verify(String(token), process.env.SECRET, { algorithms: ["HS256"] });
    if (!dados || dados.tipo !== "2fa_desafio" || !dados.uid) return null;
    if (dados.ambito !== "plataforma" && dados.ambito !== "org") return null;
    // Sem ambito indicado, aceita qualquer um dos dois (o controlador volta a
    // confirmar o tipo de conta). Com ambito, exige que coincida.
    if (ambito !== undefined && ambito !== null) {
      var esperado = ambito === "plataforma" ? "plataforma" : "org";
      if (dados.ambito !== esperado) return null;
    }
    return dados;
  } catch (e) {
    return null;
  }
}

// ---------- Codigo OTP por email (alternativa ao codigo da aplicacao) ----------
// Codigo de 6 digitos enviado por email, valido 10 minutos, uso unico.
// Na base de dados fica apenas o HMAC-SHA256 (nunca o codigo em claro).

var VALIDADE_OTP_EMAIL_MINUTOS = 10;
var MAX_TENTATIVAS_OTP_EMAIL = 5;

function gerarCodigoEmailOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}

function hashCodigoEmailOtp(codigo, utilizadorId) {
  var limpo = String(codigo || "").replace(/\s/g, "");
  return crypto.createHmac("sha256", "sghr-email-otp-v1:" + String(process.env.SECRET || ""))
    .update(String(utilizadorId || "") + ":" + limpo)
    .digest("hex");
}

function verificarCodigoEmailOtp(codigo, utilizadorId, hashGuardado) {
  var limpo = String(codigo || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(limpo) || !hashGuardado) return false;
  return compararIguaisSeguro(hashCodigoEmailOtp(limpo, utilizadorId), String(hashGuardado));
}

// ---------- Dispositivos confiaveis (lembrar por 14 dias) ----------

function gerarTokenDispositivo() {
  var token = crypto.randomBytes(32).toString("hex");
  return { token: token, hash: hashTokenDispositivo(token) };
}

function hashTokenDispositivo(token) {
  return crypto.createHash("sha256").update("sghr-device-v1:" + String(token || "")).digest("hex");
}

module.exports = {
  EMISSOR: EMISSOR,
  PASSOS_TOTP: PASSOS_TOTP,
  VALIDADE_DISPOSITIVO_DIAS: VALIDADE_DISPOSITIVO_DIAS,
  QTD_CODIGOS_RECUPERACAO: QTD_CODIGOS_RECUPERACAO,
  base32Encode: base32Encode,
  base32Decode: base32Decode,
  gerarSegredo: gerarSegredo,
  uriOtpauth: uriOtpauth,
  gerarCodigoNoPasso: gerarCodigoNoPasso,
  gerarCodigo: gerarCodigo,
  verificarCodigo: verificarCodigo,
  encriptarSegredo: encriptarSegredo,
  desencriptarSegredo: desencriptarSegredo,
  gerarCodigosRecuperacao: gerarCodigosRecuperacao,
  normalizarCodigoRecuperacao: normalizarCodigoRecuperacao,
  hashCodigoRecuperacao: hashCodigoRecuperacao,
  hashesDeCodigos: hashesDeCodigos,
  contarCodigosRecuperacao: contarCodigosRecuperacao,
  usarCodigoRecuperacao: usarCodigoRecuperacao,
  gerarDesafio2fa: gerarDesafio2fa,
  verificarDesafio2fa: verificarDesafio2fa,
  VALIDADE_OTP_EMAIL_MINUTOS: VALIDADE_OTP_EMAIL_MINUTOS,
  MAX_TENTATIVAS_OTP_EMAIL: MAX_TENTATIVAS_OTP_EMAIL,
  gerarCodigoEmailOtp: gerarCodigoEmailOtp,
  hashCodigoEmailOtp: hashCodigoEmailOtp,
  verificarCodigoEmailOtp: verificarCodigoEmailOtp,
  gerarTokenDispositivo: gerarTokenDispositivo,
  hashTokenDispositivo: hashTokenDispositivo,
  compararIguaisSeguro: compararIguaisSeguro,
};
