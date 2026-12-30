# Auditoria das migrações SQLite v6–v12

**Data:** 30/12/2026  
**Branch:** `fix/sqlite-quarantine-preserve-original`  
**Fonte histórica:** `server/brain/migrations/registry.ts`, commit `a2a423342112d2df6fa2636143ef8e2092f04cca`, com execução em `server/brain/migrations/runner.ts`.

## Resultado da inspeção

A cadeia histórica não termina na v10. Ela contém **12 versões**. As versões v1–v5 já estão congeladas em `schema_v1_v5.rs`; a portabilidade correta precisa abranger v6–v12 para que o ledger Rust reconheça bancos já utilizados pelo produto.

| Versão | Nome | Operação histórica | Condição / cuidado |
|---|---|---|---|
| 6 | `006_composite_indices` | Cria índices compostos em `chat_messages`, `memories` e `agent_runs`. | Cada índice é condicional: só criar se a tabela existir e, quando declaradas, as colunas necessárias existirem. A ausência da tabela não é erro. |
| 7 | `007_retention_cleanup_90d` | Limpa sessões antigas em `auth_sessions`, usando `expires_at` e janela de 90 dias. | Só executa se tabela e coluna existirem. O valor de corte usa relógio em milissegundos; comparar corretamente com o tipo/representação real da coluna é obrigatório. |
| 8 | `008_provider_vault_columns` | Adiciona `detected_models_json` e `enabled_models_json` em `provider_vault_keys`. | Adição condicional: tabela ausente ou coluna já existente não deve provocar falha. |
| 9 | `009_chat_studio_columns` | Adiciona quatro colunas a `chat_sessions` e seis a `chat_messages`. | Cada coluna é verificada individualmente antes do `ALTER TABLE`. |
| 10 | `010_agent_package_columns` | Adiciona cinco colunas a `agent_cores`, `origin` a `agent_references` e sete colunas a `skills`. | Cada adição é condicional à existência da tabela e da coluna. |
| 11 | `011_owner_scope_agent_history_workspaces` | Adiciona `owner_user_id` a `agent_conversation_history` e `agent_workspaces`, default `admin`. | Colunas aditivas; não substituir tabelas nem reescrever o catálogo compartilhado de agentes. |
| 12 | `012_owner_scope_backfill_indexes` | Preenche `owner_user_id='admin'` quando nulo/vazio nas duas tabelas e cria dois índices de escopo. | Atualizações de dados reais: executar uma única vez, transacionalmente, após backup verificado e somente se a migração ainda não estiver aplicada. |

## Semântica que precisa ser preservada

1. **Checksum:** o formato histórico é SHA-256 de JSON serializado com `format: "calmon-migrations-v1"`, `version`, `name`, `sql`, `guardedSql`, `addColumns` e `retention`. Campos ausentes no registro histórico entram no checksum como arrays vazios ou `null`, conforme o contrato original.
2. **Baseline:** para banco legado sem ledger novo, cada versão é reconhecida pela inspeção do schema. As versões reconhecidas são registradas como `baseline`; não se deve reaplicar DDL/DML dessas versões.
3. **Migração pendente:** cada versão é executada em transação própria `BEGIN IMMEDIATE` / commit, com rollback em erro.
4. **Backup:** o histórico faz checkpoint WAL, cria cópia com `VACUUM INTO` e valida `PRAGMA quick_check(1)` antes de qualquer escrita em banco existente.
5. **Verificação:** após aplicar migrações estruturais, a inspeção precisa confirmar as tabelas/colunas/índices esperados. A migração de retenção é uma operação de dados e não deve ser confundida com verificação estrutural.
6. **Ledger desconhecido ou checksum divergente:** interromper a inicialização; não tentar reparar ou reescrever o ledger automaticamente.

## Diferenças identificadas no runner Rust atual

O tipo Rust `Migration` contém somente `version`, `name` e uma string `sql`. Isso é suficiente para v1–v5, mas **não representa** as operações condicionais, a regra de retenção e o checksum composto de v6–v12.

O runner atual também não reproduz o reconhecimento histórico individual por versão nem o backup `VACUUM INTO` validado. Portanto:

