var { sequelize } = require("./config");
var { sequelize: syncModel, Perfil, Feriado } = require("./models");
var { aplicarCalendarioFestivo } = require("./helpers/calendarioFestivo");

// Utilitários idempotentes
var colunasDaTabela = async function (tabela) {
  try {
    var resultado = await sequelize.query("SHOW COLUMNS FROM `" + tabela + "`");
    var linhas = Array.isArray(resultado[0]) ? resultado[0] : resultado;
    return linhas.map(function (c) { return c.Field; });
  } catch (e) {
    return null;
  }
};

var adicionarColuna = async function (tabela, coluna, definicao) {
  var nomes = await colunasDaTabela(tabela);
  if (nomes && nomes.indexOf(coluna) === -1) {
    await sequelize.query("ALTER TABLE `" + tabela + "` ADD COLUMN `" + coluna + "` " + definicao);
    console.log(" Coluna '" + coluna + "' adicionada a " + tabela + "!");
  }
};

var alterarColuna = async function (tabela, coluna, definicao) {
  var nomes = await colunasDaTabela(tabela);
  if (nomes && nomes.indexOf(coluna) !== -1) {
    await sequelize.query("ALTER TABLE `" + tabela + "` MODIFY COLUMN `" + coluna + "` " + definicao);
    console.log(" Coluna '" + coluna + "' alterada em " + tabela + "!");
  }
};

