# Worker Python de ML (`services/python-worker`)

Documentação viva do worker Python do Calmon Studio IA: o processo FastAPI que executa
modelos e tarefas de ML locais (RAG, embeddings, STT/TTS, hardware, símbolos de código).
Versão do serviço: `2.1.0` (`app/__init__.py`). O código é a fonte da verdade; contagens de
rotas e status de migração ficam em `docs/referencia/ADR-017-BACKEND-RUST.md`.

Leitura relacionada: [`00-visao-geral.md`](./00-visao-geral.md),
`docs/referencia/ADR-007-PYTHON-RUNTIME.md` (runtime Python) e
`docs/referencia/ADR-017-BACKEND-RUST.md` (migração do backend).

---

## 1. Papel no sistema

O worker é o **executor de modelos/ML local** do produto. Ele não é um servidor de
aplicação: não guarda o estado do produto, não fala com o frontend e não escreve no banco
principal (`brain.db`). Ele recebe pedidos de modelo do Node (ou de qualquer cliente HTTP
autorizado) e devolve resultado.

| Capacidade | Implementação | Consumida hoje por |
|---|---|---|
| RAG vetorial (chunking, embeddings, busca) | `app/vector_store.py` + `app/rag_graph.py` | contrato tipado; sem rota Node chamando `/rag/*` |
| Embeddings locais | `app/embedding_runtime.py` + `app/voice_sidecar.py` (`/embeddings`) | contrato tipado; sem chamada Node hoje |
| STT local (faster-whisper) | `app/voice_transcribe.py` (`/voice/transcribe`, `/jobs`) | `server/voice/audioTranscription.ts`, `server/voice/livePartialTranscription.ts` |
| TTS local (Kokoro ONNX / Piper CLI) | `app/voice_sidecar.py` (`/tts`) | `server/voice/audioSynthesis.ts` (cascata do `/voice/tts`) |
| Scan de hardware (CPU/RAM/GPU) | `app/hardware_scanner.py` (`/hardware/scan`) | `server/routes/modelsRouter.ts` (`GET /models/hardware`) |
| Índice de símbolos (AST Python, regex TS/JS) | `app/symbol_indexer.py` (`/code/symbols`) | `server/routes/workspaceRouter.ts` (`POST /workspace/symbols`) |
| Fila de tarefas longas em memória | `app/jobs.py` (`/jobs`, `/jobs/{id}`, `/jobs/stats`) | `server/routes/systemRouter.ts` lê `/jobs/stats` em `/system/metrics` |
| Sincronização da memória OpenClaw | `app/vector_store.py` (`/openclaw/sync`) | contrato tipado; sem chamada Node hoje |

Características do papel:

- **Opcional e sob demanda.** O Node sobe e opera sem o worker; a UI usa fallbacks
  (Edge Neural/Web Speech para voz, busca por trigramas no Segundo Cérebro). O supervisor
  Node tenta iniciá-lo, mas degrada em vez de derrubar o app.
- **Exceção declarada da migração para Rust.** O ADR-017 mantém o worker de ML em Python
  por causa do ecossistema de modelos; ele é opcional e roda sob demanda (ADR-007).
- **Sem rede externa por contrato.** O código não faz chamadas externas (desliga a
  telemetria do ChromaDB; STT só usa arquivos locais por padrão).
- **Estado próprio.** O worker tem seu próprio SQLite (`brain_rag.db`) e diretório
  ChromaDB em `.calmon-brain/python-worker/`, separados do banco da aplicação.

---

## 2. Processo e execução

### Como sobe

| Forma | Comando/entrada | Observações |
|---|---|---|
| Supervisor Node (padrão no dev/desktop) | `startPythonSidecarSupervisor()` em `server.ts` | `python -m uvicorn app.main:app --host 127.0.0.1 --port <porta>`, cwd `services/python-worker` |
| Script npm | `npm run sidecar:worker` | `uvicorn --app-dir services/python-worker app.main:app --host 127.0.0.1 --port 8001` |
| Docker | `services/python-worker/Dockerfile` | `uvicorn app.main:app --host 0.0.0.0 --port 8001`, healthcheck em `/health` |
| Manual | `uvicorn app.main:app` dentro de `services/python-worker` | usa o token do arquivo compartilhado |

- **Porta:** `8001` por padrão. O número vem da URL do worker
  (`PYTHON_SIDECAR_URL` || `PYTHON_WORKER_URL` || `http://127.0.0.1:8001`) e é passado ao
  uvicorn pelo supervisor. `PYTHON_WORKER_PORT` existe em `WorkerSettings.port`, mas
  `app/main.py` não faz bind por conta própria (quem sobe o uvicorn define a porta).
- **Health:** `GET /health` (sem token). É o sinal usado pelo supervisor, pelo Docker e por
  `GET /voice/engines`.
- **Lifespan** (`app/main.py`): cria diretórios (`settings.ensure_dirs()`), roda
  `voice_sidecar.warmup()` (sem carregar modelos por padrão) e, no shutdown,
  `job_queue.shutdown()`.

