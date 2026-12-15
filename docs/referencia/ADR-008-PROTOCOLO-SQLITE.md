# ADR-008 — Protocolo de propriedade do SQLite (Node ↔ Rust)

**Status:** Proposto · 2026-12-15
**Contexto de fase:** Fase 5 do plano de modernização (SQLite, SQLx e camada de persistência)
**Regra da fase:** um único processo escreve no banco a cada instante. Nenhuma migração de dados nesta fatia.

---

## 1. Contexto

Hoje o Node (`node:sqlite` / `DatabaseSync`) é o único escritor do banco do Cérebro (`brain.db`) e dos bancos por workspace (`workspaces/<slug>/state.db`). O Rust já lê o mesmo `brain.db` em modo somente leitura (`src-rust/crates/calmon-storage`), inclusive em fluxos reais de `auth` e `notebooks` no `calmon-api` quando o proxy Axum está habilitado.

O objetivo da Fase 5 é preparar a troca de motor/camada de persistência (SQLx no Rust) sem corromper dados e com rollback testável. Este ADR registra o diagnóstico, a linha de base de performance e a decisão sobre o protocolo de propriedade.

---

## 2. Diagnóstico (evidências)

### 2.1 Abertura e PRAGMAs

- PRAGMAs do banco principal em `server/brain/models.ts:700-708` (`SQLITE_SCHEMA_DDL`) e os mesmos para workspace em `server/brain/models.ts:633-641` (`WORKSPACE_SQLITE_DDL`): `journal_mode=WAL`, `foreign_keys=ON`, `synchronous=NORMAL`, `busy_timeout=5000`, `cache_size=-64000` (64 MiB), `temp_store=MEMORY`, `mmap_size=268435456` (256 MiB), `journal_size_limit=67108864` (64 MiB), `wal_autocheckpoint=1000`.
- Aplicados por `db.exec(SQLITE_SCHEMA_DDL)` em `server/brain/sqliteBrainSchema.ts:145` (via `openAndInitializeDatabase`, aberto em `server/brain/sqliteBrainStore.ts:143`) e em `server/brain/workspaceMemoryStore.ts:157-158`.
- `PRAGMA quick_check(1)` roda de forma síncrona a cada abertura (`server/brain/sqliteBrainSchema.ts:139`), antes de qualquer DDL.
- PRAGMAs são por conexão. O worker dedicado reaplica apenas `busy_timeout` (`server/brain/sqliteAsyncWorker.ts:18`); o pool Rust read-only define `query_only=true` + `busy_timeout=5s`, sem mmap/cache (`src-rust/crates/calmon-storage/src/lib.rs:39-52`). Qualquer novo escritor precisa reaplicar o conjunto completo.

### 2.2 Repositórios, transações e queries síncronas no event loop

- 14 repositórios em `server/brain/repos/` sobre um único handle `DatabaseSync` (síncrono por definição): toda query trava o event loop do Express enquanto executa.
- Cache de statements LRU de 256 no store (`server/brain/sqliteBrainStore.ts:95-126`) e cache por repositório (`server/brain/repos/statementCache.ts`).
- Transações existentes: `BEGIN IMMEDIATE` em `server/brain/repos/chatRepo.ts:576,614,701`, `vaultRepo.ts:115,310`, `workspaceMcpRepo.ts:266`, `agentPackagesRepo.ts:278`, `authRepo.ts:161`, `server/brain/workspaceMemoryStore.ts:312`, `server/brain/sqliteBrainSchema.ts:220`; `BEGIN` (deferido) em `brainProfilesRepo.ts:138,192`, `brainTransferRepo.ts:169,392`, `server/brain/sqliteBrainStore.ts:383`.
- Operações lentas no event loop: `getTableStats()` faz `COUNT(*)` por tabela (`server/brain/sqliteBrainStore.ts:302-315`); retenção com `DELETE`s + `PRAGMA optimize` + `wal_checkpoint(TRUNCATE)` (`server/brain/repos/maintenanceRepo.ts:83-110`) no timer diário; `quick_check` síncrono (`server/brain/sqliteBrainStore.ts:253-254`); `VACUUM INTO` pré-migração (`server/brain/sqliteBrainSchema.ts:206`).
- Só `quick_check`, `vacuum_into` e `query_all` passam por worker thread (`server/brain/sqliteAsyncWorker.ts:92-126`); `query_all` só é usado em teste. O resto é síncrono.

### 2.3 Os dois sistemas de migração + ALTERs ad-hoc

Existem **quatro** fontes de verdade concorrentes para o schema:

