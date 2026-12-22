# Workflows & Execuções · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 4b e cobertura de cada `RN-EXE-*`. |
| **Dono / arquivos** | Testes de `calmon-storage` (`durable_runs.rs`, `workflows.rs`), testes de `calmon-api` (`routes/workflows.rs`, `routes/brain.rs`) e scripts de contrato; a suíte unitária dedicada de workflow no Node ainda não existe. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 4b. |
| **Evidência de pronto** | Gates verdes; suíte unitária de workflow criada. |
| **Status** | `paridade` parcial · 2026-12-22 |

| Comando | Cobre | Status |
|---|---|---|
| `cargo test -p calmon-api --manifest-path src-rust/Cargo.toml workflow` | rotas de workflow, run/cancel e run durável do agendador (`agent_runs`) | PASS (33 testes, 2026-12-22) |
| `cargo test -p calmon-storage workflows` | persistência do run (`persist_run`) e do CRUD no storage | PASS (16 testes, 2026-12-22) |
| `contract:axum:workflows` | rotas de workflow (10 migradas, 401/403, cancel 200, `?limit=`) | PASS (2026-12-22) |
| `contract:sqlite:workflows` | equivalência SQLite do CRUD + run/cancel (11 cenários) | PASS (2026-12-22) |
| `contract:rust-writes:workflows` | escrita Rust sob lease (CRUD + run via Axum) | PASS (2026-12-22) |
| `contract:axum:control-plane` | aprovação de passo | não repetido nesta rodada |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-EXE-001 run durável | `cargo test` (`durable_runs.rs`), `contract:axum:chat` (runs) | sem teste Node dedicado |
| RN-EXE-002 passos registrados | `cargo test` (chat e agendador), `contract:axum:chat` | prova de contrato |
| RN-EXE-003 cancelamento | `contract:axum:workflows`, `contract:sqlite:workflows` (run cancelado) | prova de contrato |
| RN-EXE-004 orçamento | `iterationBudget.test.ts` (4a) | testa o limite, não o run |
| RN-EXE-005 agente válido | `contract:axum:workflows` | prova de contrato |
| RN-EXE-006 lease | `contract:rust-writes:workflows` | prova de contrato |
| RN-EXE-007 artefato com dono | `contract:axum:workflows`, `:chat` | prova de contrato |
| RN-EXE-008 disparo pelo 9c | `contract:axum:workflows`, `cargo test` (tick do agendador) | parcial |
| RN-EXE-009 aprovação | `contract:axum:control-plane` | prova de contrato |
| RN-EXE-010 persistência do run de fluxo | `contract:sqlite:workflows` (11 cenários) | prova de contrato |

## Notas

- O `contract:sqlite:workflows` executa o `executeSavedWorkflow` real do Node
  (nós determinísticos, sem IA) e passa o run, as memórias e o `finished_at`
  verbatim para o `persistRun` do example Rust, que chama o mesmo
  `WorkflowsRepository::persist_run` da rota. Por isso o dump compara exatos
  `started_at`/`finished_at`/`duration_ms`/ids de run e memória; só o
  `updated_at` real da coluna de `app_state_snapshots` é normalizado.
- O cancelamento é exercitado de verdade: o store do Node pede
  `requestWorkflowCancellation` ao gravar a memória do nó, o run para no nó
  seguinte e persiste `status: "error"`.
- A tabela legada `workflow_runs` não tem escritor em nenhum dos runtimes: os
  runs vivem no namespace `workflow_runs` de `app_state_snapshots`.