### Quem inicia (Node)

`server/python_sidecar/pythonSidecarSupervisor.ts`:

| Aspecto | Comportamento |
|---|---|
| Autostart | Ligado por padrão; `CALMON_ENABLE_PYTHON_WORKER=0` desliga (o start manual via `POST /system/sidecar/start` continua disponível) |
| Entrada preferida | `services/python-worker/app/main.py` (`app.main:app`); se ausente, cai para o sidecar leve `server/python_sidecar/main.py` |
| Reutilização | Se já existe um worker saudável na URL, não inicia outro (`state: external`) |
| Runtime Python | `CALMON_PYTHON_HOME` → `PYTHON_BIN` → `.venv` do `appRoot` → `python`/`python3` do `PATH` (ADR-007) |
| Token | `INTERNAL_WORKER_TOKEN` (env) ou arquivo `.calmon-brain/python-worker/.worker-token`; o supervisor repassa o mesmo token ao processo Python |
| Reinício | Escada de backoff `1s → 5s → 15s → 60s`, até 5 reinícios; depois `degraded` com probe contínuo |
| Probe | A cada 30 s (`probeSidecarHealth`, timeout de 700 ms); após 5 min saudável, zera os reinícios |
| Casos especiais | Porta ocupada (`EADDRINUSE`) → reutiliza como `external`; `ModuleNotFoundError` → `unavailable` (“dependências Python ausentes”) |
| Estados | `disabled`, `external`, `starting`, `running`, `degraded`, `unavailable`, `stopped` |
| Encerramento | `stop()` envia kill e força `SIGKILL` após 3 s |

O status e o controle ficam expostos pelo Express em `GET /system/sidecar`,
`POST /system/sidecar/start` e `POST /system/sidecar/stop` (admin/developer).

---

## 3. Arquivos e módulos

| Caminho | Responsabilidade |
|---|---|
| `services/python-worker/app/__init__.py` | Metadado do pacote; `__version__ = "2.1.0"` |
| `services/python-worker/app/main.py` | Aplicação FastAPI: modelos Pydantic de request/response, dependência de token, middleware de limite de corpo, 13 endpoints, singletons (`store`, `rag_graph`, `stt_adapter`, `job_queue`) e semáforos de TTS/STT |
| `services/python-worker/app/config.py` | `WorkerSettings` (dataclass congelada) com caminhos, URLs de banco, modelos, limites e token; resolução de caminhos relativa à raiz do repositório; `ensure_dirs()`; `load_or_create_worker_token()` |
| `services/python-worker/app/jobs.py` | `JobRecord` e `JobQueueManager`: fila em memória com `ThreadPoolExecutor`, poda FIFO e estatísticas |
| `services/python-worker/app/vector_store.py` | `OpenClawVectorStore`: SQLAlchemy (SQLite WAL/Postgres) + ChromaDB + SentenceTransformers, chunking Markdown, ingestão, consulta híbrida, sync OpenClaw e diagnóstico; ORM definido lazy e thread-safe |
| `services/python-worker/app/embedding_runtime.py` | Instância única e lazy do `SentenceTransformer` por processo, com lock; disponibilidade sem carregar pesos; `reset()` para testes |
| `services/python-worker/app/rag_graph.py` | `OpenClawRagGraph` (LangGraph `retrieve → assemble_context`, com fallback sequencial) e `extract_hermes_facts` (heurística de fatos duráveis) |
| `services/python-worker/app/voice_sidecar.py` | Embeddings do endpoint `/embeddings`, TTS local (`/tts`), capacidades e warmup opcional; fallback determinístico de 384 dimensões com cache LRU |
| `services/python-worker/app/voice_transcribe.py` | `LocalSTTAdapter`: faster-whisper lazy, offline por padrão, transcrição de áudio base64 via arquivo temporário WAV |
| `services/python-worker/app/hardware_scanner.py` | `scan_hardware()`: CPU, RAM e GPUs via psutil + PowerShell CIM no Windows, com cache de 15 s |
| `services/python-worker/app/symbol_indexer.py` | `index_workspace_symbols()`: varredura confinada com AST para Python e regex para TS/JS |
| `services/python-worker/openapi.json` | OpenAPI 3.1 gerado do FastAPI; fonte do contrato TS (não editar à mão) |
| `services/python-worker/requirements.txt` | Perfil completo (RAG/TTS/STT) |
| `services/python-worker/requirements-core.txt` | Núcleo para subir a API sem modelos pesados |
| `services/python-worker/requirements-dev.txt` | Núcleo + `pytest` |
| `services/python-worker/Dockerfile` | Imagem `python:3.11-slim`, instala o perfil completo, usuário não-root, healthcheck |
| `services/python-worker/pytest.ini` | `testpaths = tests`, `addopts = -q` |
| `services/python-worker/tests/` | Suíte pytest (ver §9) |

---

## 4. Endpoints FastAPI

