# Planejamento Estratégico — Evolução do Servidor Node + Worker Python

> Documento de planejamento técnico do **JARVIS AI Hub / Calmon Studio**.
> Base: auditoria do código em dezembro/2026 (Node 43.4k linhas, Python ~900 linhas).
> Escopo: backend Node (Express/TS), worker Python (FastAPI), contrato entre os dois e operação.
> Fora de escopo: redesign visual do HUD, migração de framework, troca de banco por Postgres.

---

## 1. Sumário executivo

O projeto já tem uma arquitetura **híbrida correta**: Node como orquestrador/BFF e Python como worker de compute. O problema não é a escolha — é o **nível de maturidade desigual** entre as duas camadas.

- **Node está maduro**: 303 testes, SQLite WAL com migrations, liveness/readiness, graceful shutdown, rate limiting, correlation-id.
- **Python está no mínimo viável**: zero testes, sem venv, dependências de RAG indisponíveis, caminhos de Linux no Windows, token interno opcional.
- **A fronteira entre eles é frágil**: contrato manual, duas variáveis de ambiente para a mesma URL, erros engolidos em silêncio, supervisor que desiste após 3 falhas.

**Tese estratégica:** não migrar nada de linguagem. Investir 6 semanas em **estabilizar o Python, formalizar o contrato e tornar a operação observável**. Isso transforma o Python de "decorativo" em serviço de verdade e elimina a maior fonte de bugs silenciosos do sistema.

**Resultado esperado ao final:** worker Python com testes e ambiente reprodutível, contrato versionado com quebra de build em caso de divergência, RAG funcional (ou removido), e Node com compressão, headers de segurança e limites por rota.

### Status de execução

| Item | Status | Evidência |
|---|---|---|
| PY-01 paths multiplataforma | ✅ Concluído | `/health` → `data_dir` em `.jarvis-brain/python-worker` |
| PY-02 venv + instalador idempotente | ✅ Concluído | `.venv` com Python 3.11; `sidecar:install` / `:full` / `:check` |
| PY-03 token interno obrigatório | ✅ Concluído | token compartilhado; sem token → 401 |
| PY-04 limites de payload | ✅ Concluído | body > 16 MB → 413; `audio_base64` limitado |
| ND-01 unificar env vars | ✅ Concluído | `resolvePythonWorkerUrl()` única |
| ND-02 log/métrica de falha do worker | ✅ Concluído | `getPythonWorkerMetrics()` + `console.warn` |
| ND-03 headers de segurança | ✅ Concluído | `X-Content-Type-Options`, `Referrer-Policy`, etc. |
| ND-04 compressão HTTP | ✅ Concluído | gzip para JSON > 1 KB (SSE intacto) |
| FX-01 OpenAPI + tipos TS | ✅ Concluído | `npm run contract:gen` |
| FX-02 cliente tipado | ✅ Concluído | `callPythonWorkerRoute()` |
| FX-03 teste de contrato | ✅ Concluído | `contract:check` + `contract.test.ts` |
| PY-05 pytest base | ✅ Concluído | 42 testes |
| ND-05 dedupe YouTube | ✅ Concluído | `src/shared/media/youtubeEmbed.ts` |
| ND-06 limite de body por rota | ✅ Concluído | 2 MB padrão / 15 MB áudio e mídia |
| PY-06 sidecar leve declarado | ✅ Concluído | `/health` → `kind: "light"` |
| PY-07 decisão RAG (ADR-004) | ✅ Concluído | [ADR-004](./ADR-004-RAG.md): chat usa RAG nativo Node/SQLite; `/rag/query` fica opt-in até 2027-06-30 |
| PY-08 cache LRU embeddings + warmup | ✅ Concluído | `@lru_cache(maxsize=512)` + `voice_sidecar.warmup()` |
| PY-09 semáforo concorrência TTS/STT | ✅ Concluído | `BoundedSemaphore(2)` em `/tts` e `/voice/transcribe` |
| PY-10 `lifespan` + graceful shutdown | ✅ Concluído | `@asynccontextmanager lifespan` no FastAPI |
| ND-07 probe contínuo + `degraded` | ✅ Concluído | probe 30s, backoff `1→5→15→60s`, reset 5 min saudável |
| ND-08 índices + PRAGMAs SQLite | ✅ Concluído | `temp_store=MEMORY`, `mmap_size`, `idx_knowledge_docs_category` |
| ND-09 integração RAG no chat | ✅ Concluído | RAG nativo SQLite/FTS5 ativo (conforme ADR-004) |
| PY-11 fila de jobs (`/jobs`) | ✅ Concluído | `POST /jobs` + `GET /jobs/{job_id}` (`JobQueueManager`) + `test_jobs.py` |
| ND-10 modularização incremental | ✅ Parcial / Contínuo | `telemetryLogger.ts`, `jobs.py`, `repos/*` extraídos sem quebrar contratos |
| ND-11 code splitting + lazy loading | ✅ Concluído | `vendor-html2canvas` separado de `vendor-pdf`; chunk inicial ~65 KB gzip |
| ND-12 métricas por rota + saúde | ✅ Concluído | `recordRouteMetric` + `GET /api/v1/system/metrics` e `/health/details` |
| ND-13 E2E música/voz | ✅ Concluído | `tests/e2e/assistant-companion.spec.ts` cobre pedido musical no HUD |
| ND-14 runbook operacional | ✅ Concluído | `docs/guias/runbook-operacional.md` |

