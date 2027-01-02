# Backend Atual: Rust/Axum (`src-rust/crates/calmon-api`)

> **Atualização P0 (arquitetura 4.0):** o backend Node/Express (`server.ts`, `server/**`, `config/tsconfig.server.json`) foi removido da árvore ativa. Não existe mais servidor Express operacional nem fallback Node. O backend único é o binário Rust/Axum `calmon-api`, iniciado pelo shell Tauri 2 (Wry) em produção e por `npm run axum:dev` em desenvolvimento. Node.js permanece apenas como ferramenta de build do frontend (Vite/TypeScript).

## 1. Entrypoint e configuração

| Arquivo | Responsabilidade |
| :--- | :--- |
| `src-tauri/src/commands/backend.rs` | Inicializa exclusivamente o Axum local (dev) ou o externalBin `calmon-api` empacotado (produção). |
| `src-tauri/src/runtime/sidecar.rs` | Resolve o binário `calmon-api`, prepara segredos/ambiente, supervisiona o processo Axum e seu encerramento. |
| `src-rust/crates/calmon-api/src/main.rs` | Entrypoint do servidor HTTP: migração SQLite opt-in, SQLite read-only, supervisores Python/lanes e bind loopback. |
| `src-tauri/tauri.conf.json` | Empacota frontend (`dist/`), externalBin `calmon-api` e recursos Python/blueprints (sem `server.mjs`/Node). |
| `package.json` | Scripts de build, testes, lint, E2E e empacotamento desktop; dependências apenas de frontend/ferramentas. |

## 2. Rotas HTTP (`/api/v1/*`) e WebSocket (`/ws`)

Os roteadores ficam em `src-rust/crates/calmon-api/src/routes/` e no frontdoor em
`src-rust/crates/calmon-api/src/frontdoor/`. O contrato de integração real
(health, autenticação, SQLite, erros e encerramento) é verificado por
`npm run contract:axum:smoke` (`scripts/axum-integration-smoke.mjs`) e pela suíte
Rust (`cargo test --manifest-path src-rust/Cargo.toml -p calmon-api -p calmon-storage`).

Domínios atendidos pelo Axum: autenticação/sessões, sistema, chat/streaming SSE,
agentes/skills, modelos/cofre/híbridos, workspace, packs, knowledge/RAG,
integrações, workflows, segurança/aprovações, voz/assistente, maestro,
notebooks, estúdios/extensões, mídia, controle remoto, sync, cérebro/SQLite,
frontdoor WebSocket e control plane.

## 3. Persistência e runtime

| Componente | Responsabilidade |
| :--- | :--- |
| `src-rust/crates/calmon-storage` | SQLite (schema/migrações), cofre criptográfico, repositórios por domínio, workspace registry e leases de escrita (`WriterCoordinator`). |
| `src-rust/crates/calmon-api/src/writer.rs` | Escritores por domínio habilitados por `CALMON_RUST_WRITES`, com lease exclusivo e conexão gravável curta. |
| `src-rust/crates/calmon-api/src/control_plane` | Sessões, maestro, live/WebSocket, aprovações, timelines e supervisão do worker Python. |
| `services/python-worker` | Worker Python para IA/RAG/voz/processamento especializado, supervisionado pelo Axum. |
| `frontend-server/` | Frontend React/TypeScript oficial (Vite), consumido pelo Tauri e pelo proxy de desenvolvimento. |

## 4. Testes e contratos

| Comando | Cobertura |
| :--- | :--- |
| `npm run axum:test` | Testes Rust de todas as crates (`calmon-storage`, `calmon-api`, etc.). |
| `npm run contract:axum:smoke` | Integração HTTP real contra o binário Axum: health, auth, 401/404, escrita e persistência SQLite entre reinícios. |
| `npm run contract:gen` / `contract:check` | Contrato OpenAPI do worker Python. |
| `npm run test:e2e` | Playwright sobe o Axum real + Vite (proxy `/api`) e valida o frontend. |
| `npm test --prefix` / `npm run test:services` | Testes do frontend e utilitários TypeScript. |

## 5. Histórico removido no P0

Foram removidos: `server.ts`, árvore `server/**` (nunca versionada nesta fase),
`config/tsconfig.server.json`, `Dockerfile`, `docker-compose.yml`, scripts de
paridade Express×Axum (`scripts/contract/*`, `contract-gen` Node, audits/bench
Node), `src-tauri/resources/server.mjs`, externalBin `calmon-node` e as
dependências `express`, `pg`, `tsx`-server-only, `@types/express`, `@types/pg`.
Os documentos em `docs/modulos/**/contratos.md` e `docs/referencia/**` que citam
`server.ts` são registros históricos da migração, não a arquitetura vigente.