1. **DDL idempotente** `CREATE TABLE/INDEX IF NOT EXISTS` (`SQLITE_SCHEMA_DDL`, `server/brain/models.ts:699+`; 47 tabelas, 38 índices, 2 tabelas FTS5 virtuais, 3 triggers), executado em toda abertura.
2. **Tabela `schema_migrations`** (`server/brain/sqliteBrainSchema.ts:58-114`), com 2 versões (índices compostos; limpeza de retenção), executada dentro de `openAndInitializeDatabase`.
3. **`PRAGMA user_version`** (`server/brain/sqliteBrainSchema.ts:194-230`), com `SCHEMA_MIGRATIONS` v1–v5 (`server/brain/models.ts:334-624`), backup `VACUUM INTO` antes de aplicar (`sqliteBrainSchema.ts:199-210`) e transação por migration (`:220-223`).
4. **ALTERs ad-hoc em todo startup**, todos em `try/catch` que engole o erro: `ensureProviderVaultColumns` (2 colunas, `sqliteBrainSchema.ts:233-247`), `ensureChatStudioColumns` (10 colunas, `:250-293`), `ensureAgentPackageColumns` (13 colunas, `:301-356`) — até 25 `ALTER TABLE` potenciais por abertura.

O Rust não tem nenhum conhecimento de schema: ele apenas executa `SELECT` validado.

### 2.4 Índices, FTS5 e estratégia de vetores

- FTS5 externo em `chat_messages_fts` com triggers de INSERT/UPDATE/DELETE (`server/brain/models.ts:838-857`); FTS5 em `memory_chunks_fts` no banco de workspace (`models.ts:677-684`).
- Vetores não são indexados no SQLite: `memory_embeddings.vector_blob BLOB` (Float32) em `models.ts:686-693` e `studio_project_chunks.embedding_json TEXT` (`models.ts:583-584`). A similaridade (cosseno) é calculada em JS/Python; `sqlite-vec` não é usado. `pgvector` só existe no caminho PostgreSQL (`server/brain/pgvectorSchema.ts`, `server/infra/databaseAdapter.ts`).

### 2.5 Conexões por workspace e caches

- `brain.db`: 1 conexão escritora no Node (`sqliteBrainStore.ts:143`).
- `state.db` por workspace: até 8 conexões abertas em LRU (`server/brain/repos/workspaceMcpRepo.ts:34,163-201`), cada uma reaplicando os PRAGMAs do workspace.
- Conexões efêmeras de worker a cada operação assíncrona (`sqliteAsyncWorker.ts:62-67`); pool Rust de até 4 conexões read-only (`calmon-storage/src/lib.rs:49-52`).
- Caches em memória: health 15 s e table stats 10 s (`sqliteBrainStore.ts:97-104`); `serverState` hidrata de `app_state_snapshots` e é re-sincronizado (`server.ts:165-179`).

### 2.6 Backup, checkpoint e shutdown

- Backup pré-migração: `VACUUM INTO` best-effort, erro engolido (`sqliteBrainSchema.ts:199-210`).
- Checkpoint PASSIVE a cada 5 min (`server.ts:612-613`); retenção + `optimize` + checkpoint TRUNCATE a cada 24 h (`server.ts:615-622` + `maintenanceRepo.ts:105-110`) — a primeira execução do timer diário só ocorre após 24 h.
- Shutdown: PASSIVE → optimize → TRUNCATE → close (`sqliteBrainStore.ts:338-355`), com hard-stop de 10 s (`server.ts:918-928`) e handlers de SIGINT/SIGTERM (`server.ts:955-960`).
- Recuperação de corrupção: quarentena de WAL/SHM e depois do banco, recriando do zero (`sqliteBrainSchema.ts:116-186`). Há evidência real de corrupção passada: `.jarvis-brain/backups/corrupted-db-2026-12-01T14-49-53-000Z-brain.db` (610 KB).
- Exportação/backup assíncrono via `vacuumIntoAsync` (`server/brain/repos/brainTransferRepo.ts:524`). Não há backup completo periódico nem verificação de integridade pós-backup.

### 2.7 PostgreSQL / Firebase no fluxo

- PostgreSQL é um caminho opcional: `createHubRepositoryAdapter` escolhe `PostgresHubRepositoryAdapter` quando `DATABASE_URL` existe (`server/infra/databaseAdapter.ts:520-528`; `.env.example:17-21`), com fallback declarado ao SQLite. No desktop/local o motor é SQLite.
- Firebase Auth está desabilitado no servidor (`server/routes/authRouter.ts:294-299` retorna erro explícito).

---

