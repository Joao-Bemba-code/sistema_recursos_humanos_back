// Regra unica de forca de palavra-passe usada em todo o sistema.
// Uma palavra-passe valida tem 8 a 128 caracteres, pelo menos uma letra e
// pelo menos um numero, e nao esta na lista de palavras comuns.

var SENHAS_COMUNS = [
  "colaborador123",
  "123456",
  "1234567",
  "12345678",
  "123456789",
  "1234567890",
  "password",
  "password1",
  "password123",
  "senha123",
  "admin123",
  "administrador",
  "qwerty123",
  "abc12345",
  "11111111",
  "00000000",
  "sghr1234",
  "kamgest",
];

var validarForcaSenha = function (senha) {
  var valor = typeof senha === "string" ? senha : "";
  if (!valor) return "A palavra-passe é obrigatória";
  if (valor.length < 8) return "A palavra-passe deve ter pelo menos 8 caracteres";
  if (valor.length > 128) return "A palavra-passe não pode ter mais de 128 caracteres";
  if (!/[A-Za-zÀ-ÿ]/.test(valor) || !/[0-9]/.test(valor)) {
    return "A palavra-passe deve ter letras e números";
  }
  if (SENHAS_COMUNS.indexOf(valor.toLowerCase()) !== -1) {
    return "Esta palavra-passe é demasiado comum. Escolha outra.";
  }
  return null;
};

module.exports = { validarForcaSenha, SENHAS_COMUNS };
