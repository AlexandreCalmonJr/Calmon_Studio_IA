# Núcleo · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar que o Núcleo se comporta igual em Node e Rust e que a borda não vaza. |
| **Dono / arquivos** | `scripts/contract/` (scripts abaixo), `docs/openapi/node.json` (gerado por `server/security/nodeOpenApi.ts`), flags de convivência lidas em `server.ts`. |
| **Entradas/saídas** | Cada script compara respostas Node × Axum × SQLite para um contrato; saída é `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Os dois runtimes / usado por todos os módulos que herdam o middleware. |
| **Evidência de pronto** | Todos os scripts abaixo em `pass` por 72 h de monitoramento. |
| **Status** | `migrando` · contratos existem, alguns ainda tratam rota migrada como adiada · 2026-12-21 |

## Scripts que cobrem o Núcleo

| Script | Cobre |
|---|---|
| `contract:axum:auth` | rotas de autenticação Node × Axum |
| `contract:axum:system` | rotas de system (base) |
| `contract:axum:system:health` | health do servidor |
| `contract:axum:system:session` | sessão/onboarding do sidecar |
| `contract:axum:frontdoor` | borda do proxy reverso |
| `contract:vault-crypto` | paridade da criptografia do cofre |
| `contract:sqlite:security` | leitura/escrita equivalente do domínio security |
| `contract:rust-writes:security` | escrita Rust sob lease no domínio security |

## Flags de convivência

`CALMON_USE_AXUM` · `CALMON_AXUM_FRONTDOOR` · `CALMON_RUST_WRITES` (inclui `auth` e `security`) · `SQLITE_DATA_DIR` (Node) · `CALMON_SQLITE_PATH` (Rust) · `calmon_VAULT_PIN`.

## Aberto

- O `axum-chat.mjs` ainda trata rotas migradas como adiadas (dívida do backend-map); verificar se algum script do Núcleo tem o mesmo problema.
- Definir o corte de `/system/*` entre Núcleo e 9b antes de fechar `contract:axum:system`.
