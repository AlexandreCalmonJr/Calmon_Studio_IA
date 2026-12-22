# 4b · Workflows & Execuções

**Camada:** L2 (Interação) · **Status:** rascunho acordado · **Depende de:** 1, 3, 5, 4a, 4c · **É usado por:** 7 Dev, 8 Integrações.
**Atualizado:** 2026-12-22

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Executar: workflow, run de agente, passo, checkpoint, retomada, cancelamento e artefato. É o motor do sistema. |
| **Fronteira** | Não define agente (4a), não decide permissão (4c), não conversa (2) e não agenda (9c). Executa o que foi autorizado. |
| **API pública** | `workflowsRouter` (`/workflows/*`, `/office/*`, `/artifacts/generate`); `durableRunEngine`; `repos/durableRunsRepo.ts`; no Rust `workflows.rs`, `durable_runs.rs`. |
| **Dados** | `workflows`, `workflow_runs`, `agent_runs`, `agent_run_steps`, `run_artifacts`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `run.started`, `run.step.appended`, `run.artifact.created`, `run.finished`, `approval.requested`. Consome `memory.indexed`, `model.catalog.updated`, `schedule.triggered`. |
| **Dependências** | 1, 3, 5, 4a, 4c. |
| **Pronto** | Run durável com retomada pós-queda; cancelamento efetivo; orçamento encerrando run; artefato com hash e dono; aprovação bloqueando passo; contrato de workflows em `paridade` por 72 h. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-EXE-*) | rascunho |
| [`node.md`](./node.md) | Express: workflows, durable run, artefatos | rascunho |
| [`rust.md`](./rust.md) | `workflows.rs`, `durable_runs.rs` | rascunho |
| [`dados.md`](./dados.md) | 5 tabelas | rascunho |
| [`frontend.md`](./frontend.md) | canvas de workflow, execuções | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de workflows | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- O 4b **pergunta ao 4c** antes de cada passo sensível; o 4c não executa nada.
- O 9c é dono do tempo; o 4b só reage a `schedule.triggered`.
- Artefato do run é do 4b; artefato de estúdio (`artifact_versions`) é do 6.
- O run de fluxo (`POST /workflows/:id/run`) grava `saved_workflows` (datas e `last_run_*` do fluxo), `workflow_runs` (corte 60), o espelho `workflows` e `brain_memories` pelo `persist_run` do repositório Rust. Como no Node, ele **não** cria `agent_runs`: o run durável de agente é do chat e do agendador, que envolvem a execução nos dois runtimes.
