# Inventário real dos bancos SQLite e estratégia de backup

**Data:** 30/12/2026  
**Branch:** `fix/sqlite-quarantine-preserve-original`  
**Escopo:** inventário estático do código e das fontes históricas. Nenhum banco de usuário foi aberto, copiado ou alterado.

## 1. Resultado executivo

O Calmon Studio não possui um único banco SQLite. Há pelo menos três domínios de persistência independentes, além do armazenamento vetorial ChromaDB e dos arquivos associados:

1. `brain.db`: banco principal do produto, com identidade, autenticação local, chat, agentes, tarefas, projetos, integrações, cofre e estado.
2. `workspaces/<slug>/state.db`: um banco por workspace/perfil de memória, separado do banco principal.
3. `python-worker/brain_rag.db`: banco SQL do serviço Python para documentos RAG OpenClaw.
4. `python-worker/chroma/`: persistência vetorial ChromaDB, não é um banco SQLite administrado pelo runner Rust.

**Decisão desta etapa:** o runner v1–v13 não deve ser aplicado a todos esses caminhos. Ele é exclusivo do banco principal. Workspace, RAG e Chroma exigem procedimentos próprios e backups coordenados.

## 2. Fontes examinadas

### Código presente na branch

- `src-rust/crates/calmon-storage/src/path.rs`: resolução do caminho do banco principal.
- `src-rust/crates/calmon-storage/src/lib.rs`: exports e limites das features `writer`/teste.
- `src-rust/crates/calmon-storage/src/migrations.rs`: runner genérico e runner do produto.
- `src-rust/crates/calmon-storage/src/schema_v1_v5.rs`: SQL congelado v1–v5.
- `src-rust/crates/calmon-storage/src/product_migrations_v6_v12.rs`: operações v6–v12 e schema auxiliar v13.
- `src-rust/crates/calmon-storage/src/recovery.rs`: integridade, fingerprint, backup e quarentena.
- `src-rust/crates/calmon-storage/src/workspace_memory.rs` e `workspace_registry.rs`: banco por workspace.
- `services/python-worker/app/config.py` e `vector_store.py`: caminhos e persistência Python/Chroma.
- `src-rust/crates/calmon-api/src/main.rs`: abertura read-only do banco principal.
- `src-tauri/src/commands/backend.rs` e `runtime/sidecar.rs`: diretórios de dados passados ao runtime.

### Fonte histórica do backend anterior

O diretório `server/brain/` não está presente na árvore atual desta branch. Para não tratar documentação antiga como código ativo, a cadeia histórica foi consultada no commit `a2a423342112d2df6fa2636143ef8e2092f04cca`, especialmente:

- `server/brain/models.ts`
- `server/brain/sqliteBrainSchema.ts`
- `server/brain/migrations/registry.ts`
- `server/brain/migrations/runner.ts`
- `server/brain/workspaceMemoryStore.ts`

Esses arquivos são referência histórica congelada, não devem ser reintroduzidos como backend.

## 3. Banco principal — brain.db

### Caminho

O Rust resolve o arquivo nesta ordem:

1. `CALMON_SQLITE_PATH`, se definido;
2. `SQLITE_DATA_DIR/brain.db`;
3. fallback `./.calmon-brain/brain.db`.

No inicializador Tauri, o diretório de dados passado ao backend é `app_data_dir/calmon-brain`; portanto, o caminho normal do banco é `app_data_dir/calmon-brain/brain.db`.

O `calmon-api` atualmente abre esse banco por `ReadOnlyDb::connect_from_env()`. O runtime nativo mantém `CALMON_RUST_WRITES` vazio; nenhum writer de migração é ativado no startup.

### Schema e cadeia

- O SQL Rust v1–v5 contém 43 tabelas ordinárias, uma tabela virtual FTS5 (`chat_messages_fts`), os três triggers de sincronização FTS e os índices declarados na cadeia congelada.
- v2 adiciona autenticação local (`auth_users`, `auth_sessions`).
- v3 adiciona execuções duráveis, sandbox, jobs e bindings de canais.
- v4 adiciona projetos, pastas, prompts e versões de artefatos.
- v5 adiciona chunks RAG de projetos, cotas, ledger de uso e preferências de módulos.
- v6–v12 adicionam índices condicionais, retenção de sessões, colunas de cofre/chat/pacotes de agentes, escopo de proprietário e backfill.
- v13 provisiona `assistant_intent_notifications`, com 12 colunas e unicidade em `(user_id, dedupe_key)`.

