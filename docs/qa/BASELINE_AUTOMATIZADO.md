# Baseline automatizado

> Snapshot de verificação antes do beta. Repita a cada ciclo de release.

- **Data:** 2026-12-26
- **Commit:** `bfe4328`
- **Ambiente:** Windows (win32) · Node v26.15.0 · npm 11.21.3 · Rust/Cargo 1.100.1 · Python 3.12.16 (`.venv`)

## Resultado

| Comando | Resultado | Detalhe |
|---|---|---|
| `npm run contract:check` | ✅ Passou | Contrato em dia: 24 rotas / 32 schemas (Rust) e 32 rotas / 23 schemas (Node OpenAPI) |
| `npm run typecheck` | ✅ Passou | `tsc --noEmit`, sem erros |
| `npm run test:python` | ✅ Passou | **70 passed** em 23 s · 1 warning de depreciação (`starlette/testclient` → `anyio.BlockingPortal`) |
| `npm run axum:test` | ✅ Passou | **1675 passed, 0 failed, 1 ignored** (`cargo test --workspace`; inclui testes novos de fallback do frontdoor/FIND-09) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | ✅ Passou | **84 passed, 0 failed** (env do launcher frontdoor + regressões do shell) |

### Rust — detalhe por binário

| Binário | Resultado |
|---|---|
| `calmon-api` (lib) | 1360 passed |
| `calmon-contracts` | 26 passed |
| `calmon-services` | 18 passed |
| `calmon-services` · `openai_streaming` | 12 passed |
| `calmon-services` · `tool_loop` | 9 passed |
| `calmon-storage` | 250 passed |
| Doc-tests | 1 passed · 1 ignored |
| `calmon-desktop` (Tauri lib) | 84 passed |

## Observações

1. **`npm` no PowerShell:** o `npm.ps1` é bloqueado pela política de execução do Windows. Use `npm.cmd` (ou `cmd /c npm ...`).
2. **Warnings de compilação (Rust, não fatais):**
   - `routes/voice.rs:4074` — variável `expected` não usada.
   - `routes/intelligence.rs:1198` — campo `body` nunca lido.
   - `routes/models.rs:4730` — campo `restore` nunca lido.
3. **Warning de depreciação no worker:** `anyio.abc.BlockingPortal` via `starlette/testclient`. Não afeta o resultado.
4. **Testes do shell Tauri:** o build script exige `src-tauri/resources/{server.mjs,python,services/python-worker}` (gitignored). O worker foi copiado de `services/python-worker/app` apenas para satisfazer o recurso de build local; o bundle real continua sendo preparado por `npm run desktop:tauri:prepare-sidecar`.

## Leitura

O baseline automatizado está **verde**. Isso cobre a camada de contratos, tipos, worker Python e a suíte Rust (incluindo orquestração, chat, storage, voz, workflows, writer lease e o fallback do frontdoor FIND-09) mais os testes do shell Tauri. O próximo passo é o **gate de beta (20 casos)** em máquina limpa, que cobre o que só o app real mostra: instalação, WebView, abertura, backend, primeiro uso, permissões e persistência entre reinícios.
