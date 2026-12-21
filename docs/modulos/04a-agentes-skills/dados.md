# Agentes & Skills · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 7 tabelas de definição de agente, skill e pack. |
| **Dono / arquivos** | `server/brain/models.ts`, `repos/{agentsRepo,packsRepo}.ts`, `agentPackagesMigration.ts`. |
| **Entradas/saídas** | Definição do agente, vínculo agente × skill, referências, núcleos e catálogo de packs. |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 4b (executa), 7 (coding agent), 8 (canais). |
| **Evidência de pronto** | `contract:sqlite:agents`, `contract:sqlite:packs`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `agents` | definição de cada agente (persona, config, versão) | `repos/agentsRepo.ts` |
| `skills` | catálogo de skills | `skillsRouter` |
| `agent_skills` | vínculo agente × skill | `agentsRouter` |
| `agent_references` | arquivos de referência do pacote | `agentsRouter` |
| `agent_cores` | núcleo/persona do agente | `agentsRouter` |
| `installed_packs` | packs instalados e versão | `repos/packsRepo.ts` |
| `custom_packs` | packs criados pelo usuário | `repos/packsRepo.ts` |

## Notas

- O pacote do agente combina linhas destas tabelas + arquivos SOUL/MEMORY/SKILL; o hash garante que a combinação não muda sem migração.
- `agent_runs` e `agent_run_steps` são do 4b.