- Não declarar a cadeia v1–v12 pronta ainda.
- Não chamar `run_migrations` no startup.
- Não criar baseline automática em banco existente.
- Não habilitar `auth_writer`.
- Não abrir o banco real para escrita durante esta fase.

## Próxima implementação

Evoluir o modelo Rust para representar SQL, índices condicionais, adições condicionais de colunas e retenção; portar as inspeções `isApplied` para reconhecimento de baseline; implementar backup verificável antes de qualquer alteração; e adicionar testes com bancos temporários para os cenários de schema completo, parcial, legado e desconhecido.

**Validação:** nenhuma compilação, formatação ou suíte Rust foi executada. Nenhum banco real foi alterado.


## Implementação inicial em Rust (30/12/2026)

Foi criado `src-rust/crates/calmon-storage/src/product_migrations_v6_v12.rs` e exportado pelo crate `calmon-storage`.

A implementação modela:
- índices condicionais da v6;
- regra de retenção v7;
- adições condicionais de colunas v8–v11;
- backfill e índices v12;
- reconhecimento do schema por versão sem executar DDL/DML;
- checksum SHA-256 com payload serializado no formato histórico `calmon-migrations-v1`.

**Limite atual:** as operações estruturadas estão disponíveis como módulo, mas ainda não foram conectadas ao executor transacional geral nem ao startup Axum/Tauri. Não há baseline automática, backup integrado ou ativação de escritores. A v12 pressupõe as tabelas completas, como a implementação histórica; a integração deverá validar esse pré-requisito antes de executá-la.

**Revisão pendente:** conferir equivalência byte a byte dos checksums v6–v12 com fixtures produzidas pelo registro TypeScript, verificar o comportamento de retenção em timestamps reais e executar testes em bancos temporários na etapa final. Nenhuma compilação ou suíte Rust foi executada.


## Executor unificado v1–v12

Foi adicionado `run_product_migrations(conn, now_ms)` em `calmon-storage/src/migrations.rs` e exportado pelo crate.

- Executa v1–v5 (SQL congelado) e v6–v12 (operações estruturadas) em uma transação `IMMEDIATE`.
- Registra checksum e modo `applied` no ledger.
- Confere checksums de versões já aplicadas.
- Atualiza `PRAGMA user_version` somente antes do commit.
- Reverte toda a cadeia em caso de erro.
- Recusa banco legado sem ledger e ledger vazio em banco que já contém tabelas.
- **Recusa migrações pendentes em banco existente**, pois o backup verificado ainda não está integrado como pré-condição de runtime.

O executor e as APIs de baseline/backup são explícitos e não foram ligados ao startup Tauri/Axum. `run_product_migrations`, `backup_verified` e `baseline_product_schema_after_backup` exigem a feature `writer` (ou compilação de teste), que não é habilitada pelo runtime desktop.

### Backup e baseline protegidos

- `backup_verified` executa `PRAGMA wal_checkpoint(FULL)`, aborta se o checkpoint estiver ocupado, gera cópia com `VACUUM INTO`, verifica `quick_check`/`integrity_check` e compara fingerprints de dados e catálogo SQLite entre origem e cópia.
- O manifesto guarda o fingerprint da origem. `baseline_product_schema_after_backup` revalida o arquivo do backup e confirma que origem e cópia continuam idênticas antes de registrar a baseline.
- A versão da baseline (1–12) continua **explícita**: precisa ser escolhida após auditoria do schema real. O helper não tenta adivinhar uma versão com base em heurística incompleta.
- A execução de migrações pendentes em banco já existente continua bloqueada até que a baseline tenha sido registrada; banco novo pode executar a cadeia transacional.

### Estado da entrega

A cadeia v1–v12, o executor transacional e o fluxo de backup/baseline protegido estão implementados na branch. Nenhum deles está conectado ao startup; o runtime nativo permanece read-only e `auth_writer` desativado. Nenhum banco real foi aberto para escrita.

Nenhuma compilação, formatação ou suíte Rust foi executada, conforme a sequência acordada.