---

## 2. Princípios de arquitetura

| # | Princípio | Consequência prática |
|---|---|---|
| P1 | **Node decide, Python calcula** | Python nunca conhece sessão, usuário ou regra de negócio. Recebe dados, devolve resultado. |
| P2 | **Degradação graciosa é requisito, não exceção** | Toda chamada ao Python tem timeout, fallback e log. O app funciona sem Python. |
| P3 | **Contrato é código** | OpenAPI gerado no FastAPI → tipos TS gerados → teste de contrato no CI. |
| P4 | **Uma implementação por regra** | Nada de `buildYouTubeEmbedUrl` duplicado em duas camadas. |
| P5 | **Observável por padrão** | Toda operação crítica expõe latência, estado e último erro. |
| P6 | **Mudança pequena, reversível** | Feature flag + fallback + rollout em ondas. Sem big bang. |

### ADRs (decisões arquiteturais)

- **ADR-001 — Manter híbrido Node + Python.** Rejeitada migração total para Python (risco de reescrever 43k linhas, perda de tipos compartilhados e integração Electron/Vite).
- **ADR-002 — Python 3.11/3.12 como versão-alvo.** `chromadb` e `onnxruntime` têm suporte tardio em versões muito novas; 3.11/3.12 é o ponto de equilíbrio. O ambiente original rodava 3.15.1 e por isso as libs falhavam. O instalador prefere 3.12 e aceita 3.11 (foi o disponível nesta máquina).
- **ADR-003 — Contrato via OpenAPI + codegen.** FastAPI já expõe `/openapi.json`; gerar tipos TS no build.
- **ADR-004 — RAG nativo no Node; worker semântico opt-in.** Detalhado em [ADR-004-RAG.md](./ADR-004-RAG.md): o chat usa o RAG nativo SQLite com citações; `/rag/query` não é ligado ao assistente e só entra se cumprir os critérios de corpus, qualidade (nDCG@5/MRR), latência e testes. Sem consumidor até 2027-06-30, o caminho Python é removido.
- **ADR-005 — SQLite continua.** Sem Postgres até haver concorrência real comprovada por métrica.

---

## 3. Baseline — diagnóstico com evidências

### 3.1 Python (worker)

| ID | Achado | Evidência | Severidade |
|---|---|---|---|
| PY-A | Caminhos Linux hardcoded (`/app/storage`) viram `\app\storage` no Windows | `app/config.py:14-16`; `/health` → `"chroma_persist_dir":"\\app\\storage\\chroma"` | **Alta** |
| PY-B | Sem venv; roda Python 3.15.1 global contra requirements de 3.11 | `Test-Path .venv` → `False`; `/health` → `python_version:"3.15.1"` | **Alta** |
| PY-C | `chromadb` e `sentence-transformers` indisponíveis → embeddings são hash determinístico (não semânticos) | `/health` → `chromadb_available:false`, `embeddings:"deterministic-384-fallback"` | **Alta** |
| PY-D | Token interno opcional: se vazio, tudo é liberado | `app/main.py:34-39` | **Alta** |
| PY-E | `audio_base64` sem limite de tamanho | `app/main.py:117-119` | Média |
| PY-F | RAG completo (4 endpoints) nunca chamado pelo Node | Node usa só `/hardware/scan`, `/code/symbols`, `/voice/transcribe`, `/tts` | Média |
| PY-G | Zero testes Python | nenhum `test_*.py` / pytest configurado | **Alta** |
| PY-H | Sem lifespan/warmup/graceful shutdown | `app/main.py:28-31` cria store no import | Média |
| PY-I | Sem limite de concorrência para TTS/STT/embeddings | endpoints síncronos no threadpool do uvicorn | Média |
| PY-J | Sidecar leve duplica lógica do worker | `server/python_sidecar/main.py` vs `app/voice_sidecar.py` | Baixa |