A versão `SCHEMA_USER_VERSION` histórica em `models.ts` era 5. O registro posterior `BRAIN_MIGRATIONS` passou a manter versões 1–12 no ledger `calmon_schema_migrations`. O schema auxiliar v13 está no código Rust atual.

### Risco de compatibilidade encontrado: user_version versus ledger

O runner TypeScript histórico `runBrainMigrations` consultado no commit acima lê `PRAGMA user_version`, mas não o atualiza ao registrar as versões do novo ledger. A fonte histórica declara `SCHEMA_USER_VERSION = 5`, enquanto o ledger pode avançar até v12.

O runner Rust atual exige que `PRAGMA user_version == MAX(version)` do ledger. Portanto, um banco histórico com ledger v12 e `user_version=5` será recusado, mesmo que o ledger e o schema estejam corretos.

**Bloqueio:** antes da integração, definir uma regra explícita de adoção/reconciliação. Não atualizar `user_version` em banco real automaticamente. A reconciliação precisa ser precedida de backup verificado e de validação dos checksums e do schema.

### Diferença na estratégia de baseline

O runner TypeScript histórico pode registrar várias versões como `baseline` no mesmo banco, uma para cada migração reconhecida pela inspeção do schema. O helper Rust atual `baseline_product_schema_after_backup` registra uma única versão explícita.

O fluxo Rust deve ser adaptado para importar/reconhecer um ledger histórico completo ou registrar uma baseline composta compatível com a semântica real. Não presumir que todo banco existente terá somente uma linha de baseline.

Há outra diferença: o runner TypeScript grava no checksum da linha `baseline` o checksum da própria migração (SHA-256); o helper Rust atual grava um fingerprint de schema no formato `fnv1a64:`. A validação Rust que exige o prefixo `fnv1a64:` não reconhece uma baseline criada pelo runner TypeScript. Bancos parcialmente migrados pelo fluxo histórico precisam de um caminho de adoção explícito, que valide cada versão e seu checksum original.

## 4. Bancos de workspace — state.db

Cada workspace possui diretório próprio:

`<workspaces_root>/<slug>/state.db`

O banco tem schema próprio e não usa a cadeia v1–v13 do banco principal. O DDL de workspace cria:

- `memory_entries`
- `markdown_memory_files`
- `memory_chunks`
- `memory_chunks_fts` (FTS5)
- `memory_embeddings`
- índices específicos para escopo e origem dos chunks.

Arquivos Markdown associados ficam no mesmo diretório do workspace:

- `SOUL.md`
- `MEMORY.md`
- `USER.md`

O Rust já tem abertura read-only que exige que diretório e `state.db` existam; ela não deve criar banco ausente. A abertura gravável e a inicialização do DDL continuam protegidas por feature de teste/writer.

**Política:** backup de workspace precisa incluir `state.db`, sidecars `-wal`/`-shm` quando existirem e os três arquivos Markdown. Não usar o runner principal nesse banco.

## 5. Persistência Python RAG e ChromaDB

O Worker Python deriva seu diretório de dados de `PYTHON_WORKER_DATA_DIR`; sem override, usa `.calmon-brain/python-worker` na raiz do projeto.

Dentro desse diretório:

- `brain_rag.db`: SQLAlchemy/SQLite, tabela ORM `openclaw_rag_documents`.
- `chroma/`: persistência `chromadb.PersistentClient`, com coleções por workspace no padrão `calmon_openclaw_<slug>`.
- `workspaces/default/`: diretório de memória OpenClaw configurado pelo worker.
- `.worker-token`: token interno do serviço, quando não fornecido por ambiente.

O SQLAlchemy executa `Base.metadata.create_all`; em SQLite aplica `journal_mode=WAL` e `busy_timeout=5000`. Isso é independente do ledger Rust `calmon_schema_migrations`.

