# Automação & Manutenção · Regras de negócio

ID: `RN-AUT-<n>`. Atualizado 2026-12-21.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-AUT-001 | Job persiste e retoma | Reinício do servidor → job continua com o próximo horário | `channelsAndScheduler.ts`, `scheduled_jobs` | `contract:sqlite:system` | implementada · prova de contrato |
| RN-AUT-002 | Job só dispara | Horário do job → publica `schedule.triggered`; quem executa é o 4b | `scheduler` → `workflowsRouter` | `contract:axum:workflows` | implementada · prova parcial |
| RN-AUT-003 | Job tem toggle e run manual | `toggle` desliga; `run` dispara uma vez | `brainRouter` (`/scheduler/*`) | `contract:axum:brain` | implementada · prova de contrato |
| RN-AUT-004 | Tick é idempotente | Dois ticks no mesmo intervalo → um único disparo por job | `channelsAndScheduler.ts` | `contract:sqlite:system` | implementada · prova parcial |
| RN-AUT-005 | Backup é consistente e restaurável | `/system/backup` → arquivo consistente; restore validado | `systemRouter`, `backup` | `contract:axum:system` | implementada · prova de contrato |
| RN-AUT-006 | Tarefa é escopada por dono | Ler/apagar tarefa de outro → recusa; `purge` só apaga as do dono | `chatRouter` (`/tasks/*`), `app_tasks` | `contract:sqlite:chat` | implementada · prova de contrato |
| RN-AUT-007 | Retenção é programada | Dado além da retenção → limpo por job | `retentionCleanup.ts` | `retentionCleanup.test.ts` | implementada · testada |

## Dívidas expostas

- RN-AUT-002/004 têm prova parcial; `scheduled_jobs` e `app_tasks` ainda são servidos por routers de outros módulos.