### 3.2 Node (servidor)

| ID | Achado | Evidência | Severidade |
|---|---|---|---|
| ND-A | Duas env vars para a mesma URL: `PYTHON_SIDECAR_URL` vs `PYTHON_WORKER_URL` | supervisor/voice/system vs `server/brain/pythonWorkerHttpClient.ts:9-11` | **Alta** |
| ND-B | Cliente Python engole qualquer erro (`catch → null`), sem log/métrica/breaker | `pythonWorkerHttpClient.ts:44-46` | **Alta** |
| ND-C | `express.json({limit:'15mb'})` global em toda a API | `server.ts:67-68` | Média |
| ND-D | Sem compressão HTTP | `compression` não instalado nem usado | Média |
| ND-E | Sem headers de segurança no Express | nenhum `X-Content-Type-Options`/`Referrer-Policy`/HSTS no server | Média |
| ND-F | SQLite síncrono (`DatabaseSync`) no event loop | `server/brain/sqliteBrainStore.ts:13` | Média |
| ND-G | Supervisor não faz probe contínuo; 3 falhas → desiste até reiniciar o Node | `pythonSidecarSupervisor.ts:199-214, 246-249` | Média |
| ND-H | God files dificultam teste/evolução | `serverState.ts` 1.719 linhas; `AssistantHudView.tsx` 2.463; `sqliteBrainStore.ts` já fatiado (374 + `repos/*`) | Baixa |
| ND-I | Duplicação de regra entre camadas | `buildYouTubeEmbedUrl` em `server/media/musicResolver.ts` e `src/services/assistant/musicIntent.ts` | Baixa |
| ND-J | Build com chunk grande, sem code splitting manual | aviso do Vite no `npm run build` | Baixa |

### 3.3 Fronteira

| ID | Achado | Impacto |
|---|---|---|
| FX-A | Contrato Node↔Python escrito à mão nos dois lados | Campo renomeado quebra só em runtime |
| FX-B | Sem teste de contrato no CI | Divergência silenciosa |
| FX-C | Versão do contrato não é declarada | Impossível saber se worker e Node são compatíveis |
| FX-D | Worker sem `job_id` para tarefas longas | Transcrição/embeddings seguram request |

---

## 4. Objetivos e métricas de sucesso

### 4.1 Objetivos estratégicos (12 meses)

1. **Confiabilidade**: o app nunca depende do Python para funcionar; falhas são visíveis e recuperáveis.
2. **Reprodutibilidade**: qualquer máquina sobe o worker com um comando, na versão certa.
3. **Contrato seguro**: mudanças entre camadas quebram o build, não a produção.
4. **Inteligência real**: RAG com embeddings semânticos de verdade (ou removido sem dívida).
5. **Performance percebida**: HUD responde rápido mesmo com SQLite e worker ocupados.

### 4.2 KPIs e metas

| Métrica | Baseline | Meta (6 semanas) | Como medir |
|---|---|---|---|
| Testes Python | 0 | ≥ 25 | `pytest` no CI |
| Testes Node | 303 | ≥ 320 | `npm test` |
| Cobertura do contrato | 0% | 100% dos endpoints usados | teste de contrato |
| Worker disponível (uptime) | sem medição | ≥ 99,5% | supervisor + log |
| `GET /health` p95 | ~2 ms | < 20 ms | probe |
| `/rag/query` p95 | n/a | < 300 ms (top_k=6) | métrica interna |
| `/tts` p95 (frase curta) | n/a | < 1,5 s | métrica interna |
| Bundle inicial (gzip) | ~500 KB+ (aviso) | < 350 KB | build |
| Falhas silenciosas do worker | desconhecido | 0 (toda falha logada) | contador |
| Cold start do HUD | atual | < 800 ms p95 | Web Vitals |

### 4.3 SLOs operacionais

