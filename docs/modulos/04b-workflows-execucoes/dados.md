# Workflows & Execuções · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 5 tabelas de workflow e execução. |
| **Dono / arquivos** | `server/brain/models.ts`, `repos/durableRunsRepo.ts`, `durableRunEngine.ts`. |
| **Entradas/saídas** | Definição de workflow, run, passo, artefato; consultas de histórico e retomada. |
| **Depende de / é consumido por** | Núcleo (schema/lease), 4a (definição de agente) / 2 (mostra run), 9b (métricas). |
| **Evidência de pronto** | `contract:sqlite:workflows`, `contract:sqlite:chat` (runs). |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `workflows` | definição do fluxo | `workflowsRouter` |
| `workflow_runs` | execuções do fluxo | `durableRunEngine` |
| `agent_runs` | execução de agente | `durableRunEngine` |
| `agent_run_steps` | passos de uma execução | `durableRunEngine` |
| `run_artifacts` | artefatos produzidos por run (com hash) | `durableRunEngine` + `storageAdapter` |

## Notas

- O binário do artefato fica no storage confinado (`SQLITE_DATA_DIR/artifacts`), não no banco; a tabela guarda o metadado e o hash.
- `scheduled_jobs` é do 9c; o run só recebe o disparo.
