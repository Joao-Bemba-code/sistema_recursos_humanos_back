// Utilitarios do IBAN.
// O IBAN e guardado sem espacos nem pontos: "AO06 0040 0000 0783 6360 1027 8"
// passa a "AO06000400000783636010278". Assim o tamanho da coluna nao depende
// de como o utilizador escreve os grupos de digitos.

var normalizarIban = function (valor) {
  if (valor === undefined || valor === null) return "";
  return String(valor).toUpperCase().replace(/[^A-Z0-9]/g, "");
};

// Devolve null se o IBAN estiver vazio ou for valido, senao devolve a mensagem
// de erro para mostrar ao utilizador.
var validarIban = function (ibanNormalizado) {
  if (!ibanNormalizado) return null;
  if (ibanNormalizado.length < 15 || ibanNormalizado.length > 34) {
    return "IBAN inválido: deve ter entre 15 e 34 caracteres. Ex.: AO06 0040 0000 0783 6360 1027 8";
  }
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(ibanNormalizado)) {
    return "IBAN inválido: deve começar pelo código do país e dois dígitos. Ex.: AO06 0040 0000 0783 6360 1027 8";
  }
  if (ibanNormalizado.slice(0, 2) === "AO" && ibanNormalizado.length !== 25) {
    return "IBAN de Angola tem 25 caracteres (" + ibanNormalizado.length + " introduzidos). Ex.: AO06 0040 0000 0783 6360 1027 8";
  }
  return null;
};

module.exports = { normalizarIban, validarIban };
