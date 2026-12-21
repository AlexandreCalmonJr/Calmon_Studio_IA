# Cérebro · Regras de negócio

Extraídas do código e dos testes em 2026-12-21. ID: `RN-CER-<n>`.

## Memória & RAG

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CER-001 | Memória é escopada por dono | Leitura/escrita de memória → filtrada pelo `ownerUserId` da sessão | `server/brain/workspaceMemoryStore.ts`, `server/state/serverState.ts` | `workspaceOwnerScope.test.ts`, `ownerScope.test.ts` | implementada · testada |
| RN-CER-002 | Memória Markdown confinada ao workspace | Caminho de `MEMORY.md`/`SOUL.md` fora da pasta do agente → recusado | `server/brain/agentWorkspacePaths.ts` | `agentWorkspacePaths.test.ts` | implementada · testada |
| RN-CER-003 | Busca híbrida: lexical (FTS5 BM25) + semântica (vetores) | Consulta → resultados combinados, com paginação e projeção de coluna | `workspaceMemoryStore.ts`, `projectSemanticRag.ts` | `projectSemanticRag.test.ts`, `queryProjectionPagination.test.ts` | implementada · testada |
| RN-CER-004 | Retenção apaga memória vencida | Job de limpeza → remove entradas além da retenção | `server/brain/retentionCleanup.ts` | `retentionCleanup.test.ts` | implementada · testada |
| RN-CER-005 | Leitura pesada não bloqueia o servidor | Consulta grande → executada pelo worker SQLite assíncrono | `server/brain/sqliteAsyncWorker.ts` | `sqliteAsyncWorker.test.ts` | implementada · testada |
| RN-CER-006 | Banco corrompido entra em quarentena e recupera | Abertura com corrupção → quarentena + recuperação versionada | `sqliteBrainSchema.ts`, `migrations/` | `sqliteBrainMigrations.test.ts` | implementada · testada |

## Conhecimento & notebooks

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CER-007 | Ingestão de documento passa por extração segura | Upload/index-folder → extrai texto, valida URL pública e tipo | `server/notebooks/notebookEngine.ts`, `knowledgeRouter` | `notebookEngine.test.ts` | implementada · testada |
| RN-CER-008 | Índice de conhecimento é por dono e por workspace | Busca em `/knowledge/search` → só documentos do dono | `knowledgeRouter`, repositórios do cérebro | `contract:sqlite:knowledge` | implementada · prova de contrato |
| RN-CER-009 | Ontologia só extrai de fonte existente | `POST /ontology/extract` sem fonte → erro | `server/routes/ontologyRouter.ts` | `ontologyRouter.test.ts` | implementada · testada |

## MCP & lanes

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CER-010 | MCP: servidor precisa de aprovação | `discover`/`invoke` em servidor não aprovado → recusa | `server/infra/mcpSupervisor.ts`, `brainRouter` (`/mcp/servers/:id/approval`) | `infraAdapters.test.ts` | implementada · prova parcial |
| RN-CER-011 | Toda chamada MCP é registrada | Invocação de ferramenta → linha em `mcp_tool_logs` | `repos/workspaceMcpRepo.ts` | `sqliteBrainStore.test.ts` | implementada · prova parcial |
| RN-CER-012 | Fila serial por sessão | Dois jobs na mesma sessão → executam em série, nunca em paralelo | `server/brain/sessionLaneQueue.ts` | `polyglotBrain.test.ts` | implementada · testada |

## Ponte Python

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CER-013 | Endpoint do worker é resolvido, nunca fixo | Chamada ao worker → URL local ou remota resolvida por config | `server/python_sidecar/workerEndpoint.ts`, `pythonWorkerHttpClient.ts` | `polyglotBrain.test.ts` | implementada · testada |

## Dívidas expostas

- RN-CER-010/011 têm prova parcial (não há teste de recusa por servidor não aprovado).
- Reingestão não remove vetores antigos; dimensões de fallback divergem (128d × 384d).
