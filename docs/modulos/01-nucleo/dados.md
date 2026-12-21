# Núcleo · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As tabelas do kernel, o schema versionado e o lease de escrita. |
| **Dono / arquivos** | `server/brain/models.ts` (DDL), `sqliteBrainSchema.ts` (migrações e recuperação), `server/brain/migrations/`, `repos/authRepo.ts`, `repos/brainProfilesRepo.ts`, `server/state/statePersistence.ts`, `writer_lease.rs`. |
| **Entradas/saídas** | DDL + migração versionada; API de repositório para os demais módulos; lease para qualquer escritor. |
| **Depende de / é consumido por** | Nada / todos os módulos (todos usam o banco e o lease). |
| **Evidência de pronto** | `sqliteBrainMigrations.test.ts`, `sqliteBrainStore.test.ts`, `statePersistence.test.ts`, `contract:sqlite:security`. |
| **Status** | `paridade` · SQLite WAL é o banco padrão · 2026-12-21 |

## Tabelas do Núcleo

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `auth_users` | usuários e papéis (RBAC) | `repos/authRepo.ts` |
| `auth_sessions` | sessões persistentes (token, validade) | `repos/authRepo.ts` |
| `brain_identity` | identidade do cérebro/assistente | `sqliteBrainStore` |
| `brain_profiles` | perfis do cérebro | `repos/brainProfilesRepo.ts` |
| `app_state_snapshots` | estado da aplicação persistido | `server/state/statePersistence.ts` |

O banco tem 47 tabelas no total; cada módulo é dono das suas no seu próprio `dados.md`. Aqui só as 5 do kernel.

## Schema, migrações e lease

- Modo **WAL**; schema versionado em `sqliteBrainSchema.ts` com recuperação de corrupção e migrações em `server/brain/migrations/`.
- O Núcleo **coordena a ordem** das migrações; cada módulo é dono das suas tabelas.
- Escrita no banco exige o lease do ADR-008 (`writer.lock` + `writer.json`, epoch monotônico, heartbeat, stale em 10 s). No Rust, o banco é aberto em leitura e a escrita passa pela lease.

## Aberto

- `CALMON_SQLITE_PATH` não é lido pelo Node (só pelo `calmon-storage`).
- Definir se as migrações de todos os módulos ficam centralizadas em `sqliteBrainSchema.ts` ou em arquivo por módulo.