Todos os endpoints, exceto `/health`, exigem o header `X-Worker-Token`
(`verify_internal_token`, comparação `hmac.compare_digest`). Sem token válido: `401`;
se `settings.internal_worker_token` estiver vazio: `503` (falha fechada).

| # | Método | Caminho | Entrada | Saída | O que faz | Dependências | Chamado pelo Node hoje? |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/health` | — | `status`, `kind`, `service`, `version`, `python_version`, `data_dir`, `max_body_bytes`, `storage`, `sidecar`, `uptime_seconds` | Diagnóstico sem segredos; não carrega modelos nem abre banco | nenhuma | Sim: probe do supervisor e `GET /voice/engines` |
| 2 | POST | `/rag/ingest` | `IngestRequest` | `{workspace_slug, source_ref, chunks_indexed, vector_backend, embedding_model}` | Chunka Markdown, grava no SQLite (substitui o `source_ref`) e faz upsert no ChromaDB | SQLAlchemy/ChromaDB/SentenceTransformers (opcionais) | Não |
| 3 | POST | `/rag/query` | `QueryRequest` | `{workspace_slug, query, engine, hits[], context_markdown, elapsed_ms}` | Executa o grafo RAG (retrieve + montagem de contexto) | LangGraph (opcional) | Não |
| 4 | POST | `/rag/extract-facts` | `ExtractFactsRequest` | `{facts[], count}` | Extrai fatos duráveis por heurística de sentenças (sem LLM) | nenhuma | Não |
| 5 | POST | `/openclaw/sync` | `OpenClawSyncRequest` | `{workspace_slug, files_synced, details[]}` | Sincroniza `SOUL.md`, `MEMORY.md`, `USER.md` do diretório OpenClaw para o RAG | storage | Não |
| 6 | POST | `/embeddings` | `EmbeddingRequest` | `EmbeddingsResponse` (`model`, `dimensions`, `vectors`) | Vetores locais do SentenceTransformer ou fallback determinístico de 384d | sentence-transformers (opcional) | Não |
| 7 | POST | `/tts` | `TtsRequest` | `TtsResponse` (`audioBase64`, `mimeType`, `provider`) | Sintetiza fala local: Kokoro ONNX (padrão) ou Piper CLI | `kokoro-onnx`, `soundfile`, binário Piper | Sim: `server/voice/audioSynthesis.ts` (cascata `/voice/tts`) |
| 8 | GET | `/hardware/scan` | — | `{os, cpu{...}, ram{...}, gpus[], has_nvidia_cuda}` | Lê CPU/RAM/GPU do host com cache de 15 s | psutil (opcional), PowerShell no Windows | Sim: `GET /models/hardware` |
| 9 | POST | `/voice/transcribe` | `VoiceTranscribeRequest` | `VoiceTranscribeResponse` (`ok`, `available`, `text`, `language`, `confidence`, `duration_seconds`, `error`) | Transcreve áudio base64 com faster-whisper | faster-whisper (opcional) | Sim: fallback de `/voice/transcribe` e parciais do Modo Live |
| 10 | POST | `/code/symbols` | `SymbolIndexRequest` | `{ok, root, files_scanned, count, symbols[]}` | Índice de funções/classes (Python AST; TS/JS por regex) | stdlib (`ast`, `re`) | Sim: `POST /workspace/symbols` |
| 11 | GET | `/jobs/stats` | — | `JobQueueStats` | Retrato da fila em memória para diagnóstico | `app/jobs.py` | Sim: `GET /system/metrics` (via cliente) |
| 12 | POST | `/jobs` | `JobCreateRequest` | `JobCreateResponse` (202, `job_id`, `type`, `status`) | Enfileira `voice_transcribe`, `rag_ingest` ou `code_symbols` sem bloquear a request | `app/jobs.py` | Não |
| 13 | GET | `/jobs/{job_id}` | path `job_id` | `JobStatusResponse` ou 404 | Estado, progresso, resultado/erro e timestamps do job | `app/jobs.py` | Não |

### Limites de payload validados

| Endpoint | Limite |
|---|---|
| Todos | Corpo acima de `PYTHON_WORKER_MAX_BODY_BYTES` (16 MiB por padrão) → `413`, checado pelo header `Content-Length` |
| `/rag/ingest` | `workspace_slug` 1–64; `source_ref` 1–255; `content` 1–200 000 chars |
| `/rag/query` | `query` 1–2 000; `top_k` 1–20 (default 6) |
| `/rag/extract-facts` | `transcript` 10–50 000 |
| `/embeddings` | 1–64 textos; cada texto ≤ 8 000 chars |
| `/tts` | `text` 1–1 200; `voice` ≤ 64; `speed` 0.5–2.0; `engine` ≤ 32 |
| `/voice/transcribe` | `audio_base64` ≤ 14 000 000 chars; `language` 2–12 (default `pt`) |
| `/code/symbols` | `project_path` 1–512; `max_files` 10–2 000 (default 300) |
| `/jobs` | `type` ∈ `voice_transcribe|rag_ingest|code_symbols`; `payload` livre |

### Códigos de erro

