# Chat & Assistente · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite de chat, assistant e maestro. |
| **Dono / arquivos** | `scripts/contract/`; OpenAPI em `docs/openapi/node.json`. |
| **Entradas/saídas** | `pass`/`fail` por rota comparada nos dois runtimes. |
| **Depende de / é consumido por** | Runtimes do 2. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

## Scripts

| Script | Cobre |
|---|---|
| `contract:axum:chat` | rotas de chat/stream/sessões/runs |
| `contract:sqlite:chat` | leitura SQLite equivalente |
| `contract:rust-writes:chat` | escrita Rust sob lease |
| `contract:axum:assistant` | assistente, intents, Live, mobile |
| `contract:sqlite:assistant` | leitura SQLite do assistente |
| `contract:rust-writes:assistant` | escrita Rust do assistente |
| `contract:axum:maestro` | playbooks e roteamento |
| `contract:sqlite:maestro` | leitura SQLite do maestro |
| `contract:rust-writes:maestro` | escrita Rust do maestro |

## Flags

`CALMON_USE_AXUM` · `CALMON_RUST_WRITES` (chat, assistant) · `CALMON_RUST_ASSISTANT_LOOP` · `ASSISTANT_EXTERNAL_TOOLS` · `ASSISTANT_CMD_LIMIT_PER_MIN` · `ASSISTANT_STREAM_LIMIT_PER_MIN` · `ASSISTANT_MAX_CONCURRENT_STREAMS` · `COMPANION_TOKEN_TTL_DAYS`.

## Aberto

- O `axum-chat.mjs` ainda trata rotas migradas como adiadas — precisa ser atualizado para valer como contrato.


## Atualização — contratos Rust nativos (30/12/2026)

- O caminho Live textual compartilha o executor de `POST /assistant/command`; não existe mais fallback HTTP para `/api/v1/assistant/intent` no Express.
- IA Studio e Live usam o dispatcher determinístico comum antes da inferência.
- O SSE do Assistant mantém eventos de token/ferramenta; o Live encaminha a desambiguação Maestro.
- Os scripts de contrato existentes ainda não foram executados nesta etapa. Sua existência não prova equivalência.
- Persistência de approvals/undo/audit, envelope Live completo, runtime local air-gapped, conectores específicos e ACK desktop seguem pendentes; status global do módulo permanece PARCIAL.
