# ADR-004 — Estratégia de RAG: nativo no Node e worker semântico opt-in

- **Status:** Aceito
- **Data:** 2026-12-04
- **Resolve:** pendência **P-02** da [`AUDITORIA_PROJETO_2026-12-04.md`](../arquivo/AUDITORIA_PROJETO_2026-12-04.md)
- **Refina:** decisão **D1 / ADR-004** do [`PLANNING_NODE_PYTHON_EVOLUTION.md`](../arquivo/PLANNING_NODE_PYTHON_EVOLUTION.md)
- **Escopo:** recuperação de contexto para o chat do assistente e para a memória do workspace

## 1. Contexto

O repositório tem três caminhos de recuperação de contexto, com escopos e maturidades
diferentes. A pendência P-02 partiu da premissa de que "o RAG não está ligado ao chat";
a auditoria mostrou que o chat **já usa RAG**, mas não o endpoint `/rag/query` do worker
FastAPI. É preciso registrar qual caminho é o oficial e o que fazer com o outro.

| Caminho | Implementação | Corpus | Embeddings | Consumidor atual |
| :--- | :--- | :--- | :--- | :--- |
| **RAG nativo do chat/Studio** | Node + SQLite (`server/services/streamOrchestrator.ts`, `server/brain/projectSemanticRag.ts`, `server/brain/repos/studioExtensionsRepo.ts`) | Documentos do projeto ativo (`studio_project_documents` / `studio_project_chunks`) | Gemini `gemini-embedding-2` ou Ollama `nomic-embed-text` quando disponíveis; fallback hash local de 256 dimensões | Assistente: bloco de contexto + tool `search_project_rag`, com citações `[n]` |
| **RAG semântico do worker** | FastAPI + LangGraph + ChromaDB (`services/python-worker/app/rag_graph.py`, `vector_store.py`) | Markdown OpenClaw (`SOUL.md`, `MEMORY.md`, `USER.md`) e ingestão manual | SentenceTransformers `all-MiniLM-L6-v2` + ChromaDB; fallback determinístico de 128 dimensões | Nenhum no Node: `/rag/query` e `/rag/ingest` não são chamados pelo assistente |
| **RAG lexical do workspace** | Ponte stdio `server/brain/python_worker.py` + FTS5 do workspace | Memória e entradas do workspace ativo | Feature hashing local de 128 dimensões + FTS5 | `/memory/search`, reindexação e tool `memory.search_hybrid` |

### 1.1 Evidências que sustentam a decisão

- O chat já injeta contexto do projeto e cita fontes: `searchProjectRagSemantic` é
  chamado em `streamOrchestrator` antes da inferência, e a tool `search_project_rag`
  devolve citações numeradas (`server/agents/nativeToolCalling.ts`).
- O ranqueamento nativo é híbrido (65% cosseno + 35% lexical) e funciona offline com
  o vetor hash; embeddings reais são opcionais e vêm de Gemini/Ollama, não do worker
  Python (`server/brain/projectSemanticRag.ts`).
- O worker FastAPI só é chamado pelo Node em `/hardware/scan`, `/voice/transcribe`,
  `/code/symbols`, `/tts` e, para diagnóstico, `/jobs/stats` (além do probe de
  `/health`). Não há chamada a `/rag/*` nem enfileiramento em `/jobs` a partir do
  servidor Node.
- O pipeline `/rag/*` não tem teste automatizado (a suíte Python cobre auth, health,
  limites, jobs, TTS, transcrição, config e embeddings).
- O perfil `full` do worker instala ChromaDB, SentenceTransformers e LangGraph; o
  perfil `core` não. Ligar `/rag/query` ao chat criaria dependência do perfil pesado
  para uma função central do produto.
- O corpus do worker (markdown OpenClaw) **não é** o corpus do chat (documentos do
  projeto). Ligar o endpoint como está não entregaria a recuperação que o usuário
  espera ao conversar sobre um projeto.

## 2. Decisão

1. **O RAG oficial do produto é o nativo Node/SQLite.** O chat e o Studio usam
   `searchProjectRagSemantic`, com embeddings reais quando o provedor estiver
   disponível e fallback local determinístico quando não estiver. Esse caminho
   permanece o único injetado no assistente e o único que emite citações.
2. **`/rag/query` e `/rag/ingest` permanecem opt-in no perfil `full`.** Não serão
   chamados pelo Node nem injetados no chat nesta decisão. Continuam disponíveis para
   operação manual/experimentos, protegidos pelo token interno.
3. **Não remover agora.** A remoção envolveria dependências, contrato e o job
   `rag_ingest`; não há urgência e a capacidade pode ser útil para OpenClaw. A
   manutenção fica condicionada aos gatilhos da seção 4.
