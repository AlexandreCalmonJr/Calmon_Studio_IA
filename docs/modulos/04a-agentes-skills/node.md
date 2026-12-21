# Agentes & Skills · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de agentes, skills e packs, mais o runtime de definição do agente. |
| **Dono / arquivos** | `server/routes/{agentsRouter,skillsRouter,packsRouter}.ts`; `server/agents/` (runtime, tool loop, policy, budget, kill switch, skill activation, package prompt, blueprints); `repos/{agentsRepo,packsRepo}.ts`; `scripts/agent-blueprints/`. |
| **Entradas/saídas** | `/agents` (CRUD, cores, config, skills, versões, rollback, memórias, pacote, referências, export), `/agent-routes/*`, `/skills/*` (CRUD, toggle, assign), `/packs/*` (catálogo, updates, install) e `/admin/packs/*`. |
| **Depende de / é consumido por** | 1, 3, 5 / 4b, 7, 8. |
| **Evidência de pronto** | `npm run test:agents`; `npm run audit:agents`; `contract:axum:agents`, `contract:axum:skills`, `contract:axum:packs`. |
| **Status** | `migrando` · agentes com escrita Rust sob flag · 2026-12-21 |

## Notas

- O runtime aqui **prepara** o turno (contexto, skills, política, orçamento); a execução do run é do 4b.
- `agentBlueprints.generated.ts` é artefato de `scripts/agent-blueprints/generate.ts` — não editar à mão.
