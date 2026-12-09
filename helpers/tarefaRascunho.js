// Normalizacao dos dados de um rascunho de tarefa.
// O rascunho pode estar incompleto (sem colaborador, sem titulo, ...), por isso
// nao se aplicam as validacoes da tarefa final. Apenas se limita o tamanho e se
// garante uma estrutura estavel para o frontend voltar a carregar o formulario.
var PRIORIDADES = ["Baixa", "Media", "Alta", "Urgente"];
var MAX_ALOCACOES = 50;

var texto = function (valor, max) {
  if (valor === undefined || valor === null) return "";
  return String(valor).slice(0, max);
};

var normalizarDados = function (dados) {
  var origem = dados && typeof dados === "object" && !Array.isArray(dados) ? dados : {};
  var alocacoes = Array.isArray(origem.alocacoes) ? origem.alocacoes.slice(0, MAX_ALOCACOES) : [];

  alocacoes = alocacoes.map(function (a) {
    var item = a && typeof a === "object" ? a : {};
    return {
      colaborador_id: texto(item.colaborador_id, 36),
      descricao: texto(item.descricao, 500),
      janela_inicio: texto(item.janela_inicio, 30),
      janela_fim: texto(item.janela_fim, 30),
    };
  });

  return {
    titulo: texto(origem.titulo, 200),
    descricao: texto(origem.descricao, 5000),
    prioridade: PRIORIDADES.indexOf(origem.prioridade) !== -1 ? origem.prioridade : "Media",
    alocacoes: alocacoes,
  };
};

// Um rascunho so e guardado se tiver alguma informacao util. As janelas vem
// pre-preenchidas no formulario, por isso sozinhas nao contam como conteudo.
var temConteudo = function (dados) {
  if (!dados) return false;
  if (String(dados.titulo || "").trim()) return true;
  if (String(dados.descricao || "").trim()) return true;
  return (dados.alocacoes || []).some(function (a) {
    return String(a.colaborador_id || "").trim() || String(a.descricao || "").trim();
  });
};

module.exports = { PRIORIDADES, MAX_ALOCACOES, normalizarDados, temConteudo };