4. **A decisão será reavaliada até 2027-06-30.** Se os critérios de ligação não forem
   atingidos ou se não houver consumidor legítimo, o caminho Python de RAG será
   removido sem resíduos (endpoints, job, grafo, Chroma/embeddings e dependências).

## 3. Consequências

### Positivas

- O chat continua funcionando **sem o worker Python**, inclusive offline, mantendo a
  promessa de degradação graciosa.
- Evita dupla indexação e citações conflitantes entre dois índices com corpora
  diferentes.
- Preserva o perfil `core` leve para quem só usa voz, hardware e símbolos.
- Dá prazo e dono explícitos para o caminho experimental, evitando código morto
  indefinidamente.

### Negativas e riscos

- Duas implementações de RAG continuam no repositório até a revisão. Mitigação:
  prazo de 2027-06-30 e critérios objetivos de remoção.
- O fallback hash de 256 dimensões não é semanticamente equivalente a um modelo
  neural. Mitigação: embeddings Gemini/Ollama quando configurados; benchmark de
  qualidade antes de qualquer mudança de default.
- As dependências pesadas do perfil `full` continuam instaladas. Mitigação: manter
  `requirements-core.txt` como caminho padrão e não acoplar o chat a elas.

## 4. Critérios para ligar `/rag/query` ao chat

Qualquer proposta de ligação deve cumprir **todos** os itens abaixo:

1. **Mesmo corpus:** indexar os documentos do projeto ativo (e, se for o caso, a base
   de conhecimento global), não apenas o markdown OpenClaw.
2. **Avaliação reproduzível:** conjunto versionado com pelo menos 40 consultas e
   documentos esperados; ganho de **nDCG@5 ou MRR ≥ 15%** sobre o RAG nativo, sem
   regressão em pelo menos 25% das consultas de controle.
3. **Latência:** p95 ≤ 300 ms com `top_k=6` e modelo aquecido, medido pelo próprio
   `/rag/query`; cold start documentado e aceitável.
4. **Degradação:** timeout curto com fallback automático para o RAG nativo; feature
   flag desligada por padrão e rollback em uma variável de ambiente.
5. **Citações:** manter o contrato `[n]` com título, trecho e identificador do
   documento, igual ao caminho nativo.
6. **Testes:** pytest cobrindo ingestão → consulta, ausência de corpus, token
   inválido e fallback sem ChromaDB/SentenceTransformers; contrato OpenAPI
   regenerado e `contract:check` verde.
7. **Observabilidade:** métrica de modo/engine e latência em `/system/metrics`,
   além da fila já exposta por `/jobs/stats`.

## 5. Critérios para remover o RAG do worker

A remoção é a ação padrão se qualquer condição abaixo ocorrer:

- nenhum consumidor legítimo até **2027-06-30**;
- a avaliação da seção 4 falhar duas vezes consecutivas;
- as dependências (ChromaDB, SentenceTransformers, LangGraph) bloquearem atualização
  de Python ou gerarem risco de segurança sem correção;
- o custo de manutenção superar o valor entregue.

A remoção deve apagar `/rag/query`, `/rag/ingest`, o job `rag_ingest`, `rag_graph.py`,
a parte Chroma/embeddings de `vector_store.py`, as dependências correspondentes, os
tipos gerados e as referências na documentação. O RAG lexical do workspace
(`server/brain/python_worker.py` + FTS5) **não** faz parte dessa remoção, pois é usado
pela memória do assistente.

## 6. Alternativas consideradas

| Alternativa | Decisão | Justificativa |
| :--- | :--- | :--- |
| Ligar `/rag/query` agora | Rejeitada | Corpus diferente do chat, sem avaliação de qualidade, sem testes e com dependência do perfil pesado. |
| Remover `/rag/*` imediatamente | Adiada | Reduz superfície, mas mexe em dependências/contrato sem necessidade premente; o prazo da seção 5 força a decisão. |
| Migrar todo o RAG para Python | Rejeitada | Contraria o ADR-001 e tornaria o chat dependente do worker para uma função central. |
| Manter os dois caminhos sem decisão | Rejeitada | Era o status quo: código experimental sem dono nem prazo, exatamente o que a P-02 apontou. |

## 7. Referências

- [`AUDITORIA_PROJETO_2026-12-04.md`](../arquivo/AUDITORIA_PROJETO_2026-12-04.md) — P-02 e A-10.
- [`PLANNING_NODE_PYTHON_EVOLUTION.md`](../arquivo/PLANNING_NODE_PYTHON_EVOLUTION.md) — decisão D1, PY-07 e PY-08.
- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — visão geral do worker Python e do banco local.
- Código: `server/services/streamOrchestrator.ts`, `server/brain/projectSemanticRag.ts`,
  `server/brain/repos/studioExtensionsRepo.ts`, `server/brain/pythonWorkerHttpClient.ts`,
  `services/python-worker/app/{main,rag_graph,vector_store}.py`.
