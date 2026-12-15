# ADR-009 — Consolidação da memória e do contexto

**Status:** Proposto · 2026-12-15
**Grupo:** Memória/contexto ([`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md), §"Sobreposições funcionais")
**Regra desta decisão:** nenhuma rota é removida antes de fachada publicada + confirmação do dono do contrato. Nenhuma migração de dados nesta fatia.

---

## 1. Contexto e evidência

O MAPA registra "5 stores distintos". A inspeção confirma **cinco stores de memória**, mais um cache semântico e um store de sumários de sessão. As superfícies não são equivalentes: mudam o escopo, a forma de persistência e o consumidor.

| Superfície | Declaração (arquivo:linha) | Store / persistência | Consumidor real |
|---|---|---|---|
| `/brain/memories` GET/POST, `/brain/memories/:id` PUT/DELETE, `/brain/distill` | `server/routes/knowledgeRouter.ts:229,258,327,350,297` | `serverState.brainMemories` (array em memória; persistido no namespace `brain_memories`, `server/state/statePersistence.ts:291`) | `searchBrainMemories` em `server/services/streamOrchestrator.ts:227`, `server/services/chatCompletionService.ts:150`, `server/routes/agentsRouter.ts:113`. Frontend: `src/services/api/brain.ts:36,52,86,95` |
| `/assistant/brain/memories` GET/DELETE | `server/routes/assistantRouter.ts:515,520` | Cache semântico do `offlineBrain` (`server/brain/offlineBrainEngine.ts:303,319`) | `src/features/settings/GovernancePrivacyPanel.tsx:23,108`. **Não é memória de longo prazo**; é cache listável/limpável |
| `/workspace/projects/:id/memory` GET/POST | `server/routes/workspaceRouter.ts:282,286` | `serverState.projectMemories` (namespace `project_memories`, `statePersistence.ts:311`) | Injetado no prompt em `streamOrchestrator.ts:235`, `chatCompletionService.ts:158`, `agentsRouter.ts:112`. Frontend: `src/services/api/workspace.ts:117,125` |
| `/agents/:role/memories` GET/POST/DELETE | `server/routes/agentsRouter.ts:639,642,657` | `serverState.agentMemories` (namespace `agent_memories`, `statePersistence.ts:312`) | Injetado no prompt em `streamOrchestrator.ts:241,464,573`, `chatCompletionService.ts:168`. Frontend: `src/services/api/agents.ts:141,149,159` |
| `/memory/markdown` GET/PUT, `/memory/entries` GET/POST/DELETE, `/memory/search` POST | `server/brain/brainRouter.ts:375,385,440,452,502,527` | SQLite do workspace ativo (`server/brain/workspaceMemoryStore.ts:234,357`): FTS5 + vetores por chunk, reindexação via worker Python | Tool `memory.search_hybrid` (`brainRouter.ts:837`, `server/routes/assistantIntents/connectors.ts:151`, `server/brain/repos/workspaceMcpRepo.ts:101`). Frontend: `src/services/api/brainServer.ts:404-474` |
| `/control-plane/memory/summaries`, `/summaries/:sessionId`, `/summarize` | `server/control-plane/controlPlaneRouter.ts:504,509,519` | Sumários de sessão (`listSessionSummaries` / `getSessionSummary`) | `:sessionId` está **NO-CALLER-FOUND** no MAPA (linha 23); as outras duas têm chamador |

**Achados relevantes:**

- `brainMemories`, `projectMemories` e `agentMemories` são persistidos como arrays inteiros por namespace (`persistStateNamespace`), sem índice por entrada. `/memory/*` é o único store com linha por entrada, FTS5 e vetor.
- O nome `/assistant/brain/memories` sugere memória, mas a implementação só lista/limpa o cache semântico (`offlineBrainEngine.ts:303,319`). Requer verificação se o cache é usado pelo pipeline de chat; o endpoint não cria memória.
- `/memory/*` já é o único exposto como tool ao assistente (`memory.search_hybrid`).

## 2. Opções

| Opção | Descrição | Prós | Contras |
|---|---|---|---|
| **A. Manter APIs paralelas como aliases** | Nenhuma canônica; todas continuam escrevendo nos próprios stores | Zero risco imediato | Mantém 5 modelos de dados, duplicação de escrita e escopo implícito; o MAPA continua verdadeiro |
| **B. Unificar em uma API e um store** | `/memory/*` vira a única API e todo o conteúdo migra para o SQLite do workspace | Um modelo, busca híbrida para tudo | Muda o escopo de memórias de agente/usuário (hoje globais) para o workspace ativo; exige migração de dados e perde isolamento por perfil |
| **C. Fachada de compatibilidade** | `/memory/*` é a API canônica com `scope` explícito; cada escopo mantém seu store dono; endpoints antigos delegam | Uma superfície de API sem mudar a propriedade dos dados; rollback por rota | Duas camadas temporárias; exige testes de contrato por alias |

## 3. Decisão proposta

**Adotar a Opção C, com `/memory/*` como API canônica de leitura/escrita de memória, parametrizada por escopo.**

Fonte canônica proposta **por escopo** (a propriedade dos dados não muda na fase 1):

| Escopo | API canônica | Store dono |
|---|---|---|
| Workspace (fatos, markdown SOUL/MEMORY/USER) | `/memory/entries`, `/memory/markdown`, `/memory/search` | SQLite do workspace |
| Projeto | `/memory/entries?scope=project&project_id=...` (fachada) | `project_memories` no `brain.db` |
| Agente | `/memory/entries?scope=agent&agent_role=...` (fachada) | `agent_memories` no `brain.db` |
| Usuário / camadas private·agent·household | `/memory/entries?scope=user` (fachada) | `brain_memories` no `brain.db` |
| Cache semântico | `/assistant/brain/memories` renomeado semanticamente para cache (ou mantido e documentado) | `offlineBrain` |

**Justificativa pela propriedade dos dados e uso real:** `/memory/*` é a única superfície com indexação real (FTS5 + vetores), chunking via worker Python e contrato de tool (`memory.search_hybrid`). Os demais são CRUD sobre snapshots JSON de arrays inteiros. Porém os escopos são semanticamente diferentes e o store de workspace é isolado por perfil: forçar um único store físico (Opção B) mudaria o escopo de memórias de agente/usuário. A fachada dá uma API única sem mentir sobre a propriedade dos dados.

## 4. Plano de migração seguro

1. **Fase 0 — contrato congelado:** adicionar testes de contrato que capturam request/response atuais de cada rota (fixtures versionadas) para os 5 stores.
2. **Fase 1 — fachada:** implementar `/memory/entries` com `scope` aceitando `workspace` (padrão), `project`, `agent`, `user`; os endpoints antigos passam a chamar o mesmo serviço interno, mantendo payload idêntico. Nenhuma remoção.
3. **Fase 2 — telemetria de uso:** marcar cada chamada antiga com header/contador de depreciação; medir consumo por cliente (web, mobile, tools).
4. **Fase 3 — depreciação:** após uma release sem chamadas não-fachada, marcar endpoints antigos como `Deprecated` no OpenAPI. Remoção só depois da confirmação da seção 5.
5. **Testes de contrato obrigatórios:**
   - criar via rota antiga → ler via `/memory/*` (e vice-versa) devolve a mesma entrada;
   - `scope` inválido → 400; escopo ausente mantém o comportamento atual;
   - nenhuma escrita duplicada (uma entrada, um id);
   - `/assistant/brain/memories` continua listando/limpando apenas o cache;
   - regressão de prompt: `projectMemories`/`agentMemories` continuam injetados (`streamOrchestrator`, `chatCompletionService`).

## 5. Confirmação externa necessária antes de remover

- Nenhum chamador **mobile, webhook ou OAuth** foi encontrado para este grupo no repositório. Os consumidores são o frontend web e as tools do assistente.
- Antes da remoção, confirmar com o dono do frontend web (`src/services/api/brain.ts`, `workspace.ts`, `agents.ts`, `brainServer.ts`) e com o dono das tools (`memory.search_hybrid`).
- `/control-plane/memory/summaries/:sessionId` pode ser depreciado após confirmação de que não há cliente fora do repositório (é NO-CALLER-FOUND no MAPA).

## 6. Consequências e riscos

**Positivas:** uma API canônica com escopo explícito; nenhuma migração de dados arriscada; busca híbrida disponível para novos escopos sem duplicar implementação; permite portar apenas a superfície canônica para Axum (Fase 4).

**Negativas e riscos:**
- A fachada pode mascarar diferenças de semântica entre stores. Mitigação: `scope` explícito obrigatório e testes de contrato por escopo.
- `brainMemories`/`projectMemories`/`agentMemories` crescem como arrays inteiros. Mitigação: índice por entrada apenas quando houver migração; nesta ADR, nenhuma.
- `/assistant/brain/memories` é um nome enganoso. Mitigação: documentar como cache; renomear só após confirmação do frontend.
- Migrar memórias de agente (globais) para o store do workspace mudaria o comportamento. Mitigação: fora do escopo desta ADR; requer verificação e ADR próprio.

## 7. Alternativas rejeitadas nesta proposta

| Alternativa | Motivo |
|---|---|
| Manter tudo como está (A) | Não resolve a sobreposição apontada pelo MAPA e mantém 5 modelos sem dono canônico. |
| Unificar fisicamente em `/memory/*` (B) | Mudaria escopo de agente/usuário e exigiria migração de dados sem necessidade comprovada. |
| Remover `/brain/memories` agora | É fonte injetada em todos os prompts (`searchBrainMemories`) e tem UI própria. |

## 8. Referências

- [`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md) — grupo Memória/contexto e ordem de avaliação.
- [`ADR-004-RAG.md`](./ADR-004-RAG.md) — separação entre RAG de projeto e memória do workspace.
- [`ADR-008-PROTOCOLO-SQLITE.md`](./ADR-008-PROTOCOLO-SQLITE.md) — propriedade do `brain.db` e dos `state.db` por workspace.
- Código: `server/routes/knowledgeRouter.ts`, `assistantRouter.ts`, `workspaceRouter.ts`, `agentsRouter.ts`, `server/brain/brainRouter.ts`, `workspaceMemoryStore.ts`, `offlineBrainEngine.ts`, `server/state/statePersistence.ts`, `server/services/streamOrchestrator.ts`, `chatCompletionService.ts`.