- **Disponibilidade do app**: 99,9% (Node é o único ponto de entrada).
- **Disponibilidade do worker**: 99,5% (degradação para fallback é aceitável).
- **Recuperação**: worker reinicia automaticamente em ≤ 60 s após queda.
- **Diagnóstico**: qualquer erro 5xx tem correlation-id rastreável em ≤ 1 min.

---

## 5. Arquitetura-alvo

### 5.1 Visão de camadas

```
┌──────────────────────┐
│ React / Electron     │  HUD, voz, player, cards
└──────────┬───────────┘
           │ HTTPS + SSE (cookie de sessão)
┌──────────▼───────────┐        ┌──────────────────────────┐
│ Node — BFF           │        │ Observabilidade          │
│ • auth/RBAC/CSRF     │───────▶│ • correlation-id         │
│ • cache + filas      │        │ • métricas por rota      │
│ • contrato + fallback│        │ • painel de saúde        │
└──────────┬───────────┘        └──────────────────────────┘
           │ HTTP interno (127.0.0.1) + X-Worker-Token
┌──────────▼───────────┐
│ Python Worker        │
│ • RAG (se aprovado)  │
│ • TTS / STT          │
│ • embeddings ONNX    │
│ • hardware / symbols │
└──────────────────────┘
```

### 5.2 Contrato versionado

```
services/python-worker/openapi.json   ← gerado pelo FastAPI
        │  (script de build)
        ▼
src/shared/contracts/python-worker.d.ts   ← tipos TS gerados
        │
        ▼
server/brain/pythonWorkerClient.ts        ← cliente tipado (substitui o atual)
```

Regras:
- Todo endpoint do worker declara `operationId` e schema de resposta.
- O build do Node falha se o `openapi.json` mudar sem regenerar os tipos.
- Teste de contrato: sobe o worker em modo teste e valida cada endpoint usado.

### 5.3 Supervisor com estados explícitos

```
starting → running → degraded → unavailable
                 ↘ external (reutilizado)
                 ↘ stopped (manual)
```

- Probe a cada 30 s (não só no spawn).
- Backoff: 1 s → 5 s → 15 s → 60 s (máx. 5 tentativas, depois `degraded`).
- `degraded` mantém o worker rodando e expõe o motivo no painel.
- Reset do backoff após 5 min saudável.
- `stop`/`start` idempotentes e refletidos no `/api/v1/system/sidecar`.

### 5.4 Fila de jobs (tarefas longas)

```
POST /jobs {type, payload}  → {job_id, status:"queued"}
GET  /jobs/{job_id}         → {status, progress, result?, error?}
```

Aplicar a: transcrição de áudio, ingestão RAG em lote, indexação de símbolos.
Node faz polling curto ou expõe SSE; nunca segura request por minutos.

---

## 6. Roadmap em ondas

### Onda 0 — Estabilização (Semana 1)

**Objetivo:** eliminar os bugs que fazem o Python falhar silenciosamente.

| Item | Entrega | Critério de aceite |
|---|---|---|
| PY-01 | Paths multiplataforma em `config.py` | `/health` mostra caminho dentro do projeto no Windows |
| PY-02 | `sidecar:install` idempotente: cria `.venv`, valida 3.11/3.12, instala e faz smoke | comando roda 2× sem erro; perfil `core` com imports essenciais OK; `full` habilita ChromaDB/embeddings |
| PY-03 | Token interno obrigatório + geração automática no supervisor | worker sem token recusa requests; Node envia sempre |
| PY-04 | Limites de payload (`audio_base64`, `texts`, `content`) | request acima do limite → 413 |
| ND-01 | Unificar `PYTHON_SIDECAR_URL`/`PYTHON_WORKER_URL` | uma variável controla tudo; teste cobre |
| ND-02 | Cliente Python loga falha + contador + timeout explícito | log com path, status e latência |
| ND-03 | Headers de segurança no Express | teste de hardening cobre headers |
| ND-04 | Compressão HTTP | resposta JSON grande com `Content-Encoding` |

**Marco M0:** worker sobe em máquina limpa com um comando e o HUD mostra estado real.

---

### Onda 1 — Contrato e qualidade (Semana 2)

**Objetivo:** impedir que as camadas divirjam.

