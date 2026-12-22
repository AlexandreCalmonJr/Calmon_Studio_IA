# Workflows & Execuções · Regras de negócio

ID: `RN-EXE-<n>`. Atualizado 2026-12-22.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-EXE-001 | Run é durável | Queda ou pausa → run retomado do último checkpoint, sem repetir passo concluído | `server/agents/durableRunEngine.ts`, `repos/durableRunsRepo.ts`, `calmon-storage/src/durable_runs.rs` | testes de `calmon-storage`, `contract:axum:chat` (runs) | implementada · prova de contrato |
| RN-EXE-002 | Todo passo é registrado | Execução de passo → linha em `agent_run_steps` (entrada, saída, status) | `durableRunEngine.ts`, `calmon-storage/src/durable_runs.rs` | `contract:axum:chat` (runs), testes de `calmon-storage` | implementada · prova de contrato |
| RN-EXE-003 | Cancelamento interrompe | `POST /workflows/:id/cancel` → run marcado e passo seguinte recusado; run persiste `status: error` | `workflowsRouter.ts`, `workflowRunner.ts`, `routes/workflows.rs` | `contract:axum:workflows`, `contract:sqlite:workflows` (cenário de cancel) | implementada · prova de contrato |
| RN-EXE-004 | Orçamento encerra o run | Iterações/tokens acima do limite → run finaliza com erro de orçamento | `iterationBudget.ts` (4a), `durableRunEngine.ts` | `iterationBudget.test.ts` | implementada · testada |
| RN-EXE-005 | Workflow exige agente válido | Workflow apontando agente inexistente → 400 antes de executar | `workflowsRouter.ts` | `contract:axum:workflows` | implementada · prova de contrato |
| RN-EXE-006 | Escrita sob lease | Escrita no domínio workflows → exige lease válido | `writer_lease.rs`, `durable_runs.rs`, `workflows.rs` | `contract:rust-writes:workflows` | implementada · prova de contrato |
| RN-EXE-007 | Artefato do run tem hash e dono | Artefato salvo → storage confinado com SHA-256; download só pelo dono | `storageAdapter`, `run_artifacts` | `contract:axum:workflows`, `contract:axum:chat` | implementada · prova de contrato |
| RN-EXE-008 | Agendador só dispara | `schedule.triggered` → o 4b decide o workflow; o 4b não lê o relógio | `scheduler` (9c) → `workflowsRouter` | `contract:axum:workflows`, `cargo test` (tick do agendador) | implementada · prova parcial |
| RN-EXE-009 | Aprovação bloqueia o passo | Passo sensível → `approval.requested`; só continua após decisão do 4c | `durableRunEngine.ts`, `control_plane` | `contract:axum:control-plane` | implementada · prova de contrato |
| RN-EXE-010 | Run de fluxo persiste como o Node | Fim da execução → fluxo com `last_run_at`/`last_run_status`, run no namespace `workflow_runs` (corte 60), espelho `workflows` e `brain_memories` (corte 300) numa transação | `workflowRunner.ts`, `calmon-storage/src/workflows.rs` (`persist_run`), `routes/workflows.rs` | `contract:sqlite:workflows` (11 cenários), `cargo test` | implementada · prova de contrato |

## Dívidas expostas

- Não há suíte unitária dedicada a workflow no Node; a garantia hoje é contrato + storage.
- RN-EXE-008 não tem teste de que o 4b não consulta o relógio diretamente.
- O run durável de agente (`agent_runs`/`agent_run_steps`) de um fluxo só existe quando a execução vem do agendador, como no Node; a rota manual grava o run do fluxo no snapshot, não um run de agente.