No runtime Tauri, o caminho de `PYTHON_WORKER_DATA_DIR` é montado sob o diretório de dados do app, em `.calmon-brain/python-worker`. O destino final deve ser conferido no teste de empacotamento Windows/Linux antes da liberação.

**Política:** não migrar `brain_rag.db` com as migrações do produto. O backup precisa incluir o arquivo SQL e o diretório Chroma como uma unidade lógica, com o worker parado ou em modo de snapshot coordenado. O token interno deve ser preservado separadamente como segredo, não misturado ao backup público.

## 6. Estratégia de backup Rust encontrada

A função `backup_verified` em `recovery.rs`:

1. exige destino ainda inexistente;
2. cria o diretório de destino;
3. executa `PRAGMA wal_checkpoint(FULL)` e aborta se o checkpoint reportar ocupado;
4. calcula fingerprint do schema e dos dados da origem;
5. executa `VACUUM INTO`;
6. valida `quick_check` e `integrity_check` do backup;
7. compara o fingerprint da cópia com a origem;
8. devolve manifesto com caminho, bytes, checksum, versão, contagem de tabelas e fingerprint de origem.

`baseline_product_schema_after_backup` revalida o checksum/tamanho do arquivo e compara novamente os fingerprints da origem e da cópia antes de registrar a baseline.

### Limites que precisam ser resolvidos

- `backup_verified` recebe uma conexão aberta pelo chamador. Como executa `wal_checkpoint(FULL)`, não pode ser tratado como uma operação sobre uma conexão estritamente read-only. O chamador precisa fornecer conexão com capacidade de checkpoint e posse exclusiva/lease do escritor. O comentário de `Cargo.toml` que descrevia a origem como “sempre read-only” foi corrigido na branch.
- O fingerprint usa FNV-1a 64, adequado para detectar divergência acidental, não para provar autenticidade contra adulteração.
- A leitura de linhas não normaliza a ordem para tabelas `WITHOUT ROWID`; o próprio código documenta essa limitação.
- O backup cobre um arquivo SQLite, não empacota automaticamente workspaces, Markdown, Chroma, artefatos, mídia ou segredos.
- O backup precisa ser executado sem concorrência de outro escritor. A comparação de fingerprints ajuda a detectar mudança, mas não substitui o lease.
- A rotina de backup deve garantir limpeza segura de uma cópia incompleta após falha, sem tocar na origem.

A implementação histórica TypeScript fazia `wal_checkpoint(PASSIVE)`, `VACUUM INTO` e `quick_check(1)`. A implementação Rust acrescenta checkpoint FULL, `integrity_check` e comparação de fingerprints, mas ainda precisa de validação em testes isolados.

## 7. Proteção contra corrupção

A quarentena Rust está restrita a testes/feature `test-writable`:

- tenta abrir e executar `quick_check`;
- se houver corrupção e sidecars, move WAL/SHM para quarentena;
- tenta novamente;
- se continuar corrompido, move banco e sidecars;
- recria banco vazio somente após a quarentena completa;
- se um rename falhar, tenta restaurar os arquivos já movidos;
- se a restauração falhar, retorna erro detalhado e não apaga o original.

Isso é mais seguro que o fluxo histórico TypeScript, cujo `quarantineFiles` tentava remover o arquivo original se o rename falhasse. A quarentena não deve ser habilitada em produção sem um procedimento de recuperação aprovado e backup/restauração testados.

## 8. Validação final obrigatória

1. Executar fixtures para banco novo, legado v5, ledger histórico v12, baseline múltipla, banco parcialmente migrado, schema incompleto e versão futura.
2. Comparar checksums SHA-256 v1–v12 byte a byte com o registro TypeScript histórico.
3. Validar backup, checkpoint WAL, rollback, falha de lease e preservação dos dados em cenários concorrentes.
4. Executar `cargo fmt --check`, `cargo test --workspace` e `cargo clippy --workspace --all-targets`.
5. Executar testes Python do RAG e validar backup/restauração do `brain_rag.db`.
6. Testar inicialização e migração em Windows e Linux com cópias isoladas dos bancos.
7. Documentar procedimento de backup/restauração do Chroma com o worker parado.
8. Só depois liberar o runtime nativo para uso real; os writers de domínio continuam desligados até paridade funcional.