## 3. Linha de base oficial do benchmark

Comando: `npm.cmd run bench:sqlite` (`scripts/bench/sqlite-read-bench.ts`, 200 iterações/cenário, orçamento p95 de 20 ms).
Saída completa versionável em `bench-results/sqlite-baseline-2026-12-15.txt` (diretório ignorado pelo git).
Ambiente: Windows, Node atual do projeto, banco temporário com 120 sessões, 1800 mensagens, 2000 logs e 500 tarefas.

| Cenário | p50 | p95 | p99 | máx |
|---|---|---|---|---|
| workspaces | 0.01 ms | 0.01 ms | 0.03 ms | 0.03 ms |
| chat_sessions | 0.13 ms | 0.21 ms | 0.32 ms | 2.10 ms |
| audit_logs | 0.06 ms | 0.08 ms | 0.09 ms | 0.14 ms |
| tasks | 0.11 ms | 0.16 ms | 0.18 ms | 0.47 ms |
| chat_messages | 0.05 ms | 0.07 ms | 0.08 ms | 0.52 ms |
| chat_search_fts | 0.79 ms | 1.25 ms | 1.38 ms | 1.45 ms |

**p95 geral: 0.849 ms** (orçamento 20 ms) — primeira execução manual: 0.89 ms. Leituras já são sub-milissegundo; o ganho esperado da Fase 5 não é latência de leitura, e sim eliminar bloqueio do event loop em escritas/varreduras e reduzir risco de corrupção.

**Achado do benchmark:** uma execução falhou com `UNIQUE constraint failed: audit_logs.id` (`sqliteBrainStore.ts:319-321`). O id é `aud_<ms em base36>_<2 bytes aleatórios>`; 2000 inserts no mesmo milissegundo colidem. É um defeito real de robustez, não do benchmark. Também é um caso obrigatório de equivalência: o lado Rust precisa reproduzir (ou corrigir explicitamente) a geração de ids.

---

## 4. Opções de protocolo de propriedade

### Opção A — Node permanece escritor até o corte final (Rust só lê)

- **Como:** status quo; Rust continua `read_only(true)` + `query_only`.
- **Risco de corrupção:** baixo (um escritor, já testado em produção).
- **Esforço:** nenhum agora; todo o custo fica para um único corte futuro.
- **Ganho de performance:** nenhum.
- **Rollback:** trivial (nada mudou).
- **Teste:** nenhum protocolo novo; só contratos de leitura.
- **Contra:** adia todo o risco para o maior big bang possível e não valida a camada SQLx de escrita.

### Opção B — Propriedade por domínio com coordenador (um escritor por vez, alternância controlada)

- **Como:** um "lease" de escritor (arquivo de lock com PID/epoch + heartbeat, ou tabela de controle acessada por `BEGIN IMMEDIATE`) define quem escreve. Domínios migram um a um; o domínio migrado passa a escrever no Rust e o Node perde aquele caminho de escrita (leitura pode continuar dos dois lados). Handoff explícito: quiesce → checkpoint → drena fila → publica epoch → abre escritor novo → fecha antigo.
- **Risco de corrupção:** médio se o handoff for mal feito (dois escritores, escrita pendente do dono antigo, WAL não checkpointado). Mitigável com lease, epoch monotônico e recusa de escrita com epoch antigo.
- **Esforço:** médio-alto (coordenador + contratos + testes de equivalência por domínio).
- **Ganho de performance:** incremental por domínio; permite medir cada um.
- **Rollback:** por domínio, barato (flag/env + devolver o domínio ao Node).
- **Teste:** forte; dá para rodar Node e Rust em bancos cópia e comparar antes de alternar.
- **Converge para:** quando todos os domínios migrarem, o Node não escreve mais → essencialmente a opção C, sem big bang.

### Opção C — Rust vira escritor único e o Node usa a API interna do Rust

- **Como:** corte único; Node deixa de abrir o banco para escrita e chama o Axum interno para mutações.
- **Risco de corrupção:** alto no corte (dois escritores se algo escapar; rollback exige reconciliação), baixo no estado final.
- **Esforço:** alto (reescrever todos os repositórios em Rust + API interna + cliente Node + contratos de erro).
- **Ganho de performance:** maior no fim (pool assíncrono, sem bloquear o event loop), mas o benchmark mostra que leitura não é o gargalo; o ganho real é escrita/varredura assíncrona.
- **Rollback:** difícil (precisa de export/import ou período de dual-write).
- **Teste:** exige suíte completa de equivalência antes, ou shadow mode.

### Matriz comparativa

