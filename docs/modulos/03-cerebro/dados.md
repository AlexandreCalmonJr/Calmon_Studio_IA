# Cérebro · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 9 tabelas do Cérebro, incluindo FTS5 e vetores. |
| **Dono / arquivos** | `server/brain/models.ts` (DDL), `repos/workspaceMcpRepo.ts`, `workspaceMemoryStore.ts`, `sessionLaneQueue.ts`, `migrations/`. |
| **Entradas/saídas** | DDL e API de repositório para memória, conhecimento, MCP e lanes; índice FTS5 e vetores consultados pelo RAG. |
| **Depende de / é consumido por** | Núcleo (schema e lease) / 2, 4a, 6, 7, 8. |
| **Evidência de pronto** | `sqliteBrainStore.test.ts`, `projectSemanticRag.test.ts`, `contract:sqlite:brain`, `contract:sqlite:knowledge`. |
| **Status** | `paridade` parcial · SQLite WAL · 2026-12-21 |

## Tabelas do Cérebro

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `memory_entries` | memórias curtas por dono/workspace | `workspaceMemoryStore` |
| `markdown_memory_files` | `MEMORY.md` / `SOUL.md` editáveis | `workspaceMemoryStore` |
| `memory_chunks` | chunks indexados | pipeline de indexação |
| `memory_embeddings` | vetores dos chunks | pipeline de indexação (calcula no 5) |
| `knowledge_documents` | documentos da base de conhecimento | `knowledgeRouter` / engine |
| `agent_workspaces` | registro de workspace por agente | `workspace_registry` |
| `mcp_servers` | servidores MCP registrados e aprovação | `repos/workspaceMcpRepo.ts` |
| `mcp_tool_logs` | log de invocação de ferramenta MCP | `repos/workspaceMcpRepo.ts` |
| `session_lane_jobs` | fila serial por sessão | `sessionLaneQueue.ts` |

Objetos virtuais: `memory_chunks_fts` (FTS5, busca lexical BM25). `chat_messages_fts` é do módulo 2.

## Notas

- Fluxo do RAG: documento → chunk → embedding (5 calcula) → `memory_chunks` + `memory_embeddings` → busca híbrida → contexto para 2/4a.
- Dívidas: reingestão não remove vetores antigos; fallbacks de embedding com dimensões diferentes (128d × 384d); fila de jobs volátil (sem persistência/cancelamento).
