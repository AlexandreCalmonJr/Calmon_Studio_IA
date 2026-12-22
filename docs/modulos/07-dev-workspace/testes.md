# Desenvolvimento & Workspace · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 7 e cobertura de cada `RN-DEV-*`. |
| **Dono / arquivos** | `server/infra/infraAdapters.test.ts`, testes inline de `workspace.rs`, `tests/e2e/`, scripts de contrato. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 7. |
| **Evidência de pronto** | Gates verdes; teste adversarial de escape no sandbox. |
| **Status** | `paridade` parcial · 2026-12-22 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/infra/infraAdapters.test.ts` | sandbox e adaptadores | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | workspace no Rust | parcial: `workspace_symbols_chama_o_worker_e_bloqueia_escape` PASS (2026-12-22) |
| `contract:axum|sqlite|rust-writes:workspace` | paridade | `axum` PASS (21/21 rotas, 0 adiadas); `sqlite`/`rust-writes` não repetidos nesta rodada |
| `npm run test:e2e` | fluxo da IDE no navegador | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-DEV-001 confinamento | `infraAdapters.test.ts` | parcial; falta teste de escape |
| RN-DEV-002 isolamento por usuário | `infraAdapters.test.ts` | parcial |
| RN-DEV-003 driver | `infraAdapters.test.ts` | — |
| RN-DEV-004 escopo por dono | `contract:axum:workspace` | prova de contrato |
| RN-DEV-005 normalização de caminho | `cargo test` (`workspace_symbols_chama_o_worker_e_bloqueia_escape`), `contract:axum:workspace` | testada no Rust |
| RN-DEV-006 checkpoint | `contract:rust-writes:workspace` | prova de contrato |
| RN-DEV-007 export ZIP | `contract:axum:workspace` (entradas e conteúdo nos 3 backends) | prova de contrato |
| RN-DEV-008 git por projeto | `contract:sqlite:workspace` | prova de contrato |
| RN-DEV-009 IDE apply/restore | `contract:rust-writes:workspace` | prova de contrato |
| RN-DEV-010 histórico próprio | `contract:sqlite:workspace` | prova de contrato |
| RN-DEV-011 timeout | `infraAdapters.test.ts` | parcial |

## Notas

- `export-zip`: o `contract:axum:workspace` compara as entradas e o conteúdo do ZIP nos 3 backends (Express sem proxy × Express com proxy × Axum); os bytes diferem entre o JSZip do Node e o escritor armazenado do Rust.
- `open-root`, `open-folder` e `open-code` respondem `web_mode` estático; a abertura real no SO é do 11 Runtime do SO.
- Confinamento: `resolve_workspace_path` normaliza `.`/`..` como o `path.resolve` do Node. `std::path::absolute` preservava `..` e permitia escape (`<root>/../fora` ainda "começa com" `<root>`); o teste `workspace_symbols_chama_o_worker_e_bloqueia_escape` prova o 403 para `../fora`.