| Critério | A | B | C |
|---|---|---|---|
| Risco de corrupção | Baixo | Médio (controlado por lease) | Alto no corte |
| Esforço | Nenhum | Médio-alto | Alto |
| Ganho de performance | Nenhum | Incremental | Máximo no fim |
| Rollback | Trivial | Por domínio | Difícil |
| Testabilidade | Baixa | Alta | Média |
| Progresso da fase | Nenhum | Contínuo | Só no fim |

## Decisão

**Recomendada: Opção B.**

Motivos:
1. Mantém o invariante "um escritor por vez" durante toda a transição, com o menor risco de corrupção entre os caminhos que realmente migram.
2. O benchmark mostra leitura sub-milissegundo: o valor está em migrar escritas e operações que bloqueiam o event loop, o que B permite medir domínio a domínio.
3. Rollback é por domínio (barato), e os testes de equivalência podem rodar em cópias do banco antes de cada alternância.
4. Converge naturalmente para C quando não restar domínio escritor no Node, sem big bang.

A opção A fica como estado padrão até o piloto `skills` passar pelas portas da Fase 5. A opção C fica registrada como estado-alvo de longo prazo.

### Invariantes do protocolo (a serem implementados na Fase 5)

1. **Um escritor por banco por vez**, garantido por lease (arquivo com `epoch` monotônico + PID + heartbeat) e confirmado por `BEGIN IMMEDIATE` antes de qualquer escrita.
2. **Epoch monotônico:** escritor com epoch antigo falha em vez de escrever.
3. **Handoff:** quiesce do dono antigo → checkpoint PASSIVE → verificação de fila vazia → incremento de epoch → abertura do novo escritor → fechamento do antigo.
4. **Leitores não participam do lease** (WAL permite leitura concorrente), mas nunca fazem `PRAGMA` que altere estado do banco.
5. **Sem DDL concorrente:** schema só muda pelo dono do lease.
6. **Falha do dono:** lease expira por heartbeat; antes de assumir, novo dono roda `quick_check` e exige banco íntegro.
7. **Auditoria:** toda alternância grava epoch, PID, timestamp e checksum do banco em log/arquivo de controle.

## Consequências

- A Fase 5 passa a ter um componente de coordenação (lease/epoch) que não existe hoje; ele entra antes da primeira alternância de escrita.
- O schema precisa de um dono único de evolução (hoje há quatro fontes de verdade; ver §2.3). A consolidação é pré-requisito do piloto.
- O benchmark vira porteira: nenhum domínio alterna se o p95 regredir além do orçamento acordado.
- O defeito de colisão de id em `audit_logs` deve ser tratado como caso explícito de equivalência.

## 5. Modelo de posse por domínio na G9 (2026-12-15)

A primeira escrita controlada em Rust (`skills`) fixou a leitura operacional do
invariante 1: **o lease é por domínio, não global do aplicativo**.

- `CALMON_RUST_WRITES` (default desligada) liga o domínio; `=skills` faz o
  Axum atender as 6 rotas de escrita, com o Express proxiando sem fallback
  (duas vias escrevendo o mesmo domínio violaria o invariante).
- Cada operação adquire o lease, verifica o epoch, abre a conexão gravável,
  executa (`BEGIN IMMEDIATE`), fecha a conexão e libera o lease. Conexão
  gravável fora do lease não existe por construção.
- O Node continua escrevendo os **outros** domínios com a própria conexão:
  nenhuma rota passou a exigir o lease. Entre processos, o WAL +
  `busy_timeout` serializam as escritas; o lease impede dois escritores do
  mesmo domínio e recusa epoch antigo (409 `stale_epoch`; lease ocupado → 503
  `writer_busy`).
- Rollback: desligar a flag e reiniciar Express e Axum. O Node volta a ser o
  único escritor de `skills`; nada precisa ser reconciliado (mesmo schema,
  mesmo snapshot).

Evidência: seção "Progresso G9" em `PLANO_FASE5_SQLITE.md`; contrato
`scripts/contract/rust-writes-skills.mjs` (escrita Axum → leitura Express,
segunda instância recusada, crash no meio da transação com `quick_check` ok e
sem estado parcial, flag desligada devolvendo a escrita ao Node).

---

## Pendências

- Definir formato exato do arquivo de lease e onde ele vive (`<dataDir>/writer.lock`).
- Definir se o coordenador será um processo separado ou apenas um módulo compartilhado Node/Rust.
- Acordar orçamento de regressão de p95 por domínio (proposta: ≤ 10% sobre a linha de base).
- Consolidar as quatro fontes de schema em uma única cadeia versionada antes do piloto.
