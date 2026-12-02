# Runbook Operacional — Calmon Studio (Node + Worker Python)

## 1. Inicialização e Encerramento

| Modo | Comando | Observação |
| :--- | :--- | :--- |
| Desenvolvimento (Node + Vite + Python Sidecar) | `npm run dev` | Sobe Express em `:3000` e supervisor Python em `:8001`. |
| Produção (build + start) | `npm run build && npm run build:server && NODE_ENV=production npm start` | Serve `dist/` com cache imutável em `/assets/*`. |
| Worker Python isolado | `npm run sidecar:worker` | Sobe FastAPI/Uvicorn (`services/python-worker`) na porta `8001`. |
| Desativar Python Sidecar | `CALMON_ENABLE_PYTHON_WORKER=0 npm run dev` | App opera 100% em Node com fallbacks nativos. |
| Instalar / Validar ambiente Python | `npm run sidecar:install` / `npm run sidecar:check` | Cria `.venv` (Python 3.11/3.12) e valida imports. |

- **Shutdown gracioso**: envie `SIGINT` ou `SIGTERM`. O servidor sinaliza `503` no `/readyz`, aguarda até `10s` para drenar conexões/SSE, executa `PRAGMA wal_checkpoint` + `PRAGMA optimize` no SQLite e encerra o worker Python.

---

## 2. Health Probes & Observabilidade

| Endpoint | Autenticação | Uso |
| :--- | :--- | :--- |
| `GET /livez` | Pública | Liveness do processo Node (sem depender do banco). |
| `GET /readyz` | Pública | Readiness (`503` durante shutdown ou erro de integridade SQLite). |
| `GET /api/v1/system/health` | Pública | Status resumido dos componentes. |
| `GET /api/v1/system/health/details` | Sessão | Uptime, versão Node, estado do `python_sidecar`, `python_worker_metrics` e `route_metrics`. |
| `GET /api/v1/system/metrics` | Sessão | Latência média/máxima, contagem e erros por rota + métricas do worker. |
| `GET /api/v1/system/sidecar` | Sessão | Estado atual do supervisor (`starting`, `running`, `degraded`, `external`, `stopped`, `unavailable`). |
| `POST /api/v1/system/sidecar/start` / `stop` | Admin | Reinicia ou para manualmente o worker Python. |

---

## 3. Recuperação de Incidentes

### 3.1 Worker Python em estado `degraded` ou `unavailable`
1. Verifique `GET /api/v1/system/sidecar` para ler `lastError`.
2. Valide o ambiente Python com `npm run sidecar:check`. Se faltar dependência, rode `npm run sidecar:install`.
3. O supervisor executa probe contínuo a cada `30s` e backoff `1s → 5s → 15s → 60s`. Para forçar subida imediata, chame `POST /api/v1/system/sidecar/start`.

### 3.2 Erro `401` entre Node e Worker Python
- Ambos compartilham `INTERNAL_WORKER_TOKEN` (via env ou arquivo `.jarvis-brain/python-worker/internal-worker.token`).
- Se um worker externo foi iniciado manualmente sem o mesmo token, encerre-o e deixe o supervisor subir ou exporte o mesmo `INTERNAL_WORKER_TOKEN` nos dois processos.

### 3.3 SQLite WAL corrompido ou travado
- O `LocalSqliteBrainStore` executa `PRAGMA quick_check(1)` na abertura e move automaticamente arquivos corrompidos para `.jarvis-brain/backups/` antes de recriar o banco.
- Para backup manual sob demanda: `POST /api/v1/system/backup` (gera snapshot consistente via `VACUUM INTO`).

---

## 4. Contrato OpenAPI (Node ↔ Python)

Sempre que alterar rotas ou schemas Pydantic em `services/python-worker/app/main.py`:
1. Regenere o contrato e os tipos TypeScript: `npm run contract:gen`
2. Valide no CI / local: `npm run contract:check`
3. Rode as duas suítes de testes: `npm run test:python && npm test`