var migrations = async function () {
  try {
    await sequelize.authenticate();
    console.log(" A executar migracoes da base de dados...");

    // Garantir que as tabelas existem (cria apenas as que faltam).
    // Em some bancos geridos (ex.: TiDB Cloud) o sync() pode falhar por
    // restricoes/indices. Nao pode impedir as migracoes manuais abaixo,
    // sobretudo a criacao de 'utilizadores_perfis', usada no login.
    try {
      await syncModel.sync();
      console.log(" Tabelas sincronizadas.");
    } catch (eSync) {
      console.log(" Aviso: sync() falhou, a continuar com as migracoes manuais:", eSync.message);
    }

    // ==================== MULTI-PERFIS: tabela utilizadores_perfis ====================
    // Sem FKs a nivel de BD para compatibilidade com TiDB; a integridade e gerida pela app
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `utilizadores_perfis` (" +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`perfil_id` CHAR(36) NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`utilizador_id`, `perfil_id`), " +
      "KEY `utilizadores_perfis_perfil_idx` (`perfil_id`), " +
      "KEY `utilizadores_perfis_utilizador_idx` (`utilizador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'utilizadores_perfis' garantida!");

    // ==================== PERFIS: garantir coluna JSON ====================
    try {
      await sequelize.query("ALTER TABLE `perfis` MODIFY COLUMN `permissoes` JSON NULL");
      console.log(" Coluna 'permissoes' de perfis convertida para JSON!");
    } catch (e) {
      console.log(" Aviso: nao foi possivel converter permissoes para JSON:", e.message);
    }

    // Marcador da migracao de download: tem de existir ANTES de qualquer
    // Perfil.findAll(), senao o SELECT falha com "Unknown column".
    await adicionarColuna("perfis", "download_migrado", "BOOLEAN NOT NULL DEFAULT false");

    // ==================== NOVO MODULO: ADVERTENCIAS ====================
    // Tabela de ocorrencias disciplinares (model OcorrenciaDisciplinar)
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `ocorrencias_disciplinares` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`numero` VARCHAR(30) NOT NULL, " +
      "`colaborador_id` CHAR(36) NULL, " +
      "`tipo` ENUM('Advertencia','Suspenso','Reprovacao','Despedimento','Outra') NOT NULL, " +
      "`data_ocorrencia` DATE NOT NULL, " +
      "`descricao` TEXT NOT NULL, " +
      "`testemunhas` TEXT NULL, " +
      "`providencias` TEXT NULL, " +
      "`penalidade` TEXT NULL, " +
      "`duracao_suspensao` INT NULL, " +
      "`estado` ENUM('Registada','Em_analise','Resolvida','Arquivada') DEFAULT 'Registada', " +
      "`registado_por` CHAR(36) NULL, " +
      "`documento` VARCHAR(500) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `ocorrencias_numero_unique` (`numero`), " +
      "KEY `ocorrencias_colaborador_idx` (`colaborador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'ocorrencias_disciplinares' garantida!");

    // ==================== NOVO MODULO: CREDITOS ====================
    // Sem FKs a nivel de BD para compatibilidade com TiDB; a integridade e gerida pela app
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `creditos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`valor` DECIMAL(12,2) NOT NULL, " +
      "`desconto_mensal` DECIMAL(12,2) NOT NULL, " +
      "`valor_pago` DECIMAL(12,2) NOT NULL DEFAULT 0, " +
      "`data_concessao` DATE NOT NULL, " +
      "`motivo` TEXT NULL, " +
      "`estado` ENUM('Ativo','Pago','Cancelado') NOT NULL DEFAULT 'Ativo', " +
      "`criado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `creditos_colaborador_idx` (`colaborador_id`), " +
      "KEY `creditos_estado_idx` (`estado`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'creditos' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `creditos_movimentos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`credito_id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`pagamento_id` CHAR(36) NULL, " +
      "`mes` INT NOT NULL, " +
      "`ano` INT NOT NULL, " +
      "`valor_descontado` DECIMAL(12,2) NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `creditos_movimentos_unique` (`credito_id`, `mes`, `ano`), " +
      "KEY `creditos_movimentos_colaborador_idx` (`colaborador_id`), " +
      "KEY `creditos_movimentos_pagamento_idx` (`pagamento_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'creditos_movimentos' garantida!");

    // ==================== BANCO DE HORAS ====================
    // Divida por saida antecipada, credito por horas feitas a mais.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `banco_horas_movimentos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`registo_presenca_id` CHAR(36) NULL, " +
      "`pedido_id` CHAR(36) NULL, " +
      "`pagamento_id` CHAR(36) NULL, " +
      "`tipo` ENUM('deficit_saida_antecipada','compensacao') NOT NULL, " +
      "`data` DATE NOT NULL, " +
      "`horas` DECIMAL(10,2) NOT NULL, " +
      "`horas_compensadas` DECIMAL(10,2) NOT NULL DEFAULT 0, " +
      "`estado` ENUM('aberto','justificado','descontado') NOT NULL DEFAULT 'aberto', " +
      "`observacoes` TEXT NULL, " +
      "`justificado_por` CHAR(36) NULL, " +
      "`justificado_em` DATETIME NULL, " +
      "`processada_mes` INT NULL, " +
      "`processada_ano` INT NULL, " +
      "`valor_descontado` DECIMAL(12,2) NOT NULL DEFAULT 0, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `banco_horas_colab_data_idx` (`colaborador_id`, `data`), " +
      "KEY `banco_horas_colab_estado_idx` (`colaborador_id`, `estado`), " +
      "KEY `banco_horas_registo_idx` (`registo_presenca_id`), " +
      "KEY `banco_horas_pedido_idx` (`pedido_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'banco_horas_movimentos' garantida!");

    // ==================== NOVO MODULO: UTILIZADORES / PERFIS ====================
    // Garantir colunas do rbac nos utilizadores
    await adicionarColuna("utilizadores", "perfil_id", "CHAR(36) NULL");
    await adicionarColuna("utilizadores", "must_change_password", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("utilizadores", "bloqueado_ate", "DATETIME NULL");
    await adicionarColuna("utilizadores", "activo", "BOOLEAN NOT NULL DEFAULT true");
    // Multi-organizacao: a conta de plataforma nao pertence a nenhuma org.
    await adicionarColuna("utilizadores", "organizacao_id", "CHAR(36) NULL");
    await adicionarColuna("utilizadores", "super_admin", "BOOLEAN NOT NULL DEFAULT false");

    // ==================== REGISTOS DE PRESENCA ====================
    await adicionarColuna("registos_presenca", "justificado", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("registos_presenca", "documento_justificacao", "VARCHAR(500) NULL");
    await adicionarColuna("registos_presenca", "justificacao_observacoes", "TEXT NULL");
    await adicionarColuna("registos_presenca", "processada", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("registos_presenca", "processada_mes", "INT NULL");
    await adicionarColuna("registos_presenca", "processada_ano", "INT NULL");
    // Registo corrigido a mao pelo RH: o biometro deixa de mexer nele
    await adicionarColuna("registos_presenca", "ajustado_manual", "BOOLEAN NOT NULL DEFAULT false");
    // Horarios do almoco (apenas registo; nao alteram horas_trabalhadas)
    await adicionarColuna("registos_presenca", "hora_saida_almoco", "TIME NULL");
    await adicionarColuna("registos_presenca", "hora_entrada_almoco", "TIME NULL");

    // ENUM 'estado': acrescenta 'Em_Curso' (dia a decorrer, ainda sem hora de saida)
    try {
      var rEstado = await sequelize.query("SHOW COLUMNS FROM `registos_presenca` LIKE 'estado'");
      var colEstado = Array.isArray(rEstado[0]) ? rEstado[0] : rEstado;
      if (colEstado.length && String(colEstado[0].Type || "").indexOf("Em_Curso") === -1) {
        await sequelize.query(
          "ALTER TABLE `registos_presenca` MODIFY COLUMN `estado` " +
          "ENUM('Presente','Ausente','Atrasado','Licenca','Ferias','Fim_semana','Em_Curso') " +
          "NULL DEFAULT 'Presente'"
        );
        console.log(" ENUM 'estado' com 'Em_Curso' garantido!");
      }
    } catch (eEstado) {
      console.log(" Aviso: nao foi possivel actualizar o ENUM 'estado':", eEstado.message);
    }

    // Backfill idempotente: faltas/atrasos de meses que ja tem pagamento
    // ficam marcados como processados (comportamento antigo de "mes processado")
    try {
      await sequelize.query(
        "UPDATE `registos_presenca` rp " +
        "INNER JOIN `pagamentos` p ON p.colaborador_id = rp.colaborador_id " +
        "AND p.mes = MONTH(rp.data) AND p.ano = YEAR(rp.data) " +
        "SET rp.processada = 1, rp.processada_mes = p.mes, rp.processada_ano = p.ano " +
        "WHERE rp.processada = 0 AND rp.estado IN ('Ausente', 'Atrasado') AND rp.justificado = 0"
      );
      console.log(" Faltas/atrasos de meses ja processados marcados!");
    } catch (e) {
      console.log(" Aviso: backfill de faltas processadas:", e.message);
    }

    // ==================== PAGAMENTOS ====================
    await adicionarColuna("pagamentos", "desconto_faltas", "DECIMAL(12,2) DEFAULT 0");
    await adicionarColuna("pagamentos", "desconto_banco_horas", "DECIMAL(12,2) DEFAULT 0");
    await adicionarColuna("pagamentos", "data_pagamento", "DATE NULL");
    await adicionarColuna("pagamentos", "recibo", "VARCHAR(500) NULL");

    // ==================== ORGANIZACOES ====================
    await adicionarColuna("organizacoes", "template_contrato", "TEXT NULL");
    await adicionarColuna("organizacoes", "logo_url", "VARCHAR(500) NULL");
    await adicionarColuna("organizacoes", "modelo_contrato_url", "VARCHAR(500) NULL");
    await adicionarColuna("organizacoes", "modelo_contrato_nome", "VARCHAR(255) NULL");

    // ==================== VENCIMENTOS ====================
    await adicionarColuna("vencimentos", "colaborador_id", "VARCHAR(36) NULL");

    // ==================== PEDIDOS ====================
    await adicionarColuna("pedidos_colaborador", "documento", "VARCHAR(500) NULL");

    // ==================== NOTIFICACOES: separacao por modulo ====================
    await adicionarColuna("notificacoes", "modulo", "VARCHAR(50) NULL");

    // ==================== NOTIFICACOES PUSH ====================
    // Varios dispositivos por utilizador. O hash do endpoint permite um indice
    // unico sem depender do tamanho maximo de indices em TEXT.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `notificacoes_push` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`endpoint_hash` CHAR(64) NOT NULL, " +
      "`endpoint` TEXT NOT NULL, " +
      "`p256dh` TEXT NOT NULL, " +
      "`auth` TEXT NOT NULL, " +
      "`user_agent` VARCHAR(500) NULL, " +
      "`ativo` BOOLEAN NOT NULL DEFAULT true, " +
      "`ultimo_envio` DATETIME NULL, " +
      "`ultimo_acesso` DATETIME NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `notificacoes_push_endpoint_hash_unique` (`endpoint_hash`), " +
      "KEY `notificacoes_push_org_user_ativo_idx` (`organizacao_id`, `utilizador_id`, `ativo`), " +
      "KEY `notificacoes_push_user_ativo_idx` (`utilizador_id`, `ativo`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'notificacoes_push' garantida!");

    // ==================== AVISOS / COMUNICADOS ====================
    await adicionarColuna("avisos", "organizacao_id", "VARCHAR(36) NULL");
    await adicionarColuna("avisos", "criado_por", "VARCHAR(36) NULL");
    await adicionarColuna("avisos", "cargo_id", "CHAR(36) NULL");
    await adicionarColuna("avisos", "colaborador_id", "CHAR(36) NULL");
    await adicionarColuna("avisos", "unidade_id", "CHAR(36) NULL");
    try {
      var colVisivel = await sequelize.query("SHOW COLUMNS FROM `avisos` LIKE 'visivel_para'");
      var linhasVisivel = Array.isArray(colVisivel[0]) ? colVisivel[0] : colVisivel;
      if (linhasVisivel.length > 0) {
        var tipoVisivel = linhasVisivel[0].Type || "";
        if (tipoVisivel.indexOf("Unidade") === -1) {
          await sequelize.query("ALTER TABLE `avisos` MODIFY COLUMN `visivel_para` ENUM('Todos','Departamento','Cargo','Perfil','Unidade') NOT NULL DEFAULT 'Todos'");
          console.log(" Enum 'visivel_para' de avisos expandido (Unidade)!");
        }
      }
    } catch (e) {
      console.log(" Aviso: problema ao expandir enum visivel_para de avisos:", e.message);
    }
    console.log(" Colunas de destinatarios (cargo_id/colaborador_id/unidade_id) em 'avisos' garantidas!");

    // ==================== COLABORADORES ====================
    await alterarColuna("colaboradores", "nome_completo", "VARCHAR(200) NULL");
    // IBAN com separadores (espacos/pontos) passa de 30 caracteres e era
    // cortado pela coluna antiga. 42 cobre o IBAN 34 + separadores.
    await alterarColuna("colaboradores", "iban", "VARCHAR(42) NULL");
    await alterarColuna("colaboradores", "conta_bancaria", "VARCHAR(42) NULL");
    await adicionarColuna("colaboradores", "id_biometrico", "VARCHAR(30) NULL");
    // Usada nos contratos ("de nacionalidade ...").
    await adicionarColuna("colaboradores", "nacionalidade", "VARCHAR(100) NULL");
    await adicionarColuna("colaboradores", "dias_descanso", "VARCHAR(30) NULL DEFAULT '0,6'");
    // Unidade de negocio (folha salarial por unidade). As tres unidades fixas.
    await adicionarColuna("colaboradores", "unidade_negocio", "ENUM('Artes Gráficas','Formação Profissional','Soluções Digitais') NULL");
    await sequelize.query("ALTER TABLE `colaboradores` ADD INDEX `colaboradores_unidade_negocio_idx` (`unidade_negocio`)").catch(function (e) {
      console.log(" Aviso: indice unidade_negocio ja existe ou nao pôde ser criado:", e.message);
    });

    // Numeracao de colaboradores e POR ORGANIZACAO. Antes havia um UNICO
    // global, o que obrigava a sequencia COL-xxxxx a continuar de org para
    // org. Retiramos esse UNICO e garantimos um composto por organizacao.
    await sequelize.query("ALTER TABLE `colaboradores` DROP INDEX `numero_colaborador`").catch(function () { /* ja removido */ });
    await sequelize.query("ALTER TABLE `colaboradores` DROP INDEX `colaboradores_numero_colaborador`").catch(function () { /* ja removido */ });
    // O sync no inicio desta migracao ja cria o UNICO composto definido no
    // modelo Colaborador: (organizacao_id, numero_colaborador).

    // ==================== FERIADOS ====================
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `feriados` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`data` DATE NOT NULL, " +
      "`descricao` VARCHAR(200) NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `feriados_data_unique` (`data`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await adicionarColuna("feriados", "meio_dia", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("feriados", "hora_limite", "VARCHAR(5) NULL");
    console.log(" Tabela 'feriados' garantida!");

    // Calendario festivo institucional (Natal/Ano Novo 2026-2027) para TODAS as
    // organizacoes. Corre em todos os arranques/deploys, de forma idempotente,
    // mesmo quando a tabela ja tem feriados: garante 25/26/27 de Dezembro e
    // 01/02/03 de Janeiro como dispensa, e 24/31 de Dezembro como meio-dia
    // festivo (saida as 12h00 sem desconto no banco de horas).
    try {
      var calendario = await aplicarCalendarioFestivo(Feriado);
      console.log(" Calendario festivo garantido (criados=" + calendario.criados + ", actualizados=" + calendario.actualizados + ")!");
    } catch (calendarioErr) {
      console.log(" Aviso: problema ao aplicar calendario festivo:", calendarioErr.message);
    }

    // Seed dos feriados nacionais de Angola 2026 (so quando a tabela esta vazia;
    // se o RH apagar algum feriado, o arranque nao o volta a criar so por si)
    try {
      var [feriadosContagem] = await sequelize.query("SELECT COUNT(*) AS total FROM `feriados`");
      var totalFeriados = feriadosContagem && feriadosContagem.length ? parseInt(feriadosContagem[0].total, 10) : 0;
      if (totalFeriados === 0) {
        var feriadosAngola2026 = [
          ["2026-01-01", "Ano Novo"],
          ["2026-02-04", "Dia do Início da Luta Armada de Libertação Nacional"],
          ["2026-02-17", "Carnaval"],
          ["2026-03-08", "Dia Internacional da Mulher"],
          ["2026-04-03", "Sexta-Feira Santa"],
          ["2026-04-04", "Dia da Paz e da Reconciliação Nacional"],
          ["2026-05-01", "Dia Internacional do Trabalhador"],
          ["2026-09-17", "Dia do Fundador da Nação e do Herói Nacional"],
          ["2026-11-02", "Dia dos Finados"],
          ["2026-11-11", "Dia da Independência Nacional"],
          ["2026-12-25", "Natal"],
        ];
        for (var fi = 0; fi < feriadosAngola2026.length; fi++) {
          await sequelize.query(
            "INSERT INTO `feriados` (`id`, `data`, `descricao`, `createdAt`, `updatedAt`) VALUES (UUID(), ?, ?, NOW(), NOW())",
            { replacements: [feriadosAngola2026[fi][0], feriadosAngola2026[fi][1]] }
          );
        }
        console.log(" Feriados nacionais de Angola 2026 carregados!");
      }
    } catch (seedFeriadosErr) {
      console.log(" Aviso: problema ao carregar feriados:", seedFeriadosErr.message);
    }

    // ==================== ESCALAS SEMANAIS (turnos por colaborador) ====================
    // Sem FKs a nivel de BD para compatibilidade com TiDB. hora_entrada/hora_saida
    // preenchidas = dia de trabalho; ambas vazias = descanso. Podem passar da
    // meia-noite (ex.: 20:00-04:00, saida no dia seguinte).
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `escalas_semanais` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`dia_semana` INT NOT NULL, " +
      "`hora_entrada` VARCHAR(5) NULL, " +
      "`hora_saida` VARCHAR(5) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `escalas_semanais_unique` (`colaborador_id`, `dia_semana`), " +
      "KEY `escalas_colaborador_idx` (`colaborador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'escalas_semanais' garantida!");

    // ==================== BIOMETRO: picagens da ponte ZKTeco ====================
    // Sem FKs a nivel de BD para compatibilidade com TiDB
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `picagens_biometrico` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`id_biometrico` VARCHAR(30) NOT NULL, " +
      "`colaborador_id` CHAR(36) NULL, " +
      "`data_hora` DATETIME NOT NULL, " +
      "`tipo` INT NULL, " +
      "`raw` VARCHAR(500) NULL, " +
      "`processada` BOOLEAN NOT NULL DEFAULT false, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `picagens_biometrico_unique` (`id_biometrico`, `data_hora`), " +
      "KEY `picagens_colaborador_idx` (`colaborador_id`), " +
      "KEY `picagens_processada_idx` (`processada`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'picagens_biometrico' garantida!");

    // ==================== CONTRATOS ====================
    await adicionarColuna("contratos", "subsidio_alimentacao", "DECIMAL(12,2) NULL");
    await adicionarColuna("contratos", "subsidio_transporte", "DECIMAL(12,2) NULL");

    // ==================== SECCOES ====================
    await adicionarColuna("seccoes", "telefone", "VARCHAR(20) NULL");
    await adicionarColuna("seccoes", "email", "VARCHAR(150) NULL");
    await adicionarColuna("seccoes", "localizacao", "VARCHAR(200) NULL");
    // Sector, Secção, Gabinete e Direcção ficam no mesmo nivel dentro do
    // departamento; os registos antigos ficam "Secção".
    await adicionarColuna("seccoes", "tipo", "VARCHAR(30) NULL DEFAULT 'Secção'");
    await sequelize.query(
      "UPDATE `seccoes` SET `tipo` = 'Secção' WHERE `tipo` IS NULL OR `tipo` = ''"
    );
    // Uniformiza os valores vindos do ENUM sem cedilha (Direccao/Seccao).
    await sequelize.query("UPDATE `seccoes` SET `tipo` = 'Secção' WHERE `tipo` = 'Seccao'");
    await sequelize.query("UPDATE `seccoes` SET `tipo` = 'Direcção' WHERE `tipo` = 'Direccao'");

    // ==================== SECCOES_COLABORADORES ====================
    await alterarColuna("seccoes_colaboradores", "funcao", "VARCHAR(100) NULL DEFAULT NULL");

    // ==================== UNIDADES ====================
    // Unidade organizacional dentro de um sector/secção. A mesma unidade pode
    // ser ligada a sectores de outros departamentos (unidades_seccoes).
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `unidades` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`nome` VARCHAR(150) NOT NULL, " +
      "`codigo` VARCHAR(20) NULL, " +
      "`descricao` TEXT NULL, " +
      "`responsavel_nome` VARCHAR(200) NULL, " +
      "`telefone` VARCHAR(20) NULL, " +
      "`email` VARCHAR(150) NULL, " +
      "`activo` TINYINT(1) NOT NULL DEFAULT 1, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `unidades_organizacao_idx` (`organizacao_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );
    console.log(" Tabela 'unidades' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `unidades_seccoes` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`unidade_id` CHAR(36) NOT NULL, " +
      "`seccao_id` CHAR(36) NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `unidades_seccoes_unique` (`unidade_id`, `seccao_id`), " +
      "KEY `unidades_seccoes_seccao_idx` (`seccao_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );
    console.log(" Tabela 'unidades_seccoes' garantida!");

    await adicionarColuna("colaboradores", "unidade_id", "CHAR(36) NULL");

    // ==================== ENUM TIPO DE PEDIDOS ====================
    try {
      var tiposPedidos = await sequelize.query("SHOW COLUMNS FROM `pedidos_colaborador` LIKE 'tipo'");
      var linhasTipo = Array.isArray(tiposPedidos[0]) ? tiposPedidos[0] : tiposPedidos;
      if (linhasTipo.length > 0) {
        var tipoAtual = linhasTipo[0].Type || "";
        var faltamTipos = ["dispensa", "licenca", "credito", "carta"].filter(function (t) {
          return tipoAtual.indexOf(t) === -1;
        });
        if (faltamTipos.length > 0) {
          await sequelize.query("ALTER TABLE `pedidos_colaborador` MODIFY COLUMN `tipo` ENUM('ferias','adiantamento','justificacao','aumento','dispensa','licenca','credito','carta','outro') NOT NULL");
          console.log(" Enum 'tipo' de pedidos_colaborador expandido (" + faltamTipos.join(", ") + ")!");
        }
      }
    } catch (e) {
      console.log(" Aviso: problema ao expandir enum tipo de pedidos_colaborador:", e.message);
    }

    // ==================== ENUM ESTADO DE PEDIDOS ====================
    // Acrescenta 'processando', o estado intermedio em que o admin aceita o
    // pedido e o colaborador ve que ja esta a ser tratado (antes de haver
    // aprovacao ou rejeicao).
    try {
      var estadosPedidos = await sequelize.query("SHOW COLUMNS FROM `pedidos_colaborador` LIKE 'estado'");
      var linhasEstado = Array.isArray(estadosPedidos[0]) ? estadosPedidos[0] : estadosPedidos;
      if (linhasEstado.length > 0) {
        var estadoAtual = linhasEstado[0].Type || "";
        if (estadoAtual.indexOf("processando") === -1) {
          await sequelize.query("ALTER TABLE `pedidos_colaborador` MODIFY COLUMN `estado` ENUM('pendente','processando','aprovado','rejeitado','cancelado') NOT NULL DEFAULT 'pendente'");
          console.log(" Enum 'estado' de pedidos_colaborador expandido (processando)!");
        }
      }
    } catch (e) {
      console.log(" Aviso: problema ao expandir enum estado de pedidos_colaborador:", e.message);
    }

    // ==================== ANEXOS DE COMUNICADOS (guardados na BD) ====================
    // Os documentos ficam na base de dados (base64) para sobreviverem aos
    // reinicios/deploys da instancia gratuita do Render (o disco e volatil).
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `comunicado_anexos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`comunicado_id` CHAR(36) NOT NULL, " +
      "`nome` VARCHAR(255) NOT NULL, " +
      "`tipo` VARCHAR(150) NULL, " +
      "`tamanho` INT NULL, " +
      "`dados` LONGTEXT NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `comunicado_anexos_comunicado_idx` (`comunicado_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'comunicado_anexos' garantida!");

    // ==================== COMENTARIOS DE COMUNICADOS ====================
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `comunicado_comentarios` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`comunicado_id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`texto` TEXT NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `comunicado_comentarios_comunicado_idx` (`comunicado_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'comunicado_comentarios' garantida!");

    // ==================== PERFIL COLABORADOR: minimo garantido (uma vez) ====================
    // Ate agora o login forjava permissoes minimas para o perfil "Colaborador"
    // (independentemente da BD). Esse forjamento foi removido: a matriz da BD
    // passa a ser respeitada. Para nao reabrir a vulnerabilidade do portal,
    // aplica-se UMA vez o minimo ao perfil "Colaborador" e marca-se com
    // minimo_aplicado=1; a partir dai o RH gere o perfil livremente.
    await adicionarColuna("perfis", "minimo_aplicado", "BOOLEAN NOT NULL DEFAULT false");
    try {
      var [colabLinhas] = await sequelize.query(
        "SELECT `id`, `permissoes`, `minimo_aplicado` FROM `perfis` WHERE `nome` = 'Colaborador' LIMIT 1"
      );
      var colab = colabLinhas && colabLinhas.length ? colabLinhas[0] : null;
      if (colab && !colab.minimo_aplicado) {
        await sequelize.query(
          "UPDATE `perfis` SET `permissoes` = ?, `minimo_aplicado` = 1 WHERE `id` = ?",
          {
            replacements: [
              JSON.stringify({ portal: ["read", "update"], ferias: ["create", "read"] }),
              colab.id,
            ],
          }
        );
        console.log(" Perfil 'Colaborador' reposto ao minimo (uma unica vez)!");
      }
    } catch (e) {
      console.log(" Aviso: problema ao repor o perfil 'Colaborador':", e.message);
    }

    // ==================== PERFIS: remover a chave antiga "_all" ====================
    // A chave "_all" concedia operacoes a TODOS os modulos a quem a tivesse na
    // BD, mesmo sem nada marcado na matriz. O sistema passou a depender apenas
    // das permissoes explicitas, por isso a chave e removida da BD (uma vez que
    // existir) para o painel de permissoes mostrar exactamente o que esta
    // concedido.
    try {
      var [perfisAll] = await sequelize.query(
        "SELECT `id`, `nome`, `permissoes` FROM `perfis`"
      );
      for (var piAll = 0; piAll < perfisAll.length; piAll++) {
        var perfilAll = perfisAll[piAll];
        var permAll = perfilAll.permissoes;
        if (typeof permAll === "string") {
          try { permAll = JSON.parse(permAll); } catch (eParseAll) { permAll = null; }
        }
        if (!permAll || typeof permAll !== "object" || Array.isArray(permAll)) continue;
        if (permAll._all === undefined) continue;
        delete permAll._all;
        await sequelize.query(
          "UPDATE `perfis` SET `permissoes` = ? WHERE `id` = ?",
          { replacements: [JSON.stringify(permAll), perfilAll.id] }
        );
        console.log(" Perfil '" + perfilAll.nome + "': chave antiga '_all' removida das permissoes!");
      }
    } catch (eAll) {
      console.log(" Aviso: problema ao limpar a chave '_all' dos perfis:", eAll.message);
    }

    // ==================== MODULO TAREFAS: permissoes por perfil ====================
    // Todos os perfis precisam de VER as tarefas e ACTUALIZAR o progresso das
    // suas (o controller restringe ao proprio colaborador quando nao e gestor).
    // Os perfis de gestao recebem tambem "create" e "delete" (atribuir,
    // validar, eliminar). Acrescenta-se apenas o que falta - idempotente.
    try {
      var NOMES_GESTOR_TAREFAS = [
        "administrador geral",
        "director geral",
        "director de recursos humanos",
        "técnico de rh",
        "tecnico de rh",
      ];
      var [todosPerfis] = await sequelize.query(
        "SELECT `id`, `nome`, `nivel`, `permissoes` FROM `perfis`"
      );
      for (var pi = 0; pi < todosPerfis.length; pi++) {
        var perfilT = todosPerfis[pi];
        var permT = perfilT.permissoes;
        if (typeof permT === "string") {
          try { permT = JSON.parse(permT); } catch (eParseT) { permT = {}; }
        }
        if (!permT || typeof permT !== "object" || Array.isArray(permT)) permT = {};
        var opsT = Array.isArray(permT.tarefas) ? permT.tarefas.slice() : [];
        var desejadas = ["read", "update"];
        var ehGestorT = (perfilT.nivel || 0) >= 2 ||
          NOMES_GESTOR_TAREFAS.indexOf(String(perfilT.nome).toLowerCase()) !== -1;
        if (ehGestorT) desejadas = desejadas.concat(["create", "delete"]);
        var mudouT = false;
        desejadas.forEach(function (op) {
          if (opsT.indexOf(op) === -1) {
            opsT.push(op);
            mudouT = true;
          }
        });
        if (mudouT) {
          permT.tarefas = opsT;
          await sequelize.query(
            "UPDATE `perfis` SET `permissoes` = ? WHERE `id` = ?",
            { replacements: [JSON.stringify(permT), perfilT.id] }
          );
          console.log(" Perfil '" + perfilT.nome + "' recebeu acesso ao modulo de tarefas!");
        }
      }
    } catch (eTarefas) {
      console.log(" Aviso: problema ao conceder permissoes de tarefas:", eTarefas.message);
    }

    // ==================== TAREFAS: prazo com hora e atraso em minutos ====================
    await adicionarColuna("tarefas", "prazo_hora", "TIME NULL");
    await adicionarColuna("tarefas", "atraso_minutos", "INT NOT NULL DEFAULT 0");
    console.log(" Colunas 'prazo_hora'/'atraso_minutos' em tarefas garantidas!");

    // ==================== TAREFAS: rascunhos (formulario a meio) ====================
    // Tabela propria para nao misturar rascunhos com tarefas reais. Cada
    // gestor so ve os seus; os dados completos do formulario ficam em JSON.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `tarefa_rascunhos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`titulo` VARCHAR(200) NULL, " +
      "`dados` JSON NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `tarefa_rascunhos_org_utilizador_idx` (`organizacao_id`, `utilizador_id`), " +
      "KEY `tarefa_rascunhos_updated_idx` (`updatedAt`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'tarefa_rascunhos' garantida!");

    // ==================== TAREFAS: indicadores de avaliacao por colaborador ====================
    // O gestor avalia com tres indicadores (0-20): desempenho, produtividade e
    // cumprimento do prazo. A nota final e a media dos tres.
    await adicionarColuna("tarefa_alocacoes", "desempenho", "DECIMAL(4,2) NULL");
    await adicionarColuna("tarefa_alocacoes", "produtividade", "DECIMAL(4,2) NULL");
    await adicionarColuna("tarefa_alocacoes", "cumprimento_prazo", "DECIMAL(4,2) NULL");
    // Backfill idempotente: notas antigas passam a valer nos tres indicadores.
    try {
      var resultadoBackfill = await sequelize.query(
        "UPDATE `tarefa_alocacoes` SET `desempenho` = `nota`, `produtividade` = `nota`, " +
        "`cumprimento_prazo` = `nota` WHERE `nota` IS NOT NULL AND `desempenho` IS NULL"
      );
      var linhasBackfill = Array.isArray(resultadoBackfill) && resultadoBackfill.length > 1
        ? resultadoBackfill[0] : resultadoBackfill;
      var afectadas = (linhasBackfill && linhasBackfill.affectedRows) || 0;
      if (afectadas > 0) console.log(" " + afectadas + " avaliacao(oes) antigas preenchidas nos indicadores!");
    } catch (eBackfill) {
      console.log(" Aviso: problema no backfill dos indicadores:", eBackfill.message);
    }
    console.log(" Colunas de indicadores de avaliacao garantidas em 'tarefa_alocacoes'!");

    // ==================== TAREFAS: subtarefa por alocacao (o que cada um faz) ====================
    await adicionarColuna("tarefa_alocacoes", "descricao", "TEXT NULL");
    console.log(" Coluna 'descricao' garantida em 'tarefa_alocacoes'!");

    // ==================== TAREFAS: pedido de correccao pelo gestor ====================
    // O gestor pede correccao apos o colaborador submeter: motivo, quem pediu,
    // quando e o prazo dado para corrigir.
    await adicionarColuna("tarefa_alocacoes", "motivo_correcao", "TEXT NULL");
    await adicionarColuna("tarefa_alocacoes", "correcao_pedida_por", "CHAR(36) NULL");
    await adicionarColuna("tarefa_alocacoes", "correcao_pedida_em", "DATETIME NULL");
    await adicionarColuna("tarefa_alocacoes", "prazo_correcao", "DATETIME NULL");
    console.log(" Colunas de correccao garantidas em 'tarefa_alocacoes'!");

    // ==================== TAREFAS: estado 'Atrasada' nos ENUMs ====================
    // Atrasada = janela terminou sem o colaborador concluir. SEM avaliacao
    // automatica: fica pendente de decisao do gestor (reabrir, eliminar ou
    // validar manualmente, tendo em conta a justificativa do colaborador).
    // Aguarda_Validacao = colaborador marcou terminado; o administrador tem
    // de confirmar que o trabalho esta realmente concluido.
    try {
      var enumTarefa = await sequelize.query("SHOW COLUMNS FROM `tarefas` LIKE 'estado'");
      var linhasEnumT = Array.isArray(enumTarefa[0]) ? enumTarefa[0] : enumTarefa;
      var tipoEnumT = linhasEnumT.length ? String(linhasEnumT[0].Type || "") : "";
      if (tipoEnumT && tipoEnumT.indexOf("Aguarda_Validacao") === -1) {
        await sequelize.query(
          "ALTER TABLE `tarefas` MODIFY COLUMN `estado` " +
          "ENUM('Pendente','Em_curso','Atrasada','Aguarda_Validacao','Concluida','Validada','Cancelada') " +
          "NOT NULL DEFAULT 'Pendente'"
        );
        console.log(" ENUM 'estado' de tarefas com 'Aguarda_Validacao' garantido!");
      }

      var enumAloc = await sequelize.query("SHOW COLUMNS FROM `tarefa_alocacoes` LIKE 'estado'");
      var linhasEnumA = Array.isArray(enumAloc[0]) ? enumAloc[0] : enumAloc;
      var tipoEnumA = linhasEnumA.length ? String(linhasEnumA[0].Type || "") : "";
      if (tipoEnumA && tipoEnumA.indexOf("Aguarda_Validacao") === -1) {
        await sequelize.query(
          "ALTER TABLE `tarefa_alocacoes` MODIFY COLUMN `estado` " +
          "ENUM('Pendente','Em_curso','Reaberta','Justificativa','Atrasada','Aguarda_Validacao','Concluida','Validada','Cancelada') " +
          "NOT NULL DEFAULT 'Pendente'"
        );
        console.log(" ENUM 'estado' de tarefa_alocacoes com 'Aguarda_Validacao' garantido!");
      }

      // Registos antigos "Concluida" passam a aguardar validacao. A nota
      // automatica antiga e limpa antes da migracao e recalculada abaixo.
      await sequelize.query(
        "UPDATE `tarefa_alocacoes` SET `nota` = NULL, `desempenho` = NULL, " +
        "`produtividade` = NULL, `cumprimento_prazo` = NULL, `classificacao` = NULL, " +
        "`avaliado_por` = NULL, `avaliado_em` = NULL " +
        "WHERE `estado` = 'Concluida' AND `avaliado_por` IS NULL"
      );
      var migradasTarefas = await sequelize.query(
        "UPDATE `tarefas` SET `estado` = 'Aguarda_Validacao' WHERE `estado` = 'Concluida'"
      );
      var migradasAloc = await sequelize.query(
        "UPDATE `tarefa_alocacoes` SET `estado` = 'Aguarda_Validacao' WHERE `estado` = 'Concluida'"
      );
      var totalMigradas = 0;
      [migradasTarefas, migradasAloc].forEach(function (r) {
        var linhas = Array.isArray(r) && r.length > 1 ? r[0] : r;
        if (linhas && linhas.affectedRows) totalMigradas += linhas.affectedRows;
      });
      if (totalMigradas > 0) {
        console.log(" " + totalMigradas + " registo(s) 'Concluida' passaram a 'Aguarda_Validacao'!");
      }

      // Preenche a nota automatica nos registos por validar que ainda nao a
      // tenham (inclui os legados acabados de migrar). A nota depende apenas
      // do tempo de cumprimento dentro da janela.
      try {
        var modelosMigracao = require("./models");
        var pendentesNota = await modelosMigracao.TarefaAlocacao.findAll({
          where: { estado: "Aguarda_Validacao" },
        });
        var atualizadosNota = 0;
        for (var pn = 0; pn < pendentesNota.length; pn++) {
          var alocPn = pendentesNota[pn];
          if (alocPn.nota !== null && alocPn.nota !== undefined) continue;
          var iniPn = new Date(alocPn.janela_inicio).getTime();
          var fimPn = new Date(alocPn.janela_fim).getTime();
          var refPn = alocPn.data_conclusao ? new Date(alocPn.data_conclusao).getTime() : Date.now();
          var notaPn = 16;
          if (!isNaN(iniPn) && !isNaN(fimPn) && fimPn > iniPn) {
            if (refPn >= fimPn) {
              notaPn = 5;
            } else {
              var razaoPn = Math.max(0, refPn - iniPn) / (fimPn - iniPn);
              notaPn = razaoPn <= 0.5 ? 20 : (razaoPn <= 0.9 ? 16 : 12);
            }
          }
          alocPn.nota = notaPn;
          alocPn.desempenho = notaPn;
          alocPn.produtividade = notaPn;
          alocPn.cumprimento_prazo = notaPn;
          alocPn.classificacao = notaPn >= 18 ? "Excelente" : notaPn >= 15 ? "Bom" :
            notaPn >= 10 ? "Suficiente" : notaPn >= 5 ? "Insuficiente" : "Mau";
          alocPn.avaliado_por = null;
          alocPn.avaliado_em = alocPn.data_conclusao || new Date();
          await alocPn.save();
          atualizadosNota++;
        }
        if (atualizadosNota > 0) {
          console.log(" " + atualizadosNota + " registo(s) por validar com nota automatica preenchida!");
        }
      } catch (eBackfillNota) {
        console.log(" Aviso: preenchimento da nota automatica falhou:", eBackfillNota.message);
      }
    } catch (eEnumT) {
      console.log(" Aviso: problema ao actualizar ENUMs de tarefas:", eEnumT.message);
    }

    // ==================== TAREFAS: alocacoes para os dados existentes ====================
    // O novo modelo guarda cada colaborador com a sua propria janela e
    // avaliacao em 'tarefa_alocacoes'. As tarefas antigas (1 colaborador por
    // tarefa) recebem uma alocacao equivalente - idempotente.
    try {
      var modelosTarefa = require("./models");
      var tarefasLegado = await modelosTarefa.Tarefa.findAll();
      var migradas = 0;
      for (var iTarefa = 0; iTarefa < tarefasLegado.length; iTarefa++) {
        var tarefaLegado = tarefasLegado[iTarefa];
        var totalAloc = await modelosTarefa.TarefaAlocacao.count({
          where: { tarefa_id: tarefaLegado.id },
        });
        if (totalAloc > 0) continue;

        var inicioJanela = tarefaLegado.data_inicio
          ? new Date(tarefaLegado.data_inicio)
          : new Date(tarefaLegado.createdAt);
        var fimJanela = null;
        if (tarefaLegado.prazo) {
          var partesPrazo = String(tarefaLegado.prazo).slice(0, 10).split("-");
          var horaPrazo = tarefaLegado.prazo_hora
            ? String(tarefaLegado.prazo_hora).slice(0, 5).split(":")
            : ["23", "59"];
          fimJanela = new Date(
            Number(partesPrazo[0]), Number(partesPrazo[1]) - 1, Number(partesPrazo[2]),
            Number(horaPrazo[0]) || 0, Number(horaPrazo[1]) || 0, 0, 0
          );
        }
        if (!fimJanela || fimJanela.getTime() <= inicioJanela.getTime()) {
          fimJanela = new Date(inicioJanela.getTime() + 24 * 60 * 60 * 1000);
        }

        var estadoLegado = tarefaLegado.estado || "Pendente";
        var concluidaLegado = estadoLegado === "Concluida" || estadoLegado === "Validada";
        var conclusaoLegado = tarefaLegado.data_conclusao
          ? new Date(tarefaLegado.data_conclusao)
          : (concluidaLegado ? fimJanela : null);

        await modelosTarefa.TarefaAlocacao.create({
          organizacao_id: tarefaLegado.organizacao_id,
          tarefa_id: tarefaLegado.id,
          colaborador_id: tarefaLegado.colaborador_id,
          atribuido_por: tarefaLegado.atribuido_por,
          estado: estadoLegado,
          janela_inicio: inicioJanela,
          janela_fim: fimJanela,
          data_inicio: tarefaLegado.data_inicio ? new Date(tarefaLegado.data_inicio) : (estadoLegado === "Pendente" ? null : inicioJanela),
          data_conclusao: conclusaoLegado,
          progresso: concluidaLegado ? 100 : (tarefaLegado.progresso || 0),
          nota: tarefaLegado.nota !== null && tarefaLegado.nota !== undefined ? tarefaLegado.nota : null,
          classificacao: tarefaLegado.classificacao || null,
          observacoes: tarefaLegado.validacao_observacoes || null,
          avaliado_por: estadoLegado === "Validada" ? tarefaLegado.atribuido_por : null,
          avaliado_em: estadoLegado === "Validada" ? new Date(tarefaLegado.updatedAt) : null,
        });
        migradas++;
      }
      if (migradas > 0) {
        console.log(" " + migradas + " tarefa(s) antigas migrada(s) para 'tarefa_alocacoes'!");
      }
    } catch (eAlocacoes) {
      console.log(" Aviso: problema ao migrar tarefas para alocacoes:", eAlocacoes.message);
    }

    // ==================== CHAT INTERNO ====================
    // Conversa geral (uma por organizacao) + conversas directas entre dois
    // utilizadores + grupos criados pelos utilizadores. Sem FKs a nivel de
    // BD para compatibilidade com TiDB.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `conversas` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`tipo` ENUM('geral','direta','grupo') NOT NULL DEFAULT 'direta', " +
      "`titulo` VARCHAR(150) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `conversas_org_tipo_idx` (`organizacao_id`, `tipo`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'conversas' garantida!");

    // BDs antigas: alargar o ENUM para aceitar grupos.
    try {
      await alterarColuna("conversas", "tipo", "ENUM('geral','direta','grupo') NOT NULL DEFAULT 'direta'");
      console.log(" Coluna 'tipo' de conversas aceita grupos!");
    } catch (eTipoConversa) {
      console.log(" Aviso: nao foi possivel alargar o tipo de conversas:", eTipoConversa.message);
    }

    // Grupo: quem criou (para permitir eliminar) e remocao da conversa
    // por cada participante (alguns so para si).
    await adicionarColuna("conversas", "criador_id", "CHAR(36) NULL");
    await adicionarColuna("conversa_participantes", "eliminada_em", "DATETIME NULL");
    console.log(" Gestao de grupos e remocao de conversas garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `conversa_participantes` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`conversa_id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`ultima_leitura` DATETIME NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `conversa_participantes_conversa_idx` (`conversa_id`, `utilizador_id`), " +
      "KEY `conversa_participantes_utilizador_idx` (`utilizador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'conversa_participantes' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `mensagens` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`conversa_id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`texto` TEXT NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `mensagens_conversa_idx` (`conversa_id`, `createdAt`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'mensagens' garantida!");

    // Anexos nas mensagens do chat (imagens, PDF, documentos Office).
    await adicionarColuna("mensagens", "anexo_url", "VARCHAR(500) NULL");
    await adicionarColuna("mensagens", "anexo_nome", "VARCHAR(250) NULL");
    await adicionarColuna("mensagens", "anexo_tipo", "VARCHAR(120) NULL");
    await adicionarColuna("mensagens", "anexo_tamanho", "INT NULL");
    console.log(" Colunas de anexo em 'mensagens' garantidas!");

    // ==================== CONFERENCIA (CHAMADAS 1:1) ====================
    // Chamadas de voz/video nas conversas directas; o servidor guarda o
    // estado e os sinais WebRTC (o audio/video passa entre os navegadores).
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `chamadas` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`conversa_id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`iniciador_id` CHAR(36) NOT NULL, " +
      "`tipo` ENUM('audio','video') NOT NULL DEFAULT 'audio', " +
      "`estado` ENUM('a_tocar','aceite','terminada','recusada','sem_resposta') NOT NULL DEFAULT 'a_tocar', " +
      "`terminada_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `chamadas_conversa_estado_idx` (`conversa_id`, `estado`), " +
      "KEY `chamadas_org_idx` (`organizacao_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'chamadas' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `chamada_sinais` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`chamada_id` CHAR(36) NOT NULL, " +
      "`remetente_id` CHAR(36) NOT NULL, " +
      "`tipo` ENUM('offer','answer','ice') NOT NULL, " +
      "`corpo` TEXT NOT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `chamada_sinais_chamada_idx` (`chamada_id`, `createdAt`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'chamada_sinais' garantida!");

    // Chamadas em grupo/geral: quem aceitou, quem saiu, quem recusou e o
    // destinatario de cada sinal (cada par trata-se por si).
    await adicionarColuna("chamadas", "aceites", "TEXT NULL");
    await adicionarColuna("chamadas", "saiu", "TEXT NULL");
    await adicionarColuna("chamadas", "recusados", "TEXT NULL");
    await adicionarColuna("chamada_sinais", "destinatario_id", "CHAR(36) NULL");
    console.log(" Colunas de chamada em grupo garantidas!");

    // ==================== DOCUMENTOS DO COLABORADOR ====================
    // Fotografia, CV, BI, certificado, contrato assinado e outros anexos.
    // O estado da conferencia (Em falta / Por conferir / Validado / A corrigir)
    // e o rasto de quem carregou/substituiu/validou ficam na BD.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `colaborador_documentos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`categoria` VARCHAR(30) NOT NULL, " +
      "`tipo_documento` VARCHAR(150) NULL, " +
      "`descricao` TEXT NULL, " +
      "`ficheiro_url` VARCHAR(500) NULL, " +
      "`ficheiro_nome` VARCHAR(255) NULL, " +
      "`ficheiro_tipo` VARCHAR(150) NULL, " +
      "`ficheiro_tamanho` INT NULL, " +
      "`estado` VARCHAR(30) NOT NULL DEFAULT 'Em falta', " +
      "`motivo_correcao` TEXT NULL, " +
      "`carregado_por` CHAR(36) NULL, " +
      "`carregado_em` DATETIME NULL, " +
      "`validado_por` CHAR(36) NULL, " +
      "`validado_em` DATETIME NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `colab_docs_colaborador_idx` (`colaborador_id`), " +
      "KEY `colab_docs_org_idx` (`organizacao_id`), " +
      "KEY `colab_docs_estado_idx` (`estado`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'colaborador_documentos' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `colaborador_documento_eventos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`documento_id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`acao` VARCHAR(30) NOT NULL, " +
      "`estado_anterior` VARCHAR(30) NULL, " +
      "`estado_novo` VARCHAR(30) NULL, " +
      "`ficheiro_url` VARCHAR(500) NULL, " +
      "`ficheiro_url_anterior` VARCHAR(500) NULL, " +
      "`ficheiro_nome` VARCHAR(255) NULL, " +
      "`motivo` TEXT NULL, " +
      "`utilizador_id` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `colab_doc_eventos_documento_idx` (`documento_id`), " +
      "KEY `colab_doc_eventos_colaborador_idx` (`colaborador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'colaborador_documento_eventos' garantida!");

    // ==================== BANCO DE MODELOS DOCUMENTAIS ====================
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `documento_templates` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`nome` VARCHAR(160) NOT NULL, " +
      "`codigo` VARCHAR(40) NOT NULL, " +
      "`categoria` VARCHAR(40) NOT NULL DEFAULT 'outro', " +
      "`descricao` TEXT NULL, " +
      "`html` LONGTEXT NULL, " +
      "`cabecalho_html` LONGTEXT NULL, " +
      "`rodape_html` LONGTEXT NULL, " +
      "`margens` LONGTEXT NULL, " +
      "`papel` VARCHAR(10) NOT NULL DEFAULT 'A4', " +
      "`orientacao` VARCHAR(12) NOT NULL DEFAULT 'portrait', " +
      "`variaveis` LONGTEXT NULL, " +
      "`ativo` TINYINT(1) NOT NULL DEFAULT 1, " +
      "`versao` INT NOT NULL DEFAULT 1, " +
      "`criado_por` CHAR(36) NULL, " +
      "`atualizado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `doc_templates_org_idx` (`organizacao_id`), " +
      "KEY `doc_templates_codigo_idx` (`codigo`), " +
      "KEY `doc_templates_categoria_idx` (`categoria`), " +
      "KEY `doc_templates_ativo_idx` (`ativo`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'documento_templates' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `documentos_emitidos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`template_id` CHAR(36) NULL, " +
      "`template_nome` VARCHAR(160) NULL, " +
      "`template_codigo` VARCHAR(40) NULL, " +
      "`categoria` VARCHAR(40) NULL, " +
      "`colaborador_id` CHAR(36) NULL, " +
      "`colaborador_nome` VARCHAR(200) NULL, " +
      "`numero_sequencial` INT NOT NULL DEFAULT 1, " +
      "`ano` INT NOT NULL, " +
      "`referencia` VARCHAR(80) NOT NULL, " +
      "`dados` LONGTEXT NULL, " +
      "`html` LONGTEXT NULL, " +
      "`hash_verificacao` VARCHAR(64) NULL, " +
      "`estado` VARCHAR(20) NOT NULL DEFAULT 'emitido', " +
      "`emitido_por` CHAR(36) NULL, " +
      "`emitido_em` DATETIME NULL, " +
      "`anulado_por` CHAR(36) NULL, " +
      "`anulado_em` DATETIME NULL, " +
      "`motivo_anulacao` TEXT NULL, " +
      "`colaborador_documento_id` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `doc_emitidos_org_idx` (`organizacao_id`), " +
      "KEY `doc_emitidos_template_idx` (`template_id`), " +
      "KEY `doc_emitidos_colaborador_idx` (`colaborador_id`), " +
      "KEY `doc_emitidos_ano_idx` (`ano`), " +
      "KEY `doc_emitidos_estado_idx` (`estado`), " +
      "KEY `doc_emitidos_referencia_idx` (`referencia`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'documentos_emitidos' garantida!");

    // Contagem sequencial por modelo/ano/organizacao. Cada emissao reserva o
    // numero aqui dentro de uma transacao (SELECT ... FOR UPDATE), para que
    // dois pedidos simultaneos nunca recebam a mesma referencia.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `documento_sequencias` (" +
      "`template_id` CHAR(36) NOT NULL, " +
      "`ano` INT NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL DEFAULT '', " +
      "`ultimo` INT NOT NULL DEFAULT 0, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`template_id`, `ano`, `organizacao_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'documento_sequencias' garantida!");

    // Arranque da contagem com os documentos ja emitidos. IGNORE nao diminui
    // um contador que ja exista.
    try {
      await sequelize.query(
        "INSERT IGNORE INTO `documento_sequencias` " +
        "(`template_id`, `ano`, `organizacao_id`, `ultimo`, `createdAt`, `updatedAt`) " +
        "SELECT `template_id`, `ano`, COALESCE(`organizacao_id`, ''), MAX(`numero_sequencial`), NOW(), NOW() " +
        "FROM `documentos_emitidos` " +
        "WHERE `template_id` IS NOT NULL " +
        "GROUP BY `template_id`, `ano`, COALESCE(`organizacao_id`, '')"
      );
      console.log(" Contagem sequencial de documentos emitidos verificada!");
    } catch (eSequencias) {
      console.log(" Aviso: arranque da contagem sequencial:", eSequencias.message);
    }

    // Metadados de gestao documental: validade/referencia para alertas e controlo.
    await adicionarColuna("colaborador_documentos", "data_emissao", "DATE NULL");
    await adicionarColuna("colaborador_documentos", "data_validade", "DATE NULL");
    await adicionarColuna("colaborador_documentos", "numero_referencia", "VARCHAR(120) NULL");
    try {
      await sequelize.query("ALTER TABLE `colaborador_documentos` ADD INDEX `colab_docs_validade_idx` (`data_validade`)");
    } catch (eIdxValidade) { /* indice ja existe */ }

    // Rascunho do registo: permite Guardar rascunho sem data de admissao.
    await adicionarColuna("colaboradores", "rascunho", "BOOLEAN NOT NULL DEFAULT false");
    // A data de admissao passa a ser opcional enquanto o registo e rascunho.
    await alterarColuna("colaboradores", "data_admissao", "DATE NULL");

    // Backfill: fotografias e curriculos que ja existiam na ficha passam a ter
    // um documento registado (com a data de criacao do colaborador), sem
    // duplicar os que ja foram migrados.
    try {
      await sequelize.query(
        "INSERT INTO `colaborador_documentos` " +
        "(`id`, `colaborador_id`, `organizacao_id`, `categoria`, `ficheiro_url`, `estado`, `carregado_em`, `createdAt`, `updatedAt`) " +
        "SELECT UUID(), c.`id`, c.`organizacao_id`, 'fotografia', c.`fotografia`, 'Validado', c.`createdAt`, NOW(), NOW() " +
        "FROM `colaboradores` c " +
        "WHERE c.`fotografia` IS NOT NULL AND c.`fotografia` <> '' " +
        "AND NOT EXISTS (SELECT 1 FROM `colaborador_documentos` d WHERE d.`colaborador_id` = c.`id` AND d.`categoria` = 'fotografia')"
      );
      await sequelize.query(
        "INSERT INTO `colaborador_documentos` " +
        "(`id`, `colaborador_id`, `organizacao_id`, `categoria`, `ficheiro_url`, `estado`, `carregado_em`, `createdAt`, `updatedAt`) " +
        "SELECT UUID(), c.`id`, c.`organizacao_id`, 'curriculo', c.`curriculo`, 'Validado', c.`createdAt`, NOW(), NOW() " +
        "FROM `colaboradores` c " +
        "WHERE c.`curriculo` IS NOT NULL AND c.`curriculo` <> '' " +
        "AND NOT EXISTS (SELECT 1 FROM `colaborador_documentos` d WHERE d.`colaborador_id` = c.`id` AND d.`categoria` = 'curriculo')"
      );
      console.log(" Fotografias e curriculos existentes migrados para 'colaborador_documentos'!");
    } catch (eDocs) {
      console.log(" Aviso: backfill de documentos existentes:", eDocs.message);
    }

    // Permissoes: o novo modulo de documentos fica acessivel aos perfis de RH
    // que ja gerem colaboradores. O Administrador (nivel 4) passa sempre.
    try {
      var nomesComAcesso = ["Administrador Geral", "Director Geral", "Director de Recursos Humanos", "Técnico de RH"];
      var perfisExistentes = await Perfil.findAll();
      var alterados = 0;
      for (var pi = 0; pi < perfisExistentes.length; pi++) {
        var perfil = perfisExistentes[pi];
        var temAcesso = (perfil.nivel || 0) >= 4 || nomesComAcesso.indexOf(perfil.nome) !== -1;
        if (!temAcesso) continue;
        var perms = perfil.permissoes;
        if (typeof perms === "string") {
          try { perms = JSON.parse(perms); } catch (e) { perms = {}; }
        }
        if (!perms || typeof perms !== "object" || Array.isArray(perms)) perms = {};
        if (!Array.isArray(perms.documentos_colaborador) || perms.documentos_colaborador.length === 0) {
          perms.documentos_colaborador = ["create", "read", "update", "delete"];
          perfil.permissoes = perms;
          perfil.changed("permissoes", true);
          await perfil.save();
          alterados++;
        }
      }
      if (alterados > 0) {
        console.log(" Permissao 'documentos_colaborador' concedida a " + alterados + " perfil(is)!");
      }
    } catch (ePerm) {
      console.log(" Aviso: nao foi possivel conceder permissoes de documentos:", ePerm.message);
    }

    // ==================== PROCESSOS DISCIPLINARES ====================
    // Convocatoria para entrevista disciplinar e registo da medida aplicada.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `convocatorias_disciplinares` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`numero_processo` VARCHAR(40) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`factos_imputados` TEXT NOT NULL, " +
      "`data_entrevista` DATE NOT NULL, " +
      "`hora_entrevista` VARCHAR(5) NULL, " +
      "`local` VARCHAR(200) NULL, " +
      "`direitos_trabalhador` TEXT NULL, " +
      "`estado` VARCHAR(30) NOT NULL DEFAULT 'Emitida', " +
      "`data_emissao` DATE NULL, " +
      "`comprovativo_url` VARCHAR(500) NULL, " +
      "`comprovativo_nome` VARCHAR(255) NULL, " +
      "`data_entrega` DATE NULL, " +
      "`entregue_por` CHAR(36) NULL, " +
      "`observacoes_entrevista` TEXT NULL, " +
      "`emitido_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `conv_disc_org_idx` (`organizacao_id`), " +
      "KEY `conv_disc_colaborador_idx` (`colaborador_id`), " +
      "KEY `conv_disc_numero_idx` (`numero_processo`), " +
      "KEY `conv_disc_estado_idx` (`estado`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'convocatorias_disciplinares' garantida!");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `medidas_disciplinares` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`numero_processo` VARCHAR(40) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`convocatoria_id` CHAR(36) NULL, " +
      "`infracao` TEXT NOT NULL, " +
      "`medida` VARCHAR(60) NOT NULL, " +
      "`fundamentacao` TEXT NULL, " +
      "`autoridade_decisora` VARCHAR(200) NULL, " +
      "`data_decisao` DATE NULL, " +
      "`data_inicio` DATE NULL, " +
      "`data_fim` DATE NULL, " +
      "`notificacao_data` DATE NULL, " +
      "`notificacao_forma` VARCHAR(50) NULL, " +
      "`comprovativo_url` VARCHAR(500) NULL, " +
      "`comprovativo_nome` VARCHAR(255) NULL, " +
      "`situacao` VARCHAR(30) NOT NULL DEFAULT 'Em_analise', " +
      "`prazo_limite` DATE NULL, " +
      "`observacoes` TEXT NULL, " +
      "`registado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `med_disc_org_idx` (`organizacao_id`), " +
      "KEY `med_disc_colaborador_idx` (`colaborador_id`), " +
      "KEY `med_disc_numero_idx` (`numero_processo`), " +
      "KEY `med_disc_situacao_idx` (`situacao`), " +
      "KEY `med_disc_prazo_idx` (`prazo_limite`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'medidas_disciplinares' garantida!");

    // Permissao do novo modulo. Perfis que ja gerem advertencias recebem as
    // mesmas operacoes; os perfis de RH e o Administrador recebem tudo.
    try {
      var nomesAcessoDisciplinar = ["Administrador Geral", "Director Geral", "Director de Recursos Humanos", "Técnico de RH"];
      var perfisDisciplinar = await Perfil.findAll();
      var alteradosDisciplinar = 0;
      for (var pdi = 0; pdi < perfisDisciplinar.length; pdi++) {
        var perfilDisc = perfisDisciplinar[pdi];
        var permsDisc = perfilDisc.permissoes;
        if (typeof permsDisc === "string") {
          try { permsDisc = JSON.parse(permsDisc); } catch (e) { permsDisc = {}; }
        }
        if (!permsDisc || typeof permsDisc !== "object" || Array.isArray(permsDisc)) permsDisc = {};
        if (Array.isArray(permsDisc.processos_disciplinares) && permsDisc.processos_disciplinares.length > 0) continue;

        var temAcessoDisc = (perfilDisc.nivel || 0) >= 4 ||
          nomesAcessoDisciplinar.indexOf(perfilDisc.nome) !== -1 ||
          (Array.isArray(permsDisc.advertencias) && permsDisc.advertencias.length > 0);
        if (!temAcessoDisc) continue;

        var opsDisc = ["create", "read", "update", "delete"];
        if (Array.isArray(permsDisc.advertencias) && permsDisc.advertencias.length > 0) {
          var copiadas = [];
          for (var odi = 0; odi < opsDisc.length; odi++) {
            if (permsDisc.advertencias.indexOf(opsDisc[odi]) !== -1) copiadas.push(opsDisc[odi]);
          }
          if (copiadas.indexOf("read") === -1) copiadas.push("read");
          opsDisc = copiadas;
        }
        permsDisc.processos_disciplinares = opsDisc;
        perfilDisc.permissoes = permsDisc;
        perfilDisc.changed("permissoes", true);
        await perfilDisc.save();
        alteradosDisciplinar++;
      }
      if (alteradosDisciplinar > 0) {
        console.log(" Permissao 'processos_disciplinares' concedida a " + alteradosDisciplinar + " perfil(is)!");
      }
    } catch (ePermDisc) {
      console.log(" Aviso: nao foi possivel conceder permissoes disciplinares:", ePermDisc.message);
    }

    // ==================== FORMACAO: cursos por organizacao ====================
    // Os cursos passam a pertencer a uma organizacao (isolamento multi-org).
    // Os cursos antigos herdam a org da primeira inscricao; se nao tiverem
    // inscricoes e existir so uma organizacao, ficam nessa organizacao.
    try {
      await adicionarColuna("cursos_formacao", "organizacao_id", "CHAR(36) NULL");
      await sequelize.query(
        "UPDATE `cursos_formacao` c SET c.`organizacao_id` = (" +
        "SELECT col.`organizacao_id` FROM `inscricoes_formacao` i " +
        "INNER JOIN `colaboradores` col ON col.`id` = i.`colaborador_id` " +
        "WHERE i.`curso_id` = c.`id` AND col.`organizacao_id` IS NOT NULL LIMIT 1" +
        ") WHERE c.`organizacao_id` IS NULL"
      );
      await sequelize.query(
        "UPDATE `cursos_formacao` SET `organizacao_id` = (" +
        "SELECT `id` FROM `organizacoes` LIMIT 1" +
        ") WHERE `organizacao_id` IS NULL AND (SELECT COUNT(*) FROM `organizacoes`) = 1"
      );
      console.log(" Cursos de formacao ligados a organizacao!");
    } catch (eCursosOrg) {
      console.log(" Aviso: nao foi possivel isolar os cursos de formacao:", eCursosOrg.message);
    }

    // ==================== FORMACAO: conclusao, resultado e certificado ====================
    // A conclusao continua a poder ser estimada pelas datas do curso, mas o RH
    // pode concluir manualmente (atrasos, cursos sem data de fim, etc.). O
    // certificado e um ficheiro real (PDF/PNG/JPG) carregado pelo administrador.
    await adicionarColuna("inscricoes_formacao", "resultado", "VARCHAR(50) NULL");
    await adicionarColuna("inscricoes_formacao", "data_conclusao", "DATE NULL");
    await adicionarColuna("inscricoes_formacao", "concluida_manualmente", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("inscricoes_formacao", "certificado_ficheiro_id", "CHAR(36) NULL");
    await alterarColuna("inscricoes_formacao", "horas_realizadas", "DECIMAL(6,2) NULL");
    try {
      await sequelize.query(
        "ALTER TABLE `inscricoes_formacao` ADD INDEX `insc_formacao_certificado_idx` (`certificado_ficheiro_id`)"
      );
    } catch (eIdxCert) {
      // Indice ja existe (ou o motor nao o suporta) - nao e bloqueante.
    }
    // Backfill idempotente: inscricoes ja concluidas/certificadas recebem uma
    // data de conclusao para o painel nao as mostrar como "em atraso".
    try {
      await sequelize.query(
        "UPDATE `inscricoes_formacao` i SET i.`data_conclusao` = COALESCE(i.`data_certificado`, " +
        "(SELECT c.`data_fim` FROM `cursos_formacao` c WHERE c.`id` = i.`curso_id`)) " +
        "WHERE i.`data_conclusao` IS NULL AND i.`estado` IN ('Concluido','Certificado')"
      );
    } catch (eBackfillFormacao) {
      console.log(" Aviso: backfill de conclusao de formacao:", eBackfillFormacao.message);
    }
    console.log(" Colunas de conclusao/certificado em 'inscricoes_formacao' garantidas!");

    // ==================== FORMACAO: avaliacao formal ====================
    // Nota minima configuravel por curso (0-20, por omissao 10) e registo de
    // quem avaliou / quando / observacoes, para o colaborador poder consultar.
    await adicionarColuna("cursos_formacao", "nota_minima_aprovacao", "DECIMAL(4,2) NULL DEFAULT 10.00");
    await adicionarColuna("inscricoes_formacao", "data_avaliacao", "DATE NULL");
    await adicionarColuna("inscricoes_formacao", "avaliado_por", "CHAR(36) NULL");
    await adicionarColuna("inscricoes_formacao", "avaliacao_observacoes", "TEXT NULL");
    try {
      await sequelize.query(
        "UPDATE `cursos_formacao` SET `nota_minima_aprovacao` = 10.00 " +
        "WHERE `nota_minima_aprovacao` IS NULL"
      );
      await sequelize.query(
        "UPDATE `inscricoes_formacao` SET " +
        "`data_avaliacao` = COALESCE(`data_certificado`, `data_conclusao`, DATE(`updatedAt`)) " +
        "WHERE `data_avaliacao` IS NULL AND `nota_avaliacao` IS NOT NULL"
      );
      await sequelize.query(
        "UPDATE `inscricoes_formacao` SET `resultado` = " +
        "CASE WHEN `nota_avaliacao` >= 10 THEN 'Aprovado' ELSE 'Reprovado' END " +
        "WHERE `resultado` IS NULL AND `nota_avaliacao` IS NOT NULL"
      );
    } catch (eBackfillAvaliacao) {
      console.log(" Aviso: backfill de avaliacao de formacao:", eBackfillAvaliacao.message);
    }
    console.log(" Colunas de avaliacao em cursos/inscricoes garantidas!");

    // ==================== AVALIACAO: ciclos por organizacao ====================
    // Os ciclos passam a pertencer a uma organizacao (isolamento multi-org).
    // Os ciclos antigos herdam a org das avaliacoes que ja tem; se nao tiverem
    // nenhuma e existir so uma organizacao, ficam nessa organizacao.
    try {
      await adicionarColuna("ciclos_avaliacao", "organizacao_id", "CHAR(36) NULL");
      await sequelize.query(
        "UPDATE `ciclos_avaliacao` c SET c.`organizacao_id` = (" +
        "SELECT col.`organizacao_id` FROM `avaliacoes_desempenho` a " +
        "INNER JOIN `colaboradores` col ON col.`id` = a.`colaborador_id` " +
        "WHERE a.`ciclo_id` = c.`id` AND col.`organizacao_id` IS NOT NULL LIMIT 1" +
        ") WHERE c.`organizacao_id` IS NULL"
      );
      await sequelize.query(
        "UPDATE `ciclos_avaliacao` SET `organizacao_id` = (" +
        "SELECT `id` FROM `organizacoes` LIMIT 1" +
        ") WHERE `organizacao_id` IS NULL AND (SELECT COUNT(*) FROM `organizacoes`) = 1"
      );
      console.log(" Ciclos de avaliacao ligados a organizacao!");
    } catch (eCiclosOrg) {
      console.log(" Aviso: nao foi possivel isolar os ciclos de avaliacao:", eCiclosOrg.message);
    }

    // ==================== ATIVIDADES + DOWNLOAD DE DOCUMENTOS ====================
    // Cada documento passa a ter a sua propria permissao de download e os logs
    // de auditoria ganham contexto (organizacao/colaborador) para alimentar o
    // feed /api/atividades sem expor dados sensiveis ao colaborador.
    await adicionarColuna("colaborador_documentos", "permite_download", "BOOLEAN NOT NULL DEFAULT true");
    await adicionarColuna("logs_auditoria", "organizacao_id", "CHAR(36) NULL");
    await adicionarColuna("logs_auditoria", "colaborador_id", "CHAR(36) NULL");
    await adicionarColuna("logs_auditoria", "descricao_publica", "TEXT NULL");
    await adicionarColuna("logs_auditoria", "visivel_colaborador", "BOOLEAN NOT NULL DEFAULT true");
    try {
      await sequelize.query(
        "ALTER TABLE `colaborador_documentos` ADD INDEX `colab_docs_download_idx` (`colaborador_id`, `permite_download`)"
      );
    } catch (eIdxDownload) {
      // Indice ja existente - nao e bloqueante.
    }
    try {
      await sequelize.query(
        "ALTER TABLE `logs_auditoria` ADD INDEX `logs_auditoria_org_idx` (`organizacao_id`, `createdAt`)"
      );
    } catch (eIdxLogsOrg) {
      // Indice ja existente - nao e bloqueante.
    }
    try {
      await sequelize.query(
        "ALTER TABLE `logs_auditoria` ADD INDEX `logs_auditoria_colab_idx` (`colaborador_id`, `createdAt`)"
      );
    } catch (eIdxLogsColab) {
      // Indice ja existente - nao e bloqueante.
    }
    console.log(" Colunas de atividades e permissao de download garantidas!");

    // O download passa a ser controlado pela matriz de permissoes por perfil:
    // - Documentos de Colaborador -> Download (documentos enviados e mapa);
    // - Comunicados -> Download (anexos de comunicados).
    // A migracao so corre uma vez por perfil (download_migrado). Assim, depois
    // de o administrador retirar o download, ele nao volta no proximo arranque.
    try {
      var perfisDownload = await Perfil.findAll();
      var perfisComDownload = 0;
      for (var di = 0; di < perfisDownload.length; di++) {
        var perfilDownload = perfisDownload[di];
        if (perfilDownload.download_migrado) continue;
        var permDownload = perfilDownload.permissoes;
        if (typeof permDownload === "string") {
          try { permDownload = JSON.parse(permDownload); } catch (ePermDownloadJson) { permDownload = {}; }
        }
        if (!permDownload || typeof permDownload !== "object" || Array.isArray(permDownload)) permDownload = {};
        var alterouDownload = false;
        ["documentos_colaborador", "comunicados"].forEach(function (moduloDownload) {
          if (!Object.prototype.hasOwnProperty.call(permDownload, moduloDownload)) return;
          var opsDownload = Array.isArray(permDownload[moduloDownload]) ? permDownload[moduloDownload].slice() : [];
          if (opsDownload.length === 0 || opsDownload.indexOf("download") !== -1) return;
          opsDownload.push("download");
          if (opsDownload.indexOf("read") === -1) opsDownload.push("read");
          permDownload[moduloDownload] = opsDownload;
          alterouDownload = true;
        });
        if (alterouDownload) {
          perfilDownload.permissoes = permDownload;
          perfilDownload.changed("permissoes", true);
          perfisComDownload++;
        }
        perfilDownload.download_migrado = true;
        perfilDownload.changed("download_migrado", true);
        await perfilDownload.save();
      }
      if (perfisComDownload > 0) {
        console.log(" Permissao 'download' concedida a " + perfisComDownload + " perfil(is)!");
      }
    } catch (ePermDownload) {
      console.log(" Aviso: nao foi possivel conceder permissao de download:", ePermDownload.message);
    }

    // ==================== PEDIDOS: tipo CREDITO e CARTA ====================
    // Apenas acrescenta valores ao ENUM existente; nao recria tabelas.
    try {
      await sequelize.query(
        "ALTER TABLE `pedidos_colaborador` MODIFY COLUMN `tipo` " +
        "ENUM('ferias','adiantamento','justificacao','aumento','dispensa','licenca','credito','carta','outro') NOT NULL"
      );
      console.log(" Coluna 'tipo' de pedidos_colaborador actualizada com 'credito' e 'carta'!");
    } catch (eCredito) {
      console.log(" Aviso: nao foi possivel actualizar ENUM de pedidos:", eCredito.message);
    }

    // ==================== AVALIACAO: acoes enviadas ao colaborador ====================
    // Historico dos convites de reuniao, pedidos de feedback e avisos ligados
    // a uma avaliacao. Cada acao gera uma notificacao para o colaborador.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `avaliacao_acoes` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`avaliacao_id` CHAR(36) NOT NULL, " +
      "`colaborador_id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NULL, " +
      "`tipo` ENUM('reuniao','feedback','plano_melhoria','reconhecimento','outro') NOT NULL DEFAULT 'feedback', " +
      "`assunto` VARCHAR(200) NULL, " +
      "`mensagem` TEXT NOT NULL, " +
      "`data_reuniao` DATETIME NULL, " +
      "`local_reuniao` VARCHAR(200) NULL, " +
      "`notificado` TINYINT(1) NOT NULL DEFAULT 0, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `aval_acoes_avaliacao_idx` (`avaliacao_id`), " +
      "KEY `aval_acoes_colaborador_idx` (`colaborador_id`), " +
      "KEY `aval_acoes_org_idx` (`organizacao_id`), " +
      "KEY `aval_acoes_data_idx` (`data_reuniao`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'avaliacao_acoes' garantida!");

    // ==================== FORMACAO: programa, plano e ocorrencia ====================
    // Sequencia do submenu: programa de formacao -> plano de execucao -> curso
    // -> inscricao -> avaliacao -> ocorrencia. Os cursos antigos continuam
    // validos: programa_id e plano_id ficam nulos.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `programas_formacao` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`codigo` VARCHAR(50) NULL, " +
      "`fase` VARCHAR(100) NULL, " +
      "`unidade` VARCHAR(150) NULL, " +
      "`emissao` VARCHAR(50) NULL, " +
      "`nome` VARCHAR(200) NOT NULL, " +
      "`objetivo_geral` TEXT NOT NULL, " +
      "`categoria` VARCHAR(100) NULL, " +
      "`carga_horaria` VARCHAR(50) NULL, " +
      "`vagas` VARCHAR(50) NULL, " +
      "`periodo` VARCHAR(100) NULL, " +
      "`horario` VARCHAR(100) NULL, " +
      "`local` VARCHAR(200) NULL, " +
      "`nota_minima` DECIMAL(4,2) NULL DEFAULT 10.00, " +
      "`equipa` TEXT NULL, " +
      "`modulos` JSON NULL, " +
      "`estado` ENUM('Pendente','Aprovado','Rejeitado') NOT NULL DEFAULT 'Pendente', " +
      "`decidido_por` CHAR(36) NULL, " +
      "`decidido_em` DATETIME NULL, " +
      "`motivo` TEXT NULL, " +
      "`criado_por` CHAR(36) NULL, " +
      "`autor_id` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `programas_org_idx` (`organizacao_id`), " +
      "KEY `programas_estado_idx` (`estado`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `planos_formacao` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`programa_id` CHAR(36) NOT NULL, " +
      "`nome` VARCHAR(200) NOT NULL, " +
      "`responsavel` VARCHAR(200) NULL, " +
      "`data_inicio` DATE NULL, " +
      "`data_fim` DATE NULL, " +
      "`local` VARCHAR(200) NULL, " +
      "`vagas` INT NULL, " +
      "`estado` ENUM('Pendente','Em_Execucao','Concluido','Cancelado') NOT NULL DEFAULT 'Pendente', " +
      "`observacoes` TEXT NULL, " +
      "`criado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `planos_org_idx` (`organizacao_id`), " +
      "KEY `planos_programa_idx` (`programa_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `ocorrencias_formacao` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`programa_id` CHAR(36) NULL, " +
      "`plano_id` CHAR(36) NULL, " +
      "`curso_id` CHAR(36) NULL, " +
      "`colaborador_id` CHAR(36) NULL, " +
      "`tipo` ENUM('Falta','Atraso','Desistencia','Incidente','Elogio','Outro') NOT NULL DEFAULT 'Outro', " +
      "`gravidade` ENUM('Baixa','Media','Alta') NOT NULL DEFAULT 'Media', " +
      "`data_ocorrencia` DATE NULL, " +
      "`descricao` TEXT NOT NULL, " +
      "`medidas` TEXT NULL, " +
      "`estado` ENUM('Aberta','Em_Analise','Resolvida','Arquivada') NOT NULL DEFAULT 'Aberta', " +
      "`registado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `ocorr_form_org_idx` (`organizacao_id`), " +
      "KEY `ocorr_form_programa_idx` (`programa_id`), " +
      "KEY `ocorr_form_curso_idx` (`curso_id`), " +
      "KEY `ocorr_form_colab_idx` (`colaborador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await adicionarColuna("cursos_formacao", "programa_id", "CHAR(36) NULL");
    await adicionarColuna("cursos_formacao", "plano_id", "CHAR(36) NULL");
    console.log(" Tabelas 'programas_formacao', 'planos_formacao' e 'ocorrencias_formacao' garantidas!");

    // Pedidos de demonstracao enviados pelo formulario da landing page.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `pedidos_demonstracao` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`nome` VARCHAR(200) NOT NULL, " +
      "`empresa` VARCHAR(200) NOT NULL, " +
      "`email` VARCHAR(200) NOT NULL, " +
      "`telefone` VARCHAR(50) NULL, " +
      "`mensagem` TEXT NOT NULL, " +
      "`consentimento` TINYINT(1) NOT NULL DEFAULT 0, " +
      "`estado` ENUM('Novo','Contactado','Fechado') NOT NULL DEFAULT 'Novo', " +
      "`origem` VARCHAR(100) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `ped_demo_estado_idx` (`estado`), " +
      "KEY `ped_demo_created_idx` (`createdAt`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'pedidos_demonstracao' garantida!");
    // Bases ja criadas precisam de aceitar o estado "Convertido".
    await alterarColuna(
      "pedidos_demonstracao",
      "estado",
      "ENUM('Novo','Contactado','Fechado','Convertido') NOT NULL DEFAULT 'Novo'"
    );

    // ==================== PLANOS E SUBSCRICOES ====================
    // Planos comerciais (preco em Kz) e subscricoes das organizacoes.
    // O plano "Teste" de 7 dias e usado ao converter pedidos de demonstracao.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `planos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`nome` VARCHAR(120) NOT NULL, " +
      "`subtitulo` VARCHAR(150) NULL, " +
      "`descricao` TEXT NULL, " +
      "`preco_mensal` DECIMAL(12,2) NOT NULL DEFAULT 0, " +
      "`duracao_dias` INT NOT NULL DEFAULT 30, " +
      "`max_utilizadores` INT NULL, " +
      "`modulos` JSON NULL, " +
      "`funcionalidades` JSON NULL, " +
      "`destaque` TINYINT(1) NOT NULL DEFAULT 0, " +
      "`activo` TINYINT(1) NOT NULL DEFAULT 1, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `planos_activo_idx` (`activo`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'planos' garantida!");

    // Colunas novas em bases ja existentes (subtitulo, funcionalidades, destaque).
    try {
      var colsPlanos = await sequelize.query("SHOW COLUMNS FROM `planos`");
      var linhasPlanos = Array.isArray(colsPlanos[0]) ? colsPlanos[0] : colsPlanos;
      var nomesPlanos = linhasPlanos.map(function (c) { return c.Field; });
      if (nomesPlanos.indexOf("subtitulo") === -1) {
        await sequelize.query("ALTER TABLE `planos` ADD COLUMN `subtitulo` VARCHAR(150) NULL");
      }
      if (nomesPlanos.indexOf("funcionalidades") === -1) {
        await sequelize.query("ALTER TABLE `planos` ADD COLUMN `funcionalidades` JSON NULL");
      }
      if (nomesPlanos.indexOf("destaque") === -1) {
        await sequelize.query("ALTER TABLE `planos` ADD COLUMN `destaque` TINYINT(1) NOT NULL DEFAULT 0");
      }
    } catch (ePlanos) {
      console.log(" Aviso: colunas novas de planos:", ePlanos.message);
    }

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `subscricoes` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`plano_id` CHAR(36) NULL, " +
      "`pedido_demonstracao_id` CHAR(36) NULL, " +
      "`tipo` ENUM('Teste','Pago') NOT NULL DEFAULT 'Teste', " +
      "`data_inicio` DATE NOT NULL, " +
      "`data_fim` DATE NOT NULL, " +
      "`estado` ENUM('Activa','Expirada','Cancelada') NOT NULL DEFAULT 'Activa', " +
      "`observacoes` TEXT NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `subscricoes_org_idx` (`organizacao_id`, `estado`), " +
      "KEY `subscricoes_pedido_idx` (`pedido_demonstracao_id`), " +
      "KEY `subscricoes_fim_idx` (`data_fim`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela 'subscricoes' garantida!");

    // Planos iniciais (idempotente). Hostinger corre migracoes no deploy.
    var agora = new Date().toISOString().slice(0, 19).replace("T", " ");
    var planosIniciais = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        nome: "Teste (7 dias)",
        subtitulo: "Conta de demonstração",
        descricao: "Conta de demonstração com 7 dias de uso.",
        preco: 0, duracao: 7, max: 5,
        funcionalidades: ["Conta de demonstração com 7 dias de uso"],
        destaque: 0,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        nome: "Essencial",
        subtitulo: "Para equipas pequenas",
        descricao: "Organize o essencial e dê à equipa uma forma mais simples de tratar dos pedidos.",
        preco: 30000, duracao: 30, max: 15,
        funcionalidades: ["Área do colaborador", "Pedidos e aprovações", "Férias e documentos", "Relatórios essenciais"],
        destaque: 0,
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        nome: "Profissional",
        subtitulo: "Para equipas em crescimento",
        descricao: "Mais controlo sobre as rotinas de RH, com os módulos reunidos numa experiência completa.",
        preco: 100000, duracao: 30, max: 50,
        funcionalidades: ["Todos os módulos", "Assiduidade e banco de horas", "Formação e desempenho", "Acompanhamento e suporte"],
        destaque: 1,
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        nome: "Empresa",
        subtitulo: "Para operações complexas",
        descricao: "Uma solução ajustada a várias organizações, equipas e necessidades de integração.",
        preco: 200000, duracao: 30, max: null,
        funcionalidades: ["Várias organizações", "Integração biométrica", "Configuração acompanhada", "Acompanhamento dedicado"],
        destaque: 0,
      },
    ];

    // So cria os planos que ainda nao existem: alteracoes feitas no painel de
    // suporte nunca sao substituidas pelo arranque do servidor.
    for (var i = 0; i < planosIniciais.length; i++) {
      var p = planosIniciais[i];
      await sequelize.query(
        "INSERT IGNORE INTO `planos` (`id`,`nome`,`subtitulo`,`descricao`,`preco_mensal`,`duracao_dias`,`max_utilizadores`,`modulos`,`funcionalidades`,`destaque`,`activo`,`createdAt`,`updatedAt`) " +
        "VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)",
        { replacements: [p.id, p.nome, p.subtitulo, p.descricao, p.preco, p.duracao, p.max, null, JSON.stringify(p.funcionalidades), p.destaque, agora, agora] }
      );
    }

    // Actualiza uma unica vez os planos antigos que ainda tinham os valores
    // iniciais (Basico 15.000 / Profissional 45.000 / Empresa 120.000).
    var planosLegados = [
      { id: "22222222-2222-4222-8222-222222222222", nomeAntigo: "Basico", precoAntigo: 15000, novo: planosIniciais[1] },
      { id: "33333333-3333-4333-8333-333333333333", nomeAntigo: "Profissional", precoAntigo: 45000, novo: planosIniciais[2] },
      { id: "44444444-4444-4444-8444-444444444444", nomeAntigo: "Empresa", precoAntigo: 120000, novo: planosIniciais[3] },
    ];
    for (var j = 0; j < planosLegados.length; j++) {
      var leg = planosLegados[j];
      await sequelize.query(
        "UPDATE `planos` SET `nome`=?, `subtitulo`=?, `descricao`=?, `preco_mensal`=?, `max_utilizadores`=?, `funcionalidades`=?, `destaque`=? " +
        "WHERE `id`=? AND `nome`=? AND `preco_mensal`=?",
        { replacements: [leg.novo.nome, leg.novo.subtitulo, leg.novo.descricao, leg.novo.preco, leg.novo.max, JSON.stringify(leg.novo.funcionalidades), leg.novo.destaque, leg.id, leg.nomeAntigo, leg.precoAntigo] }
      );
    }
    // Preenche os campos novos nos planos iniciais que ainda estejam vazios.
    for (var k = 0; k < planosIniciais.length; k++) {
      var q = planosIniciais[k];
      await sequelize.query(
        "UPDATE `planos` SET `funcionalidades`=?, `subtitulo`=COALESCE(`subtitulo`, ?) WHERE `id`=? AND `funcionalidades` IS NULL",
        { replacements: [JSON.stringify(q.funcionalidades), q.subtitulo, q.id] }
      );
    }
    console.log(" Planos iniciais garantidos!");

    // Coluna de ligacao entre pedido de demonstracao e subscricao ja existe
    // em subscricoes; nada a adicionar em pedidos_demonstracao.

    // ==================== SUPORTE (chat de ajuda) ====================
    // Base de conhecimento, conversas do widget, mensagens e tickets.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `suporte_artigos` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`titulo` VARCHAR(200) NOT NULL, " +
      "`categoria` VARCHAR(100) NULL, " +
      "`palavras_chave` VARCHAR(500) NULL, " +
      "`conteudo` TEXT NOT NULL, " +
      "`publico` TINYINT(1) NOT NULL DEFAULT 1, " +
      "`activo` TINYINT(1) NOT NULL DEFAULT 1, " +
      "`ordem` INT NOT NULL DEFAULT 0, " +
      "`criado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `suporte_artigos_activo_idx` (`activo`, `publico`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `suporte_conversas` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`token` VARCHAR(80) NOT NULL, " +
      "`origem` VARCHAR(30) NOT NULL DEFAULT 'landing', " +
      "`estado` ENUM('bot','aberto','respondido','fechado') NOT NULL DEFAULT 'bot', " +
      "`utilizador_id` CHAR(36) NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`nome_contacto` VARCHAR(200) NULL, " +
      "`email_contacto` VARCHAR(200) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `suporte_conversas_token_unique` (`token`), " +
      "KEY `suporte_conversas_estado_idx` (`estado`), " +
      "KEY `suporte_conversas_org_idx` (`organizacao_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `suporte_mensagens` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`conversa_id` CHAR(36) NOT NULL, " +
      "`autor` ENUM('visitante','bot','equipa','sistema') NOT NULL, " +
      "`texto` TEXT NOT NULL, " +
      "`artigo_id` CHAR(36) NULL, " +
      "`utilizador_id` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `suporte_mensagens_conversa_idx` (`conversa_id`, `createdAt`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `suporte_tickets` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`conversa_id` CHAR(36) NOT NULL, " +
      "`assunto` VARCHAR(200) NOT NULL, " +
      "`estado` ENUM('Aberto','Em andamento','Respondido','Fechado') NOT NULL DEFAULT 'Aberto', " +
      "`prioridade` ENUM('Baixa','Normal','Alta') NOT NULL DEFAULT 'Normal', " +
      "`origem` VARCHAR(30) NULL, " +
      "`organizacao_id` CHAR(36) NULL, " +
      "`utilizador_id` CHAR(36) NULL, " +
      "`nome_contacto` VARCHAR(200) NULL, " +
      "`email_contacto` VARCHAR(200) NULL, " +
      "`artigo_id` CHAR(36) NULL, " +
      "`respondido_em` DATETIME NULL, " +
      "`fechado_em` DATETIME NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "KEY `suporte_tickets_estado_idx` (`estado`), " +
      "KEY `suporte_tickets_conversa_idx` (`conversa_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabelas de suporte garantidas!");

    // Artigos iniciais da base de conhecimento (idempotente). Partem das
    // perguntas frequentes da landing page e podem ser editados no painel de
    // suporte; os que ja existem (pelo id) nunca sao substituidos.
    var artigosIniciais = [
      {
        id: "a0000000-0000-4000-8000-000000000001",
        titulo: "O que é o SGHR?",
        categoria: "Geral",
        palavras_chave: "sghr, sistema, software, recursos humanos, rh, plataforma, gestao de pessoas, o que e",
        conteudo: "O SGHR é um sistema de gestão de recursos humanos para organizações. Reúne num só lugar pedidos, férias, assiduidade, formação, avaliação, documentos, comunicados e relatórios, com acessos definidos por perfil e por organização.",
        ordem: 1,
      },
      {
        id: "a0000000-0000-4000-8000-000000000002",
        titulo: "Preciso de instalar algum programa?",
        categoria: "Geral",
        palavras_chave: "instalar, instalacao, programa, aplicacao, navegador, browser, computador, acesso",
        conteudo: "Não. O SGHR funciona no navegador (no computador ou no telemóvel), por isso não é preciso instalar nenhum programa. Basta ter acesso à internet e abrir a página do SGHR.",
        ordem: 2,
      },
      {
        id: "a0000000-0000-4000-8000-000000000003",
        titulo: "Posso gerir várias empresas?",
        categoria: "Organizações",
        palavras_chave: "varias empresas, multi-organizacao, organizacoes, empresas, multiempresa, grupo, filiais, varias contas",
        conteudo: "Sim. O SGHR é multi-organização: é possível gerir várias empresas na mesma plataforma, com a informação, os utilizadores e as permissões de cada uma completamente separados.",
        ordem: 3,
      },
      {
        id: "a0000000-0000-4000-8000-000000000004",
        titulo: "Os colaboradores conseguem ver os dados uns dos outros?",
        categoria: "Segurança e acessos",
        palavras_chave: "dados, privacidade, permissoes, perfil, acessos, seguranca, colegas, ver dados, confidencial",
        conteudo: "Os acessos são definidos por perfil: cada pessoa vê apenas a informação necessária à sua função. Um colaborador comum não consegue ver dados de outros colaboradores que não lhe digam respeito.",
        ordem: 4,
      },
      {
        id: "a0000000-0000-4000-8000-000000000005",
        titulo: "Funciona com relógio biométrico?",
        categoria: "Assiduidade",
        palavras_chave: "relogio, biometrico, biometria, ponto, picagem, assiduidade, equipamento, integracao, zkteco",
        conteudo: "O SGHR pode receber dados de relógios biométricos compatíveis para alimentar a assiduidade e reduzir erros de introdução. A equipa SGHR ajuda a confirmar se o equipamento da sua organização é compatível.",
        ordem: 5,
      },
      {
        id: "a0000000-0000-4000-8000-000000000006",
        titulo: "Os documentos são gerados automaticamente?",
        categoria: "Documentos",
        palavras_chave: "documentos, documento, carta, declaracao, pdf, modelo, modelos, template, gerar, contrato",
        conteudo: "Sim. É possível gerar cartas, declarações, fichas e outros documentos a partir de modelos, prontos para rever e exportar em PDF, sem começar do zero.",
        ordem: 6,
      },
      {
        id: "a0000000-0000-4000-8000-000000000007",
        titulo: "Como começo a usar o SGHR?",
        categoria: "Planos e contratação",
        palavras_chave: "comecar, comeco, demonstracao, teste, teste gratis, conta, aderir, contratar, plano, planos, preco, precos, custo, valor",
        conteudo: "O primeiro passo é pedir uma demonstração através do formulário na página inicial. A equipa SGHR conhece a sua realidade, apresenta os módulos relevantes e ajuda a criar a conta, incluindo um período de teste.",
        ordem: 7,
      },
      {
        id: "a0000000-0000-4000-8000-000000000008",
        titulo: "Esqueci-me da palavra-passe. O que faço?",
        categoria: "Acessos",
        palavras_chave: "senha, palavra-passe, password, recuperar, esqueci, login, entrar, acesso, conta bloqueada",
        conteudo: "Peça ao administrador da sua organização para repor a sua palavra-passe. Se não conseguir contactar o administrador, abra um ticket neste chat ou fale com a equipa SGHR para obter ajuda.",
        ordem: 8,
      },
      {
        id: "a0000000-0000-4000-8000-000000000009",
        titulo: "O SGHR funciona no telemóvel?",
        categoria: "Geral",
        palavras_chave: "telemovel, celular, mobile, aplicacao movel, smartphone, tablet, ios, android",
        conteudo: "Sim. O SGHR foi pensado para funcionar no navegador do computador e do telemóvel, com ecrãs adaptados. Não é necessário instalar uma aplicação.",
        ordem: 9,
      },
      {
        id: "a0000000-0000-4000-8000-000000000010",
        titulo: "Para que serve o Portal do Colaborador?",
        categoria: "Funcionalidades",
        palavras_chave: "portal, colaborador, pedidos, ferias, faltas, justificacao, ausencia, solicitar, pedir ferias, comprovativo",
        conteudo: "O Portal do Colaborador é a área do trabalhador no SGHR. Aí pode enviar e acompanhar pedidos (férias, justificações, declarações e outros), consultar o estado das aprovações e aceder aos seus documentos, de acordo com as regras definidas pela organização.",
        ordem: 10,
      },
    ];
    for (var a = 0; a < artigosIniciais.length; a++) {
      var art = artigosIniciais[a];
      await sequelize.query(
        "INSERT IGNORE INTO `suporte_artigos` (`id`,`titulo`,`categoria`,`palavras_chave`,`conteudo`,`publico`,`activo`,`ordem`,`createdAt`,`updatedAt`) " +
        "VALUES (?,?,?,?,?,1,1,?,?,?)",
        { replacements: [art.id, art.titulo, art.categoria, art.palavras_chave, art.conteudo, art.ordem, agora, agora] }
      );
    }
    console.log(" Artigos iniciais de suporte garantidos!");

    // ==================== INTEGRACOES (API externa) ====================
    // Chaves de API para outros sistemas lerem dados de uma organizacao.
    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `integracao_chaves` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`organizacao_id` CHAR(36) NOT NULL, " +
      "`nome` VARCHAR(120) NOT NULL, " +
      "`prefixo` VARCHAR(20) NOT NULL, " +
      "`hash_chave` VARCHAR(64) NOT NULL, " +
      "`scopes` VARCHAR(500) NOT NULL DEFAULT 'colaboradores:ler', " +
      "`expira_em` DATETIME NULL, " +
      "`revogada_em` DATETIME NULL, " +
      "`ultima_utilizacao_em` DATETIME NULL, " +
      "`criado_por` CHAR(36) NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `integracao_chaves_hash_unique` (`hash_chave`), " +
      "KEY `integracao_chaves_org_idx` (`organizacao_id`), " +
      "KEY `integracao_chaves_prefixo_idx` (`prefixo`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela de integracao garantida!");

    // ==================== VERIFICACAO DE EMAIL ====================
    // Contas existentes ficam com email_verificacao_obrigatoria = false para
    // nao perderem o acesso de imediato; contas novas sao criadas com true.
    var colunasAntesEmail = await colunasDaTabela("utilizadores");
    var tinhaEmailVerificado = !!(colunasAntesEmail && colunasAntesEmail.indexOf("email_verificado") !== -1);
    await adicionarColuna("utilizadores", "email_verificado", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("utilizadores", "email_verificado_em", "DATETIME NULL");
    await adicionarColuna("utilizadores", "email_verificacao_obrigatoria", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("utilizadores", "token_verificacao_email", "VARCHAR(64) NULL");
    await adicionarColuna("utilizadores", "token_verificacao_expira", "DATETIME NULL");
    if (!tinhaEmailVerificado) {
      await sequelize.query("UPDATE `utilizadores` SET `email_verificado` = 1, `email_verificado_em` = NOW() WHERE `super_admin` = 1 AND `email_verificado` = 0");
    }

    // ==================== VERIFICACAO EM DOIS PASSOS (2FA) ====================
    // Colunas na tabela utilizadores (idempotente) e tabela de dispositivos
    // confiaveis (lembrar dispositivo por 14 dias).
    await adicionarColuna("utilizadores", "dois_fatores_activo", "BOOLEAN NOT NULL DEFAULT false");
    await adicionarColuna("utilizadores", "dois_fatores_segredo", "VARCHAR(500) NULL");
    await adicionarColuna("utilizadores", "dois_fatores_pendente", "VARCHAR(500) NULL");
    await adicionarColuna("utilizadores", "dois_fatores_pendente_em", "DATETIME NULL");
    await adicionarColuna("utilizadores", "dois_fatores_codigos", "TEXT NULL");
    await adicionarColuna("utilizadores", "dois_fatores_activado_em", "DATETIME NULL");
    // Codigo OTP por email (alternativa ao codigo da aplicacao) e recuperacao
    // de palavra-passe por email (tokens guardados apenas como hash).
    await adicionarColuna("utilizadores", "dois_fatores_email_codigo", "VARCHAR(64) NULL");
    await adicionarColuna("utilizadores", "dois_fatores_email_expira", "DATETIME NULL");
    await adicionarColuna("utilizadores", "dois_fatores_email_tentativas", "INTEGER NOT NULL DEFAULT 0");
    await adicionarColuna("utilizadores", "dois_fatores_email_envio_em", "DATETIME NULL");
    await adicionarColuna("utilizadores", "token_recuperacao_hash", "VARCHAR(64) NULL");
    await adicionarColuna("utilizadores", "token_recuperacao_expira", "DATETIME NULL");
    // Desafio 2FA opaco (sem uid, guardado como hash) e versao da sessao
    // (invalida tokens antigos quando a palavra-passe ou o 2FA sao alterados).
    await adicionarColuna("utilizadores", "dois_fatores_desafio_hash", "VARCHAR(64) NULL");
    await adicionarColuna("utilizadores", "dois_fatores_desafio_ambito", "VARCHAR(20) NULL");
    await adicionarColuna("utilizadores", "dois_fatores_desafio_expira", "DATETIME NULL");
    await adicionarColuna("utilizadores", "sessao_versao", "INTEGER NOT NULL DEFAULT 0");

    await sequelize.query(
      "CREATE TABLE IF NOT EXISTS `dispositivos_confiaveis` (" +
      "`id` CHAR(36) NOT NULL, " +
      "`utilizador_id` CHAR(36) NOT NULL, " +
      "`nome` VARCHAR(160) NULL, " +
      "`hash_token` VARCHAR(64) NOT NULL, " +
      "`expira_em` DATETIME NOT NULL, " +
      "`ultima_utilizacao_em` DATETIME NULL, " +
      "`createdAt` DATETIME NOT NULL, " +
      "`updatedAt` DATETIME NOT NULL, " +
      "PRIMARY KEY (`id`), " +
      "UNIQUE KEY `dispositivos_confiaveis_hash_unique` (`hash_token`), " +
      "KEY `dispositivos_confiaveis_utilizador_idx` (`utilizador_id`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci"
    );
    console.log(" Tabela de dispositivos confiaveis (2FA) garantida!");

    console.log(" Migracoes concluidas com sucesso!");
  } catch (e) {
    console.log(" Erro nas migracoes:", e.message);
    throw e;
  }
};

module.exports = migrations;

if (require.main === module) {
  migrations()
    .then(function () {
      process.exit(0);
    })
    .catch(function (e) {
      console.log(e);
      process.exit(1);
    });
}