| Item | Entrega | Critério de aceite |
|---|---|---|
| FX-01 | OpenAPI + geração de tipos TS | `npm run contract:gen` reproduzível |
| FX-02 | Cliente tipado único | nenhum `any` no cliente do worker |
| FX-03 | Teste de contrato no CI | renomear campo no Python quebra o build |
| PY-05 | `pytest` base (health, tts, embeddings, limites) | ≥ 25 testes verdes |
| ND-05 | Deduplicar `buildYouTubeEmbedUrl` em `src/shared/` | uma implementação, dois consumidores |
| ND-06 | Limite de body por rota | `/voice/*` e `/media/*` com limites próprios |
| PY-06 | Consolidar sidecar leve como fallback declarado | documentado e testado |

**Marco M1:** CI roda Node + Python e falha em divergência de contrato.

---

### Onda 2 — Inteligência e performance (Semanas 3–4)

**Objetivo:** RAG real ou removido; servidor responsivo sob carga.

| Item | Entrega | Critério de aceite |
|---|---|---|
| PY-07 | **Decisão RAG**: ligar no chat ou remover | ADR registrado; sem código morto |
| PY-08 | Embeddings reais (ONNX local) + cache LRU + warmup | `/health` → `model:"all-MiniLM-L6-v2"` |
| PY-09 | Semáforo de concorrência (TTS/STT) | fila limitada; 503 controlado sob excesso |
| PY-10 | `lifespan` + graceful shutdown | SIGTERM encerra sem request órfão |
| ND-07 | Probe contínuo + estados do supervisor | matar worker → volta sozinho em ≤ 60 s |
| ND-08 | SQLite: índices + cache de leitura + p95 | p95 de leitura < 20 ms |
| ND-09 | Integração `/rag/query` no chat (se PY-07 = ligar) | resposta cita contexto recuperado |

**Marco M2:** RAG responde com contexto relevante **ou** foi removido sem resíduos.

---

### Onda 3 — Escala e sustentação (Semanas 5–6)

**Objetivo:** preparar para crescer sem reescrever.

| Item | Entrega | Critério de aceite |
|---|---|---|
| PY-11 | Fila de jobs (`/jobs`) | transcrição longa não bloqueia request |
| ND-10 | Quebrar god files (chat, brain, voice) | nenhum arquivo > 800 linhas |
| ND-11 | Code splitting + lazy loading | bundle inicial < 350 KB gzip |
| ND-12 | Métricas por rota + painel de saúde | latência, erro, fila visíveis |
| ND-13 | E2E do fluxo música/voz | Playwright cobre pedido → player → narração |
| ND-14 | Runbook operacional | documentar start/stop, logs, recuperação |

**Marco M3:** sistema observável, testado ponta a ponta e documentado para operação.

---

## 7. Backlog priorizado (impacto × esforço)

Escala: impacto 1–5, esforço em dias de dev (estimativa para uma pessoa, meio período).

| ID | Item | Impacto | Esforço | Onda | Depende de |
|---|---|---:|---:|---|---|
| PY-01 | Paths multiplataforma | 5 | 0,5 | 0 | — |
| PY-02 | Venv 3.12 + install idempotente | 5 | 1,0 | 0 | — |
| PY-03 | Token interno obrigatório | 5 | 0,5 | 0 | — |
| ND-01 | Unificar env vars | 4 | 0,5 | 0 | — |
| ND-02 | Log de falha do worker | 4 | 0,5 | 0 | — |
| PY-04 | Limites de payload | 3 | 0,5 | 0 | — |
| ND-03 | Headers de segurança | 3 | 0,5 | 0 | — |
| ND-04 | Compressão HTTP | 3 | 0,5 | 0 | — |
| FX-01 | OpenAPI + tipos | 5 | 1,5 | 1 | PY-02 |
| FX-03 | Teste de contrato | 5 | 1,0 | 1 | FX-01 |
| PY-05 | pytest base | 5 | 1,0 | 1 | PY-02 |
| ND-05 | Dedupe de regra | 3 | 0,5 | 1 | — |
| ND-06 | Body limit por rota | 3 | 0,5 | 1 | ND-04 |
| PY-07 | Decisão RAG | 5 | 0,5 | 2 | PY-08 |
| PY-08 | Embeddings reais + warmup | 5 | 1,5 | 2 | PY-02 |
| ND-07 | Probe contínuo | 4 | 1,0 | 2 | PY-03 |
| ND-08 | SQLite perf | 4 | 1,5 | 2 | — |
| PY-09 | Semáforo concorrência | 3 | 0,5 | 2 | PY-10 |
| PY-10 | Lifespan/shutdown | 3 | 0,5 | 2 | — |
| PY-11 | Fila de jobs | 4 | 2,0 | 3 | FX-01 |
| ND-10 | Quebrar god files | 3 | 2,5 | 3 | — |
| ND-11 | Code splitting | 3 | 1,0 | 3 | — |
| ND-12 | Métricas/painel | 4 | 1,5 | 3 | ND-02, ND-07 |
| ND-13 | E2E música/voz | 4 | 1,5 | 3 | ND-11 |
| ND-14 | Runbook | 3 | 0,5 | 3 | — |

