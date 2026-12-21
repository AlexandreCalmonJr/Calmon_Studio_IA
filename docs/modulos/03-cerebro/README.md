# 3 · Cérebro & Conhecimento

**Camada:** L1 (Runtime de IA) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo · **É usado por:** 2 Chat, 4a Agentes, 6 Estúdios, 7 Dev, 8 Integrações.
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Guardar e recuperar memória e conhecimento: busca híbrida FTS5 + vetores, memória Markdown editável, RAG, notebooks e MCP. |
| **Fronteira** | Não conversa com o usuário, não decide política de agente, não guarda chave de provedor e não calcula modelo. Só indexa, busca e entrega contexto. |
| **API pública** | `brainRouter` (`/api/v1/brain/*`), `knowledgeRouter` (`/knowledge/*`), `ontologyRouter` (`/ontology/*`), `notebooksRouter` (`/notebooks/*`); `workspaceMemoryStore`; `pythonWorkerBridge`/`pythonWorkerHttpClient`; `sessionLaneQueue`; `mcpSupervisor` (registro); no Rust `brain.rs`, `knowledge.rs`, `notebooks.rs`, `workspace_memory.rs`, `workspace_registry.rs`; ponte Python em `calmon-services`. |
| **Dados** | `memory_entries`, `markdown_memory_files`, `memory_chunks`, `memory_embeddings`, `knowledge_documents`, `agent_workspaces`, `mcp_servers`, `mcp_tool_logs`, `session_lane_jobs`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `memory.indexed`, `rag.query.completed`, `mcp.server.status`. Consome `model.catalog.updated` (embedding disponível). |
| **Dependências** | 1 Núcleo apenas. |
| **Pronto** | Equivalência da busca híbrida Node × Rust; ponte stdio do worker Python coberta por contrato; MCP discover/invoke migrados; lease de escrita do domínio `brain` fechado; contratos de `knowledge` e `notebooks` em `paridade` por 72 h. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras de negócio (RN-CER-*) | rascunho |
| [`node.md`](./node.md) | Express: brain, knowledge, ontology, notebooks, MCP, ponte Python | rascunho |
| [`rust.md`](./rust.md) | `calmon-storage` de brain/knowledge/notebooks/workspace + rotas Axum | rascunho |
| [`dados.md`](./dados.md) | 9 tabelas, FTS5, vetores, repositórios, lane queue | rascunho |
| [`frontend.md`](./frontend.md) | features brain/knowledge/notebooks + clientes de API | rascunho |
| [`contratos.md`](./contratos.md) | `contract:axum/sqlite/rust-writes` de brain, knowledge e notebooks | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- **Embedding**: o 5 calcula, o 3 persiste em `memory_embeddings`. O Cérebro não duplica cliente de modelo.
- **MCP**: registro e log (`mcp_servers`, `mcp_tool_logs`) são do 3; a invocação durante um run é do 4a.
- **Notebooks**: índice/conteúdo no 3; UI no 6.
- **`intelligenceRouter` não é do Cérebro**: suas rotas são relatório executivo, ROI e dívida técnica → pertence ao 9b. Só o `ontologyRouter` (status/extract) fica aqui.

## Aberto

- O `brainRouter` hoje também serve rotas de outros módulos (agendador, canais, sandbox, backups, diagnóstico). O corte precisa acontecer antes de declarar a fronteira fechada.
- Dimensões de embedding divergentes nos fallbacks: 128d (`vector_store`) × 384d (`voice_sidecar`).
- Reingestão não remove vetores antigos.
