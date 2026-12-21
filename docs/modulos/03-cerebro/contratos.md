# Cérebro · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite dos domínios brain, knowledge e notebooks. |
| **Dono / arquivos** | `scripts/contract/` (scripts abaixo); OpenAPI gerado em `docs/openapi/node.json`. |
| **Entradas/saídas** | Cada script compara o mesmo caso nos dois runtimes e reporta `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes Node e Rust do Cérebro. |
| **Evidência de pronto** | Todos os scripts em `pass` por 72 h de monitoramento. |
| **Status** | `migrando` · 2026-12-21 |

## Scripts que cobrem o Cérebro

| Script | Cobre |
|---|---|
| `contract:axum:brain` | rotas de memória, markdown, perfis, MCP, python |
| `contract:sqlite:brain` | equivalência de leitura SQLite do Cérebro |
| `contract:rust-writes:brain` | escrita Rust sob lease no domínio brain |
| `contract:axum:knowledge` | documentos, busca e indexação |
| `contract:sqlite:knowledge` | leitura SQLite do conhecimento |
| `contract:rust-writes:knowledge` | escrita Rust do conhecimento |
| `contract:axum:notebooks` | pastas, fontes, entregáveis, query |
| `contract:sqlite:notebooks` | leitura SQLite dos notebooks |
| `contract:rust-writes:notebooks` | escrita Rust dos notebooks |

## Flags

`CALMON_USE_AXUM` · `CALMON_RUST_WRITES` (brain, knowledge, notebooks) · `CALMON_RUST_ASSISTANT_LOOP` (não é do Cérebro, mas compartilha o runtime) · `PYTHON_WORKER_URL` (ponte) · `SQLITE_DATA_DIR` / `CALMON_SQLITE_PATH`.

## Aberto

- O `axum-chat.mjs` ainda trata rotas migradas como adiadas; verificar se algum script do Cérebro repete o problema.