| Status | Quando |
|---|---|
| `401` | Header ausente ou token inválido em rota protegida |
| `503` | Token interno não configurado; TTS/STT ocupados (semáforos); nenhum motor TTS instalado |
| `413` | `Content-Length` acima do limite |
| `422` | Validação Pydantic (inclui job inválido e `rag_ingest` sem `source_ref`/`content`) |
| `404` | `GET /jobs/{job_id}` para job inexistente |
| `400` | `Content-Length` não numérico |

### Endpoints do Node que tocam o worker

| Rota Node | Arquivo | Uso do worker |
|---|---|---|
| `GET /models/hardware` | `server/routes/modelsRouter.ts` | `GET /hardware/scan` (timeout 900 ms) |
| `POST /workspace/symbols` | `server/routes/workspaceRouter.ts` | `POST /code/symbols` (timeout 4 s, confinado à raiz do workspace) |
| `POST /voice/transcribe` | `server/routes/voiceCompanionRouter.ts` → `server/voice/audioTranscription.ts` | `POST /voice/transcribe` como último fallback da cascata (timeout 12 s) |
| Parciais do Modo Live | `server/voice/livePartialTranscription.ts` | `POST /voice/transcribe` (timeout 8 s, somente worker local) |
| `POST /voice/tts` | `server/routes/voiceCompanionRouter.ts` → `server/voice/audioSynthesis.ts` | `POST /tts` (timeout 6 s; 503 pausa novas tentativas por 60 s) |
| `GET /voice/engines` | `server/routes/voiceCompanionRouter.ts` | `GET /health` (timeout 600 ms) |
| `GET /system/sidecar`, `POST /system/sidecar/start|stop` | `server/routes/systemRouter.ts` | Estado/controle do supervisor (não é HTTP ao worker) |
| `GET /system/metrics` | `server/routes/systemRouter.ts` | `GET /jobs/stats` (timeout 900 ms, cache de 5 s) |

---

## 5. Estado em memória e caches

| Onde | Estado | Ciclo de vida/observações |
|---|---|---|
| `app/main.py` | `store`, `rag_graph`, `stt_adapter`, `job_queue`, `STARTED_AT` | Singletons do processo, criados no import |
| `app/main.py` | `_TTS_SEMAPHORE`, `_STT_SEMAPHORE` (`BoundedSemaphore(2)`) | Limita 2 sínteses e 2 transcrições simultâneas nas rotas diretas; excedente recebe 503. Jobs (`/jobs`) chamam o adaptador sem passar por esses semáforos |
| `app/jobs.py` | `_jobs` (`OrderedDict`), `_executor` (2 threads), `_lock` | Até 200 registros; os mais antigos são descartados; resultados só em memória (somem ao reiniciar); sem cancelamento |
| `app/embedding_runtime.py` | `_embedder`, `_load_attempted`, `_lock` | Modelo carregado uma vez; falha fica cacheada até `reset()` |
| `app/vector_store.py` | Flags de módulo `HAS_SQLALCHEMY`, `HAS_CHROMADB`, `HAS_SENTENCE_TRANSFORMERS`; `Base`/`OpenClawDocumentRow` | Calculadas no import sem abrir recurso |
| `app/vector_store.py` (instância) | `_engine`, `_session_factory`, `_chroma_client`, `_sql_ready`, `_chroma_ready`, `_sql_lock`, `_chroma_lock` | Inicialização lazy e thread-safe na primeira operação de storage |
| `app/rag_graph.py` | `_compiled`, `_compile_attempted`, `_lock` | Grafo LangGraph compilado sob demanda; falha cai no fluxo sequencial |
| `app/hardware_scanner.py` | `_cached_specs`, `_last_scan_time` | Cache de 15 s; em cache-hit atualiza RAM e carga de CPU |
| `app/voice_sidecar.py` | `_KOKORO`, `_KOKORO_LOCK`; `_cached_deterministic_384` (`lru_cache(maxsize=512)`) | Modelo TTS e vetores determinísticos reaproveitados |
| `app/voice_transcribe.py` | `_model`, `_lock` | Modelo Whisper carregado na primeira transcrição |
| Disco (não memória) | `.calmon-brain/python-worker/brain_rag.db`, `chroma/`, `workspaces/default/`, `.worker-token` | Persistência própria do worker; não é o banco da aplicação |

---

## 6. Variáveis de ambiente

### Lidas pelo worker