## 9. Correções estáticas realizadas durante o inventário

1. O runner genérico `run_migrations` estava validando a tabela v13 específica do produto. Isso tornava o runner genérico incompatível com migrações independentes. A validação foi movida para `run_product_migrations`, onde pertence.
2. O ledger TypeScript histórico declara `applied_at TEXT NOT NULL` sem valor default. As inserções Rust omitiam essa coluna e falhariam ao acrescentar migrações a esse ledger. As inserções Rust agora informam `applied_at` explicitamente; foi adicionado teste para o formato legado do ledger.
3. O comentário do `Cargo.toml` foi corrigido para documentar que `backup_verified` exige conexão com capacidade de checkpoint WAL e lease exclusivo.

Essas correções foram verificadas estaticamente por leitura do diff/arquivo. Os testes adicionados não foram executados.

## 10. Implementação da cadeia completa (30/12/2026)

### Banco principal brain.db

- O reconhecimento de schema v1–v5 foi portado para Rust com inspeção de tabelas, índices, triggers e colunas.
- A adoção de banco legado agora gera múltiplas linhas `baseline` com os checksums SHA-256 originais das migrações reconhecidas, em vez de uma única linha com fingerprint FNV.
- O runner reconhece o ledger histórico TypeScript, valida nome e checksum em registros `applied` e `baseline`, aceita `user_version=5` com ledger até v12 e atualiza `user_version` para v13 somente ao final da transação.
- Migrações pendentes são determinadas por versão registrada individualmente, não por comparação apenas com o maior número do ledger.
- O bootstrap `migrate_product_database_at_path` adquire o lease global Rust, abre o banco em modo gravável, cria backup verificado antes de baseline/migrações, aplica v1–v13 e libera o lease. Falha de lease, backup, checksum ou schema interrompe o startup.
- O runtime Tauri nativo passa `CALMON_SQLITE_AUTO_MIGRATE=1`; a migração ocorre antes da abertura read-only do Axum. No startup manual, banco ausente é criado e migrado automaticamente na primeira execução; bancos existentes só migram com a flag. Writers de domínio continuam desligados.

### Workspaces

- Foi criado um migrador v1 para cada `workspaces/<slug>/state.db`.
- Reconhece tabelas, colunas, FTS5 e índices. Banco legado sem versão recebe backup verificado antes da adoção; schema incompleto/futuro é recusado.
- Novos workspaces recebem `PRAGMA user_version=1`; a abertura gravável recusa bancos existentes não adotados.
- A rotina é executada sob o mesmo lease global, depois do banco principal. Os arquivos Markdown permanecem intactos.

### Python RAG

- O banco `brain_rag.db` recebeu schema version 1 via `PRAGMA user_version`.
- O worker cria backup com SQLite Online Backup API antes de adotar banco legado; valida quick_check, integrity_check e schema da cópia.
- Schema parcial ou versão futura é recusado sem alteração.
- A migração é disparada no startup do Worker Python, sem inicializar o ChromaDB.

### ChromaDB

- Não foi criado migrador próprio: o ChromaDB mantém suas migrações internas e deve ser aberto pela versão de biblioteca empacotada.
- Backup/restauração do diretório `chroma/` exige worker parado e cópia integral coordenada. Não copiar seus arquivos enquanto houver escrita.

## 11. Estado desta etapa

- Implementação estrutural dos migradores: concluída estaticamente para brain.db v1–v13, workspaces v1 e Python RAG v1.
- Bootstrap Rust integrado ao startup Tauri nativo; o launcher define `CALMON_SQLITE_AUTO_MIGRATE=1`.
- Banco real do usuário: não acessado.
- Migrações executadas nesta sessão: nenhuma.
- Backup real do usuário criado nesta sessão: nenhum.
- Runtime Axum continua read-only depois do bootstrap; writers de domínio continuam desativados.
- Testes, build, `cargo fmt` e `cargo clippy`: ainda não executados.
- Bloqueio restante: validação final dos checksums, testes de integridade/rollback/concorrência e smoke tests Windows/Linux. Não considerar liberado antes dessa validação.
