# 9c · Automação & Manutenção

**Camada:** L4 (Borda) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo · **É usado por:** 10 Shell.
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Cuidar do tempo e da casa: agendador, tarefas, backups, retenção e manutenção. |
| **Fronteira** | Não executa workflow (4b), não aprova (9a) e não mede (9b). Dispara e mantém. |
| **API pública** | `/scheduler/*` (hoje no `brainRouter`), `/tasks/*` (hoje no `chatRouter`), rotas de backup/bundle em `systemRouter`; `channelsAndScheduler`; no Rust parte de `system.rs`. |
| **Dados** | `scheduled_jobs`, `app_tasks`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `schedule.triggered`, `backup.completed`, `retention.cleaned`. Consome `run.finished` (para marcar job). |
| **Dependências** | 1 Núcleo. |
| **Pronto** | Job persistente com retomada; tick idempotente; backup/restore testado; tarefa escopada por dono; retenção rodando. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-AUT-*) | rascunho |
| [`node.md`](./node.md) | Express: scheduler, tasks, backup | rascunho |
| [`rust.md`](./rust.md) | parte de system/backup no Rust | rascunho |
| [`dados.md`](./dados.md) | 2 tabelas | rascunho |
| [`frontend.md`](./frontend.md) | features tasks/ops/storage | rascunho |
| [`contratos.md`](./contratos.md) | `contract:axum:system*` | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- **9c é dono do tempo; 4b é dono da execução.** `schedule.triggered` dispara, não executa.
- `app_tasks` fica aqui por enquanto; se for produto de usuário, vira módulo próprio.
