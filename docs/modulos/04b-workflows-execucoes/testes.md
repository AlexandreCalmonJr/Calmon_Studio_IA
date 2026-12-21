# Workflows & Execuções · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 4b e cobertura de cada `RN-EXE-*`. |
| **Dono / arquivos** | Testes de `calmon-storage` (`durable_runs.rs`), scripts de contrato; a suíte unitária dedicada de workflow no Node ainda não existe. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 4b. |
| **Evidência de pronto** | Gates verdes; suíte unitária de workflow criada. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `cargo test --manifest-path src-rust/Cargo.toml` | run durável no storage | — |
| `contract:axum:workflows` | rotas de workflow | — |
| `contract:sqlite:workflows` | leitura SQLite | — |
| `contract:rust-writes:workflows` | escrita Rust | — |
| `contract:axum:control-plane` | aprovação de passo | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-EXE-001 run durável | testes de storage | sem teste Node dedicado |
| RN-EXE-002 passos registrados | `contract:sqlite:workflows` | prova de contrato |
| RN-EXE-003 cancelamento | `contract:axum:workflows` | prova de contrato |
| RN-EXE-004 orçamento | `iterationBudget.test.ts` (4a) | testa o limite, não o run |
| RN-EXE-005 agente válido | `contract:axum:workflows` | prova de contrato |
| RN-EXE-006 lease | `contract:rust-writes:workflows` | prova de contrato |
| RN-EXE-007 artefato com dono | `contract:axum:workflows`, `:chat` | prova de contrato |
| RN-EXE-008 disparo pelo 9c | `contract:axum:workflows` | parcial |
| RN-EXE-009 aprovação | `contract:axum:control-plane` | prova de contrato |