**Total estimado:** ~23 dias de dev (≈ 6 semanas em meio período, ou 3 semanas em tempo integral).

---

## 8. Riscos e mitigação

| Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|
| Quebrar o HUD ao mexer no worker | Média | Alto | Feature flag + fallback Node + testes E2E antes do merge |
| Python 3.12 indisponível na máquina | Média | Médio | `uv`/`pyenv` no instalador; fallback para sidecar leve |
| RAG ligado com embeddings falsos piorar respostas | Alta | Alto | Gate explícito: só ligar após PY-08 verde |
| Migração de contrato quebrar rotas | Média | Alto | Gerar tipos em paralelo, comparar, depois trocar cliente |
| Escopo crescer (novas features no meio) | Alta | Médio | Congelar escopo por onda; novas ideias vão para o backlog |
| Regressão de autenticação | Baixa | Crítico | Testes de segurança existentes + revisão dedicada |
| Performance do SQLite degradar com dados reais | Média | Médio | Medir p95 antes/depois; índices; cache |

---

## 9. Governança

### 9.1 Definition of Done (toda entrega)

1. `npm run typecheck` e `npm run typecheck:server` verdes.
2. `npm test` verde (Node) e `pytest` verde (Python, a partir da Onda 1).
3. `npm run build` sem novos avisos.
4. Smoke real do fluxo afetado documentado no PR.
5. Documentação atualizada (`docs/` ou comentário de módulo).
6. Sem segredo em log; sem `any` novo no contrato.

### 9.2 Gates de CI

```
lint → typecheck → typecheck:server → test (node) → pytest (python)
     → contract:check → build → e2e (smoke)
```

Qualquer gate vermelho bloqueia merge.

### 9.3 Observabilidade mínima

- `/health` (liveness) e `/ready` (readiness) no Node — já existe.
- `/health` do worker com: versão, uptime, libs disponíveis, modelo de embedding, fila.
- Log estruturado com `correlation_id`, `route`, `status`, `latency_ms`.
- Painel em Configurações: Node ✅ / Python ✅ / versão / latência / último erro.

### 9.4 Versionamento

- Contrato do worker: `v1` explícito no path (`/v1/rag/query`).
- `CHANGELOG` por onda.
- Tag de release ao fim de cada marco (M0–M3).

---

## 10. Cronograma e marcos

| Semana | Onda | Entrega-chave | Marco |
|---|---|---|---|
| 1 | 0 | Python reprodutível + bugs P0 | **M0** worker sobe limpo |
| 2 | 1 | Contrato + testes Python | **M1** CI protege a fronteira |
| 3–4 | 2 | RAG real/removido + performance | **M2** inteligência confiável |
| 5–6 | 3 | Fila, métricas, E2E, runbook | **M3** operação sustentável |

### Critérios de go/no-go entre ondas

- **M0 → M1:** `/health` do worker mostra libs `true` e caminho correto; nenhum 500 no smoke.
- **M1 → M2:** contrato gerado e teste de contrato falhando de propósito foi validado.
- **M2 → M3:** p95 de `/rag/query` < 300 ms e worker reinicia sozinho após kill.
- **Fim:** bundle < 350 KB gzip e E2E verde.

---

## 11. Decisões pendentes

| # | Decisão | Opções | Recomendação |
|---|---|---|---|
| D1 | Destino do RAG | (a) ligar no chat (b) remover | **Decidido no [ADR-004](./ADR-004-RAG.md)**: o RAG nativo Node/SQLite é o oficial do chat; `/rag/query` fica opt-in e é removido se não houver consumidor até 2027-06-30. |
| D2 | Versão do Python | 3.12 / 3.13 / 3.15 | **3.12** (compatibilidade de chromadb/onnxruntime). |
| D3 | Fila de jobs | agora / depois | **Onda 3**, exceto transcrição se virar dor real antes. |
| D4 | Postgres | migrar / manter SQLite | **Manter SQLite** até métrica de concorrência justificar. |
| D5 | Sidecar leve | manter / remover | **Manter como fallback**, mas consolidar a lógica duplicada. |