| Nome | Default | Efeito |
|---|---|---|
| `PYTHON_WORKER_DATA_DIR` | `<repo>/.calmon-brain/python-worker` | Raiz de dados: banco, Chroma, workspaces e token |
| `INTERNAL_WORKER_TOKEN` | arquivo `.worker-token` (gerado, 64 hex) | Token exigido em `X-Worker-Token`; precedência sobre o arquivo |
| `PYTHON_WORKER_PORT` | `8001` | Guardada em `settings.port`; não faz bind (a porta real vem do comando uvicorn) |
| `DATABASE_URL` | `sqlite:///<data_dir>/brain_rag.db` | Banco SQL do RAG (SQLite WAL ou Postgres/psycopg) |
| `CHROMA_PERSIST_DIR` | `<data_dir>/chroma` | Diretório persistente do ChromaDB |
| `OPENCLAW_MEMORY_DIR` | `<data_dir>/workspaces/default` | Diretório lido por `/openclaw/sync` |
| `EMBEDDING_MODEL` | `sentence-transformers/all-MiniLM-L6-v2` | Nome do modelo do SentenceTransformer |
| `RAG_CHUNK_SIZE` | `1200` | Tamanho máximo do chunk (chars) |
| `RAG_CHUNK_OVERLAP` | `180` | Sobreposição entre chunks |
| `PYTHON_WORKER_MAX_BODY_BYTES` | `16777216` (16 MiB) | Limite de corpo HTTP |
| `PYTHON_WORKER_WARMUP` | desligado | `1` pré-carrega embedder e Kokoro no lifespan |
| `KOKORO_ONNX_MODEL` | `models/kokoro-v1.0.onnx` (relativo ao cwd) | Modelo ONNX do Kokoro |
| `KOKORO_VOICES_BIN` | `models/voices-v1.0.bin` (relativo ao cwd) | Banco de vozes do Kokoro |
| `PIPER_BIN_PATH` | vazio | Executável do Piper (TTS alternativo) |
| `PIPER_MODEL_PATH` | vazio | Modelo do Piper |
| `PIPER_SAMPLE_RATE` | `22050` | Taxa usada ao empacotar o PCM do Piper em WAV |
| `calmon_STT_MODEL` | `base` | Modelo do faster-whisper |
| `calmon_STT_DEVICE` | `cpu` | Dispositivo (`cpu`, `cuda`, …) |
| `calmon_STT_COMPUTE_TYPE` | `int8` | Tipo de computação do faster-whisper |
| `calmon_MODEL_DIR` | vazio | `download_root`/diretório de modelos locais do Whisper |
| `calmon_STT_OFFLINE` | ligado (`true`) | `local_files_only`: não baixa modelos em runtime |
| `calmon_WORKSPACE_ROOT` | vazio | Raiz permitida para `/code/symbols` (quando vazio, qualquer diretório existente) |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OLLAMA_HOST` | vazio | Lidas só por `WorkerSettings.configured_providers()` (booleano de presença); a função não é usada hoje |

> Atenção à grafia: as variáveis de STT/workspace usam o prefixo minúsculo `calmon_`
> exatamente como no código (`calmon_STT_MODEL`, `calmon_WORKSPACE_ROOT`, …). No Windows a
> comparação de env é case-insensitive; no POSIX, não.

### Lidas pelo Node/supervisor para falar com o worker

| Nome | Default | Efeito |
|---|---|---|
| `PYTHON_SIDECAR_URL` | — | URL do worker (precedência) |
| `PYTHON_WORKER_URL` | `http://127.0.0.1:8001` | URL alternativa/histórica |
| `CALMON_ENABLE_PYTHON_WORKER` | autostart ligado | `0` desliga só o start automático |
| `CALMON_PYTHON_HOME` | — | Venv/prefixo Python (ADR-007) |
| `PYTHON_BIN` | — | Interpretador explícito |
| `CALMON_APP_ROOT` | `process.cwd()` | Raiz usada para achar o worker e o `.venv` |
| `INTERNAL_WORKER_TOKEN` | arquivo compartilhado | Token repassado ao processo Python e ao cliente HTTP |

---

## 7. Funções centrais

### RAG, storage e embeddings

| Função | Arquivo | O que faz |
|---|---|---|
| `_chunk_markdown(content, max_chars, overlap)` | `app/vector_store.py` | Divide Markdown por cabeçalhos (`#`/`##`/`###`) preservando o heading; seções longas são fatiadas com overlap |
| `OpenClawVectorStore.ingest_document(...)` | `app/vector_store.py` | Gera ids `chk_<sha256[:24]>`, apaga linhas antigas do mesmo `workspace_slug`+`source_ref`, insere no SQLite e faz upsert no Chroma; devolve backend usado |
| `OpenClawVectorStore.query(...)` | `app/vector_store.py` | Busca semântica no Chroma (similaridade `1 - distância`, top_k 1–20); se vazio/indisponível, fallback por interseção de tokens no SQLite |
| `OpenClawVectorStore.sync_openclaw_markdown_dir(...)` | `app/vector_store.py` | Sincroniza somente `SOUL.md`, `MEMORY.md`, `USER.md` do diretório base |
| `OpenClawVectorStore.diagnostics()` | `app/vector_store.py` | Flags de disponibilidade e caminhos, sem inicializar nada |
| `_fallback_embed(text, dims=128)` | `app/vector_store.py` | Vetor hash determinístico normalizado para o storage quando não há modelo |
| `embedding_runtime.get_embedder()` | `app/embedding_runtime.py` | Carrega (uma vez, com lock) o `SentenceTransformer` compartilhado; falhas também são cacheadas |
| `embedding_runtime.module_available(name)` | `app/embedding_runtime.py` | `find_spec` sem importar o módulo |
| `voice_sidecar.embed_texts(texts)` | `app/voice_sidecar.py` | Implementa `/embeddings`: modelo real ou fallback 384d (LRU 512) |

