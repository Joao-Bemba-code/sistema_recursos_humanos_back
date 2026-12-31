// Documento OpenAPI 3.0 da API de integracao do SGHR.
// Servido em /api/docs/openapi.json e mostrado no Swagger UI em /api/docs.
// Mantenha este ficheiro atualizado sempre que adicionar ou alterar rotas de
// integracao.

var openapi = {
  openapi: "3.0.3",
  info: {
    title: "SGHR - API de Integracao",
    version: "1.0.0",
    description:
      "API de leitura para integracao com outros sistemas (ex.: sistema central de RH).\n\n" +
      "**Seguranca**\n" +
      "- Cada chave de API pertence a **uma unica organizacao** e so devolve dados dessa organizacao.\n" +
      "- A chave e enviada no cabecalho `X-API-Key` ou `Authorization: Bearer sghr_...`.\n" +
      "- A chave e gerada no painel da plataforma (Integracoes) e **so e mostrada uma vez**.\n" +
      "- A chave pode ser revogada a qualquer momento; deixa de funcionar imediatamente.\n" +
      "- Dados sensiveis (NIF, BI, IBAN, salarios, morada, etc.) nunca sao devolvidos.\n" +
      "- Existe um limite de 120 pedidos por minuto.\n" +
      "- Esta documentacao e restrita: so abre a partir do painel da plataforma com sessao de super-admin.",
  },
  servers: [
    { url: "https://apikamgest.store", description: "Producao" },
    { url: "http://localhost:8080", description: "Desenvolvimento local" },
  ],
  tags: [
    { name: "Colaboradores", description: "Listagem de colaboradores da organizacao da chave." },
  ],
  components: {
    securitySchemes: {
      ChaveApi: {
        type: "apiKey",
        in: "header",
        name: "X-API-Key",
        description: "Chave de API no formato sghr_... gerada no painel da plataforma.",
      },
      BearerChave: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "sghr_...",
        description: "A mesma chave de API enviada como Authorization: Bearer sghr_...",
      },
    },
    schemas: {
      Erro: {
        type: "object",
        properties: { error: { type: "string", example: "Chave de API invalida" } },
        required: ["error"],
      },
      ReferenciaSimples: {
        type: "object",
        nullable: true,
        properties: {
          id: { type: "string", format: "uuid", nullable: true, description: "Null quando o valor vem de um fallback (ex.: funcao ou unidade_negocio)." },
          nome: { type: "string", nullable: true, example: "Recursos Humanos" },
        },
      },
      ContratoIntegracao: {
        type: "object",
        nullable: true,
        description: "Contrato activo do colaborador (o mais recente por data de inicio).",
        properties: {
          id: { type: "string", format: "uuid" },
          numero: { type: "string", nullable: true, example: "CT-2026-001" },
          funcao: { type: "string", nullable: true, example: "Tecnico de RH" },
          tipo: { type: "string", nullable: true, example: "Indeterminado" },
          data_inicio: { type: "string", format: "date", nullable: true },
          data_fim: { type: "string", format: "date", nullable: true },
          estado: { type: "string", nullable: true, example: "Activo" },
        },
      },
      ColaboradorIntegracao: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          numero_colaborador: { type: "string", nullable: true, example: "COL-00001" },
          nome_completo: { type: "string", nullable: true, example: "Ana Silva" },
          nome_curto: { type: "string", nullable: true, example: "Ana" },
          email_institucional: { type: "string", nullable: true, example: "ana.silva@empresa.ao" },
          telefone: { type: "string", nullable: true },
          tipo_colaborador: { type: "string", nullable: true, example: "Interno" },
          estado: { type: "string", nullable: true, example: "Activo" },
          data_admissao: { type: "string", format: "date", nullable: true },
          data_desligamento: { type: "string", format: "date", nullable: true },
          departamento: { $ref: "#/components/schemas/ReferenciaSimples" },
          cargo: {
            allOf: [{ $ref: "#/components/schemas/ReferenciaSimples" }],
            description: "Cargo do colaborador. Se a ficha nao tiver cargo, vem com o nome da funcao do contrato activo e id null.",
          },
          unidade: {
            allOf: [{ $ref: "#/components/schemas/ReferenciaSimples" }],
            description: "Unidade organizacional. Se a ficha nao tiver unidade, vem com o nome de unidade_negocio e id null.",
          },
          unidade_negocio: {
            type: "string",
            nullable: true,
            enum: ["Artes Gráficas", "Formação Profissional", "Soluções Digitais"],
            example: "Artes Gráficas",
            description: "Unidade de negocio da ficha do colaborador.",
          },
          contrato: { $ref: "#/components/schemas/ContratoIntegracao" },
          numero_contrato: { type: "string", nullable: true, example: "CT-2026-001" },
          funcao: { type: "string", nullable: true, example: "Tecnico de RH" },
          criado_em: { type: "string", format: "date-time" },
          atualizado_em: {
            type: "string",
            format: "date-time",
            description: "Use com o parametro atualizado_desde para sincronizacoes incrementais.",
          },
        },
      },
      OrganizacaoResumo: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          nome: { type: "string", nullable: true, example: "Empresa Exemplo, Lda" },
        },
      },
      Paginacao: {
        type: "object",
        properties: {
          pagina: { type: "integer", example: 1 },
          limite: { type: "integer", example: 50 },
          total: { type: "integer", example: 132 },
          total_paginas: { type: "integer", example: 3 },
        },
      },
      RespostaListaColaboradores: {
        type: "object",
        properties: {
          organizacao: { $ref: "#/components/schemas/OrganizacaoResumo" },
          paginacao: { $ref: "#/components/schemas/Paginacao" },
          dados: {
            type: "array",
            items: { $ref: "#/components/schemas/ColaboradorIntegracao" },
          },
        },
      },
      RespostaColaborador: {
        type: "object",
        properties: {
          organizacao: { $ref: "#/components/schemas/OrganizacaoResumo" },
          dados: { $ref: "#/components/schemas/ColaboradorIntegracao" },
        },
      },
    },
  },
  security: [{ ChaveApi: [] }, { BearerChave: [] }],
  paths: {
    "/api/integracoes/v1/colaboradores": {
      get: {
        tags: ["Colaboradores"],
        summary: "Listar colaboradores da organizacao",
        description:
          "Devolve os colaboradores da organizacao dona da chave de API, ordenados por nome. " +
          "Nunca devolve colaboradores de outra organizacao, mesmo que seja enviado organizacao_id nos parametros.",
        parameters: [
          {
            name: "pagina",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, default: 1 },
            description: "Numero da pagina (comeca em 1).",
          },
          {
            name: "limite",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
            description: "Registos por pagina (maximo 200).",
          },
          {
            name: "estado",
            in: "query",
            required: false,
            schema: { type: "string", enum: ["Activo", "Inactivo", "Suspenso", "Aposentado", "Desligado"] },
            description: "Filtra pelo estado do colaborador.",
          },
          {
            name: "atualizado_desde",
            in: "query",
            required: false,
            schema: { type: "string", format: "date-time" },
            description: "Devolve apenas registos atualizados a partir desta data/hora (ISO 8601).",
          },
        ],
        responses: {
          200: {
            description: "Lista paginada de colaboradores.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RespostaListaColaboradores" },
              },
            },
          },
          400: {
            description: "Parametros invalidos.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          401: {
            description: "Chave de API ausente, invalida, revogada ou expirada.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          403: {
            description: "A chave nao tem a permissao necessaria (scope).",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          429: {
            description: "Demasiados pedidos (limite de 120 por minuto).",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          500: {
            description: "Erro interno.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
        },
      },
    },
    "/api/integracoes/v1/colaboradores/{id}": {
      get: {
        tags: ["Colaboradores"],
        summary: "Obter um colaborador pelo id",
        description:
          "Devolve um colaborador da organizacao dona da chave. Se o id pertencer a outra organizacao, responde 404.",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
            description: "Id do colaborador.",
          },
        ],
        responses: {
          200: {
            description: "Colaborador encontrado.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RespostaColaborador" },
              },
            },
          },
          401: {
            description: "Chave de API ausente, invalida, revogada ou expirada.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          403: {
            description: "A chave nao tem a permissao necessaria (scope).",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          404: {
            description: "Colaborador nao encontrado nesta organizacao.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          429: {
            description: "Demasiados pedidos.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
          500: {
            description: "Erro interno.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } },
          },
        },
      },
    },
  },
};

module.exports = openapi;
