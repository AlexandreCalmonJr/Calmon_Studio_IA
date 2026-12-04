# Infraestrutura Plugável e Microsserviços (`server/infra/`, `server/python_sidecar/`, `services/`)

## 1. `server/infra/` — Adaptadores Plugáveis do Control Plane

| Arquivo | Responsabilidade |
| :--- | :--- |
| `infraRegistry.ts` | `createHubInfraRegistry`: instancia e compartilha todos os adaptadores vivos entre os roteadores e o `DurableRunEngine`. |
| `databaseAdapter.ts` | Camada dual SQLite WAL + PostgreSQL/`pgvector` (`POSTGRES_PGVECTOR_DDL`, `parseMaskedPostgresUrl`). |
| `queueAdapter.ts` | Fila durável em SQLite + cliente Redis RESP2 real (`encodeRespCommand`, `parseRespReply`, `executeRedisPipeline`). |
| `storageAdapter.ts` | `LocalConfinedStorageAdapter` (SHA-256 + anti-traversal) + S3/MinIO/GCS com assinatura `signAwsV4Request`. |
| `sandboxRunner.ts` | `PluggableSandboxRunner`: modo `local_confined` (allowlist) e containers Docker efêmeros (`HARDENED_DOCKER_ISOLATION_FLAGS`). |
| `mcpSupervisor.ts` | `McpRuntimeSupervisor`: descoberta e invocação JSON-RPC 2.0 (`stdio` / `http`) com validação anti-SSRF (`validateMcpHttpEndpoint`, `validateMcpStdioCommand`). |
| `channelsAndScheduler.ts` | Agendador 24/7 com parser cron 5 campos (`matchesCronDate`, `computeNextRunIso`) e gateway de canais (`verifyChannelWebhookToken`). |
| `infraAdapters.test.ts` | Testes integrados de storage, database, sandbox, MCP, scheduler, Docker e Redis RESP2. |

---

## 2. `server/python_sidecar/` — Sidecar Python Embutido

| Arquivo | Responsabilidade |
| :--- | :--- |
| `pythonSidecarSupervisor.ts` | `startPythonSidecarSupervisor`: inicia/reutiliza `uvicorn` junto com o servidor Node (backoff exponencial, detecção de Python/venv). |
| `main.py` | FastAPI opcional para `/health`, `/embeddings` (384d ONNX / determinístico) e TTS local (Kokoro/Piper). |
| `requirements.txt` | Dependências mínimas (`fastapi`, `uvicorn`, `pydantic`). |
| `pythonSidecarSupervisor.test.ts` | Testes de resolução de porta, binário Python, backoff e registro de status. |

---

## 3. `services/python-worker/` — Worker Python 3.11 (Porta `8001`)

| Arquivo | Responsabilidade |
| :--- | :--- |
| `Dockerfile` / `requirements.txt` | Imagem `python:3.11-slim` com FastAPI, Uvicorn, SQLAlchemy, LangChain/LangGraph, ChromaDB e Sentence-Transformers. |
| `app/__init__.py` | Metadados do pacote (`__version__ = "2.1.0"`). |
| `app/config.py` | `WorkerSettings` carregadas exclusivamente do ambiente no servidor. |
| `app/main.py` | API FastAPI autenticada por `x-worker-token` (`verify_internal_token`): RAG ingest/query, Hermes facts, sync OpenClaw, hardware, AST e voz. |
| `app/rag_graph.py` | `OpenClawRagGraph` e `extract_hermes_facts` (LangChain/LangGraph). |
| `app/vector_store.py` | `OpenClawVectorStore` (SQLAlchemy SQLite WAL/Postgres + ChromaDB + fallback de embeddings). |
| `app/symbol_indexer.py` | `index_workspace_symbols` (AST Python + parser TS/JS). |
| `app/hardware_scanner.py` | `scan_hardware` (CPU, RAM, GPU). |
| `app/voice_sidecar.py` | Embeddings ONNX 384d e TTS local opcional (Kokoro/Piper). |
| `app/voice_transcribe.py` | `LocalSTTAdapter` (Whisper / `faster-whisper`), modo offline por padrão (`JARVIS_STT_OFFLINE=1`, `local_files_only`); o modelo vem de `JARVIS_MODEL_DIR`/`JARVIS_STT_MODEL` e nunca é baixado em runtime. |

---

## 4. `services/go-gateway/` — Edge Gateway & Crawler Go 1.23 (Porta `8080`)

| Arquivo | Responsabilidade |
| :--- | :--- |
| `Dockerfile` / `go.mod` | Build estático Alpine (`module jarvis-go-gateway`). |
| `main.go` | Inicializa `config.Load()`, cria `proxy.NewRouter()` e sobe `http.Server` com timeouts. |
| `internal/config/config.go` | Lê porta, URLs upstream (`brain` e `python-worker`) e RPS do rate limit. |
| `internal/middleware/ratelimit.go` | Token bucket por IP (`NewIPLimiter`, `Allow`, `Wrap`). |
| `internal/crawler/crawler.go` | `ValidatePublicHTTPS` (anti-SSRF) e `CrawlBatch`. |
| `internal/proxy/router.go` | `NewRouter` e `probeHTTP` (reverse proxy, health checks agregados e endpoint de crawl). |

