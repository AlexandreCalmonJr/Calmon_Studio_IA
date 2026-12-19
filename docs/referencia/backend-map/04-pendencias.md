# Pendências consolidadas

Consolidação do que falta para retirar o Express, cruzando o mapa dos runtimes
(`01-node.md`, `02-rust.md`, `03-python.md`) com o estado atual do Axum.
Contagens de rotas são aproximadas: mudam a cada grupo migrado.

## Números atuais

| Item | Valor |
|---|---|
| Rotas de domínio no Node | 490 (+ borda: `/livez`, `/readyz`, `/internal/realtime/broadcast`, `/ws`) |
| Rotas ainda no Express | ≈183 |
| `calmon-api` | 675 testes verdes |
| `calmon-storage` | 206 testes verdes |
| `calmon-services` | 38 testes verdes |
| Endpoints do worker Python | 13 (7 sem consumidor no Node) |

## O que falta por grupo

| Grupo | Restantes | Depende de |
|---|---:|---|
| (h) Outros: CRUD multi-namespace, packs, OAuth/integrações, system router, skills, notebooks, mock endpoints | ≈110 | estado efêmero do Node, rede/OAuth, disco |
| (d) Cofre/criptografia: login/sessão, provider-keys, PIN/DPAPI, Sentinela | 33 | `vault_crypto` (pronto) + auth mutável, DPAPI, rate limit |
| (e) Execução no SO: winget, sidecar, backup, hardware, sandbox exec, workspace em disco | 24 | `platform.rs` (Win32 pronto) + spawn de ferramentas externas |
| (a) Binários/multipart: ZIP, XLSX, PDF/PPTX/PNG, uploads, downloads, assets | ≈20 | crates de zip/xlsx/pdf/image/tempfile extra |
| (g) Runtime de IA restante: python/reindex|extract-facts|status, mcp discover/invoke, scheduler, canais, assistant metrics | ≈14 | ponte stdio (pronta), workspace store/registry (prontos), MCP supervisor, filas |
| (f) WebSocket/eventos: sync, assistants, sentinel, IDE apply/restore | 9 | `axum/ws` + barramento de eventos nativo |
| (c) Voz/companion: push, pair, heartbeat, commands, devices | 8 | estado efêmero + WS |
| (b) Áudio: TTS, STT, engines | 3 | provedores de áudio/ffmpeg |

Borda: WebSocket nativo e a retirada de `/internal/realtime/broadcast`.
Worker Python: continua como exceção declarada (ADR-007) e deve virar sidecar
obrigatório se o produto for IA local.

## O que já existe no Rust (não reimplementar)

- **Provider IA**: `OpenAiClient`, `SseDecoder`, `run_tool_loop`; runtime do assistente sob flag.
- **Turno**: `turn_context` (contexto, skills, memórias, orçamento), `assistant_loop`.
- **Orquestração**: `orchestration` (plano multiagente, agente invocado, orçamento, recitação, intenções).
- **Runs/artefatos**: `durable_runs`, `artifact_storage`, `artifact_engine`, `sandbox`, `redaction`.
- **Cérebro**: `calmon-services::python_worker` (HTTP), `python_bridge` (stdio JSON-RPC), `WorkspaceMemoryStore`, `WorkspaceRegistry`, `SessionLaneQueue`, `lane_queue`.
- **Control plane**: registry, policy, gateway, executor, aprovações, undo, auditoria, MCP JSON-RPC.
- **Storage**: cofre (`vault_crypto`), lease de escritor, repositórios por domínio.

## Próximas fatias recomendadas (ordem)

1. Trocar `POST /memory/search` para a ponte stdio (`hybrid_search`) e migrar
   `GET /python/status`, `POST /python/reindex`, `POST /python/extract-facts`.
2. `mcp/servers/:id/discover` e `/invoke` (supervisor MCP + ponte).
3. Fechar o runtime de IA: `assistant/metrics`, `scheduler/*`, `channels/*`.
4. Cofre/auth (33 rotas).
5. Execução no SO (24 rotas).
6. Binários/mídia (20 rotas).
7. WebSocket nativo (9 rotas + borda).
8. Grupo (h) restante.
9. Atualizar os contratos `axum-*.mjs` (o `axum-chat.mjs` ainda trata rotas
   migradas como adiadas) e cumprir as 72 h de monitoramento.

## Dívidas encontradas na documentação

- Worker Python: Dockerfile/main.py em **3.11** enquanto o ADR-007 registra 3.12/3.13.
- Fallbacks de embedding com dimensões diferentes: **128d** (`vector_store`) × **384d** (`voice_sidecar`).
- `/openclaw/sync` não sincroniza no Windows; `settings.port` não é usado no bind;
  reingestão não remove vetores antigos; limite de corpo só por `Content-Length`;
  fila de jobs volátil (sem persistência/cancelamento).
- `ARCHITECTURE.md` conta 489 rotas + 1 `router.all`; o código tem 490 + 1 `router.use`.
- `CALMON_SQLITE_PATH` não é lido pelo Node (só pelo `calmon-storage` do Rust e contratos).
- Diferenças declaradas do `/chat/stream`: busca web (grounding do Gemini) e mídia
  (imagem/vídeo/planilha) sem provedor no runtime Rust; renderização binária de
  artefatos no grupo de binários; quarentena/pausa por agente no Node.
