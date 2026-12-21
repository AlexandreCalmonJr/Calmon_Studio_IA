# Automação & Manutenção · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 2 tabelas de agendamento e tarefa. |
| **Dono / arquivos** | `server/brain/models.ts`, `channelsAndScheduler.ts`, tarefas em `chatRouter`. |
| **Entradas/saídas** | Definição de job (horário, alvo, ligado) e tarefa do usuário. |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 4b (recebe disparo), 10 (exibe). |
| **Evidência de pronto** | `contract:sqlite:system`, `contract:sqlite:chat`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `scheduled_jobs` | jobs agendados | `channelsAndScheduler` |
| `app_tasks` | tarefas do usuário | `chatRouter` (`/tasks/*`) |

## Notas

- Backup não fica aqui: é arquivo em disco/storage, registrado pelo 9c.