---

## 12. Anexo A — Evidências da auditoria

| Ref | Arquivo | Detalhe |
|---|---|---|
| PY-A | `services/python-worker/app/config.py:14-16` | `sqlite:////app/storage/...`, `/app/storage/chroma` |
| PY-B | ambiente | `python --version` → 3.15.1; `.venv` inexistente |
| PY-C | `services/python-worker/app/voice_sidecar.py:39-65` | fallback determinístico 384 |
| PY-D | `services/python-worker/app/main.py:34-39` | retorno antecipado sem token |
| PY-E | `services/python-worker/app/main.py:117-119` | `audio_base64` sem `max_length` |
| PY-F | `server/routes/*` | nenhuma chamada a `/rag/*` |
| ND-A | `server/brain/pythonWorkerHttpClient.ts:9-11` | `PYTHON_WORKER_URL` |
| ND-A | `server/python_sidecar/pythonSidecarSupervisor.ts:160` | `PYTHON_SIDECAR_URL` |
| ND-B | `server/brain/pythonWorkerHttpClient.ts:44-46` | `catch { return null }` |
| ND-C | `server.ts:67-68` | `express.json({ limit: '15mb' })` |
| ND-F | `server/brain/sqliteBrainStore.ts:13` | `DatabaseSync` |
| ND-G | `server/python_sidecar/pythonSidecarSupervisor.ts:199-214` | máx. 3 restarts |
| ND-I | `server/media/musicResolver.ts` + `src/services/assistant/musicIntent.ts` | função duplicada |

---

## 13. Anexo B — Checklist de aceite por onda

### Onda 0
- [x] `.venv` criado com Python 3.11/3.12 por `npm run sidecar:install`
- [x] Imports essenciais OK (`sidecar:check`); `full` habilita `chromadb`/`sentence-transformers`
- [x] `/health` mostra caminho dentro do projeto no Windows
- [x] Worker sem `X-Worker-Token` responde 401
- [x] Payload acima do limite responde 413
- [x] Uma única variável de ambiente controla a URL do worker
- [x] Falha do worker gera log com path/status/latência
- [x] Headers de segurança presentes em resposta da API
- [x] JSON grande com `Content-Encoding`

### Onda 1
- [x] `npm run contract:gen` reproduzível
- [x] Cliente tipado sem `any` (`callPythonWorkerRoute`)
- [x] Teste de contrato quebra ao renomear campo (`contract:check` + `contract.test.ts`)
- [x] ≥ 25 testes pytest verdes (46)
- [x] `buildYouTubeEmbedUrl` em um único módulo
- [x] Limites de body por rota (2 MB padrão / 15 MB áudio e mídia)
- [x] Sidecar leve declarado como fallback (`kind: "light"` no `/health`)

### Onda 2
- [x] ADR do RAG registrado ([ADR-004-RAG.md](./ADR-004-RAG.md): RAG nativo no chat; `/rag/query` opt-in com prazo de revisão em 2027-06-30)
- [x] Embeddings reais com warmup (`all-MiniLM-L6-v2` quando instalado; fallback determinístico de 384 dimensões)
- [x] Semáforo de concorrência ativo (`BoundedSemaphore(2)` em TTS e STT)
- [x] SIGTERM encerra limpo (`lifespan` encerra a fila de jobs e o supervisor drena conexões)
- [x] Worker reinicia sozinho após kill (probe contínuo + backoff 1s → 5s → 15s → 60s)
- [ ] p95 de leitura SQLite < 20 ms (sem medição contínua/benchmark versionado)

### Onda 3
- [x] `/jobs` funcionando para transcrição (`POST /jobs` com `voice_transcribe`, `rag_ingest` e AST)
- [ ] Nenhum arquivo > 800 linhas (45 arquivos acima do limite no momento da auditoria)
- [x] Bundle inicial < 350 KB gzip (~286 KB gzip no build auditado)
- [ ] Painel com latência/erro/fila (métricas existem no Control Plane, mas sem painel dedicado)
- [x] E2E música/voz verde (8/8 no Playwright após corrigir o locator do HUD)
- [x] Runbook publicado (`docs/guias/runbook-operacional.md`)
