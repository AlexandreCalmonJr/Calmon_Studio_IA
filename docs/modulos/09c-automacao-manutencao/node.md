# Automação & Manutenção · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de agendador, tarefas, backup e retenção. |
| **Dono / arquivos** | `server/infra/channelsAndScheduler.ts`; `/scheduler/*` em `server/brain/brainRouter.ts`; `/tasks/*` em `server/routes/chatRouter.ts`; `/system/backup`, `/system/bundle*` em `server/routes/systemRouter.ts`; `server/brain/retentionCleanup.ts`. |
| **Entradas/saídas** | Agendar/ligar/rodar job, CRUD de tarefa, gerar backup/bundle, limpar retenção. |
| **Depende de / é consumido por** | 1 / 10 (exibe). |
| **Evidência de pronto** | `contract:axum:system`; `contract:axum:brain` (scheduler); `contract:sqlite:system`. |
| **Status** | `migrando` · 2026-12-21 |

## Notas

- O agendador e as tarefas estão fisicamente em routers de outros módulos (Cérebro e Chat): fronteira a corrigir.
