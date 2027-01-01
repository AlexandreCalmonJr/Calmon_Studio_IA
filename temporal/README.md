# Temporal no Python Worker — pipeline de consulta RAG

## Processo escolhido

**Consulta RAG do worker Python** (`POST /rag/query`).

- Rota de entrada: `services/python-worker/app/main.py` → `rag_query`.
- Fluxo real: `services/python-worker/app/rag_graph.py` → `OpenClawRagGraph.run`
  (estado `RagWorkflowState`: `retrieve` → `assemble_context`), apoiado em
  `services/python-worker/app/vector_store.py` → `OpenClawVectorStore`.
- O app não foi alterado. Este diretório apenas planeja e testa a mesma
  sequência como workflow Temporal, com stand-ins no teste.

## Atividades (passos numerados)

1. `retrieve_chunks` — embrulha `OpenClawVectorStore.query` (`app/vector_store.py`):
   gera o embedding local da consulta e busca os trechos no SQLite/ChromaDB.
   Falhas retentáveis: carga do modelo de embeddings, SQLite ocupado, início do ChromaDB.
2. `assemble_context` — embrulha `OpenClawRagGraph._node_assemble_context`
   (`app/rag_graph.py`): monta o `context_markdown` a partir dos trechos.
   Falhas retentáveis: erro transitório ao formatar trechos com metadados inválidos.
3. `extract_facts` — embrulha `extract_hermes_facts` (`app/rag_graph.py`):
   classifica sentenças duráveis do contexto em camadas `user` e `memory`.
   Falhas retentáveis: erro transitório ao extrair fatos.

## What Temporal does

When a step fails, Temporal retries it. When the process crashes, the workflow resumes from the last saved step instead of starting over. Temporal calls this durable execution, and it is open source (MIT).

## Arquivos

- `temporal/README.md` — este plano.
- `temporal/activities.py` — wrappers `@activity.defn` com import tardio das funções do worker.
- `temporal/workflows.py` — `RagQueryWorkflow`, com `execute_activity` e `RetryPolicy(maximum_attempts=5)`.
- `temporal/worker.py` — worker que conecta no servidor local e roda o workflow e as atividades.
- `temporal/starter.py` — inicia o workflow com um pedido de consulta RAG.
- `temporal/server.py` — servidor local de desenvolvimento do Temporal com Web UI em http://localhost:8233 (histórico em memória; não iniciar neste teste).
- `temporal/check.py` — teste isolado com stand-ins sob os nomes reais das atividades (uma falha na primeira chamada e é retentada).

## Comandos (dependências do app instaladas no `.venv` da raiz)

```powershell
# Terminal 1 — servidor local + Web UI em http://localhost:8233 (não sai sozinho)
python temporal/server.py

# Terminal 2 — worker
python temporal/worker.py

# Terminal 3 — starter
python temporal/starter.py
```

Teste isolado (sem serviços reais, sem conta):

```powershell
python temporal/check.py
```

## Efeitos reais e idempotência

O `starter.py` executa as atividades reais do worker quando o servidor e o
worker estão rodando: consulta o SQLite/ChromaDB local e lê o modelo de
embeddings. Pode gravar dados locais do worker. Use chaves de idempotência
(chaves estáveis por passo) se precisar repetir com segurança. O teste
`check.py` nunca chama essas funções: usa stand-ins.

A aplicação continua inalterada até alguém conectar `temporal/` ao fluxo real.

Aprenda a escrever seu próprio workflow com os tutoriais Python do Temporal: https://learn.temporal.io/getting_started/python/