### Grafo RAG e fatos

| Função | Arquivo | O que faz |
|---|---|---|
| `OpenClawRagGraph.run(...)` | `app/rag_graph.py` | Compila o grafo sob demanda e executa; sem LangGraph roda os nós em sequência |
| `OpenClawRagGraph._build_graph()` | `app/rag_graph.py` | `StateGraph`: `retrieve → assemble_context → END` |
| `OpenClawRagGraph.engine_name` | `app/rag_graph.py` | `langgraph` ou `sequential_fallback` |
| `extract_hermes_facts(transcript)` | `app/rag_graph.py` | Sentenças ≥16 chars (até 12) viram fatos `user` (preferência) ou `memory`, com tags e confiança 0.9/0.85 |

### Voz (TTS/STT)

| Função | Arquivo | O que faz |
|---|---|---|
| `voice_sidecar.synthesize(text, voice, speed, engine)` | `app/voice_sidecar.py` | Kokoro ONNX primeiro (exceto `engine=piper_local`), depois Piper; `None` se nenhum motor; velocidade final limitada a 0.75–1.8 e texto a 1200 chars |
| `voice_sidecar.try_load_kokoro()` | `app/voice_sidecar.py` | Carrega `kokoro_onnx.Kokoro` só se modelo e vozes existirem; falha vira `None` |
| `voice_sidecar._kokoro_available()` / `_piper_ready()` | `app/voice_sidecar.py` | Disponibilidade por pacote/arquivos/config, sem instanciar modelo |
| `voice_sidecar.capabilities()` | `app/voice_sidecar.py` | Resumo exibido em `/health` (`embeddings`, `tts.kokoro_onnx`, `tts.piper`) |
| `voice_sidecar.warmup()` | `app/voice_sidecar.py` | Pré-carga opt-in via `PYTHON_WORKER_WARMUP` |
| `voice_sidecar._wrap_pcm16_in_wav(...)` | `app/voice_sidecar.py` | Empacota o PCM bruto do Piper em WAV reproduzível |
| `LocalSTTAdapter.transcribe_base64(...)` | `app/voice_transcribe.py` | Decodifica base64, checa faster-whisper, grava WAV temporário, transcreve com VAD e devolve texto/idioma/confiança/duração |
| `LocalSTTAdapter._load_model()` | `app/voice_transcribe.py` | Carrega `WhisperModel` uma vez (modelo, device, compute, offline) |

### Hardware, símbolos, fila e infraestrutura

| Função | Arquivo | O que faz |
|---|---|---|
| `scan_hardware()` | `app/hardware_scanner.py` | CPU/RAM/GPU com cache de 15 s; no Windows consulta WMI via PowerShell (`Win32_Processor`, `Win32_VideoController`) |
| `_read_memory_fallback()` / `_cpu_load_fallback()` | `app/hardware_scanner.py` | psutil quando instalado; senão valores fixos (16 GB RAM, carga 0) |
| `index_workspace_symbols(root, max_files)` | `app/symbol_indexer.py` | Rejeita symlinks e raiz fora de `calmon_WORKSPACE_ROOT`; ignora `node_modules`, `.git`, `.venv`, `dist`, `__pycache__`, etc.; AST para `.py`, regex para TS/JS; retorna até 1500 símbolos |
| `JobQueueManager.submit/get/stats/shutdown` | `app/jobs.py` | Enfileira em `ThreadPoolExecutor`, rastreia `queued → running (10%) → completed/failed (100%)`, poda registros antigos |
| `verify_internal_token(x_worker_token)` | `app/main.py` | Dependência de auth (401/503) |
| `limit_request_body(request, call_next)` | `app/main.py` | Middleware de limite por `Content-Length` (413) |
| `load_or_create_worker_token(data_dir)` | `app/config.py` | Env → arquivo existente → gera 64 hex com permissão `0600` (efêmero se não puder persistir) |
| `_resolve_path(value, default)` / `ensure_dirs()` | `app/config.py` | Caminhos relativos à raiz do repositório; cria dados/Chroma/memória/DB antes de abrir recursos |

---

## 8. Dependências

Três perfis: `requirements-core.txt` (núcleo), `requirements.txt` (completo) e
`requirements-dev.txt` (teste). O Dockerfile instala o perfil completo.

