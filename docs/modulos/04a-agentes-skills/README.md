# 4a · Agentes & Skills

**Camada:** L2 (Interação) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo, 3 Cérebro, 5 Modelos · **É usado por:** 4b, 7 Dev, 8 Integrações.
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Definir o que um agente é e do que ele é capaz: persona, skills, referências, pacotes e configuração. |
| **Fronteira** | Não executa run, não guarda conversa, não decide política (4c) e não presta modelo (5). Define e empacota. |
| **API pública** | `agentsRouter` (`/agents/*`, `/agent-routes/*`), `skillsRouter` (`/skills/*`), `packsRouter` (`/packs/*`, `/admin/packs/*`); `agentRuntime`, `agentToolPolicy`, `contextBudget`; no Rust `agents.rs`, `skills.rs`, `packs.rs`. |
| **Dados** | `agents`, `skills`, `agent_skills`, `agent_references`, `agent_cores`, `installed_packs`, `custom_packs`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `agent.defined`, `agent.versioned`, `pack.installed`. Consome `memory.indexed`, `model.catalog.updated`. |
| **Dependências** | 1, 3, 5. |
| **Pronto** | Pacote de agente com hash e migração estáveis; política de ferramenta testada; blueprints gerados e auditados; contratos `agents`, `skills` e `packs` em `paridade` por 72 h. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-AG-*) | rascunho |
| [`node.md`](./node.md) | Express: agents/skills/packs + runtime | rascunho |
| [`rust.md`](./rust.md) | `agents.rs`, `skills.rs`, `packs.rs` | rascunho |
| [`dados.md`](./dados.md) | 7 tabelas | rascunho |
| [`frontend.md`](./frontend.md) | features agents/skills/store | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de agents/skills/packs | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- Packs são do 4a (pacotes de agente), não uma loja separada. Se a Loja crescer, vira módulo próprio.
- O 4a **não executa**; quem executa é o 4b, e quem autoriza é o 4c.

## Aberto

- `agent_conversation_history` ficou no 2; confirmar que o 4a não precisa dela.
- Blueprints de agente são gerados por `scripts/agent-blueprints/`; verificar se o artefato gerado entra no git ou no build.
