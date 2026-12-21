# Chat & Assistente · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 6 tabelas de conversa e o índice FTS5 de mensagens. |
| **Dono / arquivos** | `server/brain/models.ts` (DDL), `server/brain/repos/chatRepo.ts`, `server/state/statePersistence.ts`, migrações do Núcleo. |
| **Entradas/saídas** | Persistência de sessão/mensagem/pasta/prompt; busca textual por `chat_messages_fts`. |
| **Depende de / é consumido por** | Núcleo (schema e lease) / 4a (histórico de agente), 8 (canais), 10 (UI). |
| **Evidência de pronto** | `contract:sqlite:chat`, `chatHistoryPersistence.test.ts`. |
| **Status** | `paridade` parcial · SQLite WAL · 2026-12-21 |

## Tabelas

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `chat_sessions` | sessões de conversa | `repos/chatRepo.ts` |
| `chat_messages` | mensagens | `repos/chatRepo.ts` |
| `chat_folders` | organização de sessões | `repos/chatRepo.ts` |
| `prompt_templates` | biblioteca de prompts | `chatRouter` |
| `prompt_versions` | versões de prompt | `chatRouter` |
| `agent_conversation_history` | histórico de conversa de agente | runtime do assistente |

Objeto virtual: `chat_messages_fts` (FTS5) para `GET /chat/search`.

## Notas

- `run_artifacts`, `agent_runs` e `agent_run_steps` são do 4b, não daqui; o chat só referencia `run_id`.
- `app_tasks` é do 9c; `/tasks/*` está no `chatRouter`, mas os dados não são do 2.