| Biblioteca | Perfil | Para que serve no worker |
|---|---|---|
| `fastapi` + `uvicorn[standard]` | core | API e servidor ASGI |
| `pydantic` | core | Validação dos modelos de request/response |
| `pydantic-settings` | core | Declarada; a configuração real usa dataclass (`app/config.py`) |
| `python-dotenv` | core | Declarada; não importada pelo código do worker |
| `httpx` | core | Cliente HTTP usado pelo `TestClient` do FastAPI nos testes |
| `sqlalchemy` | core | Camada SQL do RAG (SQLite WAL ou Postgres) |
| `aiosqlite` | core | Driver SQLite assíncrono declarado; o worker usa engine síncrona |
| `psycopg[binary]` | completo | Driver PostgreSQL quando `DATABASE_URL` aponta para Postgres |
| `langgraph` | completo | Grafo RAG (`rag_graph.py`); sem ele, fallback sequencial |
| `sentence-transformers` | completo | Embeddings locais (`all-MiniLM-L6-v2`) |
| `chromadb` | completo | Busca vetorial persistente (HNSW cosine) |
| `posthog` | completo | Pin de compatibilidade para a telemetria do chromadb 0.5.23 (desligada no cliente) |
| `numpy` | completo | Base numérica de embeddings/Chroma |
| `kokoro-onnx` + `soundfile` | completo | TTS local do Kokoro e escrita de WAV |
| `faster-whisper` | completo | STT local (Whisper CTranslate2) |
| `pytest` | dev | Suíte de testes |

Sem as dependências pesadas o worker continua subindo (perfil core) e cada recurso degrada:
embeddings determinísticos, busca por tokens, `/tts` 503 e STT indisponível.

---

## 9. Testes

Configuração: `services/python-worker/pytest.ini` (`testpaths = tests`, `-q`).
`tests/conftest.py` define `PYTHON_WORKER_DATA_DIR` temporário e `INTERNAL_WORKER_TOKEN`
antes de importar `app.main`, isolando banco/token do usuário.

Como rodar:

```powershell
# Recomendado (resolve interpretador e instala requirements-dev se necessário)
npm run test:python

# Direto no diretório do worker
cd services/python-worker
python -m pytest           # ou: pytest tests -q
```

| Arquivo | Cobertura | Testes |
|---|---|---|
| `tests/test_health.py` | 200, identidade do serviço, versão do Python, data dir absoluto, storage/limite, capacidades de voz | 6 |
| `tests/test_auth.py` | `/health` aberto; 401 sem token/errado; token correto; `/rag/extract-facts` protegido | 6 |
| `tests/test_config.py` | Raiz do projeto, data dir default/env, resolução de caminhos, URL SQLite, precedência/criação do token, `ensure_dirs` | 10 |
| `tests/test_embeddings.py` | Formato do contrato, 384 dimensões no fallback, normalização, determinismo, diferença entre textos | 5 |
| `tests/test_jobs.py` | Token obrigatório, enfileirar/concluir transcrição, 404, stats da fila, `rag_ingest` com argumentos nomeados | 6 |
| `tests/test_lazy_loading.py` | `/health` e `capabilities()` não carregam modelos; warmup opt-in; storage lazy; embedder compartilhado; grafo compila sob demanda | 7 |
| `tests/test_limits.py` | 65 textos, texto >8 000, TTS vazio/>1 200/speed fora da faixa, áudio >14 MB, corpo > limite (413) | 7 |
| `tests/test_transcribe.py` | Áudio vazio, base64 inválido, sem faster-whisper, contrato com motor simulado, offline padrão | 5 |
| `tests/test_tts.py` | 503 sem motor, 503 texto em branco, contrato com motor simulado, 401 sem token | 4 |

Total: 56 funções de teste.

---

## 10. Integração com Node/Rust

### Contrato HTTP com o Node

- **URL base:** `resolvePythonWorkerUrl()` em `server/python_sidecar/workerEndpoint.ts`
  (`PYTHON_SIDECAR_URL` || `PYTHON_WORKER_URL` || `http://127.0.0.1:8001`, normalizada sem
  barra final).
- **Auth:** header `X-Worker-Token`; o token vem de `INTERNAL_WORKER_TOKEN` ou do arquivo
  compartilhado `.calmon-brain/python-worker/.worker-token`
  (`server/python_sidecar/workerToken.ts`).
- **Cliente:** `callPythonWorkerRoute()`/`callPythonWorkerJson()` em
  `server/brain/pythonWorkerHttpClient.ts`. Timeout padrão 2.5 s, retorna `null` em falha
  (o worker é opcional), registra métricas (`calls`, `failures`, `lastError`,
  `lastFailureAt`) e loga aviso.
- **Tipos:** `src/shared/contracts/pythonWorker.ts` é gerado de
  `services/python-worker/openapi.json` por `scripts/contract-gen.mjs`
  (`npm run contract:gen` / `npm run contract:check`). O compilador impede rota/corpo
  inválidos; se o worker mudar o schema sem regenerar, o check falha.

Fluxo resumido:

```
React → Express (/voice/tts, /voice/transcribe, /models/hardware, /workspace/symbols,
                /system/metrics, /voice/engines)
          │
          ├─ supervisor Node (spawn uvicorn, token, probe, restart)
          ▼
   Python/FastAPI 127.0.0.1:8001  (services/python-worker)
          │
          ├─ SQLite brain_rag.db + ChromaDB (.calmon-brain/python-worker)
          └─ modelos locais (SentenceTransformer, Whisper, Kokoro, Piper)
```

### Rust

Hoje **não existe** cliente nem supervisor do worker Python no Rust: uma busca em
`src-rust/` não encontra referências a `pythonWorkerHttpClient`,
`resolvePythonWorkerUrl` ou `pythonSidecarSupervisor`. O ADR-017 mantém o worker Python
como exceção declarada; as rotas que o consomem continuam no Express enquanto não migram.

O que falta para o Rust chamá-lo:

1. Cliente HTTP (reqwest) com o mesmo contrato de rotas e timeout/degradação do Node.
2. Leitura do token compartilhado (`INTERNAL_WORKER_TOKEN` ou arquivo `.worker-token`).
3. Resolução de URL/porta (`PYTHON_SIDECAR_URL`/`PYTHON_WORKER_URL`, default 8001).
4. Gestão de processo/health equivalente ao supervisor Node (ou reutilização do mesmo
   sidecar já iniciado pelo Node).
5. Migração das rotas consumidoras (`/voice/tts`, `/voice/transcribe`,
   `/models/hardware`, `/workspace/symbols`, `/system/metrics`).

---

## 11. Pendências e limites conhecidos

- **`/openclaw/sync` no Windows:** a checagem de confinamento em
  `sync_openclaw_markdown_dir` compara `str(candidate).startswith(str(resolved_base) + "/")`.
  Caminhos resolvidos no Windows usam `\`, então a condição é sempre falsa e nenhum arquivo
  é sincronizado (`files_synced: 0`). Verificado com `pathlib` no ambiente Windows.
- **Dockerfile × configuração:** a imagem cria `/app/storage/chroma` e
  `/app/storage/workspaces` e roda como usuário não-root, mas `app/config.py` deriva o data
  dir da raiz do projeto (no container, `/`). Sem `PYTHON_WORKER_DATA_DIR` explícito, os
  caminhos não coincidem com os diretórios criados/permissionados na imagem.
- **Porta em `settings.port` não é usada:** quem faz bind é o uvicorn iniciado pelo
  supervisor, pelo npm ou pelo Dockerfile.
- **`configured_providers()` sem consumidor:** a função existe em `app/config.py`, mas não
  é chamada em lugar nenhum do repositório.
- **Fila de jobs é volátil:** sem persistência, sem cancelamento e sem progresso
  intermediário (só 10% ao iniciar e 100% ao terminar); o histórico é podado em 200
  registros e some no restart.
- **Dimensões de fallback inconsistentes:** o storage RAG usa hash de 128 dimensões
  (`_fallback_embed` em `vector_store.py`) enquanto `/embeddings` usa 384 dimensões
  (`deterministic_384_embedding` em `voice_sidecar.py`). Busca semântica real exige o
  SentenceTransformer instalado.
- **Reingestão não remove vetores antigos do Chroma:** `ingest_document` apaga as linhas do SQLite por `workspace_slug`+`source_ref`, mas faz apenas `upsert` no Chroma; ids antigos (`chk_<hash do conteúdo>`) permanecem quando o conteúdo muda ou encolhe. O fallback SQL lê apenas dados novos; a busca semântica pode devolver chunks obsoletos.
- **Dimensão do embedding entre ingestão e consulta:** se o modelo disponível mudar entre indexar e consultar (ex.: fallback de 128d e depois SentenceTransformer), a consulta ao Chroma usa dimensão diferente da armazenada e não há tratamento de exceção em `query()`.
- **Perfil core sem IA:** sem `chromadb`, `sentence-transformers`, `faster-whisper` e
  `kokoro-onnx`, RAG cai em busca por tokens, STT fica indisponível e `/tts` responde 503.
- **Modelos não são baixados em runtime:** STT exige modelo já presente
  (`calmon_MODEL_DIR`/cache local) com `calmon_STT_OFFLINE` ligado; Kokoro exige
  `models/kokoro-v1.0.onnx` e `models/voices-v1.0.bin` (ou env) relativos ao cwd.
- **Limite de corpo só por `Content-Length`:** requests sem esse header (chunked) não são
  barrados pelo middleware.
- **7 dos 13 endpoints sem consumidor Node hoje:** `/rag/ingest`, `/rag/query`,
  `/rag/extract-facts`, `/openclaw/sync`, `/embeddings`, `POST /jobs` e
  `GET /jobs/{job_id}` existem no contrato, mas nenhuma rota Node os chama.
- **Sem integração com o Rust:** ver §10 (cliente, token, supervisor e rotas faltantes).
- **Runtime Python:** o Dockerfile fixa 3.11 e o código se declara 3.11, mas o ADR-007
  registra que o runtime empacotado deve ser 3.12/3.13 (falta de wheels de `onnxruntime`
  no 3.15). Alinhar versão do runtime empacotado, Dockerfile e dependências.
- **Contrato gerado:** alterar `app/main.py` sem rodar `npm run contract:gen` deixa
  `openapi.json` e `src/shared/contracts/pythonWorker.ts` desatualizados (o
  `npm run contract:check` acusa).
