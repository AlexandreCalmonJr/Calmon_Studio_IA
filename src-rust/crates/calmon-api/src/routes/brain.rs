// Domínio `brain` (`server/brain/brainRouter.ts`) — Lote T da Fase 4.
// ## Enumeração das 51 rotas do Node + a rota extra do worker (montadas em `/api/v1/brain`)
// | # | Rota | Auth | Estado / dependência | Situação |
// |---|---|---|---|---|
// | 1 | `GET /health` | pública | store (perfil ativo, saúde, workspace do admin) + uptime do processo | **migrada** (uptime aproximado; Gemini do ambiente) |
// | 2 | `GET /info` | sessão | store + adaptadores de infraestrutura + contadores | **migrada** (contadores do SQLite; sem probe de rede) |
// | 3 | `PATCH /identity` | sessão | grava `brain_identity` + auditoria | **migrada sob flag** |
// | 4 | `GET /schema` | sessão | saúde do banco + estatísticas de tabelas | **migrada** (workspace sob lease → 503 sem escritor) |
// | 5 | `GET /profiles` | sessão | lê `brain_profiles` | **migrada** |
// | 6 | `POST /profiles` | sessão | grava `brain_profiles` + auditoria | **migrada sob flag** |
// | 7 | `POST /profiles/:id/activate` | sessão | grava perfil ativo + callback no estado do Node | **migrada sob flag** (sem o callback `onActiveBrainChanged`) |
// | 8 | `POST /profiles/:id/ping` | sessão | probe HTTP externo + grava saúde | **migrada sob flag** (probe com timeout de 3 s) |
// | 9 | `DELETE /profiles/:id` | sessão | grava `brain_profiles` + auditoria | **migrada sob flag** |
// | 10 | `GET /workspaces` | sessão | lê `agent_workspaces` + índices do workspace ativo | **migrada** (workspace ativo sob lease) |
// | 11 | `POST /workspaces` | sessão | cria diretório + `state.db` próprio | **migrada sob flag** (fila serial + registro) |
// | 12 | `POST /workspaces/:slug/activate` | sessão | muta o workspace ativo | **migrada sob flag** (fila serial + registro) |
// | 13 | `GET /memory/markdown` | sessão | lê o `WorkspaceMemoryStore` ativo | **migrada** (workspace ativo sob lease) |
// | 14 | `PUT /memory/markdown/:filename` | sessão | worker Python + fila serial + grava | **migrada sob flag** (ponte stdio ou `/embeddings` + lane serial) |
// | 15 | `GET /memory/entries` | sessão | lê o workspace ativo | **migrada** (workspace ativo sob lease) |
// | 16 | `POST /memory/entries` | sessão | worker Python + fila + grava | **migrada sob flag** (vetorização + lane serial) |
// | 17 | `DELETE /memory/entries/:id` | sessão | fila serial + grava | **migrada sob flag** (lane serial) |
// | 18 | `POST /memory/search` | sessao | worker Python (busca hibrida) | **migrada** (workspace ativo + `/rag/query`) |
// | 19 | `GET /python/status` | sessao | worker Python + filas | **migrada** (ponte stdio + workspace ativo + lane queue) |
// | 20 | `POST /python/reindex` | sessao | worker Python + fila + grava | **migrada** (ponte stdio ou `/embeddings` + lane serial + workspace ativo) |
// | 21 | `POST /python/extract-facts` | sessão | worker Python + fila + grava | **migrada** (ponte stdio ou `/rag/extract-facts` + lane serial) |
// | 22 | `GET /lanes` | sessão | snapshot da fila em memória + `session_lane_jobs` | **migrada** |
// | 23 | `GET /mcp/servers` | sessão | lê `mcp_servers` + `mcp_tool_logs` | **migrada** |
// | 24 | `POST /mcp/servers` | sessão + admin | grava `mcp_servers` + auditoria | **migrada sob flag** |
// | 25 | `PATCH /mcp/servers/:id/approval` | sessão + admin | grava `mcp_servers` + auditoria | **migrada sob flag** |
// | 26 | `POST /mcp/servers/:id/discover` | sessão + admin | runtime MCP stdio/HTTP + grava | **migrada sob flag** |
// | 27 | `POST /mcp/servers/:id/invoke` | sessão + admin | runtime MCP + worker Python + grava logs | **migrada sob flag** |
// | 28 | `DELETE /mcp/servers/:id` | sessão + admin | grava `mcp_servers` + auditoria | **migrada sob flag** |
// | 29 | `POST /export` | sessão | lê `agents`/`skills`/`agent_skills`/`workflows`/`knowledge_documents` + perfil ativo | **migrada** (leitura; sem o sync em memória) |
// | 30 | `POST /import` | sessão | valida o pacote + grava as 5 tabelas + auditoria | **migrada** (sem writer: 503; sem lane/fila do Node) |
// | 31 | `GET /backups` | sessão | diretório de backups derivado do `brain.db` (disco) | **migrada** |
// | 32 | `POST /backup` | sessão | `VACUUM INTO` + grava | **migrada sob flag** (sem fila/lane do Node) |
// | 33 | `POST /bundle/preview` | sessão | gera bundle duplo em memória | **migrada** (ZIP armazenado; DEFLATE no Express) |
// | 34 | `POST /bundle.zip` | sessão | download ZIP binário | **migrada** (ZIP armazenado; DEFLATE no Express) |
// | 35 | `GET /infra/diagnostics` | sessão | adaptadores Postgres/Redis/storage/sandbox/MCP | **migrada** (adaptadores locais; probe de rede no Express) |
// | 36 | `POST /infra/postgres/migrate` | sessão | DDL no PostgreSQL | **migrada** (caminho SQLite; Postgres sem driver) |
// | 37 | `GET /sandbox/sessions` | sessão | diagnóstico do sandbox + `sandbox_sessions` | **migrada** |
// | 38 | `POST /sandbox/exec` | sessão + admin | executa comando no SO e grava a sessão sob lease | **migrada** |
// | 39 | `GET /mcp/runtime` | sessão | supervisor MCP | **migrada** |
// | 40 | `GET /scheduler/status` | sessão | daemon em memória (nada persistido) | **migrada** |
// | 41 | `POST /scheduler/tick` | sessão | executa jobs (IA/MCP) + grava runs | **migrada** (mesmo ciclo do daemon) |
// | 42 | `POST /scheduler/toggle` | sessão | liga/desliga o daemon (memória) | **migrada** |
// | 43 | `GET /scheduler/jobs` | sessão | lê `scheduled_jobs` + daemon | **migrada** |
// | 44 | `POST /scheduler/jobs` | sessão | grava `scheduled_jobs` (validação cron) | **migrada sob flag** |
// | 45 | `POST /scheduler/jobs/:id/run` | sessão | executa job (IA/MCP/fluxo) + grava runs | **migrada** (executor completo) |
// | 46 | `DELETE /scheduler/jobs/:id` | sessão | grava `scheduled_jobs` + desliga fluxo | **migrada sob flag** |
// | 47 | `GET /channels/bindings` | sessão | lê `channel_bindings` + prontidão de envio | **migrada** |
// | 48 | `POST /channels/bindings` | sessão | grava `channel_bindings` (valida provider) | **migrada sob flag** |
// | 49 | `POST /channels/bindings/:id/test-reply` | sessão | busca o vínculo do dono + envio externo | **migrada** |
// | 50 | `DELETE /channels/bindings/:id` | sessão | grava `channel_bindings` | **migrada sob flag** |
// | 51 | `POST /channels/webhook/:provider` | segredo do canal | agente executor (IA) + roteia mensagem | **migrada** (inbound + IA + envio de saída) |
// | 52 | `POST /openclaw/sync` | sessão | worker Python (`/openclaw/sync`) + workspace ativo | **migrada** (rota extra: não existe no Node) |
// ## Fronteira declarada
// As rotas ainda no Express dependem do daemon do agendador (estado em
// memória do processo) ou do estado insubstituível do Node (contadores vivos,
// adaptadores de infraestrutura Postgres/Redis/S3 e os probes de rede). O
// runtime MCP (discover/invoke e `GET /mcp/runtime`) está migrado
// ([`crate::control_plane::mcp_supervisor`]); `GET /info`,
// `GET /infra/diagnostics`, `POST /infra/postgres/migrate` e o bundle
// (`POST /bundle/preview|bundle.zip`) também, com as diferenças declaradas
// nos handlers e em [`crate::control_plane::brain_infra`] /
// [`crate::control_plane::brain_bundle`].
// O Axum assume as bordas SQLite e o runtime MCP; o resto continua no Express.
// ## Saúde, schema e perfil ativo
// `GET /health` é pública e lê o perfil ativo (`brain_profiles`), a saúde do
// SQLite (`PRAGMA journal_mode`/`quick_check`), o workspace ativo do dono
// legado (`admin`, o default do Node) e `GEMINI_API_KEY` do ambiente (o
// `isGeminiApiConfigured`). Diferenças declaradas: `uptime_seconds` começa na
// primeira requisição desta rota no processo Axum (o Node conta desde a
// construção do store); sem perfil isolado a resposta é 500 JSON `{error}`
// (o Express devolve o 500 padrão em HTML).
// `GET /schema` responde `{mode:'local_sqlite', schema_version, storage_path,
// journal_mode, db_size_bytes, tables}` com a identidade, a saúde do banco e
// as contagens de `CORE_SQLITE_TABLES` (tabela ausente derruba a rota, como o
// `SELECT COUNT(*)` do Node) + estatísticas do workspace ativo. A parcela do
// workspace abre o perfil ativo sob o lease `brain`, então a rota responde
// 503 sem o escritor.
// `POST /profiles/:id/activate` marca `is_active` em transação e audita
// `brain.profile.activated`, respondendo `{active, activeProfileId,
// profiles}` (404 `Cérebro não encontrado.`). O callback
// `onActiveBrainChanged` do Express não tem equivalente: não há perfil ativo
// em memória para atualizar no Axum. `POST /profiles/:id/ping` porta o
// `probeBrainHealth` com `reqwest` (timeout de 3 s): perfil local atual
// responde online com latência 3 sem rede, URL inválida vira offline com o
// motivo da validação e a saúde (`status`, `latency_ms`, `last_checked_at`)
// é gravada no perfil antes de responder `{profile, profiles, detail}`.
// ## Apps e mock
// `GET /apps`, `POST /apps/scaffold`, `GET /apps/:id/download`,
// `DELETE /apps/:id` e as rotas de mock **não** pertencem ao
// `brainRouter.ts`: vivem no `studiosRouter.ts` e são tratadas pelo domínio
// `studios` ([`crate::routes::studios`]), onde as de apps seguem adiadas pelo
// `appProjectStore` em memória do Node. Nada migra neste arquivo.
// ## Export / Import (`.calmon-pack`)
// `POST /export` lê `agents`, `skills`, `agent_skills`, `workflows` e
// `knowledge_documents` com os mesmos limites e a mesma ordem do Node e monta
// `{schemaVersion:'1.0', format:'calmon-brain-pack', exportedAt, sourceBrain,
// agents, skills, workflows, knowledge}`. O `syncSnapshotBeforeExport` do
// Express não existe aqui: o SQLite já é a fonte da verdade e não há
// `serverState` em memória para sincronizar. `POST /import` porta
// `validatecalmonBrainPack` (mesmos limites, defaults e mensagens) e grava o
// pacote normalizado nas mesmas tabelas numa transação sob o lease `brain`,
// seguida do log de auditoria `brain.pack.imported`. O callback
// `onPackImported`, que só atualiza as listas em memória do Express, e a lane
// serial `pack-migration` não têm equivalente: as linhas gravadas no SQLite
// são o efeito durável. O import fica sempre registrado e responde 503 sem
// escritor; o export é leitura e não exige o lease.
// ## OpenClaw sync e fila de jobs do worker (rotas extras)
// `POST /openclaw/sync` **não existe** no `brainRouter.ts` nem em outro
// roteador Node: é capacidade do worker Python
// (`sync_openclaw_markdown_dir` em `app/vector_store.py`), listada no mapa do
// backend como "sem chamada Node hoje". A rota Axum
// `/api/v1/brain/openclaw/sync` é a primeira superfície de aplicação: exige
// sessão, resolve o workspace ativo do dono sob o lease `brain`
// ([`open_active_workspace`]) e envia apenas `{workspace_slug}` ao worker
// (contrato `OpenClawSyncRequest`; o corpo do cliente não é encaminhado). A
// resposta do worker (`{workspace_slug, files_synced, details[]}`) volta sem
// alteração; worker offline vira 500 `{error}` como nas demais rotas do
// worker. Os caminhos lidos (`OPENCLAW_MEMORY_DIR`, default
// `<data_dir>/workspaces/default`) são configuração do processo do worker, não
// do Axum.
// **Bug conhecido preservado:** no Windows, `sync_openclaw_markdown_dir`
// compara `str(candidate).startswith(str(resolved_base) + "/")`; com `\` a
// condição é sempre falsa e nenhum arquivo é sincronizado (`files_synced: 0`).
// O Axum repassa o resultado sem corrigir: a correção pertence ao worker.
// A fila de jobs do worker (`POST /jobs`, `GET /jobs/stats`,
// `GET /jobs/{job_id}`) também não tem rota no `brainRouter.ts` (o cliente Node
// só consulta `/jobs/stats` internamente para diagnóstico), então nenhuma rota
// Axum foi criada: é capacidade do worker ainda sem superfície de aplicação.
// ## Memória Markdown e entradas
// `GET /memory/markdown` e `GET /memory/entries` abrem o perfil ativo sob o
// lease `brain` (a abertura do `WorkspaceMemoryStore` semeia o `state.db` e os
// Markdown), então respondem 503 sem escritor. As escritas
// (`PUT /memory/markdown/:filename`, `POST /memory/entries`,
// `DELETE /memory/entries/:id`) só existem sob a flag, vetorizam no worker
// antes de entrar na lane serial e gravam o índice na mesma lane
// (`replaceChunksForSource`/`addMemoryEntry`/`deleteMemoryEntry`). O dono é o
// usuário da sessão (o Node usa o admin default). Com a ponte stdio o worker
// faz o chunking (`chunk_and_vectorize`); no servidor FastAPI completo, que
// não expõe esse método, o chunking Markdown é feito em Rust (mesmo algoritmo
// de `python_worker.py`) e só os vetores vêm de `POST /embeddings`. O
// `POST /rag/ingest` não é usado porque indexa no store próprio do worker
// (ChromaDB/SQL), fora do `state.db` do perfil.
// ## Agendador, canais e backups
// O daemon 24/7 (`startDaemon`) foi portado para
// [`crate::control_plane::scheduler_daemon`]: `GET /scheduler/status` e
// `POST /scheduler/toggle` operam o MESMO estado em memória do loop de 30 s
// (intervalo clampado em 2 s..5 min, `enabled !== false`, contadores, in-flight
// e `last_error` no formato `{daemon: {...}}` do Node). Nada do estado do
// daemon é persistido (`app_state_snapshots`/tabelas só guardam as rotinas),
// como no Express. O daemon sobe no boot quando este processo é o dono do
// agendador (escritor `brain`) e o Express desliga o dele no mesmo cenário
// (`brainRouter.ts`), então só um processo executa rotinas vencidas.
// `GET /scheduler/jobs`, o CRUD de rotinas e o CRUD de vínculos de canal
// leem/gravam `scheduled_jobs` e `channel_bindings`.
// `POST /scheduler/tick` e `POST /scheduler/jobs/:id/run` portam o executor
// (`tickDueJobs`/`triggerJobNow`/`executeJob`): seleção das rotinas devidas
// (`enabled`, fora de execução e `next_run_at <= agora`), run + dois passos em
// `agent_runs`/`agent_run_steps`, atualização de `last_run_at`,
// `last_status` e `next_run_at`, e o recibo `{job, runId, outputSummary,
// status}`. O tick executa UM ciclo (o mesmo do loop do daemon) e compartilha
// com ele as travas anti-duplicação em memória do processo. `agent_prompt` usa o runtime OpenAI-compatible
// ([`AppState::assistant_loop`]) quando presente e, sem ele, registra a falha
// (o Node cairia no modo local "concluído"); `mcp_tool` invoca pelo supervisor
// MCP; `workflow` chama o mesmo núcleo da rota `POST /workflows/:id/run`
// ([`crate::routes::workflows::execute_saved_workflow`]), que executa os nós,
// grava o run/`last_run_*` do fluxo e as memórias do Segundo Cérebro sob o
// lease `workflows` (domínio separado do `brain`, liberado antes de o alvo
// rodar). O executor do Node não emite evento WS próprio (os eventos do
// runner de fluxo ficam no Express junto com a execução de fluxos). O
// `webhook_secret_hint` e a
// prontidão de saída vêm do ambiente do processo, como no Node.
// `POST /backup` grava o snapshot
// `VACUUM INTO` e o `audit_logs`; o log em memória
// (`serverState.serverLogs`) e o broadcast em tempo real não existem no
// Axum, e a fila serial (`laneQueue`) do Node não é usada aqui. Ao remover
// uma rotina de fluxo, o Node desliga `schedule_enabled` em memória e
// re-grava `saved_workflows`; aqui o mesmo ajuste é feito direto no snapshot
// `app_state_snapshots['saved_workflows']`.
// ## Webhook de canais e test-reply
// `POST /channels/webhook/:provider` é público no Node (sem sessão/CSRF):
// autentica pelo header `x-calmon-channel-secret` contra
// `CHANNEL_<PROVIDER>_WEBHOOK_SECRET`, com a mesma comparação em tempo
// constante (`timingSafeEqual`) e as mesmas respostas literais (400
// `Canal inválido.`, 401 `Assinatura de webhook ausente ou inválida (...)`,
// 404 `Nenhum vínculo ativo encontrado para ...`). O processamento inbound é
// o do Node: vínculo ativo por provider/chat, toque em `last_message_at`, run
// `channel_24x7` com três passos (`plan`, `model`, `response`), IA pelo
// runtime OpenAI-compatible ([`AppState::assistant_loop`], mesma instrução de
// sistema) e os mesmos fallbacks locais quando não há runtime ou o provedor
// falha. O recibo `{status:'routed', run_id, user_id, delivery}` é idêntico.
// O **envio da resposta de saída** (Telegram/Discord/Slack/WhatsApp) é o
// `sendChannelOutboundReply` do Node: mesmo corpo por provedor, mesmos cortes
// em unidades UTF-16, timeout de 1–15 s (default 8 s) e o formato
// `OutboundDeliveryResult` (`sent`/`skipped_unconfigured`/`failed` com
// `http_status`). Sem token o provedor é `skipped_unconfigured` com o texto
// literal do Node; `POST /channels/bindings/:id/test-reply` migra a busca do
// vínculo do dono (404 literal) e devolve `{binding, delivery}` no mesmo
// formato. Diferença declarada: a mensagem de erro de rede é a do `reqwest`
// (o Node usa a do `fetch`).
// Diferenças declaradas: `findChannelBinding` e
// `touchChannelBindingActivity` não existem no `BrainRepository`, então são
// SQL local sobre `connection()` (mesma query `enabled = 1 LIMIT 1` e mesmo
// UPDATE de `last_message_at`/`updated_at`). As escritas do webhook (toque +
// run + passos + fechamento) usam o lease `brain` em duas janelas
// transacionais: uma falha no fechamento desfaz o run em vez de deixá-lo
// `running` como no Node. Erros internos de SQLite viram 404 `{error}` como o
// catch do Node; erros de lease continuam 503/409.
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo `brain`: lease → epoch → conexão
// gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
// rotas de escrita não existem aqui e o Express atende como hoje.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::control_plane::brain_bundle::{build_dual_mode_bundle_zip, resolve_deployment_options};
use crate::control_plane::brain_infra::{
    database_diagnostics, parse_masked_postgres_url, parse_masked_redis_url, queue_diagnostics,
    storage_diagnostics, POSTGRES_PGVECTOR_DDL,
};
use crate::control_plane::clock::parse_iso_ms;
use crate::control_plane::mcp_supervisor::{
    DiscoveryStatus, McpRuntimeSupervisor, McpServerModel, McpSupervisorStore, McpToolDescriptor,
};
use crate::control_plane::sandbox::{self, SandboxConfig, SandboxDriver, StdProcessRunner};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::IntoResponse;
use axum::routing::{delete, get, patch, post, put};
use axum::{Extension, Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{
    js_encode_uri_component, js_len, js_slice, js_string, js_trim, js_truthy, AppendRunStepInput,
    BrainError, BrainRepository, CreateAgentRunInput, DurableRunsRepository,
    RecordSandboxSessionInput, StorageError, UpdateAgentRunPatch,
};
use serde_json::{json, Map, Value};
pub fn router(state: AppState) -> Router<AppState> {
    // As rotas de escrita só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `brain`).
    let writes_enabled = state.brain_writer.is_some();
    let mut routes = Router::new()
        .route("/api/v1/brain/schema", get(brain_schema))
        .route("/api/v1/brain/info", get(brain_info))
        .route("/api/v1/brain/infra/diagnostics", get(infra_diagnostics))
        .route(
            "/api/v1/brain/infra/postgres/migrate",
            post(postgres_migrate),
        )
        .route("/api/v1/brain/bundle/preview", post(bundle_preview))
        .route("/api/v1/brain/bundle.zip", post(bundle_zip))
        .route("/api/v1/brain/profiles", get(list_profiles))
        .route("/api/v1/brain/workspaces", get(list_workspaces))
        .route("/api/v1/brain/memory/markdown", get(list_memory_markdown))
        .route("/api/v1/brain/memory/entries", get(list_memory_entries))
        .route("/api/v1/brain/memory/search", post(memory_search))
        .route("/api/v1/brain/python/status", get(python_status))
        .route(
            "/api/v1/brain/python/extract-facts",
            post(python_extract_facts),
        )
        .route("/api/v1/brain/python/reindex", post(python_reindex))
        .route("/api/v1/brain/openclaw/sync", post(openclaw_sync))
        .route("/api/v1/brain/lanes", get(list_lanes))
        .route("/api/v1/brain/mcp/servers", get(list_mcp_servers))
        .route("/api/v1/brain/mcp/runtime", get(mcp_runtime))
        .route("/api/v1/brain/sandbox/sessions", get(list_sandbox_sessions))
        .route("/api/v1/brain/sandbox/exec", post(execute_sandbox))
        .route("/api/v1/brain/scheduler/status", get(scheduler_status))
        .route("/api/v1/brain/scheduler/toggle", post(toggle_scheduler))
        // Tick e execução manual gravam runs/datas: registrados sempre para
        // responder 503 sem o escritor `brain` (como `POST /import`).
        .route("/api/v1/brain/scheduler/tick", post(tick_scheduler))
        .route(
            "/api/v1/brain/scheduler/jobs/{id}/run",
            post(run_scheduler_job),
        )
        .route("/api/v1/brain/scheduler/jobs", get(list_scheduler_jobs))
        .route(
            "/api/v1/brain/channels/bindings",
            get(list_channel_bindings),
        )
        .route(
            "/api/v1/brain/channels/bindings/{id}/test-reply",
            post(test_channel_binding_reply),
        )
        .route("/api/v1/brain/backups", get(list_backups))
        // Export é leitura (não exige o lease). O import fica sempre
        // registrado e responde 503 sem o escritor `brain`, como o import de
        // pacotes de agente em `agents.rs`.
        .route("/api/v1/brain/export", post(export_brain_pack))
        .route("/api/v1/brain/import", post(import_brain_pack));
    if writes_enabled {
        routes = routes
            .route("/api/v1/brain/identity", patch(update_identity))
            .route("/api/v1/brain/profiles", post(create_profile))
            .route("/api/v1/brain/profiles/{id}", delete(delete_profile))
            .route(
                "/api/v1/brain/profiles/{id}/activate",
                post(activate_profile),
            )
            .route("/api/v1/brain/profiles/{id}/ping", post(ping_profile))
            .route("/api/v1/brain/workspaces", post(create_workspace))
            .route(
                "/api/v1/brain/workspaces/{slug}/activate",
                post(activate_workspace),
            )
            .route(
                "/api/v1/brain/memory/markdown/{filename}",
                put(save_memory_markdown),
            )
            .route("/api/v1/brain/memory/entries", post(create_memory_entry))
            .route(
                "/api/v1/brain/memory/entries/{id}",
                delete(delete_memory_entry),
            )
            .route("/api/v1/brain/mcp/servers", post(create_mcp_server))
            .route(
                "/api/v1/brain/mcp/servers/{id}/approval",
                patch(approve_mcp_server),
            )
            .route(
                "/api/v1/brain/mcp/servers/{id}/discover",
                post(discover_mcp_server),
            )
            .route(
                "/api/v1/brain/mcp/servers/{id}/invoke",
                post(invoke_mcp_server),
            )
            .route("/api/v1/brain/mcp/servers/{id}", delete(delete_mcp_server))
            .route("/api/v1/brain/scheduler/jobs", post(upsert_scheduler_job))
            .route(
                "/api/v1/brain/scheduler/jobs/{id}",
                delete(delete_scheduler_job),
            )
            .route(
                "/api/v1/brain/channels/bindings",
                post(upsert_channel_binding),
            )
            .route(
                "/api/v1/brain/channels/bindings/{id}",
                delete(delete_channel_binding),
            )
            .route("/api/v1/brain/backup", post(create_backup));
    }
    let routes = routes
        // Ordem de execução (de fora para dentro): sessão → CSRF/Origin →
        // senha pendente, como o `requireAuth`; o papel é checado no handler
        // das 3 rotas MCP de escrita (mesma ordem do `requireRole`).
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    // O webhook de canais é público no Node (autentica pelo segredo do canal,
    // não por sessão): fica fora das camadas de sessão/CSRF acima. O
    // `GET /health` do Cérebro também é público (sem `requireAuth` no Node).
    let public_routes = Router::new()
        .route("/api/v1/brain/health", get(brain_health))
        .route(
            "/api/v1/brain/channels/webhook/{provider}",
            post(channel_webhook),
        );
    Router::new().merge(routes).merge(public_routes)
}
// `requireRole('admin')` do Express: 403 `{detail, code}` (o wrapper da API
// acrescenta o `code`), executado depois da sessão/CSRF/senha.
fn require_admin(session: &SessionUser) -> Result<(), BrainRouteError> {
    if session.role == Role::Admin {
        return Ok(());
    }
    Err(BrainRouteError::Detail {
        status: StatusCode::FORBIDDEN,
        detail: "Permissão insuficiente. Esta ação requer perfil: admin.".to_owned(),
        code: "forbidden",
    })
}
// Erro local do domínio.
///
// `brainRouter.ts` responde os erros de handler como `{error}`; o wrapper da
// API acrescenta `code` (`api_error`/`not_found`). [`ApiError`] cobre
// 401/403/409/503/500 e os envelopes já padronizados.
enum BrainRouteError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
    /// `{error, code}` sem `detail` (formato literal das rotas do Cérebro).
    ErrorBody {
        status: StatusCode,
        error: String,
        code: &'static str,
    },
    /// Corpo JSON arbitrário (paridade exata com o Express).
    Body {
        status: StatusCode,
        body: Value,
    },
}
impl From<ApiError> for BrainRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl IntoResponse for BrainRouteError {
    fn into_response(self) -> axum::response::Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail {
                status,
                detail,
                code,
            } => (
                status,
                Json(DetailCodeError {
                    detail,
                    code: code.to_owned(),
                }),
            )
                .into_response(),
            Self::ErrorBody {
                status,
                error,
                code,
            } => (status, Json(json!({ "error": error, "code": code }))).into_response(),
            Self::Body { status, body } => (status, Json(body)).into_response(),
        }
    }
}
fn storage_path(state: &AppState) -> Result<std::path::PathBuf, BrainRouteError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para brain.").into()
        })
}
fn storage_error(err: StorageError) -> BrainRouteError {
    tracing::warn!(error = %err, "falha ao consultar brain no SQLite");
    ApiError::internal("Falha ao consultar os dados do Cérebro.").into()
}
// Executa uma leitura no pool READ-ONLY via `spawn_blocking` (rusqlite é
// síncrono e não pode bloquear o runtime).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&BrainRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = BrainRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de brain falhou: {err}")))?
    .map_err(storage_error)
}
// Executa uma escrita sob lease. O `Err` externo cobre lease/join (503/409);
// o `Err` interno é o erro de regra de negócio do handler.
async fn run_write<T, F>(state: &AppState, op: F) -> Result<Result<T, BrainError>, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&BrainRepository) -> Result<T, BrainError> + Send + 'static,
{
    let writer = state.brain_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = BrainRepository::writable(db_path)?;
            Ok(op(&repo))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de brain falhou: {err}")))?
    .map_err(|err| BrainRouteError::Api(err.into_api_error(domain)))
}
// Converte o erro interno da operação no formato do Express.
fn operation_error(err: BrainError, status: StatusCode) -> BrainRouteError {
    let code = if status == StatusCode::NOT_FOUND {
        "not_found"
    } else {
        "api_error"
    };
    match err {
        BrainError::Message(message) => BrainRouteError::ErrorBody {
            status,
            error: message,
            code,
        },
        BrainError::Storage(err) => {
            tracing::warn!(error = %err, "falha de SQLite na escrita de brain");
            BrainRouteError::ErrorBody {
                status,
                error: "Falha ao gravar no banco do Cérebro.".to_owned(),
                code,
            }
        }
    }
}
fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}
// ==================== SAÚDE & SCHEMA ====================
// `CORE_SQLITE_TABLES` de `server/brain/models.ts` (ordem preservada: o
// `getTableStats` do Node conta nesta ordem e falha na primeira ausente).
const CORE_SQLITE_TABLES: [&str; 43] = [
    "brain_identity",
    "brain_profiles",
    "paired_devices",
    "agents",
    "skills",
    "agent_skills",
    "agent_references",
    "chat_sessions",
    "chat_messages",
    "knowledge_documents",
    "workflows",
    "workflow_runs",
    "audit_logs",
    "agent_workspaces",
    "session_lane_jobs",
    "mcp_servers",
    "mcp_tool_logs",
    "provider_vault_keys",
    "installed_packs",
    "agent_cores",
    "custom_packs",
    "app_state_snapshots",
    "app_tasks",
    "coding_session_messages",
    "agent_conversation_history",
    "auth_users",
    "auth_sessions",
    "agent_runs",
    "agent_run_steps",
    "run_artifacts",
    "sandbox_sessions",
    "scheduled_jobs",
    "channel_bindings",
    "chat_folders",
    "studio_projects",
    "studio_project_documents",
    "prompt_templates",
    "prompt_versions",
    "artifact_versions",
    "studio_project_chunks",
    "user_quotas",
    "usage_ledger",
    "studio_module_usage",
];
// `Date.now()` em ms (sufixo do id de auditoria do Node).
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}
// `store.getUptimeSeconds()`.
///
// O Node conta desde a construção do store; o `AppState` do Axum não guarda o
// início do processo, então o relógio começa na primeira requisição desta
// rota (diferença declarada no cabeçalho).
fn process_uptime_seconds() -> u64 {
    static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    STARTED
        .get_or_init(std::time::Instant::now)
        .elapsed()
        .as_secs()
}
// `getActiveWorkspace(owner)` do `workspaceMcpRepo.ts`: a ordenação
// `is_active DESC, created_at ASC` faz a primeira linha ser a ativa (ou a
// primeira do dono); o dono vazio normaliza para `admin`.
fn active_workspace_slug(
    repo: &BrainRepository,
    owner: &str,
) -> Result<Option<String>, StorageError> {
    let owner = owner.trim();
    let owner = if owner.is_empty() { "admin" } else { owner };
    let mut stmt = repo.connection().prepare(
        "SELECT slug FROM agent_workspaces WHERE owner_user_id = ?1 \
         ORDER BY is_active DESC, created_at ASC LIMIT 1",
    )?;
    let mut rows = stmt.query([owner])?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get(0)?)),
        None => Ok(None),
    }
}
// `getTableStats()` da parcela core: `SELECT COUNT(*)` de cada
// `CORE_SQLITE_TABLES`, como o store do Node (tabela ausente é erro).
fn core_table_stats(repo: &BrainRepository) -> Result<Vec<Value>, StorageError> {
    let mut stats = Vec::with_capacity(CORE_SQLITE_TABLES.len());
    for table in CORE_SQLITE_TABLES {
        let rows: i64 = repo.connection().query_row(
            &format!("SELECT COUNT(*) AS total FROM {table}"),
            [],
            |row| row.get(0),
        )?;
        stats.push(json!({ "table": table, "rows": rows }));
    }
    Ok(stats)
}
// `getActiveBrainProfile()`: perfil com o id ativo ou o primeiro da lista.
fn active_profile_from_listing(listed: &Value) -> Option<Value> {
    let profiles = listed.get("profiles").and_then(Value::as_array)?;
    let active_id = listed
        .get("activeProfileId")
        .and_then(Value::as_str)
        .unwrap_or("brain_local_primary");
    profiles
        .iter()
        .find(|profile| profile.get("id").and_then(Value::as_str) == Some(active_id))
        .or_else(|| profiles.first())
        .cloned()
}
// 1. `GET /health` (pública).
///
// `{status, brain_mode, database_engine, journal_mode, sqlite_integrity,
// db_size_bytes, active_workspace, gemini_configured, uptime_seconds,
// timestamp}` com os mesmos fallbacks do Node. O workspace ativo é o do dono
// legado `admin` (default do `getActiveWorkspace()`); sem nenhum, responde
// 500 JSON com a mensagem lançada pelo repositório.
async fn brain_health(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    let (listed, db, workspace, now) = run_read(&state, |repo| {
        let listed = repo.list_brain_profiles()?;
        let db = repo.database_health()?;
        let workspace = active_workspace_slug(repo, "admin")?;
        let now = repo.now_iso()?;
        Ok((listed, db, workspace, now))
    })
    .await?;
    let Some(workspace) = workspace else {
        return Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": "Nenhum perfil isolado para o dono \"admin\"." }),
        });
    };
    // `getActiveBrainProfile()`: perfil com o id ativo ou o primeiro da lista.
    let active = active_profile_from_listing(&listed);
    let profile_text = |key: &str| {
        active
            .as_ref()
            .and_then(|profile| profile.get(key))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    let journal_mode = db
        .get("journalMode")
        .and_then(Value::as_str)
        .unwrap_or("wal")
        .to_owned();
    Ok(Json(json!({
        "status": if db.get("ok").map(js_truthy).unwrap_or(false) { "online" } else { "degraded" },
        "brain_mode": profile_text("mode").unwrap_or_else(|| "local_sqlite".to_owned()),
        "database_engine": profile_text("databaseEngine").unwrap_or_else(|| {
            format!("SQLite {} + FTS5 + Vetores", journal_mode.to_uppercase())
        }),
        "journal_mode": journal_mode,
        "sqlite_integrity": db.get("integrity").cloned().unwrap_or(Value::Null),
        "db_size_bytes": db.get("dbSizeBytes").cloned().unwrap_or(Value::Null),
        "active_workspace": workspace,
        // `isGeminiApiConfigured()`: `Boolean((GEMINI_API_KEY || '').trim())`.
        "gemini_configured": env_configured("GEMINI_API_KEY"),
        "uptime_seconds": process_uptime_seconds(),
        "timestamp": now,
    })))
}
// 4. `GET /schema`.
///
// `{mode:'local_sqlite', schema_version, storage_path, journal_mode,
// db_size_bytes, tables}`: identidade, saúde do banco e contagens das tabelas
// core + do workspace ativo (`workspace.*`). A abertura do perfil ativo semeia
// o `state.db`, por isso a parcela do workspace roda sob o lease `brain`.
async fn brain_schema(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    let (schema_version, db, core) = run_read(&state, |repo| {
        let schema_version: Option<String> = {
            let mut stmt = repo
                .connection()
                .prepare("SELECT schema_version FROM brain_identity LIMIT 1")?;
            let mut rows = stmt.query([])?;
            match rows.next()? {
                Some(row) => Some(row.get(0)?),
                None => None,
            }
        };
        let db = repo.database_health()?;
        let core = core_table_stats(repo)?;
        Ok((schema_version, db, core))
    })
    .await?;
    let Some(schema_version) = schema_version else {
        return Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": "Identidade do Cérebro não encontrada." }),
        });
    };
    // `getActiveWorkspaceStore()` sem dono usa o `admin` legado, como o Node.
    let workspace = run_workspace_registry_read_only(&state, move |registry| {
        registry
            .get_active_workspace_store_read_only("admin")?
            .get_table_stats()
            .map_err(calmon_storage::WorkspaceRegistryError::Memory)
    })
    .await?;
    let workspace = match workspace {
        Ok(stats) => serde_json::to_value(stats).unwrap_or(Value::Null),
        // Sem try/catch no Node, a falha do workspace cai no 500 do Express.
        Err(error) => {
            return Err(BrainRouteError::Body {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                body: json!({ "error": error.to_string() }),
            })
        }
    };
    let mut tables = core;
    if let Value::Array(items) = workspace {
        tables.extend(items);
    }
    Ok(Json(json!({
        "mode": "local_sqlite",
        "schema_version": schema_version,
        "storage_path": storage_path(&state)?.display().to_string(),
        "journal_mode": db.get("journalMode").cloned().unwrap_or(Value::Null),
        "db_size_bytes": db.get("dbSizeBytes").cloned().unwrap_or(Value::Null),
        "tables": tables,
    })))
}
// ==================== INFO & INFRAESTRUTURA ====================
// Linha de `brain_identity` usada por `GET /info` (o `getIdentity()` do Node
// devolve a linha crua; aqui só os campos que a rota lê).
struct BrainIdentityRow {
    id: String,
    name: String,
    mode: String,
    schema_version: Option<String>,
    mdns_service: Option<String>,
}
// `store.getIdentity()`: primeira linha de `brain_identity`.
fn read_identity(repo: &BrainRepository) -> Result<Option<BrainIdentityRow>, StorageError> {
    let mut stmt = repo.connection().prepare(
        "SELECT id, name, mode, schema_version, mdns_service FROM brain_identity LIMIT 1",
    )?;
    let mut rows = stmt.query([])?;
    match rows.next()? {
        Some(row) => Ok(Some(BrainIdentityRow {
            id: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
            name: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            mode: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            schema_version: row.get(3)?,
            mdns_service: row.get(4)?,
        })),
        None => Ok(None),
    }
}
// `COUNT(*)` de uma tabela do cérebro; tabela ausente conta 0 em vez de
// derrubar a rota.
fn table_count(repo: &BrainRepository, table: &str) -> i64 {
    repo.connection()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap_or(0)
}
// `getLiveCounts()` do `server.ts`.
///
// O Node conta listas em memória do `serverState`; aqui as mesmas entidades
// são contadas nas tabelas do SQLite (a fonte durável) - diferença declarada.
fn live_counts(repo: &BrainRepository) -> Value {
    json!({
        "agents": table_count(repo, "agents"),
        "skills": table_count(repo, "skills"),
        "workflows": table_count(repo, "workflows"),
        "knowledge": table_count(repo, "knowledge_documents"),
        "sessions": table_count(repo, "chat_sessions"),
        "paired_devices": table_count(repo, "paired_devices"),
    })
}
// `store.countRecoverableAgentRuns()`: runs `interrupted`/`paused`.
fn recoverable_runs(repo: &BrainRepository) -> i64 {
    repo.connection()
        .query_row(
            "SELECT COUNT(*) FROM agent_runs WHERE status IN ('interrupted', 'paused')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0)
}
// `process.env.NOME ? ...`: string vazia é falsy no JS.
fn env_present(name: &str) -> bool {
    std::env::var_os(name)
        .map(|value| !value.is_empty())
        .unwrap_or(false)
}
// `active?.<key> || fallback` do JS (string vazia também cai no fallback).
fn profile_or(active: Option<&Value>, key: &str, fallback: String) -> String {
    active
        .and_then(|profile| profile.get(key))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .unwrap_or(fallback)
}
// `getActiveWorkspace()` + `getActiveWorkspaceStore().getIndexStats()` do
// dono legado `admin`, em conexão read-only (sem semear perfil).
async fn active_workspace_with_stats(state: &AppState) -> Result<(Value, Value), BrainRouteError> {
    let outcome = run_workspace_registry_read_only(state, |registry| {
        let workspace = registry.get_active_workspace("admin")?;
        let stats = registry
            .get_active_workspace_store_read_only("admin")?
            .get_index_stats()
            .map_err(calmon_storage::WorkspaceRegistryError::Memory)?;
        Ok((workspace, stats))
    })
    .await?;
    match outcome {
        Ok((workspace, stats)) => Ok((
            serde_json::to_value(workspace).unwrap_or(Value::Null),
            serde_json::to_value(stats).unwrap_or(Value::Null),
        )),
        // Sem try/catch no Node: a falha do workspace cai no 500 do Express.
        Err(error) => Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": error.to_string() }),
        }),
    }
}
// Snapshot de `GET /info` lido numa única conexão read-only.
struct BrainInfoSnapshot {
    identity: Option<BrainIdentityRow>,
    listed: Value,
    db: Value,
    backups: Value,
    counts: Value,
    recoverable_runs: i64,
    scheduled_jobs: Value,
    channel_bindings: Value,
}
// 2. `GET /info`.
///
// Diferenças declaradas: `counts` vêm do SQLite (o Node conta listas em
// memória), `uptime_seconds` começa na primeira requisição desta rota no
// processo e os adaptadores PostgreSQL/Redis/S3 não sondam a rede (ver
// [`crate::control_plane::brain_infra`]). O workspace ativo é o do dono
// legado `admin`, como o `getActiveWorkspace()` do Node, e é aberto sob o
// conexão SQLite read-only (sem exigir `brain_writer`).
async fn brain_info(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    let snapshot = run_read(&state, |repo| {
        Ok(BrainInfoSnapshot {
            identity: read_identity(repo)?,
            listed: repo.list_brain_profiles()?,
            db: repo.database_health()?,
            backups: repo.list_backups()?,
            counts: live_counts(repo),
            recoverable_runs: recoverable_runs(repo),
            scheduled_jobs: repo.list_scheduled_jobs(None)?,
            channel_bindings: repo.list_channel_bindings(None)?,
        })
    })
    .await?;
    let Some(identity) = snapshot.identity else {
        return Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": "Identidade do Cérebro não encontrada." }),
        });
    };
    let (active_workspace, hybrid_index) = active_workspace_with_stats(&state).await?;
    let active = active_profile_from_listing(&snapshot.listed);
    let is_docker = active
        .as_ref()
        .and_then(|profile| profile.get("mode"))
        .and_then(Value::as_str)
        == Some("docker_postgres");
    let journal_mode = snapshot
        .db
        .get("journalMode")
        .and_then(Value::as_str)
        .unwrap_or("wal")
        .to_owned();
    let database_engine = profile_or(active.as_ref(), "databaseEngine", {
        if is_docker {
            "PostgreSQL 16 + pgvector + Redis".to_owned()
        } else {
            format!("SQLite {} + FTS5 + Vetores", journal_mode.to_uppercase())
        }
    });
    let postgres = parse_masked_postgres_url(std::env::var("DATABASE_URL").ok().as_deref());
    let redis = parse_masked_redis_url(std::env::var("REDIS_URL").ok().as_deref());
    let queue = queue_diagnostics(&state.lane_queue.get_snapshot(), redis.as_ref());
    let database =
        database_diagnostics(&journal_mode, snapshot.recoverable_runs, postgres.as_ref());
    let data_dir = data_dir(&state)?;
    let artifacts_dir = data_dir.join("artifacts");
    let db_online = snapshot.db.get("ok").map(js_truthy).unwrap_or(false);
    Ok(Json(json!({
        "brain_id": profile_or(active.as_ref(), "id", identity.id.clone()),
        "name": profile_or(active.as_ref(), "name", identity.name.clone()),
        "version": "3.9.0-polyglot",
        "schema_version": identity.schema_version,
        "mode": profile_or(active.as_ref(), "mode", identity.mode.clone()),
        "database_engine": database_engine,
        "storage_path": if is_docker {
            "Volume Docker (calmon_pg_data + calmon_brain_storage)".to_owned()
        } else {
            storage_path(&state)?.display().to_string()
        },
        "db_size_bytes": snapshot.db.get("dbSizeBytes").cloned().unwrap_or(Value::Null),
        "journal_mode": journal_mode,
        "backups_count": snapshot
            .backups
            .get("backups")
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0),
        "active_workspace_slug": active_workspace.get("slug").cloned().unwrap_or(Value::Null),
        "active_workspace_name": active_workspace.get("name").cloned().unwrap_or(Value::Null),
        "hybrid_index": hybrid_index,
        "mdns_service": identity.mdns_service,
        "active_profile_id": profile_or(active.as_ref(), "id", "brain_local_primary".to_owned()),
        "uptime_seconds": process_uptime_seconds(),
        "services": {
            "database": if db_online { "online" } else { "offline" },
            "gemini_cloud": if env_configured("GEMINI_API_KEY") { "configured" } else { "standby" },
            "ollama_local": if env_present("OLLAMA_HOST") { "detected" } else { "optional" },
            "redis_queue": if redis.is_some() || is_docker { "online" } else { "local_scheduler" },
        },
        "infrastructure": {
            "database": database,
            "queue": queue,
            "storage": storage_diagnostics(&artifacts_dir),
            "sandbox": sandbox_diagnostics(&SandboxConfig::new(&data_dir)),
            "scheduled_jobs_count": snapshot.scheduled_jobs.as_array().map(Vec::len).unwrap_or(0),
            "channel_bindings_count": snapshot.channel_bindings.as_array().map(Vec::len).unwrap_or(0),
        },
        "counts": snapshot.counts,
    })))
}
// `mcpSupervisor.listSupervisedStatus(probe)` sobre o snapshot dos servidores.
async fn mcp_runtime_status(state: &AppState, probe: bool) -> Result<Value, BrainRouteError> {
    let servers = read_mcp_server_rows(state).await?;
    let snapshot = BrainMcpSnapshotStore {
        workspaces_dir: workspaces_dir(state)?,
        servers: servers
            .iter()
            .filter_map(|value| serde_json::from_value::<McpServerModel>(value.clone()).ok())
            .collect(),
    };
    let runtime = McpRuntimeSupervisor::new(snapshot)
        .list_supervised_status(probe)
        .await
        .map_err(|message| BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": message }),
        })?;
    Ok(serde_json::to_value(runtime).unwrap_or(Value::Null))
}
// 35. `GET /infra/diagnostics`.
///
// `{database, queue, storage, sandbox, mcp_runtime, scheduler_daemon,
// channel_outbound, pgvector_schema_ddl}`. `probe=true` só afeta o runtime
// MCP: o probe de rede de Docker/PostgreSQL/Redis/S3 continua no Express
// (diferença declarada em [`crate::control_plane::brain_infra`]).
async fn infra_diagnostics(
    State(state): State<AppState>,
    Query(query): Query<ProbeQuery>,
) -> Result<Json<Value>, BrainRouteError> {
    let probe = query.probe.as_deref() == Some("true");
    let (journal_mode, recoverable) = run_read(&state, |repo| {
        let health = repo.database_health()?;
        Ok((
            health
                .get("journalMode")
                .and_then(Value::as_str)
                .unwrap_or("wal")
                .to_owned(),
            recoverable_runs(repo),
        ))
    })
    .await?;
    let postgres = parse_masked_postgres_url(std::env::var("DATABASE_URL").ok().as_deref());
    let redis = parse_masked_redis_url(std::env::var("REDIS_URL").ok().as_deref());
    let data_dir = data_dir(&state)?;
    let artifacts_dir = data_dir.join("artifacts");
    let mcp_runtime = mcp_runtime_status(&state, probe).await?;
    Ok(Json(json!({
        "database": database_diagnostics(&journal_mode, recoverable, postgres.as_ref()),
        "queue": queue_diagnostics(&state.lane_queue.get_snapshot(), redis.as_ref()),
        "storage": storage_diagnostics(&artifacts_dir),
        "sandbox": sandbox_diagnostics(&SandboxConfig::new(&data_dir)),
        "mcp_runtime": mcp_runtime,
        "scheduler_daemon": scheduler_daemon_status(&state),
        "channel_outbound": channel_outbound_readiness(),
        "pgvector_schema_ddl": POSTGRES_PGVECTOR_DDL,
    })))
}
// 36. `POST /infra/postgres/migrate`.
///
// Sem `DATABASE_URL`, o adaptador do Node é o SQLite e `ensureSchema()`
// devolve `{ok:true, detail, pgvector_ready:false}` com 200. Com a variável
// definida, o driver PostgreSQL não existe neste processo (`sqlx` só tem
// SQLite): responde 503 `{ok:false, detail, pgvector_ready:false}` (diferença
// declarada; o Node aplicaria o DDL no Postgres).
async fn postgres_migrate() -> (StatusCode, Json<Value>) {
    if let Some(postgres) = parse_masked_postgres_url(std::env::var("DATABASE_URL").ok().as_deref())
    {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "ok": false,
                "detail": format!(
                    "Driver PostgreSQL indisponível neste processo; o schema de {}:{} não foi aplicado.",
                    postgres.host, postgres.port
                ),
                "pgvector_ready": false,
            })),
        );
    }
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "detail": "Schema SQLite WAL já inicializado localmente. Defina DATABASE_URL para ativar PostgreSQL + pgvector.",
            "pgvector_ready": false,
        })),
    )
}
// ==================== BUNDLE DUAL-MODE (ZIP) ====================
// Erro do bundle no formato do `catch` do Node: 400 `{error}`.
fn bundle_error(message: String, fallback: &str) -> BrainRouteError {
    BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": if message.is_empty() { fallback.to_owned() } else { message },
        }),
    }
}
// Corpo JSON da rota (`req.body || {}`).
fn bundle_body(body: Option<Json<Value>>) -> Value {
    match body_value(body) {
        value @ Value::Object(_) => value,
        _ => json!({}),
    }
}
// 33. `POST /bundle/preview`.
///
// `{options, files, zip_size_bytes, filename}` do bundle duplo gerado em
// memória. Diferença declarada: o ZIP do Node usa DEFLATE (JSZip) e o do Axum
// usa entradas armazenadas ([`crate::control_plane::zip`]), então
// `zip_size_bytes` não é byte-a-byte igual - `options`, `files` e `filename`
// são.
async fn bundle_preview(body: Option<Json<Value>>) -> Result<Json<Value>, BrainRouteError> {
    let options = resolve_deployment_options(&bundle_body(body));
    let bundle = build_dual_mode_bundle_zip(&options, now_ms() as i64).map_err(|err| {
        bundle_error(
            err.to_string(),
            "Não foi possível gerar os arquivos do servidor.",
        )
    })?;
    Ok(Json(json!({
        "options": options,
        "files": bundle.files,
        "zip_size_bytes": bundle.zip.len(),
        "filename": bundle.filename,
    })))
}
// 34. `POST /bundle.zip`: download binário do mesmo bundle.
///
// `Content-Type: application/zip` e `Content-Disposition` com o nome do
// arquivo, como o Node; o corpo é o ZIP armazenado do workspace.
type BundleZipResponse = ([(header::HeaderName, String); 2], Vec<u8>);
async fn bundle_zip(body: Option<Json<Value>>) -> Result<BundleZipResponse, BrainRouteError> {
    let options = resolve_deployment_options(&bundle_body(body));
    let bundle = build_dual_mode_bundle_zip(&options, now_ms() as i64)
        .map_err(|err| bundle_error(err.to_string(), "Falha ao compactar o servidor Poliglota."))?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"", bundle.filename),
            ),
        ],
        bundle.zip,
    ))
}
// ==================== LEITURAS ====================
// 5. `GET /profiles`.
async fn list_profiles(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    let value = run_read(&state, |repo| repo.list_brain_profiles()).await?;
    Ok(Json(value))
}
// 23. `GET /mcp/servers`.
async fn list_mcp_servers(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    let value = run_read(&state, |repo| repo.list_mcp_servers()).await?;
    Ok(Json(value))
}
// `req.query?.limit` da rota Node (o Express entrega string).
#[derive(Debug, serde::Deserialize)]
struct LanesQuery {
    limit: Option<String>,
}
// `Math.min(100, Math.max(1, Number(limit) || 25))` de `listLaneJobs`.
fn lane_jobs_limit(raw: Option<&str>) -> i64 {
    // `Number(req.query?.limit || 25)` na rota.
    let value = match raw {
        Some(text) if !text.is_empty() => js_number_text(text),
        _ => 25.0,
    };
    // `Number(limit) || 25` no repositório, depois a faixa 1..100; o LIMIT do
    // SQLite trunca a parte fracionária.
    let value = if value == 0.0 || value.is_nan() {
        25.0
    } else {
        value
    };
    value.max(1.0).min(100.0).trunc() as i64
}
// 22. `GET /lanes`.
///
// `{snapshot: laneQueue.getSnapshot(), jobs: store.listLaneJobs(limit)}`.
async fn list_lanes(
    State(state): State<AppState>,
    Query(query): Query<LanesQuery>,
) -> Result<Json<Value>, BrainRouteError> {
    let snapshot = serde_json::to_value(state.lane_queue.get_snapshot()).unwrap_or(Value::Null);
    let limit = lane_jobs_limit(query.limit.as_deref());
    let jobs = run_read(&state, move |repo| repo.list_lane_jobs(limit)).await?;
    Ok(Json(json!({ "snapshot": snapshot, "jobs": jobs })))
}
// ==================== ESCRITAS ====================
// 3. `PATCH /identity`.
async fn update_identity(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let patch = body_value(body);
    let identity = run_write(&state, move |repo| repo.update_identity(&patch))
        .await?
        .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    let mut out = Map::new();
    out.insert("identity".to_owned(), identity);
    Ok(Json(Value::Object(out)))
}
// 6. `POST /profiles` (201).
async fn create_profile(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    let input = body_value(body);
    let payload = run_write(&state, move |repo| repo.add_brain_profile(&input))
        .await?
        .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    Ok((StatusCode::CREATED, Json(payload)))
}
// 9. `DELETE /profiles/:id`.
async fn delete_profile(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    let listed = run_write(&state, move |repo| repo.delete_brain_profile(&id))
        .await?
        .map_err(|err| {
            let status = match &err {
                BrainError::Message(message) if message.contains("não encontrado") => {
                    StatusCode::NOT_FOUND
                }
                _ => StatusCode::BAD_REQUEST,
            };
            operation_error(err, status)
        })?;
    Ok(Json(listed))
}
// `setActiveBrainProfile(id)` (`brainProfilesRepo.ts`) sob o lease.
///
// Marca `is_active` em transação e audita `brain.profile.activated`;
// devolve `{active, activeProfileId, profiles}`. Perfil inexistente é
// `Cérebro não encontrado.` (a rota responde 404).
fn set_active_brain_profile(repo: &BrainRepository, id: &str) -> Result<Value, BrainError> {
    let existing = {
        let mut stmt = repo
            .connection()
            .prepare("SELECT id, name FROM brain_profiles WHERE id = ?1")?;
        let mut rows = stmt.query([id])?;
        match rows.next()? {
            Some(row) => Some((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            None => None,
        }
    };
    let Some((_, name)) = existing else {
        return Err(BrainError::Message("Cérebro não encontrado.".to_owned()));
    };
    let now = repo.now_iso()?;
    let conn = repo.connection();
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let outcome = (|| -> Result<(), BrainError> {
        conn.execute("UPDATE brain_profiles SET is_active = 0", [])?;
        conn.execute(
            "UPDATE brain_profiles SET is_active = 1, updated_at = ?1 WHERE id = ?2",
            (now.as_str(), id),
        )?;
        Ok(())
    })();
    if let Err(error) = outcome {
        let _ = conn.execute_batch("ROLLBACK");
        return Err(error);
    }
    conn.execute_batch("COMMIT")?;
    // `appendAuditLog({action:'brain.profile.activated', ...})` do Node.
    let audit_id = format!("aud_{}_{}", base36(now_ms()), repo.random_hex(8)?);
    let detail = format!("Cérebro ativo alterado para \"{name}\"");
    conn.execute(
        "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) \
         VALUES (?1, 'brain.profile.activated', 'admin', ?2, ?3, ?4)",
        (audit_id.as_str(), id, detail.as_str(), now.as_str()),
    )?;
    let listed = repo.list_brain_profiles()?;
    let mut out = match listed {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    out.insert("active".to_owned(), find_profile_by_id(&out, id));
    Ok(Value::Object(out))
}
// `profiles.find((p) => p.id === id)` sobre o envelope já listado.
fn find_profile_by_id(profiles: &Map<String, Value>, id: &str) -> Value {
    profiles
        .get("profiles")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(id))
        })
        .cloned()
        .unwrap_or(Value::Null)
}
// 7. `POST /profiles/:id/activate`.
async fn activate_profile(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    let payload = run_write(&state, move |repo| set_active_brain_profile(repo, &id))
        .await?
        // O catch do Node responde 404 para qualquer falha da ativação.
        .map_err(|err| operation_error(err, StatusCode::NOT_FOUND))?;
    Ok(Json(payload))
}
// Resultado de `probeBrainHealth` (`server/brain/brainServer.ts`).
struct BrainHealthProbe {
    status: &'static str,
    latency_ms: Option<i64>,
    checked_at: String,
    detail: String,
}
// Porte de `probeBrainHealth`: o perfil local atual responde online com
// latência 3 sem rede; URL inválida vira offline com o motivo da validação;
// senão faz `GET {url}/api/v1/brain/health` com timeout de 3 s (o
// `AbortController` do Node). Falha de rede vira offline sem latência, como
// o `catch` do Node.
async fn probe_brain_health(
    raw_base_url: &str,
    is_local_current: bool,
    checked_at: String,
) -> BrainHealthProbe {
    if is_local_current {
        return BrainHealthProbe {
            status: "online",
            latency_ms: Some(3),
            checked_at,
            detail: "Cérebro ativo respondendo localmente nesta instância.".to_owned(),
        };
    }
    let normalized = match calmon_storage::validate_brain_profile_url(raw_base_url) {
        Ok(url) => url,
        Err(error) => {
            return BrainHealthProbe {
                status: "offline",
                latency_ms: None,
                checked_at,
                detail: error,
            }
        }
    };
    // rustls sem provedor embutido: instala o `ring` uma única vez (mesma
    // decisão do cliente do worker Python).
    static INSTALL_CRYPTO_PROVIDER: std::sync::Once = std::sync::Once::new();
    INSTALL_CRYPTO_PROVIDER.call_once(|| {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
    {
        Ok(client) => client,
        Err(_) => return BrainHealthProbe {
            status: "offline",
            latency_ms: None,
            checked_at,
            detail:
                "Servidor inacessível no momento (verifique se o Docker ou PC está ligado na rede)."
                    .to_owned(),
        },
    };
    let started = std::time::Instant::now();
    match client
        .get(format!("{normalized}/api/v1/brain/health"))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        Ok(response) => {
            // `Math.max(1, Date.now() - startedAt)`.
            let latency_ms = (started.elapsed().as_millis() as i64).max(1);
            if response.status().is_success() {
                BrainHealthProbe {
                    status: "online",
                    latency_ms: Some(latency_ms),
                    checked_at,
                    detail: format!("Cérebro online ({latency_ms} ms)."),
                }
            } else {
                BrainHealthProbe {
                    status: "offline",
                    latency_ms: Some(latency_ms),
                    checked_at,
                    detail: format!(
                        "Servidor respondeu com HTTP {}.",
                        response.status().as_u16()
                    ),
                }
            }
        }
        Err(_) => BrainHealthProbe {
            status: "offline",
            latency_ms: None,
            checked_at,
            detail:
                "Servidor inacessível no momento (verifique se o Docker ou PC está ligado na rede)."
                    .to_owned(),
        },
    }
}
// 8. `POST /profiles/:id/ping`.
///
// Lista os perfis, acha o alvo (404 literal quando não existe), sonda a saúde
// e persiste `status`/`latency_ms`/`last_checked_at`, respondendo
// `{profile, profiles, detail}`. O catch do Node responde 400 para falha da
// atualização (o wrapper da API acrescenta `code`).
async fn ping_profile(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    // `store.listBrainProfiles()` + o `checkedAt` que o probe calcula no
    // início (capturado na mesma leitura).
    let (listed, checked_at) = run_read(&state, |repo| {
        let listed = repo.list_brain_profiles()?;
        let checked_at = repo.now_iso()?;
        Ok((listed, checked_at))
    })
    .await?;
    let target = listed
        .get("profiles")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .find(|profile| profile.get("id").and_then(Value::as_str) == Some(id.as_str()))
        })
        .cloned();
    let Some(target) = target else {
        return Err(BrainRouteError::ErrorBody {
            status: StatusCode::NOT_FOUND,
            error: "Cérebro não encontrado.".to_owned(),
            code: "not_found",
        });
    };
    let base_url = target
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let is_local_current = target.get("isLocalCurrent").map(js_truthy).unwrap_or(false);
    let BrainHealthProbe {
        status,
        latency_ms,
        checked_at,
        detail,
    } = probe_brain_health(&base_url, is_local_current, checked_at).await;
    let payload = run_write(&state, move |repo| {
        repo.update_brain_profile_health(&id, status, latency_ms, &checked_at)
    })
    .await?
    // O catch do Node responde 400 para qualquer falha da atualização.
    .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    let mut out = match payload {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    out.insert("detail".to_owned(), Value::String(detail));
    Ok(Json(Value::Object(out)))
}
// 24. `POST /mcp/servers` (201, admin).
async fn create_mcp_server(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    require_admin(&session)?;
    let input = body_value(body);
    let created = run_write(&state, move |repo| repo.add_mcp_server(&input))
        .await?
        .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    let servers = run_read(&state, |repo| {
        repo.list_mcp_servers()
            .map(|value| value["servers"].clone())
    })
    .await?;
    let mut out = Map::new();
    out.insert("created".to_owned(), created);
    out.insert("servers".to_owned(), servers);
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}
// 25. `PATCH /mcp/servers/:id/approval` (admin).
async fn approve_mcp_server(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    require_admin(&session)?;
    let body = body_value(body);
    let approved = body.get("is_approved").map(js_truthy).unwrap_or(false);
    let server = run_write(&state, move |repo| {
        repo.toggle_mcp_server_approval(&id, approved)
    })
    .await?
    .map_err(|err| operation_error(err, StatusCode::NOT_FOUND))?;
    let servers = run_read(&state, |repo| {
        repo.list_mcp_servers()
            .map(|value| value["servers"].clone())
    })
    .await?;
    let mut out = Map::new();
    out.insert("server".to_owned(), server);
    out.insert("servers".to_owned(), servers);
    Ok(Json(Value::Object(out)))
}
// 28. `DELETE /mcp/servers/:id` (admin).
async fn delete_mcp_server(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    require_admin(&session)?;
    run_write(&state, move |repo| repo.delete_mcp_server(&id))
        .await?
        .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    let value = run_read(&state, |repo| repo.list_mcp_servers()).await?;
    Ok(Json(value))
}
// ==================== PERFIS ISOLADOS (WORKSPACES) ====================
// Executa `op` no `WorkspaceRegistry` sob o lease `brain`.
///
// O `Err` externo cobre lease/join (503/409); o `Err` interno é o erro de
// regra de negócio do registro, que cada rota mapeia no formato do Node.
async fn run_workspace_registry<T, F>(
    state: &AppState,
    op: F,
) -> Result<Result<T, calmon_storage::WorkspaceRegistryError>, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(
            &calmon_storage::WorkspaceRegistry,
        ) -> Result<T, calmon_storage::WorkspaceRegistryError>
        + Send
        + 'static,
{
    let Some(writer) = state.brain_writer.clone() else {
        return Err(ApiError::service_unavailable(
            "Escritor Rust do cérebro não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    };
    let workspaces_dir = workspaces_dir(state)?;
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let registry = calmon_storage::WorkspaceRegistry::open(db_path, &workspaces_dir)
                .map_err(calmon_storage::WorkspaceRegistryError::Storage)?;
            op(&registry)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa do registro de workspaces falhou: {err}")))?;
    match outcome {
        Ok(value) => Ok(Ok(value)),
        Err(crate::writer::DomainWriteError::Domain(err)) => Ok(Err(err)),
        Err(crate::writer::DomainWriteError::Write(err)) => {
            Err(BrainRouteError::Api(err.into_api_error("brain")))
        }
    }
}
// Executa leitura do registro e do state.db sem lease de escrita.
async fn run_workspace_registry_read_only<T, F>(
    state: &AppState,
    op: F,
) -> Result<Result<T, calmon_storage::WorkspaceRegistryError>, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(
            &calmon_storage::WorkspaceRegistry,
        ) -> Result<T, calmon_storage::WorkspaceRegistryError>
        + Send
        + 'static,
{
    let db_path = storage_path(state)?;
    let workspaces_dir = db_path
        .parent()
        .unwrap_or(std::path::Path::new("."))
        .join("workspaces");
    let outcome = tokio::task::spawn_blocking(move || {
        let conn = rusqlite::Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(calmon_storage::StorageError::from)?;
        conn.execute_batch("PRAGMA query_only=ON; PRAGMA busy_timeout=5000;")
            .map_err(calmon_storage::StorageError::from)?;
        let registry = calmon_storage::WorkspaceRegistry::new(conn, &workspaces_dir);
        op(&registry)
    })
    .await
    .map_err(|err| {
        ApiError::internal(format!(
            "Tarefa read-only do registro de workspaces falhou: {err}"
        ))
    })?;
    match outcome {
        Ok(value) => Ok(Ok(value)),
        Err(error) => Err(BrainRouteError::Api(ApiError::internal(format!(
            "Falha no registro de workspaces: {error}"
        )))),
    }
}
// `getActiveWorkspaceStore().getIndexStats()` como JSON, em conexão read-only.
fn active_index_stats(
    registry: &calmon_storage::WorkspaceRegistry,
    owner: &str,
) -> Result<Value, calmon_storage::WorkspaceRegistryError> {
    let store = registry.get_active_workspace_store_read_only(owner)?;
    store
        .get_index_stats()
        .map(|stats| serde_json::to_value(stats).unwrap_or(Value::Null))
        .map_err(calmon_storage::WorkspaceRegistryError::Memory)
}
// Texto de um erro de rota vindo de dentro da lane (o `LaneTaskError` só
// carrega a mensagem).
fn workspace_lane_text(error: BrainRouteError) -> String {
    match error {
        BrainRouteError::Api(error) => error.detail,
        BrainRouteError::Detail { detail, .. } => detail,
        BrainRouteError::ErrorBody { error, .. } => error,
        BrainRouteError::Body { body, .. } => body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Falha ao operar o perfil isolado.")
            .to_owned(),
    }
}
// `err?.message || fallback` do Node.
fn lane_error_text(message: &str, fallback: &str) -> String {
    if message.is_empty() {
        fallback.to_owned()
    } else {
        message.to_owned()
    }
}
// `req.body?.<key> ? String(...) : undefined`.
fn optional_body_text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    }
}
// 10. `GET /workspaces`.
///
// `{...listWorkspaces(), active_stats: getIndexStats()}`. O store ativo é
// aberto sob o lease `brain` porque a abertura semeia `state.db` e os
// Markdown do perfil.
async fn list_workspaces(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let owner = session.username.clone();
    let outcome = run_workspace_registry_read_only(&state, move |registry| {
        let listed = registry.list_workspaces(&owner)?;
        let stats = active_index_stats(registry, &owner)?;
        Ok((listed, stats))
    })
    .await?;
    match outcome {
        Ok((listed, stats)) => {
            let mut out = match serde_json::to_value(listed).unwrap_or(Value::Null) {
                Value::Object(map) => map,
                _ => Map::new(),
            };
            out.insert("active_stats".to_owned(), stats);
            Ok(Json(Value::Object(out)))
        }
        // Sem try/catch no Node, a falha cai no 500 do Express.
        Err(error) => Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": error.to_string() }),
        }),
    }
}
// 11. `POST /workspaces` (201).
async fn create_workspace(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    let body = body_value(body);
    let name = body_text(body.get("name"));
    let description = optional_body_text(body.get("description"));
    let slug = optional_body_text(body.get("slug"));
    let owner = session.username.clone();
    // `store.getActiveWorkspace()` antes de enfileirar (só o slug do job).
    let active_slug = {
        let owner = owner.clone();
        let outcome = run_workspace_registry(&state, move |registry| {
            registry.get_active_workspace(&owner)
        })
        .await?;
        match outcome {
            Ok(active) => active.slug,
            Err(error) => {
                return Err(BrainRouteError::Body {
                    status: StatusCode::BAD_REQUEST,
                    body: json!({ "error": error.to_string() }),
                })
            }
        }
    };
    let task_state = state.clone();
    let task_owner = owner.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            "workspace-admin",
            "workspace.create",
            move || async move {
                let stats_owner = task_owner.clone();
                let created = run_workspace_registry(&task_state, move |registry| {
                    registry.create_workspace(calmon_storage::CreateWorkspaceInput {
                        name,
                        description,
                        slug,
                        owner_user_id: Some(task_owner),
                    })
                })
                .await
                .map_err(workspace_lane_text)?
                .map_err(|error| error.to_string())?;
                let stats = run_workspace_registry(&task_state, move |registry| {
                    active_index_stats(registry, &stats_owner)
                })
                .await
                .map_err(workspace_lane_text)?
                .map_err(|error| error.to_string())?;
                let mut out = match serde_json::to_value(created).unwrap_or(Value::Null) {
                    Value::Object(map) => map,
                    _ => Map::new(),
                };
                out.insert("active_stats".to_owned(), stats);
                Ok::<Value, String>(Value::Object(out))
            },
        )
        .with_workspace_slug(active_slug)
        .with_summarize(|result: &Value| {
            format!(
                "Perfil isolado \"{}\" ({}) criado com SQLite WAL próprio",
                result["created"]["name"].as_str().unwrap_or(""),
                result["created"]["slug"].as_str().unwrap_or("")
            )
        }),
    );
    let outcome = handle.await.map_err(|error| BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": lane_error_text(&error.message, "Não foi possível criar o perfil isolado."),
        }),
    })?;
    Ok((StatusCode::CREATED, Json(outcome.result)))
}
// 12. `POST /workspaces/:slug/activate`.
async fn activate_workspace(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(slug): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    let owner = session.username.clone();
    let task_state = state.clone();
    let task_slug = slug.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            "workspace-admin",
            "workspace.activate",
            move || async move {
                let stats_owner = owner.clone();
                let activated = run_workspace_registry(&task_state, move |registry| {
                    registry.activate_workspace(&task_slug, &owner)
                })
                .await
                .map_err(workspace_lane_text)?
                .map_err(|error| error.to_string())?;
                let stats = run_workspace_registry(&task_state, move |registry| {
                    active_index_stats(registry, &stats_owner)
                })
                .await
                .map_err(workspace_lane_text)?
                .map_err(|error| error.to_string())?;
                let mut out = match serde_json::to_value(activated).unwrap_or(Value::Null) {
                    Value::Object(map) => map,
                    _ => Map::new(),
                };
                out.insert("active_stats".to_owned(), stats);
                Ok::<Value, String>(Value::Object(out))
            },
        )
        .with_workspace_slug(slug)
        .with_summarize(|result: &Value| {
            format!(
                "Perfil isolado alternado para \"{}\" ({})",
                result["active"]["name"].as_str().unwrap_or(""),
                result["active"]["slug"].as_str().unwrap_or("")
            )
        }),
    );
    // `brainRouter.ts` responde 404 para falhas de ativação.
    let outcome = handle.await.map_err(|error| BrainRouteError::Body {
        status: StatusCode::NOT_FOUND,
        body: json!({
            "error": lane_error_text(&error.message, "Perfil isolado não encontrado."),
        }),
    })?;
    Ok(Json(outcome.result))
}
// ==================== MEMÓRIA MARKDOWN + ENTRADAS ====================
// Corte de `chunk_markdown` do worker (`max_chars` default).
const MEMORY_CHUNK_MAX_CHARS: usize = 1200;
// Sobreposição entre chunks consecutivos (`overlap` default).
const MEMORY_CHUNK_OVERLAP: usize = 180;
// Texto do erro para o `catch` do Node (`err?.message || fallback`).
fn route_failure_text(error: BrainRouteError, fallback: &str) -> String {
    let message = match error {
        BrainRouteError::Api(error) => error.detail,
        BrainRouteError::Detail { detail, .. } => detail,
        BrainRouteError::ErrorBody { error, .. } => error,
        BrainRouteError::Body { body, .. } => body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
    };
    if message.is_empty() {
        fallback.to_owned()
    } else {
        message
    }
}
// Linha do perfil ativo do dono (`store.getActiveWorkspace()`), sob o lease
// `brain`; falhas caem no 500 do Express (sem `try/catch` no Node).
async fn active_workspace_row(state: &AppState, owner: &str) -> Result<Value, BrainRouteError> {
    let owner = owner.to_owned();
    let outcome = run_workspace_registry_read_only(state, move |registry| {
        registry.get_active_workspace(&owner)
    })
    .await?;
    outcome
        .map(|workspace| serde_json::to_value(workspace).unwrap_or(Value::Null))
        .map_err(|error| BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": error.to_string() }),
        })
}
// Slug do perfil ativo nas rotas de escrita: o `getActiveWorkspace()` do Node
// fica dentro do `try/catch`, então a falha vira o status da própria rota
// (400 no PUT/POST, 404 no DELETE).
async fn memory_active_slug(
    state: &AppState,
    owner: &str,
    status: StatusCode,
    fallback: &str,
) -> Result<String, BrainRouteError> {
    match open_active_workspace(state, owner).await {
        Ok((_, slug)) => Ok(slug),
        Err(BrainRouteError::Api(error)) => Err(BrainRouteError::Api(error)),
        Err(error) => Err(BrainRouteError::Body {
            status,
            body: json!({ "error": route_failure_text(error, fallback) }),
        }),
    }
}
// Cabeçalho Markdown `#`, `##` ou `###` (o regex `^(#{1,3})\s+(.+)$` do
// worker).
fn markdown_heading(line: &str) -> Option<&str> {
    let hashes = line
        .chars()
        .take_while(|character| *character == '#')
        .count();
    if hashes == 0 || hashes > 3 {
        return None;
    }
    let rest = &line[hashes..];
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let title = rest.trim();
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}
// Porta de `chunk_markdown` (`server/brain/python_worker.py`): seções por
// cabeçalho e corte de 1200 caracteres com sobreposição de 180.
fn chunk_markdown(text: &str, source_ref: &str) -> Vec<(String, String)> {
    let mut sections: Vec<(String, Vec<String>)> = Vec::new();
    let mut current_heading = source_ref.to_owned();
    let mut buffer: Vec<String> = Vec::new();
    for line in text.lines() {
        match markdown_heading(line.trim()) {
            Some(title) => {
                if !buffer.is_empty() {
                    sections.push((current_heading.clone(), std::mem::take(&mut buffer)));
                }
                current_heading = calmon_storage::js_slice(title, 120);
                buffer.push(line.to_owned());
            }
            None => buffer.push(line.to_owned()),
        }
    }
    if !buffer.is_empty() {
        sections.push((current_heading, buffer));
    }
    if sections.is_empty() && !text.trim().is_empty() {
        sections.push((source_ref.to_owned(), vec![text.trim().to_owned()]));
    }
    let mut chunks = Vec::new();
    for (heading, lines) in sections {
        let body = lines.join("\n");
        let body = body.trim();
        if body.is_empty() {
            continue;
        }
        let characters: Vec<char> = body.chars().collect();
        let mut start = 0_usize;
        while start < characters.len() {
            let end = (start + MEMORY_CHUNK_MAX_CHARS).min(characters.len());
            let piece: String = characters[start..end].iter().collect();
            let piece = piece.trim();
            if !piece.is_empty() {
                chunks.push((heading.clone(), piece.to_owned()));
            }
            if end >= characters.len() {
                break;
            }
            start = (start + 1).max(end.saturating_sub(MEMORY_CHUNK_OVERLAP));
        }
    }
    chunks
}
// Resposta de vetorização comum à ponte stdio e ao FastAPI.
struct VectorizedText {
    chunks: Vec<Value>,
    dimensions: i64,
    elapsed_ms: i64,
}
// `pythonWorker.chunkAndVectorize` do Node.
///
// Com a ponte stdio configurada, chunking e vetores vêm do worker
// (`chunk_and_vectorize`). No servidor FastAPI completo, que não expõe esse
// método, o chunking Markdown é feito por [`chunk_markdown`] (mesmo algoritmo
// do worker) e só os vetores vêm de `POST /embeddings`.
async fn vectorize_memory_text(
    state: &AppState,
    text: &str,
    source_ref: &str,
) -> Result<VectorizedText, String> {
    if let Some(bridge) = state.python_bridge.clone() {
        let (result, elapsed_ms) = bridge
            .call(
                "chunk_and_vectorize",
                json!({ "text": text, "source_ref": source_ref }),
            )
            .await?;
        return Ok(VectorizedText {
            chunks: result
                .get("chunks")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            dimensions: result
                .get("dimensions")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            elapsed_ms,
        });
    }
    let config = match state.python_worker.as_deref() {
        Some(config) => config.clone(),
        None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
    };
    let pieces = chunk_markdown(text, source_ref);
    if pieces.is_empty() {
        return Ok(VectorizedText {
            chunks: Vec::new(),
            dimensions: 0,
            elapsed_ms: 0,
        });
    }
    let texts: Vec<String> = pieces
        .iter()
        .map(|(heading, content)| format!("{heading}\n{content}"))
        .collect();
    let started = std::time::Instant::now();
    let response = calmon_services::python_worker::PythonWorker::new(config)
        .embeddings(&json!({ "texts": texts }))
        .await
        .ok_or_else(|| "Falha ao vetorizar a memória no Worker Python.".to_owned())?;
    let elapsed_ms = (started.elapsed().as_millis() as i64).max(0);
    let vectors = response
        .get("vectors")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let dimensions = response
        .get("dimensions")
        .and_then(Value::as_i64)
        .or_else(|| {
            vectors
                .first()
                .and_then(Value::as_array)
                .map(|vector| vector.len() as i64)
        })
        .unwrap_or(0);
    let chunks = pieces
        .iter()
        .enumerate()
        .map(|(index, (heading, content))| {
            json!({
                "heading": heading,
                "content": content,
                // `hashlib.sha256(piece.encode()).hexdigest()[:20]` do worker.
                "content_hash": content_hash_short(content),
                "token_estimate": (calmon_storage::js_len(content) as i64 / 4).max(1),
                "vector": vectors.get(index).cloned().unwrap_or_else(|| json!([])),
            })
        })
        .collect();
    Ok(VectorizedText {
        chunks,
        dimensions,
        elapsed_ms,
    })
}
// `hashlib.sha256(text.encode('utf-8')).hexdigest()[:20]` do `chunk_markdown`
// do worker (usado quando o chunking acontece no Rust).
fn content_hash_short(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(text.as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex.truncate(20);
    hex
}
// Chunk vetorizado → entrada de `replaceChunksForSource`.
fn worker_chunk_input(chunk: &Value, model: &str) -> calmon_storage::ChunkInsertInput {
    calmon_storage::ChunkInsertInput {
        heading: chunk
            .get("heading")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        content: chunk
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        content_hash: chunk
            .get("content_hash")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        token_estimate: chunk
            .get("token_estimate")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        vector: chunk
            .get("vector")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default(),
        model: Some(model.to_owned()),
    }
}
// 13. `GET /memory/markdown`.
///
// `{workspace: getActiveWorkspace(), files: getMarkdownFiles(), index_stats}`.
async fn list_memory_markdown(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let owner = session.username.clone();
    let workspace = active_workspace_row(&state, &owner).await?;
    let (files, stats) = run_active_workspace_store(&state, &owner, |store| {
        let files = store
            .get_markdown_files()
            .map_err(|error| error.to_string())?;
        let stats = store.get_index_stats().map_err(|error| error.to_string())?;
        Ok((files, stats))
    })
    .await?;
    Ok(Json(json!({
        "workspace": workspace,
        "files": serde_json::to_value(files).unwrap_or(Value::Null),
        "index_stats": serde_json::to_value(stats).unwrap_or(Value::Null),
    })))
}
// Query de `GET /memory/entries` (`scope` opcional).
#[derive(Debug, serde::Deserialize)]
struct MemoryEntriesQuery {
    scope: Option<String>,
}
// 15. `GET /memory/entries`.
///
// `scope` só aceita `memory`/`user`; qualquer outro valor lista tudo.
async fn list_memory_entries(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<MemoryEntriesQuery>,
) -> Result<Json<Value>, BrainRouteError> {
    let scope = match query.scope.as_deref() {
        Some("memory") => Some(calmon_storage::MemoryScope::Memory),
        Some("user") => Some(calmon_storage::MemoryScope::User),
        _ => None,
    };
    let owner = session.username.clone();
    let (slug, entries, stats) = run_active_workspace_store(&state, &owner, move |store| {
        let entries = store
            .list_memory_entries(scope)
            .map_err(|error| error.to_string())?;
        let stats = store.get_index_stats().map_err(|error| error.to_string())?;
        Ok((store.slug().to_owned(), entries, stats))
    })
    .await?;
    Ok(Json(json!({
        "workspace_slug": slug,
        "entries": serde_json::to_value(entries).unwrap_or(Value::Null),
        "index_stats": serde_json::to_value(stats).unwrap_or(Value::Null),
    })))
}
// 14. `PUT /memory/markdown/:filename` (o inventário citava POST, mas o Node
// só registra `router.put`).
///
// Valida o nome, vetoriza no worker e enfileira na lane serial a gravação do
// arquivo + `replaceChunksForSource` + stats do índice.
async fn save_memory_markdown(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(filename): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let filename =
        calmon_storage::MemoryFilename::parse(&filename).map_err(|_| BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({
                "error": "Arquivo inválido. Permitidos: SOUL.md, MEMORY.md ou USER.md."
            }),
        })?;
    let body = body_value(body);
    let content = match body.get("content") {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    };
    let owner = session.username.clone();
    let active_slug = memory_active_slug(
        &state,
        &owner,
        StatusCode::BAD_REQUEST,
        "Falha ao salvar e reindexar arquivo Markdown.",
    )
    .await?;
    let session_id = optional_body_text(body.get("session_id"))
        .unwrap_or_else(|| format!("memory:{active_slug}"));
    let source_ref = filename.as_str().to_owned();
    let vectorized = vectorize_memory_text(&state, &content, &source_ref)
        .await
        .map_err(|message| BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({ "error": message }),
        })?;
    let model = format!("python-hash-{}d", vectorized.dimensions);
    let chunks: Vec<calmon_storage::ChunkInsertInput> = vectorized
        .chunks
        .iter()
        .map(|chunk| worker_chunk_input(chunk, &model))
        .collect();
    let elapsed_ms = vectorized.elapsed_ms;
    let task_state = state.clone();
    let task_owner = owner.clone();
    let summary_name = source_ref.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            session_id,
            "memory.markdown_save_reindex",
            move || async move {
                run_active_workspace_store_writable(&task_state, &task_owner, move |store| {
                    let saved = store
                        .save_markdown_file(filename, &content)
                        .map_err(|error| error.to_string())?;
                    let chunks_indexed = store
                        .replace_chunks_for_source(
                            calmon_storage::SourceType::Markdown,
                            &source_ref,
                            &chunks,
                        )
                        .map_err(|error| error.to_string())?;
                    let stats = store.get_index_stats().map_err(|error| error.to_string())?;
                    Ok(json!({
                        "file": serde_json::to_value(saved).unwrap_or(Value::Null),
                        "chunks_indexed": chunks_indexed,
                        "index_stats": serde_json::to_value(stats).unwrap_or(Value::Null),
                    }))
                })
                .await
                .map_err(|error| {
                    route_failure_text(error, "Falha ao salvar e reindexar arquivo Markdown.")
                })
            },
        )
        .with_workspace_slug(active_slug)
        .with_summarize(move |result: &Value| {
            format!(
                "{} salvo e reindexado ({} chunks FTS5 + vetores)",
                summary_name, result["chunks_indexed"]
            )
        }),
    );
    let outcome = handle.await.map_err(|error| BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": lane_error_text(&error.message, "Falha ao salvar e reindexar arquivo Markdown."),
        }),
    })?;
    let mut out = match outcome.result {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    out.insert("python_elapsed_ms".to_owned(), Value::from(elapsed_ms));
    out.insert(
        "lane_job".to_owned(),
        serde_json::to_value(&outcome.job).unwrap_or(Value::Null),
    );
    Ok(Json(Value::Object(out)))
}
// 16. `POST /memory/entries` (201).
///
// Normaliza escopo/título/conteúdo/tags, vetoriza `${title}\n${content}` e
// enfileira na lane serial o `addMemoryEntry` + listagem + stats.
async fn create_memory_entry(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    let body = body_value(body);
    let scope = if body.get("scope").and_then(Value::as_str) == Some("user") {
        calmon_storage::MemoryScope::User
    } else {
        calmon_storage::MemoryScope::Memory
    };
    let raw_title = body_text(body.get("title"));
    let title = js_trim(&raw_title).to_owned();
    let raw_content = body_text(body.get("content"));
    let content = js_trim(&raw_content).to_owned();
    let tags: Vec<String> = match body.get("tags") {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        value => {
            let raw = match value {
                Some(value) if js_truthy(value) => js_string(value),
                _ => String::new(),
            };
            raw.split(',')
                .map(|tag| js_trim(tag).to_owned())
                .filter(|tag| !tag.is_empty())
                .collect()
        }
    };
    // `Number(req.body?.confidence ?? 0.94)`.
    let confidence = match body.get("confidence") {
        Some(value) if !value.is_null() => js_number(value),
        _ => 0.94,
    };
    let source = optional_body_text(body.get("source")).unwrap_or_else(|| "manual".to_owned());
    let owner = session.username.clone();
    let active_slug = memory_active_slug(
        &state,
        &owner,
        StatusCode::BAD_REQUEST,
        "Não foi possível salvar fato na memória.",
    )
    .await?;
    let entry_text = format!("{title}\n{content}");
    let entry_source_ref = format!("entry:{}", scope.as_str());
    let vectorized = vectorize_memory_text(&state, &entry_text, &entry_source_ref)
        .await
        .map_err(|message| BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({ "error": message }),
        })?;
    let vector: Vec<f64> = vectorized
        .chunks
        .first()
        .and_then(|chunk| chunk.get("vector"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_f64).collect())
        .unwrap_or_default();
    let model = format!("python-hash-{}d", vectorized.dimensions);
    let task_state = state.clone();
    let task_owner = owner.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            format!("memory:{active_slug}"),
            "memory.entry_add",
            move || async move {
                run_active_workspace_store_writable(&task_state, &task_owner, move |store| {
                    let created = store
                        .add_memory_entry(calmon_storage::AddMemoryEntryInput {
                            scope,
                            title,
                            content,
                            source: Some(source),
                            tags,
                            confidence: Some(confidence),
                            vector,
                            model: Some(model),
                            id: None,
                            now: None,
                        })
                        .map_err(|error| error.to_string())?;
                    let entries = store
                        .list_memory_entries(None)
                        .map_err(|error| error.to_string())?;
                    let stats = store.get_index_stats().map_err(|error| error.to_string())?;
                    Ok(json!({
                        "created": serde_json::to_value(created).unwrap_or(Value::Null),
                        "entries": serde_json::to_value(entries).unwrap_or(Value::Null),
                        "index_stats": serde_json::to_value(stats).unwrap_or(Value::Null),
                    }))
                })
                .await
                .map_err(|error| {
                    route_failure_text(error, "Não foi possível salvar fato na memória.")
                })
            },
        )
        .with_workspace_slug(active_slug)
        .with_summarize(|result: &Value| {
            format!(
                "Fato [{}] \"{}\" gravado e indexado",
                result["created"]["scope"].as_str().unwrap_or("memory"),
                result["created"]["title"].as_str().unwrap_or("")
            )
        }),
    );
    let outcome = handle.await.map_err(|error| BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": lane_error_text(&error.message, "Não foi possível salvar fato na memória."),
        }),
    })?;
    let mut out = match outcome.result {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    out.insert(
        "lane_job".to_owned(),
        serde_json::to_value(&outcome.job).unwrap_or(Value::Null),
    );
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}
// 17. `DELETE /memory/entries/:id`.
///
// Remove a entrada na lane serial; entrada ausente vira 404 com a mensagem
// literal do Node.
async fn delete_memory_entry(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    let owner = session.username.clone();
    let active_slug = memory_active_slug(
        &state,
        &owner,
        StatusCode::NOT_FOUND,
        "Fato não encontrado.",
    )
    .await?;
    let task_state = state.clone();
    let task_owner = owner.clone();
    let task_id = id.clone();
    let summary_slug = active_slug.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            format!("memory:{active_slug}"),
            "memory.entry_delete",
            move || async move {
                run_active_workspace_store_writable(&task_state, &task_owner, move |store| {
                    let deleted = store
                        .delete_memory_entry(&task_id)
                        .map_err(|error| error.to_string())?;
                    if !deleted {
                        return Err("Fato não encontrado na memória do perfil ativo.".to_owned());
                    }
                    let entries = store
                        .list_memory_entries(None)
                        .map_err(|error| error.to_string())?;
                    let stats = store.get_index_stats().map_err(|error| error.to_string())?;
                    Ok(json!({
                        "entries": serde_json::to_value(entries).unwrap_or(Value::Null),
                        "index_stats": serde_json::to_value(stats).unwrap_or(Value::Null),
                    }))
                })
                .await
                .map_err(|error| route_failure_text(error, "Fato não encontrado."))
            },
        )
        .with_workspace_slug(active_slug)
        .with_summarize(move |_: &Value| format!("Fato {id} removido do perfil {summary_slug}")),
    );
    let outcome = handle.await.map_err(|error| BrainRouteError::Body {
        status: StatusCode::NOT_FOUND,
        body: json!({
            "error": lane_error_text(&error.message, "Fato não encontrado."),
        }),
    })?;
    Ok(Json(outcome.result))
}
// ==================== MCP: DESCOBERTA E INVOCAÇÃO ====================
// Store em memória entregue ao supervisor: o SQLite é lido antes e gravado
// depois da chamada assíncrona, sob o lease `brain`.
struct BrainMcpSnapshotStore {
    workspaces_dir: std::path::PathBuf,
    servers: Vec<McpServerModel>,
}
impl McpSupervisorStore for BrainMcpSnapshotStore {
    fn workspaces_dir(&self) -> std::path::PathBuf {
        self.workspaces_dir.clone()
    }
    fn list_mcp_servers(&self) -> Result<Vec<McpServerModel>, String> {
        Ok(self.servers.clone())
    }
    fn update_mcp_server_discovery(
        &self,
        _server_id: &str,
        _status: &str,
        _tools: &[McpToolDescriptor],
    ) -> Result<(), String> {
        // A rota grava o resultado depois de `discover_tools`, sob o lease.
        Ok(())
    }
}
// Diretório de dados (pai do `brain.db`).
fn data_dir(state: &AppState) -> Result<std::path::PathBuf, BrainRouteError> {
    Ok(storage_path(state)?
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| std::path::PathBuf::from(".")))
}
// `{dataDir}/workspaces`, o `workspacesDir` do Node.
fn workspaces_dir(state: &AppState) -> Result<std::path::PathBuf, BrainRouteError> {
    Ok(data_dir(state)?.join("workspaces"))
}
// Garante `{dataDir}/workspaces` (o construtor do store Node cria) e devolve.
fn ensure_workspaces_dir(state: &AppState) -> Result<std::path::PathBuf, BrainRouteError> {
    let dir = workspaces_dir(state)?;
    std::fs::create_dir_all(&dir).map_err(|error| {
        ApiError::internal(format!(
            "Falha ao preparar o diretório de workspaces MCP: {error}"
        ))
    })?;
    Ok(dir)
}
// `String(value || '')` do JS.
fn body_text(value: Option<&Value>) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}
async fn read_mcp_server_rows(state: &AppState) -> Result<Vec<Value>, BrainRouteError> {
    let value = run_read(state, |repo| {
        repo.list_mcp_servers()
            .map(|value| value["servers"].clone())
    })
    .await?;
    Ok(value.as_array().cloned().unwrap_or_default())
}
async fn read_mcp_log_rows(state: &AppState) -> Result<Value, BrainRouteError> {
    run_read(state, |repo| repo.list_mcp_tool_logs(25).map(Value::Array)).await
}
fn find_mcp_server(servers: &[Value], id: &str) -> Option<Value> {
    servers
        .iter()
        .find(|server| server.get("id").and_then(Value::as_str) == Some(id))
        .cloned()
}
fn mcp_server_model(value: &Value) -> Result<McpServerModel, BrainRouteError> {
    serde_json::from_value(value.clone()).map_err(|_| BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": "Servidor MCP inválido." }),
    })
}
fn mcp_not_found() -> BrainRouteError {
    BrainRouteError::Body {
        status: StatusCode::NOT_FOUND,
        body: json!({ "error": "Servidor MCP não encontrado." }),
    }
}
// Query de `GET /mcp/runtime` (`probe` só vale a string exata `true`).
#[derive(Debug, serde::Deserialize)]
struct ProbeQuery {
    probe: Option<String>,
}
// 39. `GET /mcp/runtime`.
///
// `{runtime: mcpSupervisor.listSupervisedStatus(probe)}` com o supervisor do
// Rust ([`McpRuntimeSupervisor`]) sobre o snapshot dos servidores MCP lidos do
// SQLite. `probe=true` executa as sondas do supervisor (processos stdio
// permitidos/HTTP do endpoint), como o Node.
async fn mcp_runtime(
    State(state): State<AppState>,
    Query(query): Query<ProbeQuery>,
) -> Result<Json<Value>, BrainRouteError> {
    let probe = query.probe.as_deref() == Some("true");
    let runtime = mcp_runtime_status(&state, probe).await?;
    Ok(Json(json!({ "runtime": runtime })))
}
// Erro de escrita MCP no formato literal `{error}` do Express.
fn mcp_write_error(error: BrainError, fallback: &str) -> BrainRouteError {
    let message = match error {
        BrainError::Message(message) => message,
        BrainError::Storage(err) => {
            tracing::warn!(error = %err, "falha de SQLite na rota MCP do cérebro");
            fallback.to_owned()
        }
    };
    BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": message }),
    }
}
// Mensagem de erro de uma rota auxiliar do invoke (o `err.message` do Node).
fn route_error_text(error: BrainRouteError) -> String {
    match error {
        BrainRouteError::Body { body, .. } => body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Falha ao executar ferramenta MCP.")
            .to_owned(),
        BrainRouteError::ErrorBody { error, .. } => error,
        BrainRouteError::Detail { detail, .. } => detail,
        BrainRouteError::Api(_) => "Falha ao executar ferramenta MCP.".to_owned(),
    }
}
// `Math.max(1, Date.now() - startedMs)`.
fn elapsed_ms(started: std::time::Instant) -> i64 {
    (started.elapsed().as_millis() as i64).max(1)
}
// `(bytes / 1024).toFixed(1)`.
fn size_kb(value: &Value) -> String {
    let bytes = value
        .get("size_bytes")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    format!("{:.1}", bytes / 1024.0)
}
// Grava um log de ferramenta MCP sob o lease `brain`.
async fn record_mcp_log(state: &AppState, entry: Value) -> Result<Value, BrainRouteError> {
    run_write(state, move |repo| repo.record_mcp_tool_log(&entry))
        .await?
        .map_err(|error| mcp_write_error(error, "Falha ao registrar o log da ferramenta MCP."))
}
// 26. `POST /mcp/servers/:id/discover` (admin).
async fn discover_mcp_server(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    require_admin(&session)?;
    let servers = read_mcp_server_rows(&state).await?;
    let server_value = find_mcp_server(&servers, &id).ok_or_else(mcp_not_found)?;
    let server = mcp_server_model(&server_value)?;
    if server.is_builtin {
        let tools = serde_json::to_value(&server.tools).unwrap_or_else(|_| json!([]));
        let write_id = id.clone();
        let updated = run_write(&state, move |repo| {
            repo.update_mcp_server_discovery(&write_id, "online", &tools)
        })
        .await?
        .map_err(|error| mcp_write_error(error, "Falha ao gravar a descoberta do servidor MCP."))?;
        let servers = read_mcp_server_rows(&state).await?;
        let count = updated
            .get("tools")
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0);
        return Ok(Json(json!({
            "server": updated,
            "servers": servers,
            "detail": format!("{count} ferramentas nativas prontas para execução."),
        })));
    }
    let snapshot = BrainMcpSnapshotStore {
        workspaces_dir: ensure_workspaces_dir(&state)?,
        servers: servers
            .iter()
            .filter_map(|value| serde_json::from_value::<McpServerModel>(value.clone()).ok())
            .collect(),
    };
    let discovery = McpRuntimeSupervisor::new(snapshot)
        .discover_tools(&server, None)
        .await;
    let persist_status = if discovery.status == DiscoveryStatus::Online {
        "online"
    } else {
        "standby"
    };
    let tools = serde_json::to_value(&discovery.tools).unwrap_or_else(|_| json!([]));
    let write_id = id.clone();
    let updated = run_write(&state, move |repo| {
        repo.update_mcp_server_discovery(&write_id, persist_status, &tools)
    })
    .await?
    .map_err(|error| mcp_write_error(error, "Falha ao gravar a descoberta do servidor MCP."))?;
    let servers = read_mcp_server_rows(&state).await?;
    Ok(Json(json!({
        "server": updated,
        "servers": servers,
        "detail": discovery.detail,
        "protocol": "JSON-RPC 2.0",
    })))
}
// `memory.search_hybrid`: busca híbrida no workspace ativo via worker Python
// (ponte stdio quando configurada; senão `/rag/query`, como `POST /memory/search`).
async fn hybrid_search_payload(state: &AppState, payload: Value) -> Result<Value, String> {
    match state.python_bridge.clone() {
        Some(bridge) => match bridge.call("hybrid_search", payload).await {
            Ok((mut result, elapsed)) => {
                if let Some(object) = result.as_object_mut() {
                    object.insert("elapsed_ms".to_owned(), Value::from(elapsed));
                }
                Ok(result)
            }
            Err(message) => Err(message),
        },
        None => {
            let config = match state.python_worker.as_deref() {
                Some(config) => config.clone(),
                None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
            };
            calmon_services::python_worker::call_worker_route(
                &config,
                "/rag/query",
                "POST",
                Some(&payload),
                Some(calmon_services::python_worker::LONG_TIMEOUT_MS),
            )
            .await
            .ok_or_else(|| "Falha ao executar busca híbrida no Worker Python.".to_owned())
        }
    }
}
// Executa a ferramenta escolhida, como a cadeia `if/else` do handler Node.
async fn dispatch_mcp_tool(
    state: &AppState,
    owner: &str,
    server: &McpServerModel,
    tool_name: &str,
    arguments: &Value,
) -> Result<(Value, String), String> {
    match tool_name {
        "memory.search_hybrid" => {
            let query = match arguments.get("query") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => "sqlite wal".to_owned(),
            };
            let query = js_trim(&query).to_owned();
            let (db_path, slug) = open_active_workspace(state, owner)
                .await
                .map_err(route_error_text)?;
            let payload = json!({
                "db_path": db_path.to_string_lossy(),
                "workspace_slug": &slug,
                "query": &query,
                "limit": 5,
            });
            let result = hybrid_search_payload(state, payload).await?;
            let hits = result
                .get("hits")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            let elapsed = result
                .get("elapsed_ms")
                .and_then(Value::as_i64)
                .map(|value| value.to_string())
                .unwrap_or_else(|| "undefined".to_owned());
            Ok((
                result,
                format!("{hits} resultado(s) híbridos para \"{query}\" em {elapsed} ms"),
            ))
        }
        "memory.list_facts" => {
            let scope = match arguments.get("scope").and_then(Value::as_str) {
                Some("user") => Some(calmon_storage::MemoryScope::User),
                Some("memory") => Some(calmon_storage::MemoryScope::Memory),
                _ => None,
            };
            run_active_workspace_store(state, owner, move |store| {
                let entries = store
                    .list_memory_entries(scope)
                    .map_err(|error| error.to_string())?;
                let output = json!({
                    "workspace": store.slug(),
                    "count": entries.len(),
                    "entries": entries
                        .iter()
                        .take(10)
                        .map(|entry| serde_json::to_value(entry).unwrap_or(Value::Null))
                        .collect::<Vec<_>>(),
                });
                let summary = format!(
                    "{} fato(s) retornados do perfil \"{}\"",
                    entries.len(),
                    store.slug()
                );
                Ok((output, summary))
            })
            .await
            .map_err(route_error_text)
        }
        "workspace.health_report" => {
            let db = run_read(state, |repo| repo.database_health())
                .await
                .map_err(route_error_text)?;
            let workspace = run_active_workspace_store(state, owner, |store| {
                store
                    .get_index_stats()
                    .map(|stats| serde_json::to_value(stats).unwrap_or(Value::Null))
                    .map_err(|error| error.to_string())
            })
            .await
            .map_err(route_error_text)?;
            let lanes =
                serde_json::to_value(state.lane_queue.get_snapshot()).unwrap_or(Value::Null);
            let journal = db
                .get("journalMode")
                .and_then(Value::as_str)
                .unwrap_or("wal")
                .to_uppercase();
            let integrity = db.get("integrity").and_then(Value::as_str).unwrap_or("ok");
            let chunks = workspace.get("chunks").and_then(Value::as_i64).unwrap_or(0);
            Ok((
                json!({ "db": db, "workspace": workspace, "lanes": lanes }),
                format!("SQLite {journal} ({integrity}) · {chunks} chunks indexados"),
            ))
        }
        "workspace.snapshot_backup" => {
            let (_, slug) = open_active_workspace(state, owner)
                .await
                .map_err(route_error_text)?;
            let task_state = state.clone();
            let handle = state.lane_queue.enqueue(
                crate::lane_queue::LaneJobOptions::new(
                    format!("mcp:{}", server.id),
                    "mcp.workspace_backup",
                    move || async move {
                        run_write(&task_state, |repo| repo.create_sqlite_backup())
                            .await
                            .map_err(brain_error_message)?
                            .map_err(|error| match error {
                                BrainError::Message(message) => message,
                                BrainError::Storage(err) => err.to_string(),
                            })
                    },
                )
                .with_workspace_slug(slug)
                .with_summarize(|backup: &Value| {
                    format!(
                        "Backup MCP \"{}\" gerado ({} KB)",
                        backup.get("filename").and_then(Value::as_str).unwrap_or(""),
                        size_kb(backup)
                    )
                }),
            );
            let outcome = handle.await.map_err(|error| error.message)?;
            let result = outcome.result;
            let summary = format!(
                "Snapshot \"{}\" gerado ({} KB)",
                result.get("filename").and_then(Value::as_str).unwrap_or(""),
                size_kb(&result)
            );
            Ok((result, summary))
        }
        _ if !server.is_builtin => {
            let snapshot = BrainMcpSnapshotStore {
                workspaces_dir: ensure_workspaces_dir(state).map_err(route_error_text)?,
                servers: vec![server.clone()],
            };
            let invoked = McpRuntimeSupervisor::new(snapshot)
                .invoke_tool(server, tool_name, arguments.clone(), None)
                .await?;
            Ok((invoked.output, invoked.summary))
        }
        _ => Ok((
            json!({
                "server": server.name,
                "tool": tool_name,
                "status": "acknowledged",
                "note": "Ferramenta nativa registrada e auditada pelo Gateway MCP.",
            }),
            format!(
                "Ferramenta \"{tool_name}\" despachada via {}",
                server.transport.upper()
            ),
        )),
    }
}
// 27. `POST /mcp/servers/:id/invoke` (admin).
async fn invoke_mcp_server(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    require_admin(&session)?;
    let body = body_value(body);
    let tool_name = js_trim(&body_text(body.get("tool_name"))).to_owned();
    let arguments = match body.get("arguments") {
        Some(value @ (Value::Object(_) | Value::Array(_))) => value.clone(),
        _ => json!({}),
    };
    let started = std::time::Instant::now();
    let servers = read_mcp_server_rows(&state).await?;
    let server_value = find_mcp_server(&servers, &id).ok_or_else(mcp_not_found)?;
    let server = mcp_server_model(&server_value)?;
    let arguments_json = serde_json::to_string(&arguments).unwrap_or_else(|_| "{}".to_owned());
    if !server.is_approved {
        let entry = json!({
            "server_id": &server.id,
            "server_name": &server.name,
            "tool_name": if tool_name.is_empty() { "unknown".to_owned() } else { tool_name.clone() },
            "arguments_json": arguments_json,
            "status": "blocked",
            "output_summary": "Execução bloqueada: aprove este servidor MCP antes de invocar ferramentas.",
            "duration_ms": elapsed_ms(started),
            "actor": "admin",
        });
        let log = record_mcp_log(&state, entry).await?;
        return Err(BrainRouteError::Body {
            status: StatusCode::FORBIDDEN,
            body: json!({
                "error": "Este servidor MCP ainda não foi aprovado. Ative a aprovação antes de executar.",
                "log": log,
            }),
        });
    }
    match dispatch_mcp_tool(&state, &session.username, &server, &tool_name, &arguments).await {
        Ok((output, summary)) => {
            let entry = json!({
                "server_id": &server.id,
                "server_name": &server.name,
                "tool_name": &tool_name,
                "arguments_json": arguments_json,
                "status": "success",
                "output_summary": &summary,
                "duration_ms": elapsed_ms(started),
                "actor": "admin",
            });
            let log = record_mcp_log(&state, entry).await?;
            let logs = read_mcp_log_rows(&state).await?;
            Ok(Json(json!({
                "output": output,
                "summary": summary,
                "log": log,
                "logs": logs,
            })))
        }
        Err(message) => {
            let entry = json!({
                "server_id": &server.id,
                "server_name": &server.name,
                "tool_name": if tool_name.is_empty() { "unknown".to_owned() } else { tool_name.clone() },
                "arguments_json": arguments_json,
                "status": "error",
                "output_summary": &message,
                "duration_ms": elapsed_ms(started),
                "actor": "admin",
            });
            let log = record_mcp_log(&state, entry).await?;
            Err(BrainRouteError::Body {
                status: StatusCode::BAD_REQUEST,
                body: json!({ "error": message, "log": log }),
            })
        }
    }
}
// `Number(req.body?.<key> ?? default)` clampado em 0..1.
fn clamp_weight(value: Option<&Value>, default: f64) -> f64 {
    match value {
        None | Some(Value::Null) => default,
        Some(Value::Number(number)) => number.as_f64().unwrap_or(default).max(0.0).min(1.0),
        Some(_) => default,
    }
}
// Abre o workspace ativo do dono sob o lease `brain`: `(db_path, slug)`.
async fn open_active_workspace(
    state: &AppState,
    owner: &str,
) -> Result<(std::path::PathBuf, String), BrainRouteError> {
    let Some(writer) = state.brain_writer.clone() else {
        return Err(ApiError::service_unavailable(
            "Escritor Rust do cérebro não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    };
    let data_dir = storage_path(state)?
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let workspaces_dir = data_dir.join("workspaces");
    let owner = owner.to_owned();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let registry = calmon_storage::WorkspaceRegistry::open(db_path, &workspaces_dir)
                .map_err(calmon_storage::WorkspaceRegistryError::Storage)?;
            let store = registry.get_active_workspace_store(&owner)?;
            Ok::<_, calmon_storage::WorkspaceRegistryError>((
                store.db_path().to_path_buf(),
                store.slug().to_owned(),
            ))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa do workspace ativo falhou: {err}")))?;
    match outcome {
        Ok(value) => Ok(value),
        Err(crate::writer::DomainWriteError::Domain(err)) => Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": err.to_string() }),
        }),
        Err(crate::writer::DomainWriteError::Write(err)) => {
            Err(BrainRouteError::Api(err.into_api_error("brain")))
        }
    }
}
// 18. `POST /memory/search`.
///
// Abre o workspace ativo sob o lease `brain` (o `WorkspaceMemoryStore` semeia o
// próprio `state.db`) e delega a busca híbrida ao worker Python (`/rag/query`).
///
// Diferença declarada: o Node usa o `PythonWorkerBridge` (stdio JSON-RPC,
// método `hybrid_search` sobre o SQLite do workspace). O Axum usa a mesma
// ponte quando ela está configurada (`AppState::from_env`); sem ponte (testes
// ou ambiente sem `python3`) cai no endpoint HTTP `/rag/query` do FastAPI, o
// que pode mudar o conjunto de resultados.
async fn memory_search(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let query = match body.get("query") {
        Some(value) if calmon_storage::js_truthy(value) => {
            calmon_storage::js_string(value).trim().to_owned()
        }
        _ => String::new(),
    };
    if query.is_empty() {
        return Err(BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({ "error": "Digite um termo ou pergunta para a busca híbrida." }),
        });
    }
    let limit = body
        .get("limit")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value != 0.0)
        .unwrap_or(8.0);
    let limit = limit.max(1.0).min(20.0) as i64;
    let bm25_weight = clamp_weight(body.get("bm25_weight"), 0.5);
    let vector_weight = clamp_weight(body.get("vector_weight"), 0.5);
    let (workspace_db_path, workspace_slug) =
        open_active_workspace(&state, &session.username).await?;
    let payload = json!({
        "db_path": workspace_db_path.to_string_lossy(),
        "workspace_slug": workspace_slug,
        "query": query,
        "limit": limit,
        "bm25_weight": bm25_weight,
        "vector_weight": vector_weight,
    });
    let search_res = match state.python_bridge.clone() {
        Some(bridge) => match bridge.call("hybrid_search", payload).await {
            Ok((mut result, elapsed)) => {
                if let Some(object) = result.as_object_mut() {
                    object.insert("elapsed_ms".to_owned(), Value::from(elapsed));
                }
                result
            }
            Err(message) => {
                return Err(BrainRouteError::Body {
                    status: StatusCode::INTERNAL_SERVER_ERROR,
                    body: json!({ "error": message }),
                })
            }
        },
        None => {
            let config = match state.python_worker.as_deref() {
                Some(config) => config.clone(),
                None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
            };
            calmon_services::python_worker::call_worker_route(
                &config,
                "/rag/query",
                "POST",
                Some(&payload),
                Some(calmon_services::python_worker::LONG_TIMEOUT_MS),
            )
            .await
            .ok_or_else(|| BrainRouteError::Body {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                body: json!({ "error": "Falha ao executar busca híbrida no Worker Python." }),
            })?
        }
    };
    let mut out = Map::new();
    out.insert("workspace_slug".to_owned(), Value::String(workspace_slug));
    out.insert("query".to_owned(), Value::String(query));
    out.insert(
        "weights".to_owned(),
        json!({ "bm25": bm25_weight, "vector": vector_weight }),
    );
    if let Some(object) = search_res.as_object() {
        for (key, value) in object {
            out.insert(key.clone(), value.clone());
        }
    }
    Ok(Json(Value::Object(out)))
}
// 19. `GET /python/status`.
///
// Ping e análise do workspace no worker (em paralelo, como o `Promise.all` do
// Node) + snapshot da fila serial do processo. Sem a ponte configurada responde
// 500 com a mensagem do Node.
async fn python_status(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let Some(bridge) = state.python_bridge.clone() else {
        // Modo servidor FastAPI completo (HTTP): o contrato expõe /health; a
        // análise do workspace não tem endpoint HTTP equivalente.
        let (workspace_db_path, workspace_slug) =
            open_active_workspace(&state, &session.username).await?;
        let _ = workspace_db_path;
        let config = match state.python_worker.as_deref() {
            Some(config) => config.clone(),
            None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
        };
        let started = std::time::Instant::now();
        let mut ping = calmon_services::python_worker::call_worker_route(
            &config, "/health", "GET", None, None,
        )
        .await
        .ok_or_else(|| worker_error("Worker Python indisponível no momento.".to_owned()))?;
        if let Some(object) = ping.as_object_mut() {
            object.insert(
                "elapsed_ms".to_owned(),
                Value::from((started.elapsed().as_millis() as i64).max(0)),
            );
        }
        let lanes = serde_json::to_value(state.lane_queue.get_snapshot()).unwrap_or(Value::Null);
        return Ok(Json(json!({
            "worker": ping,
            "workspace_slug": workspace_slug,
            "analysis": Value::Null,
            "lanes": lanes,
        })));
    };
    let (workspace_db_path, workspace_slug) =
        open_active_workspace(&state, &session.username).await?;
    let (ping, analysis) = tokio::join!(
        bridge.call("ping", json!({})),
        bridge.call(
            "analyze_workspace",
            json!({
                "db_path": workspace_db_path.to_string_lossy(),
                "workspace_slug": &workspace_slug,
            }),
        ),
    );
    let worker = ping.map_err(worker_error)?;
    let analysis = analysis.map_err(worker_error)?;
    let lanes = serde_json::to_value(state.lane_queue.get_snapshot()).unwrap_or(Value::Null);
    Ok(Json(json!({
        "worker": with_elapsed(worker),
        "workspace_slug": workspace_slug,
        "analysis": with_elapsed(analysis),
        "lanes": lanes,
    })))
}
// Erro 500 `{error, code}` das rotas do worker (o wrapper de `/api` do Express
// acrescenta `internal_error`).
fn worker_error(message: String) -> BrainRouteError {
    BrainRouteError::Body {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        body: json!({ "error": message, "code": "internal_error" }),
    }
}
// Junta `elapsed_ms` ao resultado, como os métodos do bridge Node.
fn with_elapsed((mut result, elapsed): (Value, i64)) -> Value {
    if let Some(object) = result.as_object_mut() {
        object.insert("elapsed_ms".to_owned(), Value::from(elapsed));
    }
    result
}
// Executa `op` com o `WorkspaceMemoryStore` ativo aberto sob o lease `brain`.
async fn run_active_workspace_store<T, F>(
    state: &AppState,
    owner: &str,
    op: F,
) -> Result<T, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&calmon_storage::WorkspaceMemoryStore) -> Result<T, String> + Send + 'static,
{
    let db_path = storage_path(state)?;
    let workspaces_dir = db_path
        .parent()
        .unwrap_or(std::path::Path::new("."))
        .join("workspaces");
    let owner = owner.to_owned();
    let outcome = tokio::task::spawn_blocking(move || {
        let conn = rusqlite::Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|error| error.to_string())?;
        conn.execute_batch("PRAGMA query_only=ON; PRAGMA busy_timeout=5000;")
            .map_err(|error| error.to_string())?;
        let registry = calmon_storage::WorkspaceRegistry::new(conn, &workspaces_dir);
        let store = registry
            .get_active_workspace_store_read_only(&owner)
            .map_err(|error| error.to_string())?;
        op(&store)
    })
    .await
    .map_err(|err| {
        ApiError::internal(format!("Tarefa read-only do workspace ativo falhou: {err}"))
    })?;
    outcome.map_err(worker_error)
}
// Executa `op` gravável com o `WorkspaceMemoryStore` ativo aberto sob o lease
// `brain` (usado pelas lanes seriais que alteram `state.db`/Markdown).
async fn run_active_workspace_store_writable<T, F>(
    state: &AppState,
    owner: &str,
    op: F,
) -> Result<T, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&calmon_storage::WorkspaceMemoryStore) -> Result<T, String> + Send + 'static,
{
    let Some(writer) = state.brain_writer.clone() else {
        return Err(ApiError::service_unavailable(
            "Escritor Rust do cérebro não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    };
    let workspaces_dir = workspaces_dir(state)?;
    let owner = owner.to_owned();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(move |db_path| -> Result<T, String> {
            let registry = calmon_storage::WorkspaceRegistry::open(db_path, &workspaces_dir)
                .map_err(|error| error.to_string())?;
            let store = registry
                .get_active_workspace_store(&owner)
                .map_err(|error| error.to_string())?;
            op(&store)
        })
    })
    .await
    .map_err(|err| {
        BrainRouteError::Api(ApiError::internal(format!(
            "Tarefa de escrita do workspace ativo falhou: {err}"
        )))
    })?;
    match outcome {
        Ok(value) => Ok(value),
        Err(crate::writer::DomainWriteError::Domain(message)) => Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({ "error": message }),
        }),
        Err(crate::writer::DomainWriteError::Write(err)) => {
            Err(BrainRouteError::Api(err.into_api_error("brain")))
        }
    }
}
// 21. `POST /python/extract-facts`.
///
// Extrai fatos Hermes no worker, vetoriza cada um e enfileira na lane serial a
// gravação em `memory_entries` do workspace ativo (`addMemoryEntry`).
async fn python_extract_facts(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let text = match body.get("text") {
        Some(value) if calmon_storage::js_truthy(value) => {
            calmon_storage::js_string(value).trim().to_owned()
        }
        _ => String::new(),
    };
    // `req.body?.persist !== false`.
    let persist = !matches!(body.get("persist"), Some(Value::Bool(false)));
    if calmon_storage::js_len(&text) < 15 {
        return Err(BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({
                "error": "Forneça um trecho de conversa ou nota (mínimo 15 caracteres) para extração.",
                "code": "api_error",
            }),
        });
    }
    let owner = session.username.clone();
    let (_, workspace_slug) = open_active_workspace(&state, &owner).await?;
    // Extração no worker: ponte stdio (`extract_facts`) ou FastAPI completo
    // (`POST /rag/extract-facts`, como o `pythonWorker.extractFacts` do Node).
    let (extracted, python_elapsed_ms) = if let Some(bridge) = state.python_bridge.clone() {
        bridge
            .call("extract_facts", json!({ "text": text }))
            .await
            .map_err(worker_error)?
    } else {
        let config = match state.python_worker.as_deref() {
            Some(config) => config.clone(),
            None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
        };
        let started = std::time::Instant::now();
        let response = calmon_services::python_worker::PythonWorker::new(config)
            .extract_facts(&text)
            .await
            .ok_or_else(|| {
                worker_error("Worker Python indisponível no momento.".to_owned())
            })?;
        (response, (started.elapsed().as_millis() as i64).max(0))
    };
    let facts: Vec<Value> = extracted
        .get("facts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !persist || facts.is_empty() {
        return Ok(Json(json!({
            "facts": facts,
            "persisted_count": 0,
            "python_elapsed_ms": python_elapsed_ms,
        })));
    }
    // Vetoriza cada fato (`chunkAndVectorize`) e guarda o primeiro vetor.
    let mut vectorized: Vec<(Value, Vec<f64>, i64)> = Vec::new();
    for fact in &facts {
        let title = fact.get("title").and_then(Value::as_str).unwrap_or("");
        let content = fact.get("content").and_then(Value::as_str).unwrap_or("");
        let scope = fact
            .get("scope")
            .and_then(Value::as_str)
            .unwrap_or("memory");
        let vectorized_text = vectorize_memory_text(
            &state,
            &format!("{title}\n{content}"),
            &format!("hermes:{scope}"),
        )
        .await
        .map_err(worker_error)?;
        let first_vector: Vec<f64> = vectorized_text
            .chunks
            .first()
            .and_then(|chunk| chunk.get("vector"))
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        vectorized.push((fact.clone(), first_vector, vectorized_text.dimensions));
    }
    let task_state = state.clone();
    let task_owner = owner.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            format!("hermes:{workspace_slug}"),
            "python.extract_facts",
            move || async move {
                run_active_workspace_store_writable(&task_state, &task_owner, move |store| {
                    let mut saved = Vec::new();
                    for (fact, vector, dimensions) in vectorized {
                        let scope = match fact.get("scope").and_then(Value::as_str) {
                            Some("user") => calmon_storage::MemoryScope::User,
                            _ => calmon_storage::MemoryScope::Memory,
                        };
                        let tags: Vec<String> = fact
                            .get("tags")
                            .and_then(Value::as_array)
                            .map(|items| {
                                items
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .map(str::to_owned)
                                    .collect()
                            })
                            .unwrap_or_default();
                        let entry = store
                            .add_memory_entry(calmon_storage::AddMemoryEntryInput {
                                scope,
                                title: fact
                                    .get("title")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_owned(),
                                content: fact
                                    .get("content")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_owned(),
                                source: Some("python-hermes-extractor".to_owned()),
                                tags,
                                confidence: fact.get("confidence").and_then(Value::as_f64),
                                vector,
                                model: Some(format!("python-hash-{dimensions}d")),
                                id: None,
                                now: None,
                            })
                            .map_err(|error| error.to_string())?;
                        saved.push(serde_json::to_value(entry).unwrap_or(Value::Null));
                    }
                    let index_stats = store.get_index_stats().map_err(|error| error.to_string())?;
                    Ok(json!({
                        "saved": saved,
                        "index_stats": serde_json::to_value(index_stats).unwrap_or(Value::Null),
                    }))
                })
                .await
                .map_err(|error| match error {
                    BrainRouteError::Body { body, .. } => body
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("Falha ao gravar os fatos.")
                        .to_owned(),
                    _ => "Falha ao gravar os fatos.".to_owned(),
                })
            },
        )
        .with_workspace_slug(workspace_slug)
        .with_summarize(|result: &Value| {
            format!(
                "Worker Python extraiu e salvou {} fato(s) Hermes (memory/user)",
                result["saved"].as_array().map(Vec::len).unwrap_or(0)
            )
        }),
    );
    let outcome = handle.await.map_err(|error| worker_error(error.message))?;
    Ok(Json(json!({
        "facts": facts,
        "persisted_count": outcome.result["saved"].as_array().map(Vec::len).unwrap_or(0),
        "saved_entries": &outcome.result["saved"],
        "index_stats": &outcome.result["index_stats"],
        "python_elapsed_ms": python_elapsed_ms,
        "lane_job": serde_json::to_value(&outcome.job).unwrap_or(Value::Null),
    })))
}
// 20. `POST /python/reindex`.
///
// Vetoriza os Markdown e as entradas de memória do workspace ativo no worker e
// enfileira na lane serial a substituição dos chunks por fonte
// (`replaceChunksForSource`) + stats do índice.
async fn python_reindex(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    use calmon_storage::{ChunkInsertInput, SourceType};
    if state.brain_writer.is_none() {
        return Err(ApiError::service_unavailable(
            "Escritor Rust do cérebro não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    }
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let owner = session.username.clone();
    let requested_session = body
        .get("session_id")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(calmon_storage::js_string);
    let (workspace_slug, markdown_files, entries) =
        run_active_workspace_store(&state, &owner, |store| {
            let files = store
                .get_markdown_files()
                .map_err(|error| error.to_string())?
                .into_iter()
                .map(|file| (file.filename.as_str().to_owned(), file.content))
                .collect::<Vec<_>>();
            let entries = store
                .list_memory_entries(None)
                .map_err(|error| error.to_string())?;
            Ok((store.slug().to_owned(), files, entries))
        })
        .await?;
    let session_id = requested_session.unwrap_or_else(|| format!("python:{workspace_slug}"));
    // Vetoriza sequencialmente (o Node usa Promise.all). A ponte stdio faz o
    // chunking no worker; no FastAPI completo o chunking é local e só os
    // vetores vêm de `POST /embeddings` ([`vectorize_memory_text`]).
    let mut prepared_markdown: Vec<(String, Vec<ChunkInsertInput>)> = Vec::new();
    for (filename, content) in &markdown_files {
        let vectorized = vectorize_memory_text(&state, content, filename)
            .await
            .map_err(worker_error)?;
        let model = format!("python-hash-{}d", vectorized.dimensions);
        let chunks = vectorized
            .chunks
            .iter()
            .map(|chunk| ChunkInsertInput {
                heading: chunk
                    .get("heading")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                content: chunk
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                content_hash: chunk
                    .get("content_hash")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                token_estimate: chunk
                    .get("token_estimate")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                vector: chunk
                    .get("vector")
                    .and_then(Value::as_array)
                    .map(|items| items.iter().filter_map(Value::as_f64).collect())
                    .unwrap_or_default(),
                model: Some(model.clone()),
            })
            .collect();
        prepared_markdown.push((filename.clone(), chunks));
    }
    let mut prepared_entries: Vec<(String, String, Vec<ChunkInsertInput>)> = Vec::new();
    for entry in &entries {
        let vectorized = vectorize_memory_text(
            &state,
            &format!("{}\n{}", entry.title, entry.content),
            &format!("entry:{}", entry.id),
        )
        .await
        .map_err(worker_error)?;
        let model = format!("python-hash-{}d", vectorized.dimensions);
        let chunks = vectorized
            .chunks
            .iter()
            .map(|chunk| ChunkInsertInput {
                heading: format!("[{}] {}", entry.scope.as_str(), entry.title),
                content: entry.content.clone(),
                content_hash: chunk
                    .get("content_hash")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                token_estimate: chunk
                    .get("token_estimate")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                vector: chunk
                    .get("vector")
                    .and_then(Value::as_array)
                    .map(|items| items.iter().filter_map(Value::as_f64).collect())
                    .unwrap_or_default(),
                model: Some(model.clone()),
            })
            .collect();
        prepared_entries.push((entry.id.clone(), entry.title.clone(), chunks));
    }
    let markdown_count = markdown_files.len();
    let entries_count = entries.len();
    let task_state = state.clone();
    let task_owner = owner.clone();
    let handle = state.lane_queue.enqueue(
        crate::lane_queue::LaneJobOptions::new(
            session_id,
            "python.hybrid_reindex",
            move || async move {
                run_active_workspace_store_writable(&task_state, &task_owner, move |store| {
                    let mut total_chunks = 0_usize;
                    for (filename, chunks) in prepared_markdown {
                        total_chunks += store
                            .replace_chunks_for_source(SourceType::Markdown, &filename, &chunks)
                            .map_err(|error| error.to_string())?;
                    }
                    for (entry_id, _, chunks) in prepared_entries {
                        total_chunks += store
                            .replace_chunks_for_source(
                                SourceType::MemoryEntry,
                                &format!("entry:{entry_id}"),
                                &chunks,
                            )
                            .map_err(|error| error.to_string())?;
                    }
                    let stats = store.get_index_stats().map_err(|error| error.to_string())?;
                    Ok(json!({
                        "chunks_reindexed": total_chunks,
                        "markdown_files": markdown_count,
                        "entries_reindexed": entries_count,
                        "index_stats": serde_json::to_value(stats).unwrap_or(Value::Null),
                    }))
                })
                .await
                .map_err(brain_error_message)
            },
        )
        .with_workspace_slug(workspace_slug)
        .with_summarize(|result: &Value| {
            format!(
                "Reindexação Python concluída: {} chunks ({} Markdown + {} fatos)",
                result["chunks_reindexed"], result["markdown_files"], result["entries_reindexed"]
            )
        }),
    );
    let outcome = handle.await.map_err(|error| worker_error(error.message))?;
    let mut out = match outcome.result {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    out.insert(
        "lane_job".to_owned(),
        serde_json::to_value(&outcome.job).unwrap_or(Value::Null),
    );
    Ok(Json(Value::Object(out)))
}
// Rota extra (não existe no `brainRouter.ts`): sincroniza a memória OpenClaw
// do worker Python para o workspace ativo do dono.
///
// Envia só `{workspace_slug}` (contrato `OpenClawSyncRequest` do worker); os
// caminhos lidos são configuração do processo do worker
// (`OPENCLAW_MEMORY_DIR`). O JSON de resposta volta sem alteração, inclusive o
// `files_synced: 0` do bug de separador de caminho no Windows (a correção
// pertence ao worker).
async fn openclaw_sync(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let (_, workspace_slug) = open_active_workspace(&state, &session.username).await?;
    let config = match state.python_worker.as_deref() {
        Some(config) => config.clone(),
        None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
    };
    let response = calmon_services::python_worker::PythonWorker::new(config)
        .openclaw_sync(&json!({ "workspace_slug": workspace_slug }))
        .await
        .ok_or_else(|| worker_error("Worker Python indisponível no momento.".to_owned()))?;
    Ok(Json(response))
}
// Mensagem de erro de uma falha de escrita no workspace.
fn brain_error_message(error: BrainRouteError) -> String {
    match error {
        BrainRouteError::Body { body, .. } => body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Falha ao gravar no workspace.")
            .to_owned(),
        _ => "Falha ao gravar no workspace.".to_owned(),
    }
}
// ==================== SANDBOX ====================
// Lê `sandbox_sessions` (tabela de runs duráveis) em modo read-only.
async fn run_sandbox_read<T, F>(state: &AppState, op: F) -> Result<T, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&calmon_storage::DurableRunsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = calmon_storage::DurableRunsRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura do sandbox falhou: {err}")))?
    .map_err(storage_error)
}
// Grava a sessão do sandbox sob o lease `brain`.
///
// O `Err` externo cobre lease/join (503/409); o `Err` interno é a falha de
// SQLite da gravação, respondida como o catch do Node (400 `{error}`).
async fn run_sandbox_write<T, F>(
    state: &AppState,
    op: F,
) -> Result<Result<T, StorageError>, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&calmon_storage::DurableRunsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.brain_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = calmon_storage::DurableRunsRepository::writable(db_path)?;
            Ok(op(&repo))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita do sandbox falhou: {err}")))?
    .map_err(|err| BrainRouteError::Api(err.into_api_error(domain)))
}
// `getDiagnostics()` do `sandboxRunner.ts`.
///
// O probe assíncrono do daemon Docker (`lastDockerProbe`) é estado do processo
// Node: aqui `docker_available`/`docker_version` ficam nulos, como um runner
// recém-construído.
fn sandbox_diagnostics(config: &SandboxConfig) -> Value {
    let container_mode = config.driver == SandboxDriver::DockerEphemeral;
    json!({
        "driver": config.driver.as_str(),
        "driver_label": if container_mode {
            format!("Container Linux Efêmero ({})", config.docker_image)
        } else {
            "Sandbox Local Confinado (Allowlist + Timeout)".to_owned()
        },
        "allowlisted_binaries": sandbox::ALLOWED_BINARIES,
        "max_timeout_ms": sandbox::MAX_TIMEOUT_MS,
        "container_mode_enabled": container_mode,
        "docker_image": config.docker_image,
        "docker_available": Value::Null,
        "docker_version": Value::Null,
        "isolation_flags": sandbox::HARDENED_DOCKER_ISOLATION_FLAGS,
        "workspace_root": config.workspace_root.display().to_string(),
    })
}
// `Number(value)` do JS para o `timeout_ms`.
fn js_number(value: &Value) -> f64 {
    match value {
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(_) | Value::Array(_) => js_number_text(&js_string(value)),
        Value::Bool(true) => 1.0,
        Value::Bool(false) | Value::Null => 0.0,
        Value::Object(_) => f64::NAN,
    }
}
// `Number(text)` do JS.
fn js_number_text(text: &str) -> f64 {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return 0.0;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16)
            .map(|value| value as f64)
            .unwrap_or(f64::NAN);
    }
    match trimmed {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => trimmed.parse::<f64>().unwrap_or(f64::NAN),
    }
}
// 37. `GET /sandbox/sessions`.
async fn list_sandbox_sessions(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let config = SandboxConfig::new(&data_dir(&state)?);
    let owner = session.username;
    let sessions = run_sandbox_read(&state, move |repo| {
        repo.list_sandbox_sessions(Some(&owner), Some(30))
    })
    .await?;
    let sessions = serde_json::to_value(sessions)
        .map_err(|err| ApiError::internal(format!("Sessões do sandbox inválidas: {err}")))?;
    Ok(Json(json!({
        "diagnostics": sandbox_diagnostics(&config),
        "sessions": sessions,
    })))
}
// 38. `POST /sandbox/exec` (admin).
async fn execute_sandbox(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    require_admin(&session)?;
    let body = body_value(body);
    let command = js_trim(&body_text(body.get("command"))).to_owned();
    let args: Vec<String> = match body.get("args") {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        _ => Vec::new(),
    };
    let timeout_ms = match body.get("timeout_ms") {
        Some(value) if js_truthy(value) => Some(js_number(value)),
        _ => None,
    };
    // `Number(timeoutMs || 6000)` clampado no Node: o módulo do sandbox manda
    // não-finitos para o default, então ±Infinity é resolvido aqui (12000/500).
    let timeout_ms = timeout_ms.map(|value| {
        if value == f64::INFINITY {
            sandbox::MAX_TIMEOUT_MS as f64
        } else if value == f64::NEG_INFINITY {
            sandbox::MIN_TIMEOUT_MS as f64
        } else {
            value
        }
    });
    let run_id = optional_body_text(body.get("run_id"));
    // O Node grava a sessão dentro do runner; sem o escritor Rust não há onde
    // persistir, então a execução nem começa (503 como as demais escritas).
    if state.brain_writer.is_none() {
        return Err(ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    }
    let config = SandboxConfig::new(&data_dir(&state)?);
    let owner = session.username;
    let exec_owner = owner.clone();
    let execution = tokio::task::spawn_blocking(move || {
        sandbox::execute_command(
            &StdProcessRunner,
            &config,
            &exec_owner,
            &command,
            &args,
            timeout_ms,
        )
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa do sandbox falhou: {err}")))?
    .map_err(|err| BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": if err.is_empty() {
                "Falha ao executar comando no Sandbox.".to_owned()
            } else {
                err
            },
        }),
    })?;
    let allowed = execution.allowed;
    let reason = execution.reason;
    let draft = execution.session;
    let write_owner = owner.clone();
    let write_run_id = run_id.clone();
    let record = run_sandbox_write(&state, move |repo| {
        repo.record_sandbox_session(RecordSandboxSessionInput {
            id: None,
            user_id: write_owner,
            run_id: write_run_id,
            driver: draft.driver,
            command: draft.command,
            cwd: draft.cwd,
            status: draft.status,
            exit_code: draft.exit_code,
            stdout_excerpt: draft.stdout_excerpt,
            stderr_excerpt: draft.stderr_excerpt,
            duration_ms: draft.duration_ms,
        })
    })
    .await?
    .map_err(|err| BrainRouteError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": err.to_string() }),
    })?;
    let mut out = Map::new();
    out.insert(
        "session".to_owned(),
        serde_json::to_value(record)
            .map_err(|err| ApiError::internal(format!("Sessão do sandbox inválida: {err}")))?,
    );
    out.insert("allowed".to_owned(), Value::Bool(allowed));
    if let Some(reason) = reason {
        out.insert("reason".to_owned(), Value::String(reason));
    }
    let status = if allowed {
        StatusCode::OK
    } else {
        StatusCode::FORBIDDEN
    };
    Ok((status, Json(Value::Object(out))))
}
// ==================== AGENDADOR, CANAIS & BACKUPS ====================
// Estado do daemon 24/7 (`getDaemonStatus()` do Node; o in-flight é o
// conjunto de execuções do processo).
fn scheduler_daemon_status(state: &AppState) -> Value {
    state
        .scheduler_daemon
        .status_json(lock_running_jobs().len())
}
// Sobe o loop do daemon quando ele ainda não está rodando.
fn start_scheduler_daemon(state: &AppState, interval_ms: u64) {
    let daemon = state.scheduler_daemon.clone();
    if !daemon.start(interval_ms) {
        return;
    }
    let generation = daemon.generation();
    let state = state.clone();
    tokio::spawn(async move {
        let mut ticker =
            tokio::time::interval(std::time::Duration::from_millis(daemon.interval_ms()));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // O primeiro tick do `interval` é imediato; o `setInterval` do Node
        // espera o intervalo inteiro antes do primeiro ciclo.
        ticker.tick().await;
        loop {
            ticker.tick().await;
            if !daemon.is_current(generation) {
                break;
            }
            tick_due_jobs(&state).await;
        }
    });
}
// Sobe o daemon quando o processo é o dono do agendador (escritor `brain`).
// O Express desliga o daemon dele no mesmo cenário (`brainRouter.ts`), então
// só um processo executa rotinas vencidas.
pub fn autostart_scheduler_daemon(state: &AppState) {
    if state.brain_writer.is_some() {
        start_scheduler_daemon(
            state,
            crate::control_plane::scheduler_daemon::DEFAULT_INTERVAL_MS,
        );
    }
}
// Um ciclo (`tickDueJobs`): executa as rotinas vencidas e atualiza o estado
// do daemon. Devolve os recibos e o último erro.
async fn tick_due_jobs(state: &AppState) -> (Vec<Value>, Option<String>) {
    state.scheduler_daemon.begin_tick();
    let now_ms = state.gateway.clock().now_ms();
    let jobs = match run_read(state, |repo| repo.list_scheduled_jobs(None)).await {
        Ok(jobs) => jobs,
        Err(error) => {
            let message = route_failure_text(error, "Erro no disparo automático");
            state.scheduler_daemon.finish_tick(0, Some(message.clone()));
            return (Vec::new(), Some(message));
        }
    };
    let due: Vec<Value> = jobs
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|job| job_is_due(job, now_ms))
        .collect();
    let mut executed = Vec::new();
    let mut last_error = None;
    for job in due {
        match execute_scheduled_job(state, &job, "daemon_24x7").await {
            Ok(receipt) => executed.push(receipt),
            // `tickDueJobs` guarda o erro e segue para as demais rotinas.
            Err(error) => {
                last_error = Some(match error {
                    SchedulerJobError::Message(message) => message,
                    SchedulerJobError::Route(error) => {
                        route_failure_text(error, "Erro no disparo automático")
                    }
                });
            }
        }
    }
    state
        .scheduler_daemon
        .finish_tick(executed.len() as u64, last_error.clone());
    (executed, last_error)
}
// 40. `GET /scheduler/status`: formato do Node com o estado real do daemon.
async fn scheduler_status(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "daemon": scheduler_daemon_status(&state) }))
}
// 42. `POST /scheduler/toggle`: liga/desliga o daemon 24/7.
///
// O intervalo é clampado em 2 s..5 min, como no Node. `enabled !== false`
// (só o booleano false desliga), reproduzindo o `req.body?.enabled !== false`.
async fn toggle_scheduler(State(state): State<AppState>, body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let enabled = !matches!(body.get("enabled"), Some(Value::Bool(false)));
    if enabled {
        start_scheduler_daemon(
            &state,
            crate::control_plane::scheduler_daemon::DEFAULT_INTERVAL_MS,
        );
    } else {
        state.scheduler_daemon.stop();
    }
    Json(json!({ "daemon": scheduler_daemon_status(&state) }))
}
// 43. `GET /scheduler/jobs`: rotinas persistidas do dono + estado declarado.
async fn list_scheduler_jobs(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let user_id = session.username;
    let jobs = run_read(&state, move |repo| repo.list_scheduled_jobs(Some(&user_id))).await?;
    Ok(Json(
        json!({ "jobs": jobs, "daemon": scheduler_daemon_status(&state) }),
    ))
}
// `req.body?.id ? String(req.body.id) : undefined`.
fn optional_truthy_text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    }
}
// Corpo normalizado de `POST /scheduler/jobs` (como a rota Node monta).
fn scheduler_job_input(body: &Value, user_id: String) -> Value {
    let mut out = Map::new();
    if let Some(id) = optional_truthy_text(body.get("id")) {
        out.insert("id".to_owned(), Value::String(id));
    }
    out.insert("user_id".to_owned(), Value::String(user_id));
    out.insert(
        "name".to_owned(),
        Value::String(body_text(body.get("name"))),
    );
    out.insert(
        "cron_expr".to_owned(),
        Value::String(body_text(body.get("cron_expr"))),
    );
    out.insert(
        "target_type".to_owned(),
        match body.get("target_type") {
            Some(value) if js_truthy(value) => value.clone(),
            _ => Value::String("agent_prompt".to_owned()),
        },
    );
    out.insert(
        "target_ref".to_owned(),
        Value::String(body_text(body.get("target_ref"))),
    );
    out.insert(
        "payload".to_owned(),
        match body.get("payload") {
            Some(value @ (Value::Object(_) | Value::Array(_))) => value.clone(),
            _ => json!({}),
        },
    );
    out.insert(
        "enabled".to_owned(),
        Value::Bool(!matches!(body.get("enabled"), Some(Value::Bool(false)))),
    );
    Value::Object(out)
}
// 44. `POST /scheduler/jobs` (201): valida cron/nome/destino e grava.
async fn upsert_scheduler_job(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    let input = scheduler_job_input(&body_value(body), session.username);
    let job = run_write(&state, move |repo| repo.upsert_scheduled_job(&input))
        .await?
        .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    Ok((StatusCode::CREATED, Json(json!({ "job": job }))))
}
// 46. `DELETE /scheduler/jobs/:id`: remove a rotina do dono e, se for de
// fluxo, desliga o agendamento no snapshot `saved_workflows`.
async fn delete_scheduler_job(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    let user_id = session.username;
    let deleted = run_write(&state, move |repo| {
        repo.delete_scheduled_job(&id, Some(&user_id))
    })
    .await?
    .map_err(|err| operation_error(err, StatusCode::INTERNAL_SERVER_ERROR))?;
    Ok(Json(json!({ "deleted": deleted })))
}
// ==================== EXECUÇÃO DO AGENDADOR ====================
// `runningJobIds` do `PersistentSchedulerService`, compartilhado no processo.
///
// O daemon 24/7 vive no Express, mas a trava anti-duplicação do executor é
// reproduzida aqui para o tick e o disparo manual do Axum não rodarem a mesma
// rotina duas vezes ao mesmo tempo.
fn running_job_ids() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static RUNNING: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    RUNNING.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}
fn lock_running_jobs() -> std::sync::MutexGuard<'static, std::collections::HashSet<String>> {
    running_job_ids()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}
// `runningJobIds.has(id)` do filtro do `tickDueJobs`.
fn is_job_running(id: &str) -> bool {
    lock_running_jobs().contains(id)
}
// Trava RAII: remove o id no fim da execução (`finally` do Node).
struct RunningJobGuard {
    id: String,
}
impl RunningJobGuard {
    fn acquire(id: &str) -> Option<Self> {
        if !lock_running_jobs().insert(id.to_owned()) {
            return None;
        }
        Some(Self { id: id.to_owned() })
    }
}
impl Drop for RunningJobGuard {
    fn drop(&mut self) {
        lock_running_jobs().remove(&self.id);
    }
}
// Falha ao executar uma rotina.
enum SchedulerJobError {
    /// `throw new Error(...)` do Node (a rota do run responde 404 `{error}`).
    Message(String),
    /// Lease/SQLite no envelope da convenção (503/409/500).
    Route(BrainRouteError),
}
impl From<BrainRouteError> for SchedulerJobError {
    fn from(value: BrainRouteError) -> Self {
        Self::Route(value)
    }
}
// Escrita do agendador sob o lease `brain`.
///
// Abre o repositório do cérebro (rotina/datas) e o de runs duráveis
// (`agent_runs`/`agent_run_steps`) na mesma janela do lease; as duas conexões
// curtas são fechadas antes do release, como nas demais escritas.
async fn run_scheduler_write<T, F>(
    state: &AppState,
    op: F,
) -> Result<Result<T, BrainError>, BrainRouteError>
where
    T: Send + 'static,
    F: FnOnce(&BrainRepository, &DurableRunsRepository) -> Result<T, BrainError> + Send + 'static,
{
    let writer = state.brain_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = BrainRepository::writable(db_path)?;
            let runs = DurableRunsRepository::writable(db_path)?;
            Ok(op(&repo, &runs))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita do agendador falhou: {err}")))?
    .map_err(|err| BrainRouteError::Api(err.into_api_error(domain)))
}
// Campo texto de uma linha de `scheduled_jobs` (`String(row.campo || '')`).
fn job_text(job: &Value, key: &str) -> String {
    job.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}
// Entrada do upsert usada SÓ para recalcular `next_run_at` (mesmo motor de
// cron do `POST /scheduler/jobs`); nome/destino vazios viram placeholders
// para não bloquear o cálculo e são restaurados no UPDATE seguinte.
fn scheduler_recompute_input(job: &Value) -> Value {
    let payload = job
        .get("payload_json")
        .and_then(Value::as_str)
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .filter(|value| value.is_object() || value.is_array())
        .unwrap_or_else(|| json!({}));
    let name = job_text(job, "name");
    let target_ref = job_text(job, "target_ref");
    json!({
        "id": job.get("id").cloned().unwrap_or(Value::Null),
        "user_id": job.get("user_id").cloned().unwrap_or(Value::Null),
        "name": if name.trim().is_empty() { "Rotina agendada".to_owned() } else { name },
        "cron_expr": job.get("cron_expr").cloned().unwrap_or(Value::Null),
        "target_type": job.get("target_type").cloned().unwrap_or(Value::Null),
        "target_ref": if target_ref.trim().is_empty() { "-".to_owned() } else { target_ref },
        "payload": payload,
        "enabled": job.get("enabled").cloned().unwrap_or(Value::Bool(true)),
    })
}
// `markScheduledJobExecuted` (`durableRunsRepo.ts`): grava `last_run_at`,
// `last_status` e o próximo `next_run_at`, devolvendo a rotina atualizada
// (`listScheduledJobs(user_id).find(...)`, com o fallback do Node).
///
// O `next_run_at` vem do upsert (mesma contagem de cron, ancorada no agora do
// SQLite) porque `calmon-storage` não expõe `computeNextRunIso`; o UPDATE
// literal restaura nome/destino/payload originais e aplica as três colunas.
fn mark_scheduled_job_executed(
    repo: &BrainRepository,
    job: &Value,
    status: &str,
) -> Result<Value, BrainError> {
    let id = job_text(job, "id");
    let user_id = job_text(job, "user_id");
    let name = job_text(job, "name");
    let target_ref = job_text(job, "target_ref");
    let payload_json = job_text(job, "payload_json");
    // O Node faz só UPDATE: rotina removida durante a execução não renasce.
    let exists: bool = repo.connection().query_row(
        "SELECT EXISTS(SELECT 1 FROM scheduled_jobs WHERE id = ?1)",
        [id.as_str()],
        |row| row.get(0),
    )?;
    if !exists {
        let mut fallback = job.clone();
        if let Value::Object(map) = &mut fallback {
            map.insert("last_status".to_owned(), Value::String(status.to_owned()));
        }
        return Ok(fallback);
    }
    let now = repo.now_iso()?;
    let next_run_at = match repo.upsert_scheduled_job(&scheduler_recompute_input(job)) {
        Ok(value) => value
            .get("next_run_at")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        // Cron inválido: o fallback do Node é agora + 1h.
        Err(_) => repo.connection().query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 hour')",
            [],
            |row| row.get(0),
        )?,
    };
    repo.connection().execute(
        "UPDATE scheduled_jobs
         SET name = ?1, target_ref = ?2, payload_json = ?3, last_run_at = ?4,
             last_status = ?5, next_run_at = ?6, updated_at = ?7
         WHERE id = ?8",
        (
            name,
            target_ref,
            payload_json,
            now.as_str(),
            status,
            next_run_at.as_str(),
            now.as_str(),
            id.as_str(),
        ),
    )?;
    let listed = repo.list_scheduled_jobs(Some(&user_id))?;
    Ok(listed
        .as_array()
        .and_then(|jobs| {
            jobs.iter()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(id.as_str()))
                .cloned()
        })
        .unwrap_or_else(|| {
            let mut fallback = job.clone();
            if let Value::Object(map) = &mut fallback {
                map.insert("last_status".to_owned(), Value::String(status.to_owned()));
                map.insert("next_run_at".to_owned(), Value::String(next_run_at));
            }
            fallback
        }))
}
// Filtro de `tickDueJobs`: habilitada, fora de execução e `next_run_at <= now`.
fn job_is_due(job: &Value, now_ms: i64) -> bool {
    if !job.get("enabled").map(js_truthy).unwrap_or(false) {
        return false;
    }
    if is_job_running(&job_text(job, "id")) {
        return false;
    }
    let Some(next_run_at) = job.get("next_run_at").and_then(Value::as_str) else {
        return false;
    };
    if next_run_at.is_empty() {
        return false;
    }
    matches!(parse_iso_ms(next_run_at), Some(due_ms) if due_ms <= now_ms)
}
// Resultado de um alvo executado (`ScheduledJobExecutionResult` do Node).
struct SchedulerExecOutcome {
    output: String,
    model_used: String,
    status: &'static str,
}
// `job.target_ref.includes(':') ? split(':', 2) : ['', target_ref]`.
fn split_mcp_target(target_ref: &str) -> (String, String) {
    if target_ref.contains(':') {
        let mut parts = target_ref.splitn(3, ':');
        let server = parts.next().unwrap_or("").to_owned();
        // O limite 2 do `split` descarta o restante depois da segunda parte.
        let tool = parts.next().unwrap_or("").to_owned();
        (server, tool)
    } else {
        (String::new(), target_ref.to_owned())
    }
}
// `agent_prompt`: runtime OpenAI-compatible quando presente, senão falha
// registrada (o Node cairia no modo local "concluído", declarado no cabeçalho).
async fn execute_agent_prompt(
    state: &AppState,
    job: &Value,
) -> Result<SchedulerExecOutcome, String> {
    let name = job_text(job, "name");
    let cron_expr = job_text(job, "cron_expr");
    let target_ref = job_text(job, "target_ref");
    let Some(runtime) = state.assistant_loop.as_ref() else {
        return Ok(SchedulerExecOutcome {
            output: format!("Rotina \"{name}\" não executada: runtime de IA indisponível no Axum."),
            model_used: "scheduler_engine".to_owned(),
            status: "failed",
        });
    };
    let system_instruction = format!(
        "Você é o Agendador Autônomo 24/7 do Calmon Studio executando a rotina \"{name}\" ({cron_expr}). Responda de forma objetiva, acionável e em português."
    );
    match crate::routes::chat::plain_inference(
        &runtime.client,
        &runtime.model,
        &system_instruction,
        &target_ref,
    )
    .await
    {
        Ok(text) => Ok(SchedulerExecOutcome {
            output: if text.is_empty() {
                format!("Rotina \"{name}\" concluída.")
            } else {
                text
            },
            model_used: runtime.model.clone(),
            status: "completed",
        }),
        // Mesmo fallback do Node quando o provedor falha.
        Err(message) => Ok(SchedulerExecOutcome {
            output: format!(
                "Rotina \"{name}\" executada com registro local (provedor indisponível: {message})."
            ),
            model_used: "scheduler_local_fallback".to_owned(),
            status: "completed",
        }),
    }
}
// `mcp_tool`: servidor aprovado por id (antes do `:`) ou por nome da
// ferramenta, e invocação pelo supervisor MCP.
async fn execute_mcp_job(state: &AppState, job: &Value) -> Result<SchedulerExecOutcome, String> {
    let target_ref = job_text(job, "target_ref");
    let (server_id, tool_name) = split_mcp_target(&target_ref);
    let rows = read_mcp_server_rows(state)
        .await
        .map_err(|error| route_failure_text(error, "Falha ao listar os servidores MCP."))?;
    let approved: Vec<(Value, McpServerModel)> = rows
        .iter()
        .filter_map(|row| {
            let server = mcp_server_model(row).ok()?;
            server.is_approved.then(|| (row.clone(), server))
        })
        .collect();
    let target = if server_id.is_empty() {
        approved
            .iter()
            .find(|(_, server)| server.tools.iter().any(|tool| tool.name == tool_name))
    } else {
        approved.iter().find(|(_, server)| server.id == server_id)
    };
    let Some((_, server)) = target else {
        return Ok(SchedulerExecOutcome {
            output: format!(
                "Nenhum servidor MCP aprovado encontrado para a ferramenta \"{target_ref}\"."
            ),
            model_used: "mcp_supervisor".to_owned(),
            status: "failed",
        });
    };
    let arguments =
        serde_json::from_str::<Value>(&job_text(job, "payload_json")).unwrap_or_else(|_| json!({}));
    let snapshot = BrainMcpSnapshotStore {
        workspaces_dir: ensure_workspaces_dir(state)
            .map_err(|error| route_failure_text(error, "Falha ao preparar o workspace MCP."))?,
        servers: vec![server.clone()],
    };
    let invoked = McpRuntimeSupervisor::new(snapshot)
        .invoke_tool(server, &tool_name, arguments, None)
        .await?;
    Ok(SchedulerExecOutcome {
        output: invoked.summary,
        model_used: format!("mcp:{}", server.name),
        status: "completed",
    })
}
// `jobExecutor` do `brainRouter.ts`: despacha pelo `target_type`.
///
// `workflow` executa pelo mesmo núcleo da rota `POST /workflows/:id/run`
// ([`crate::routes::workflows::execute_saved_workflow`]): o lease `brain`
// desta rotina já foi liberado antes do alvo rodar (o run é fechado numa
// escrita posterior), então o lease `workflows` do runner não disputa o mesmo
// arquivo de lease com esta tarefa. Fluxo inexistente vira falha registrada
// com a mensagem do Node; erro de lease/SQLite sobe para o `catch` do run.
async fn execute_job_target(state: &AppState, job: &Value) -> Result<SchedulerExecOutcome, String> {
    let target_type = job_text(job, "target_type");
    if target_type == "workflow" {
        let target_ref = job_text(job, "target_ref");
        let job_name = job_text(job, "name");
        let owner = job_text(job, "user_id");
        // O dono da rotina dispara o fluxo; o Node passa só `{username}`,
        // então o nome de exibição cai no default do runner.
        return match crate::routes::workflows::execute_saved_workflow(
            state,
            &owner,
            "Usuário",
            &target_ref,
        )
        .await
        {
            Ok(run) => {
                let summary = run
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                // `warning`: etapa de IA sem modelo ou com falha do provedor.
                let failed = matches!(
                    run.get("status").and_then(Value::as_str),
                    Some("error") | Some("warning")
                );
                Ok(SchedulerExecOutcome {
                    output: summary,
                    model_used: "workflow_runner".to_owned(),
                    status: if failed { "failed" } else { "completed" },
                })
            }
            Err(crate::routes::workflows::WorkflowRunError::NotFound) => Ok(SchedulerExecOutcome {
                output: format!(
                    "Fluxo \"{target_ref}\" não encontrado para a rotina \"{job_name}\"."
                ),
                model_used: "workflow_runner".to_owned(),
                status: "failed",
            }),
            Err(error) => Err(error.message()),
        };
    }
    if target_type == "mcp_tool" {
        return execute_mcp_job(state, job).await;
    }
    execute_agent_prompt(state, job).await
}
// Resultado final de uma rotina para `agent_runs`/`agent_run_steps`.
struct SchedulerRunRecord {
    step_kind: &'static str,
    step_title: String,
    final_status: &'static str,
    step_output: String,
    model_used: String,
    summary: String,
    run_error: Option<String>,
}
// Executa e registra uma rotina (`executeJob` do `PersistentSchedulerService`).
async fn execute_scheduled_job(
    state: &AppState,
    job: &Value,
    trigger_mode: &'static str,
) -> Result<Value, SchedulerJobError> {
    let job_id = job_text(job, "id");
    let job_name = job_text(job, "name");
    let job_type = job_text(job, "target_type");
    let Some(_running) = RunningJobGuard::acquire(&job_id) else {
        return Err(SchedulerJobError::Message(format!(
            "Rotina \"{job_name}\" já está em execução no momento."
        )));
    };
    let started_ms = state.gateway.clock().now_ms();
    // 1) Cria o run e o passo de plano antes de executar (como o Node).
    let plan_duration = (state.gateway.clock().now_ms() - started_ms).max(1);
    let plan_job = job.clone();
    let run_id = run_sandbox_write(state, move |runs| {
        let run = runs.create_agent_run(CreateAgentRunInput {
            id: None,
            session_id: format!("sched_{}", job_text(&plan_job, "id")),
            user_id: job_text(&plan_job, "user_id"),
            agent_role: "calmon_master".to_owned(),
            agent_name: "Agendador 24/7".to_owned(),
            prompt: format!(
                "[Agendado: {}] {}",
                job_text(&plan_job, "name"),
                job_text(&plan_job, "target_ref")
            ),
            status: Some("running".to_owned()),
            model_used: Some("scheduler_engine".to_owned()),
            execution_mode: Some(
                if trigger_mode == "daemon_24x7" {
                    "scheduled_daemon"
                } else {
                    "scheduled_manual"
                }
                .to_owned(),
            ),
            total_steps: Some(2),
            checkpoint: Some(json!({
                "job_id": job_text(&plan_job, "id"),
                "cron_expr": job_text(&plan_job, "cron_expr"),
                "target_type": job_text(&plan_job, "target_type"),
                "trigger_mode": trigger_mode,
            })),
        })?;
        runs.append_agent_run_step(AppendRunStepInput {
            id: None,
            run_id: run.id.clone(),
            step_index: 0,
            kind: "plan".to_owned(),
            title: format!(
                "Disparo {} ({})",
                if trigger_mode == "daemon_24x7" {
                    "automático 24/7"
                } else {
                    "manual"
                },
                job_text(&plan_job, "cron_expr")
            ),
            status: Some("completed".to_owned()),
            duration_ms: Some(plan_duration),
            input_summary: Some(format!(
                "{}: {}",
                job_text(&plan_job, "target_type"),
                job_text(&plan_job, "target_ref")
            )),
            output_summary: Some(format!(
                "Rotina \"{}\" validada e enfileirada para @{}.",
                job_text(&plan_job, "name"),
                job_text(&plan_job, "user_id")
            )),
            checkpoint_payload: None,
            finished_at: None,
        })?;
        Ok(run.id)
    })
    .await
    .map_err(SchedulerJobError::Route)?
    .map_err(|err| SchedulerJobError::Route(storage_error(err)))?;
    // 2) Executa o alvo (IA/MCP/Fluxo) fora do lease.
    let exec_started_ms = state.gateway.clock().now_ms();
    let outcome = execute_job_target(state, job).await;
    let exec_duration = (state.gateway.clock().now_ms() - exec_started_ms).max(1);
    let record = match outcome {
        Ok(outcome) => {
            let final_status = if outcome.status == "failed" {
                "failed"
            } else {
                "completed"
            };
            let trimmed = js_trim(&outcome.output);
            let summary = if trimmed.is_empty() {
                format!("Job \"{job_name}\" finalizado.")
            } else {
                js_slice(trimmed, 1000)
            };
            let model_used = if outcome.model_used.is_empty() {
                "scheduler_engine".to_owned()
            } else {
                outcome.model_used
            };
            SchedulerRunRecord {
                step_kind: if job_type == "mcp_tool" {
                    "mcp"
                } else {
                    "model"
                },
                step_title: if final_status == "completed" {
                    format!("Execução concluída ({model_used})")
                } else {
                    "Falha na execução da rotina".to_owned()
                },
                final_status,
                step_output: js_slice(&summary, 320),
                model_used,
                run_error: if final_status == "failed" {
                    Some(summary.clone())
                } else {
                    None
                },
                summary,
            }
        }
        Err(message) => SchedulerRunRecord {
            step_kind: "response",
            step_title: "Execução interrompida por erro".to_owned(),
            final_status: "failed",
            step_output: js_slice(&message, 300),
            model_used: "scheduler_engine".to_owned(),
            run_error: Some(js_slice(&message, 500)),
            summary: message,
        },
    };
    // 3) Fecha o run (passo final + update) e reagenda a rotina na mesma escrita.
    let final_job = job.clone();
    let final_run = run_id.clone();
    let final_summary = record.summary.clone();
    let final_model = record.model_used.clone();
    let final_status = record.final_status.to_owned();
    let updated_job = run_scheduler_write(state, move |repo, runs| {
        runs.append_agent_run_step(AppendRunStepInput {
            id: None,
            run_id: final_run.clone(),
            step_index: 1,
            kind: record.step_kind.to_owned(),
            title: record.step_title,
            status: Some(record.final_status.to_owned()),
            duration_ms: Some(exec_duration),
            input_summary: Some(js_slice(&job_text(&final_job, "target_ref"), 220)),
            output_summary: Some(record.step_output),
            checkpoint_payload: None,
            finished_at: None,
        })?;
        runs.update_agent_run(
            &final_run,
            UpdateAgentRunPatch {
                status: Some(final_status.clone()),
                model_used: Some(final_model),
                final_summary: Some(final_summary),
                error_message: Some(record.run_error),
                finished_at: Some(repo.now_iso()?),
                ..UpdateAgentRunPatch::default()
            },
        )?;
        mark_scheduled_job_executed(repo, &final_job, &final_status)
    })
    .await
    .map_err(SchedulerJobError::Route)?
    .map_err(|err| match err {
        BrainError::Message(message) => SchedulerJobError::Message(message),
        BrainError::Storage(err) => SchedulerJobError::Route(storage_error(err)),
    })?;
    Ok(json!({
        "job": updated_job,
        "runId": run_id,
        "outputSummary": record.summary,
        "status": record.final_status,
    }))
}
// 41. `POST /scheduler/tick`: UM ciclo do agendador (o mesmo do daemon).
async fn tick_scheduler(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    if state.brain_writer.is_none() {
        return Err(ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    }
    let (executed, last_error) = tick_due_jobs(&state).await;
    if let Some(message) = last_error {
        tracing::warn!(error = %message, "falha ao disparar rotina agendada");
    }
    Ok(Json(json!({
        "status": scheduler_daemon_status(&state),
        "executed": executed,
    })))
}
// 45. `POST /scheduler/jobs/:id/run`: executa agora a rotina do dono.
async fn run_scheduler_job(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    if state.brain_writer.is_none() {
        return Err(ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
        .into());
    }
    let user_id = session.username;
    let lookup_user = user_id.clone();
    let jobs = run_read(&state, move |repo| {
        repo.list_scheduled_jobs(Some(&lookup_user))
    })
    .await?;
    let job = jobs
        .as_array()
        .and_then(|jobs| {
            jobs.iter()
                .find(|job| job.get("id").and_then(Value::as_str) == Some(id.as_str()))
        })
        .cloned();
    let Some(job) = job else {
        return Err(BrainRouteError::Body {
            status: StatusCode::NOT_FOUND,
            body: json!({
                "error": "Agendamento não encontrado para este usuário.",
                "code": "not_found",
            }),
        });
    };
    let receipt = execute_scheduled_job(&state, &job, "manual")
        .await
        .map_err(|error| match error {
            // O catch do Node responde 404 `{error}` para qualquer falha do serviço.
            SchedulerJobError::Message(message) => BrainRouteError::Body {
                status: StatusCode::NOT_FOUND,
                body: json!({
                    "error": if message.is_empty() {
                        "Agendamento não encontrado.".to_owned()
                    } else {
                        message
                    }
                }),
            },
            SchedulerJobError::Route(error) => error,
        })?;
    Ok(Json(receipt))
}
// `Boolean((env[name] || '').trim())` do Node.
fn env_configured(name: &str) -> bool {
    std::env::var(name)
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
}
// `getOutboundChannelsReadiness()` (`channelsAndScheduler.ts`).
fn channel_outbound_readiness() -> Value {
    json!({
        "telegram": {
            "configured": env_configured("TELEGRAM_BOT_TOKEN"),
            "env_vars": ["TELEGRAM_BOT_TOKEN"],
        },
        "discord": {
            "configured": env_configured("DISCORD_BOT_TOKEN"),
            "env_vars": ["DISCORD_BOT_TOKEN"],
        },
        "slack": {
            "configured": env_configured("SLACK_BOT_TOKEN"),
            "env_vars": ["SLACK_BOT_TOKEN"],
        },
        "whatsapp": {
            "configured": env_configured("WHATSAPP_ACCESS_TOKEN")
                && env_configured("WHATSAPP_PHONE_NUMBER_ID"),
            "env_vars": ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"],
        },
    })
}
// `CHANNEL_<PROVIDER>_WEBHOOK_SECRET configurada|pendente` do Node.
fn channel_webhook_hint(provider: &str) -> String {
    let provider = provider.trim().to_ascii_lowercase();
    let env_key = format!("CHANNEL_{}_WEBHOOK_SECRET", provider.to_ascii_uppercase());
    // `Boolean(env[chave])`: string vazia é falsy; sem trim, como no Node.
    let configured = std::env::var_os(&env_key)
        .map(|value| !value.is_empty())
        .unwrap_or(false);
    format!(
        "{env_key} {}",
        if configured {
            "configurada"
        } else {
            "pendente"
        }
    )
}
// 47. `GET /channels/bindings`: vínculos do dono + prontidão de saída do env.
async fn list_channel_bindings(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, BrainRouteError> {
    let user_id = session.username;
    let bindings = run_read(&state, move |repo| {
        repo.list_channel_bindings(Some(&user_id))
    })
    .await?;
    Ok(Json(json!({
        "bindings": bindings,
        "outbound": channel_outbound_readiness(),
    })))
}
// 48. `POST /channels/bindings` (201): valida provider/chat e grava.
async fn upsert_channel_binding(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    let body = body_value(body);
    let provider = body_text(body.get("provider"));
    let mut input = Map::new();
    if let Some(id) = optional_truthy_text(body.get("id")) {
        input.insert("id".to_owned(), Value::String(id));
    }
    input.insert(
        "user_id".to_owned(),
        Value::String(session.username.clone()),
    );
    input.insert("provider".to_owned(), Value::String(provider.clone()));
    input.insert(
        "label".to_owned(),
        Value::String(body_text(body.get("label"))),
    );
    input.insert(
        "external_chat_id".to_owned(),
        Value::String(body_text(body.get("external_chat_id"))),
    );
    input.insert(
        "agent_role".to_owned(),
        Value::String(
            optional_body_text(body.get("agent_role"))
                .unwrap_or_else(|| "calmon_master".to_owned()),
        ),
    );
    input.insert(
        "workspace_slug".to_owned(),
        Value::String(
            optional_body_text(body.get("workspace_slug")).unwrap_or_else(|| "default".to_owned()),
        ),
    );
    input.insert(
        "webhook_secret_hint".to_owned(),
        Value::String(channel_webhook_hint(&provider)),
    );
    input.insert(
        "enabled".to_owned(),
        Value::Bool(!matches!(body.get("enabled"), Some(Value::Bool(false)))),
    );
    let input = Value::Object(input);
    let binding = run_write(&state, move |repo| repo.upsert_channel_binding(&input))
        .await?
        .map_err(|err| operation_error(err, StatusCode::BAD_REQUEST))?;
    Ok((StatusCode::CREATED, Json(json!({ "binding": binding }))))
}
// 50. `DELETE /channels/bindings/:id`.
async fn delete_channel_binding(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrainRouteError> {
    let user_id = session.username;
    let deleted = run_write(&state, move |repo| {
        repo.delete_channel_binding(&id, Some(&user_id))
            .map_err(BrainError::from)
    })
    .await?
    .map_err(|err| operation_error(err, StatusCode::INTERNAL_SERVER_ERROR))?;
    Ok(Json(json!({ "deleted": deleted })))
}
// ==================== WEBHOOK DE CANAIS ====================
// `isValidChannelProvider` (`channelsAndScheduler.ts`).
fn is_valid_channel_provider(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "telegram" | "discord" | "slack" | "whatsapp"
    )
}
// `verifyChannelWebhookToken`: segredo e token aparados e não vazios,
// comparados em tempo constante (o `crypto.timingSafeEqual` do Node).
fn verify_channel_webhook_token(provided_token: &str, env_secret: Option<&str>) -> bool {
    let secret = env_secret.unwrap_or("").trim();
    if secret.is_empty() {
        return false;
    }
    let provided = provided_token.trim();
    if provided.is_empty() {
        return false;
    }
    let a = provided.as_bytes();
    let b = secret.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    // XOR acumulado: o tempo não depende da posição do primeiro byte diferente.
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}
// `SAFE_EXTERNAL_CHAT_ID_RE` do Node (`/^[@a-zA-Z0-9._:+-]{1,128}$/`).
fn is_safe_external_chat_id(value: &str) -> bool {
    let mut length = 0usize;
    for ch in value.chars() {
        if !matches!(ch, '@' | 'a'..='z' | 'A'..='Z' | '0'..='9' | '.' | '_' | ':' | '+' | '-') {
            return false;
        }
        length += 1;
    }
    (1..=128).contains(&length)
}
// Tokens dos provedores de canal (o `env` do `sendChannelOutboundReply`).
///
// Lido do processo nas rotas e construído diretamente nos testes, sem mutar o
// ambiente global.
#[derive(Debug, Default, Clone)]
struct ChannelOutboundEnv {
    telegram_bot_token: String,
    discord_bot_token: String,
    slack_bot_token: String,
    whatsapp_access_token: String,
    whatsapp_phone_number_id: String,
}
impl ChannelOutboundEnv {
    /// `(env.X || '').trim()` de cada token do Node.
    fn from_process() -> Self {
        let read = |name: &str| {
            std::env::var(name)
                .map(|value| value.trim().to_owned())
                .unwrap_or_default()
        };
        Self {
            telegram_bot_token: read("TELEGRAM_BOT_TOKEN"),
            discord_bot_token: read("DISCORD_BOT_TOKEN"),
            slack_bot_token: read("SLACK_BOT_TOKEN"),
            whatsapp_access_token: read("WHATSAPP_ACCESS_TOKEN"),
            whatsapp_phone_number_id: read("WHATSAPP_PHONE_NUMBER_ID"),
        }
    }
}
// Base de cada API de canal. Injetável para que o envio seja testado contra um
// servidor local, sem rede externa.
#[derive(Debug, Clone)]
struct ChannelOutboundEndpoints {
    telegram: String,
    discord: String,
    slack: String,
    whatsapp: String,
}
impl Default for ChannelOutboundEndpoints {
    fn default() -> Self {
        Self {
            telegram: "https://api.telegram.org".to_owned(),
            discord: "https://discord.com".to_owned(),
            slack: "https://slack.com".to_owned(),
            whatsapp: "https://graph.facebook.com".to_owned(),
        }
    }
}
// `{provider, status:'skipped_unconfigured', detail}` do Node.
fn skipped_delivery(provider: &str, detail: &str) -> Value {
    json!({ "provider": provider, "status": "skipped_unconfigured", "detail": detail })
}
// `sendChannelOutboundReply` (`channelsAndScheduler.ts`).
///
// Monta a URL, o header de autorização e o corpo de cada provedor com os
// mesmos cortes em unidades UTF-16 do Node, envia com timeout (1–15 s,
// default 8 s) e devolve o `OutboundDeliveryResult`:
// `{provider, status, http_status?, detail}`. Sem token o provedor é
// `skipped_unconfigured` com o texto literal; falha de HTTP/rede é `failed`.
// Diferença declarada: a mensagem de erro de rede é a do `reqwest` (o Node usa
// a do `fetch`).
async fn send_channel_outbound_reply(
    provider: &str,
    external_chat_id: &str,
    text: &str,
    env: &ChannelOutboundEnv,
    endpoints: &ChannelOutboundEndpoints,
    client: &reqwest::Client,
    timeout: std::time::Duration,
) -> Value {
    let chat_id = external_chat_id.trim();
    let message = text.trim();
    if !is_safe_external_chat_id(chat_id) {
        return json!({
            "provider": provider,
            "status": "failed",
            "detail": "Identificador de chat externo em formato inválido.",
        });
    }
    if message.is_empty() {
        return json!({
            "provider": provider,
            "status": "failed",
            "detail": "Texto da resposta de saída vazio.",
        });
    }
    let base = |value: &str| value.trim_end_matches('/').to_owned();
    let (url, authorization, body) = match provider {
        "telegram" => {
            if env.telegram_bot_token.is_empty() {
                return skipped_delivery(
                    "telegram",
                    "Defina TELEGRAM_BOT_TOKEN no servidor para enviar respostas ao Telegram.",
                );
            }
            (
                format!(
                    "{}/bot{}/sendMessage",
                    base(&endpoints.telegram),
                    js_encode_uri_component(&env.telegram_bot_token)
                ),
                None,
                json!({ "chat_id": chat_id, "text": js_slice(message, 4000) }),
            )
        }
        "discord" => {
            if env.discord_bot_token.is_empty() {
                return skipped_delivery(
                    "discord",
                    "Defina DISCORD_BOT_TOKEN no servidor para enviar respostas ao Discord.",
                );
            }
            (
                format!(
                    "{}/api/v10/channels/{}/messages",
                    base(&endpoints.discord),
                    js_encode_uri_component(chat_id)
                ),
                Some(format!("Bot {}", env.discord_bot_token)),
                json!({ "content": js_slice(message, 1950) }),
            )
        }
        "slack" => {
            if env.slack_bot_token.is_empty() {
                return skipped_delivery(
                    "slack",
                    "Defina SLACK_BOT_TOKEN no servidor para enviar respostas ao Slack.",
                );
            }
            (
                format!("{}/api/chat.postMessage", base(&endpoints.slack)),
                Some(format!("Bearer {}", env.slack_bot_token)),
                json!({ "channel": chat_id, "text": js_slice(message, 3900) }),
            )
        }
        "whatsapp" => {
            if env.whatsapp_access_token.is_empty() || env.whatsapp_phone_number_id.is_empty() {
                return skipped_delivery(
                    "whatsapp",
                    "Defina WHATSAPP_ACCESS_TOKEN e WHATSAPP_PHONE_NUMBER_ID no servidor para responder via WhatsApp.",
                );
            }
            (
                format!(
                    "{}/v20.0/{}/messages",
                    base(&endpoints.whatsapp),
                    js_encode_uri_component(&env.whatsapp_phone_number_id)
                ),
                Some(format!("Bearer {}", env.whatsapp_access_token)),
                json!({
                    "messaging_product": "whatsapp",
                    "to": chat_id,
                    "type": "text",
                    "text": { "body": js_slice(message, 4000) },
                }),
            )
        }
        _ => {
            return json!({
                "provider": provider,
                "status": "failed",
                "detail": "Canal inválido.",
            })
        }
    };
    let timeout = timeout.clamp(
        std::time::Duration::from_millis(1_000),
        std::time::Duration::from_millis(15_000),
    );
    let mut request = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .timeout(timeout)
        .json(&body);
    if let Some(value) = authorization {
        request = request.header(reqwest::header::AUTHORIZATION, value);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            return json!({
                "provider": provider,
                "status": "failed",
                "detail": error.to_string(),
            })
        }
    };
    let status = response.status();
    if !status.is_success() {
        let err_body = response.text().await.unwrap_or_default();
        let err_body = js_slice(&err_body, 140);
        let detail = if err_body.is_empty() {
            format!("API {provider} respondeu HTTP {}", status.as_u16())
        } else {
            format!(
                "API {provider} respondeu HTTP {}: {err_body}",
                status.as_u16()
            )
        };
        return json!({
            "provider": provider,
            "status": "failed",
            "http_status": status.as_u16(),
            "detail": detail,
        });
    }
    if provider == "slack" {
        let slack_json = response.json::<Value>().await.ok();
        if slack_json
            .as_ref()
            .and_then(|value| value.get("ok"))
            .and_then(Value::as_bool)
            == Some(false)
        {
            let error = slack_json
                .as_ref()
                .and_then(|value| value.get("error"))
                .and_then(Value::as_str)
                .unwrap_or("erro desconhecido");
            return json!({
                "provider": "slack",
                "status": "failed",
                "http_status": status.as_u16(),
                "detail": format!("Slack API recusou envio: {error}"),
            });
        }
    }
    json!({
        "provider": provider,
        "status": "sent",
        "http_status": status.as_u16(),
        "detail": format!(
            "Resposta entregue com sucesso via {}.",
            provider.to_ascii_uppercase()
        ),
    })
}
// rustls sem provedor embutido: instala o `ring` uma única vez (o reqwest
// exige provedor configurado mesmo para URLs `http`).
fn install_crypto_provider() {
    static INSTALL: std::sync::Once = std::sync::Once::new();
    INSTALL.call_once(|| {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}
// [`send_channel_outbound_reply`] com o ambiente e os endpoints do processo.
async fn channel_outbound_delivery(provider: &str, external_chat_id: &str, text: &str) -> Value {
    install_crypto_provider();
    let client = match reqwest::Client::builder().build() {
        Ok(client) => client,
        Err(error) => {
            return json!({
                "provider": provider,
                "status": "failed",
                "detail": error.to_string(),
            })
        }
    };
    send_channel_outbound_reply(
        provider,
        external_chat_id,
        text,
        &ChannelOutboundEnv::from_process(),
        &ChannelOutboundEndpoints::default(),
        &client,
        std::time::Duration::from_millis(8_000),
    )
    .await
}
// Campo texto de uma linha de `channel_bindings`.
fn binding_text(binding: &Value, key: &str) -> String {
    binding
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}
// `findChannelBinding(provider, externalChatId)` do store do Node: mesmo
// filtro `enabled = 1` e `LIMIT 1`. O `BrainRepository` não expõe a busca,
// então a linha é localizada por SQL e convertida por `list_channel_bindings`.
fn find_channel_binding(
    repo: &BrainRepository,
    provider: &str,
    external_chat_id: &str,
) -> Result<Option<Value>, StorageError> {
    let matched_id = {
        let mut stmt = repo.connection().prepare(
            "SELECT id FROM channel_bindings \
             WHERE provider = ?1 AND external_chat_id = ?2 AND enabled = 1 LIMIT 1",
        )?;
        let mut rows = stmt.query((provider, external_chat_id))?;
        match rows.next()? {
            Some(row) => Some(row.get::<_, String>(0)?),
            None => None,
        }
    };
    let Some(matched_id) = matched_id else {
        return Ok(None);
    };
    let bindings = repo.list_channel_bindings(None)?;
    Ok(bindings
        .as_array()
        .and_then(|items| {
            items.iter().find(|binding| {
                binding.get("id").and_then(Value::as_str) == Some(matched_id.as_str())
            })
        })
        .cloned())
}
// Erro interno das escritas do webhook: o `catch` do Node responde 404
// `{error}` para qualquer falha de `routeInboundMessage` (inclusive SQLite).
fn webhook_error(err: BrainError) -> BrainRouteError {
    let message = match err {
        BrainError::Message(message) => message,
        BrainError::Storage(err) => {
            tracing::warn!(error = %err, "falha de SQLite no webhook de canal");
            match &err {
                StorageError::Rusqlite(inner) => inner.to_string(),
                other => other.to_string(),
            }
        }
    };
    BrainRouteError::Body {
        status: StatusCode::NOT_FOUND,
        body: json!({ "error": message, "code": "not_found" }),
    }
}
// 49. `POST /channels/bindings/:id/test-reply`.
///
// Busca o vínculo do dono (404 literal) e devolve `{binding, delivery}`. O
// envio externo é adiado: `delivery` segue o formato do Node, com o texto de
// "não configurado" quando falta o token do provedor.
async fn test_channel_binding_reply(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let body = body_value(body);
    // `typeof req.body?.text === 'string' ? req.body.text.slice(0, 500) : undefined`.
    let sample_text = body
        .get("text")
        .and_then(Value::as_str)
        .map(|text| js_slice(text, 500));
    let user_id = session.username;
    let bindings = run_read(&state, move |repo| {
        repo.list_channel_bindings(Some(&user_id))
    })
    .await?;
    let binding = bindings
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .find(|binding| binding.get("id").and_then(Value::as_str) == Some(id.as_str()))
        })
        .cloned();
    let Some(binding) = binding else {
        return Err(BrainRouteError::Body {
            status: StatusCode::NOT_FOUND,
            body: json!({
                "error": "Vínculo de canal não encontrado para este usuário.",
                "code": "not_found",
            }),
        });
    };
    let label = binding_text(&binding, "label");
    let agent_role = binding_text(&binding, "agent_role");
    let text = sample_text
        .map(|text| js_trim(&text).to_owned())
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| {
            format!("[calmon Hub] Verificação de canal ativo para \"{label}\" (@{agent_role}).")
        });
    let delivery = channel_outbound_delivery(
        &binding_text(&binding, "provider"),
        &binding_text(&binding, "external_chat_id"),
        &text,
    )
    .await;
    Ok(Json(json!({ "binding": binding, "delivery": delivery })))
}
// 51. `POST /channels/webhook/:provider` (público, segredo do canal).
///
// Processa a mensagem inbound como o Node: vínculo ativo, toque de atividade,
// run `channel_24x7` de três passos, IA pelo runtime OpenAI-compatible quando
// presente (senão o fallback local do Node) e recibo
// `{status, run_id, user_id, delivery}`. O envio da resposta de saída é
// adiado (ver [`channel_outbound_delivery`]).
async fn channel_webhook(
    State(state): State<AppState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let provider = provider.trim().to_ascii_lowercase();
    if !is_valid_channel_provider(&provider) {
        return Err(BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({ "error": "Canal inválido.", "code": "api_error" }),
        });
    }
    let secret_env_key = format!("CHANNEL_{}_WEBHOOK_SECRET", provider.to_ascii_uppercase());
    let provided_token = headers
        .get("x-calmon-channel-secret")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let env_secret = std::env::var(&secret_env_key).ok();
    if !verify_channel_webhook_token(provided_token, env_secret.as_deref()) {
        return Err(BrainRouteError::Body {
            status: StatusCode::UNAUTHORIZED,
            body: json!({
                "error": format!(
                    "Assinatura de webhook ausente ou inválida ({secret_env_key})."
                ),
                "code": "unauthorized",
            }),
        });
    }
    let body = body_value(body);
    let external_chat_id = optional_body_text(body.get("external_chat_id"))
        .or_else(|| optional_body_text(body.get("chat_id")))
        .unwrap_or_default();
    let sender_name = js_slice(
        &optional_body_text(body.get("sender_name")).unwrap_or_else(|| "Externo".to_owned()),
        80,
    );
    let text = js_slice(&body_text(body.get("text")), 4000);
    let lookup_provider = provider.clone();
    let lookup_chat = external_chat_id.clone();
    let binding = run_read(&state, move |repo| {
        find_channel_binding(repo, &lookup_provider, &lookup_chat)
    })
    .await?;
    let Some(binding) = binding else {
        return Err(BrainRouteError::Body {
            status: StatusCode::NOT_FOUND,
            body: json!({
                "error": format!(
                    "Nenhum vínculo ativo encontrado para {provider}:{external_chat_id}."
                ),
                "code": "not_found",
            }),
        });
    };
    let user_id = binding_text(&binding, "user_id");
    let agent_role = binding_text(&binding, "agent_role");
    let workspace_slug = binding_text(&binding, "workspace_slug");
    let binding_provider = binding_text(&binding, "provider");
    let binding_chat = binding_text(&binding, "external_chat_id");
    let provider_upper = binding_provider.to_ascii_uppercase();
    let prompt = format!("[{binding_provider}/{sender_name}] {text}");
    // 1) Toque de atividade + run + passo de plano sob o lease `brain`.
    let plan_binding = binding.clone();
    let plan_prompt = prompt.clone();
    let plan_session = format!("chn_{binding_provider}_{binding_chat}");
    let run_id = run_scheduler_write(&state, move |repo, runs| {
        let now = repo.now_iso()?;
        repo.connection().execute(
            "UPDATE channel_bindings SET last_message_at = ?1, updated_at = ?1 WHERE id = ?2",
            (now.as_str(), binding_text(&plan_binding, "id")),
        )?;
        let provider_label = binding_text(&plan_binding, "provider").to_ascii_uppercase();
        let run = runs.create_agent_run(CreateAgentRunInput {
            id: None,
            session_id: plan_session,
            user_id: binding_text(&plan_binding, "user_id"),
            agent_role: binding_text(&plan_binding, "agent_role"),
            agent_name: format!("{provider_label} Bridge"),
            prompt: plan_prompt,
            status: Some("running".to_owned()),
            model_used: Some("channel_gateway".to_owned()),
            execution_mode: Some("channel_24x7".to_owned()),
            total_steps: Some(3),
            checkpoint: Some(json!({
                "provider": binding_text(&plan_binding, "provider"),
                "binding_id": binding_text(&plan_binding, "id"),
                "workspace_slug": binding_text(&plan_binding, "workspace_slug"),
            })),
        })?;
        runs.append_agent_run_step(AppendRunStepInput {
            id: None,
            run_id: run.id.clone(),
            step_index: 0,
            kind: "plan".to_owned(),
            title: format!("Mensagem recebida via {provider_label}"),
            status: Some("completed".to_owned()),
            duration_ms: Some(3),
            input_summary: Some(format!(
                "Canal {} ({})",
                binding_text(&plan_binding, "label"),
                binding_text(&plan_binding, "external_chat_id")
            )),
            output_summary: Some(format!(
                "Isolado no usuário @{} / workspace {}",
                binding_text(&plan_binding, "user_id"),
                binding_text(&plan_binding, "workspace_slug")
            )),
            checkpoint_payload: None,
            finished_at: None,
        })?;
        Ok(run.id)
    })
    .await?
    .map_err(webhook_error)?;
    // 2) Executa o agente fora do lease: runtime OpenAI-compatible quando
    //    presente; sem ele, o fallback local do Node; erro vira a mensagem
    //    durável do `catch` do executor.
    let model_started = state.gateway.clock().now_ms();
    let system_instruction = format!(
        "Você é o especialista @{agent_role} do Calmon Studio respondendo a {sender_name} via {provider_upper} no workspace \"{workspace_slug}\". Seja claro, seguro e conciso em português."
    );
    let (reply, model_used) = match state.assistant_loop.as_ref() {
        Some(runtime) => match crate::routes::chat::plain_inference(
            &runtime.client,
            &runtime.model,
            &system_instruction,
            &text,
        )
        .await
        {
            Ok(answer) => (js_trim(&answer).to_owned(), runtime.model.clone()),
            Err(message) => (
                format!(
                    "Recebido no Calmon Studio Hub (@{agent_role}). Mensagem registrada na fila durável ({message})."
                ),
                "channel_gateway".to_owned(),
            ),
        },
        None => (
            format!(
                "[calmon @{agent_role}] Mensagem de {sender_name} registrada no workspace \"{workspace_slug}\". Configure um provedor de IA para respostas automáticas completas."
            ),
            "channel_local_fallback".to_owned(),
        ),
    };
    let reply = if reply.is_empty() {
        format!(
            "Mensagem recebida por @{agent_role} no workspace \"{workspace_slug}\": \"{}\".",
            js_slice(&text, 160)
        )
    } else {
        reply
    };
    // 3) Entrega (adiada) + passos finais + fechamento do run.
    let delivery_started = state.gateway.clock().now_ms();
    let delivery = channel_outbound_delivery(&binding_provider, &binding_chat, &reply).await;
    let delivery_duration = (state.gateway.clock().now_ms() - delivery_started).max(1);
    let delivery_status = delivery
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("failed")
        .to_owned();
    let delivery_detail = delivery
        .get("detail")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let model_duration = (state.gateway.clock().now_ms() - model_started).max(1);
    let finish_binding = binding.clone();
    let finish_reply = reply.clone();
    let finish_model = model_used.clone();
    let finish_delivery_status = delivery_status.clone();
    let finish_delivery_detail = delivery_detail.clone();
    let finish_run = run_id.clone();
    run_scheduler_write(&state, move |repo, runs| {
        runs.append_agent_run_step(AppendRunStepInput {
            id: None,
            run_id: finish_run.clone(),
            step_index: 1,
            kind: "model".to_owned(),
            title: format!(
                "Resposta gerada por @{} ({})",
                binding_text(&finish_binding, "agent_role"),
                finish_model
            ),
            status: Some("completed".to_owned()),
            duration_ms: Some(model_duration),
            input_summary: Some(js_slice(&text, 220)),
            output_summary: Some(js_slice(&finish_reply, 320)),
            checkpoint_payload: None,
            finished_at: None,
        })?;
        runs.append_agent_run_step(AppendRunStepInput {
            id: None,
            run_id: finish_run.clone(),
            step_index: 2,
            kind: "response".to_owned(),
            title: format!(
                "Envio de saída {} ({})",
                binding_text(&finish_binding, "provider").to_ascii_uppercase(),
                finish_delivery_status
            ),
            status: Some(
                if finish_delivery_status == "failed" {
                    "failed"
                } else {
                    "completed"
                }
                .to_owned(),
            ),
            duration_ms: Some(delivery_duration),
            input_summary: None,
            output_summary: Some(finish_delivery_detail),
            checkpoint_payload: None,
            finished_at: None,
        })?;
        runs.update_agent_run(
            &finish_run,
            UpdateAgentRunPatch {
                status: Some("completed".to_owned()),
                model_used: Some(finish_model),
                final_summary: Some(format!(
                    "{} [Saída {}: {}]",
                    js_slice(&finish_reply, 420),
                    binding_text(&finish_binding, "provider"),
                    finish_delivery_status
                )),
                checkpoint: Some(json!({
                    "provider": binding_text(&finish_binding, "provider"),
                    "binding_id": binding_text(&finish_binding, "id"),
                    "workspace_slug": binding_text(&finish_binding, "workspace_slug"),
                    "outbound_status": finish_delivery_status,
                })),
                finished_at: Some(repo.now_iso()?),
                ..UpdateAgentRunPatch::default()
            },
        )?;
        Ok(())
    })
    .await?
    .map_err(webhook_error)?;
    Ok(Json(json!({
        "status": "routed",
        "run_id": run_id,
        "user_id": user_id,
        "delivery": delivery,
    })))
}
// 31. `GET /backups`: diretório derivado do `brain.db` + arquivos `.db`.
async fn list_backups(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    let listed = run_read(&state, |repo| repo.list_backups()).await?;
    Ok(Json(listed))
}
// `err?.message || 'Não foi possível gerar o backup do banco SQLite.'`.
fn backup_error(err: BrainError) -> BrainRouteError {
    let message = match err {
        BrainError::Message(message) => message,
        BrainError::Storage(err) => {
            tracing::warn!(error = %err, "falha ao gerar o backup do SQLite");
            "Não foi possível gerar o backup do banco SQLite.".to_owned()
        }
    };
    BrainRouteError::Body {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        body: json!({ "error": message }),
    }
}
// 32. `POST /backup` (201): `VACUUM INTO` sob o lease e lista atualizada.
async fn create_backup(
    State(state): State<AppState>,
) -> Result<(StatusCode, Json<Value>), BrainRouteError> {
    let (created, listed) = run_write(&state, |repo| {
        let created = repo.create_sqlite_backup()?;
        let listed = repo.list_backups()?;
        Ok((created, listed))
    })
    .await?
    .map_err(backup_error)?;
    let filename = created
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let backups = listed.get("backups").cloned().unwrap_or_else(|| json!([]));
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "backup": created,
            "backups": backups,
            "message": format!("Backup SQLite \"{filename}\" criado ({} KB).", size_kb(&created)),
        })),
    ))
}
// ==================== EXPORT / IMPORT (.calmon-pack) ====================
// `Math.random().toString(36).slice(2, 8)` (sufixo dos ids gerados na
// validação do pacote).
fn random_base36(chars: usize) -> String {
    const ALPHABET: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut bytes = [0_u8; 8];
    let _ = getrandom::getrandom(&mut bytes);
    let mut value = u64::from_le_bytes(bytes);
    let mut out = String::with_capacity(chars);
    for _ in 0..chars {
        out.push(ALPHABET[(value % 36) as usize] as char);
        value /= 36;
    }
    out
}
// `Number.prototype.toString(36)` para os ids de auditoria.
fn base36(mut value: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).unwrap_or_default()
}
// `String(value || fallback)`.
fn pack_text_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// `String(value || fallback).trim().slice(0, max)`.
fn pack_trimmed_or(value: Option<&Value>, fallback: &str, max: usize) -> String {
    let text = pack_text_or(value, fallback);
    js_slice(js_trim(&text), max)
}
// `String(value || '').trim().slice(0, max)`.
fn pack_trimmed(value: Option<&Value>, max: usize) -> String {
    pack_trimmed_or(value, "", max)
}
// `safeJsonParse(raw, fallback)` do repositório Node.
fn safe_json_parse(raw: &str, fallback: Value) -> Value {
    serde_json::from_str(raw).unwrap_or(fallback)
}
// `String(a.role || '').trim().replace(/[^a-z0-9_-]/gi, '_')`.
fn sanitize_agent_role(raw: &str) -> String {
    js_trim(raw)
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect()
}
// `valores.map(String(...).trim().slice(0, max)).filter(Boolean).slice(0, limit)`.
fn pack_string_list(value: Option<&Value>, max: usize, limit: usize) -> Vec<Value> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| Value::String(js_slice(js_trim(&js_string(item)), max)))
            .filter(|item| item.as_str().map(|text| !text.is_empty()).unwrap_or(false))
            .take(limit)
            .collect(),
        _ => Vec::new(),
    }
}
// `agents` normalizados por `validatecalmonBrainPack` (máx. 80).
fn pack_agents(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(80) {
        let Some(agent) = item.as_object() else {
            continue;
        };
        let role = js_slice(
            &sanitize_agent_role(&pack_text_or(agent.get("role"), "")),
            60,
        );
        let name = pack_trimmed(agent.get("name"), 80);
        if js_len(&role) < 2 || js_len(&name) < 2 {
            continue;
        }
        let mut normalized = Map::new();
        normalized.insert("role".to_owned(), Value::String(role));
        normalized.insert("name".to_owned(), Value::String(name));
        normalized.insert(
            "handle".to_owned(),
            Value::String(pack_trimmed(agent.get("handle"), 40)),
        );
        normalized.insert(
            "description".to_owned(),
            Value::String(pack_trimmed(agent.get("description"), 400)),
        );
        normalized.insert(
            "system_prompt".to_owned(),
            Value::String(pack_trimmed(agent.get("system_prompt"), 4000)),
        );
        normalized.insert(
            "installed_skills".to_owned(),
            Value::Array(pack_string_list(agent.get("installed_skills"), 80, 20)),
        );
        normalized.insert(
            "is_custom".to_owned(),
            Value::Bool(agent.get("is_custom").map(js_truthy).unwrap_or(false)),
        );
        out.push(Value::Object(normalized));
    }
    out
}
// `skills` normalizadas por `validatecalmonBrainPack` (máx. 120).
fn pack_skills(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(120) {
        let Some(skill) = item.as_object() else {
            continue;
        };
        let name = pack_trimmed(skill.get("name"), 90);
        if js_len(&name) < 2 {
            continue;
        }
        let id = match skill.get("id") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => format!("skill_imp_{}", random_base36(6)),
        };
        let mut normalized = Map::new();
        normalized.insert("id".to_owned(), Value::String(js_slice(js_trim(&id), 80)));
        normalized.insert("name".to_owned(), Value::String(name));
        normalized.insert(
            "description".to_owned(),
            Value::String(pack_trimmed(skill.get("description"), 400)),
        );
        normalized.insert(
            "domain".to_owned(),
            Value::String(pack_trimmed_or(skill.get("domain"), "geral", 40)),
        );
        normalized.insert(
            "instructions".to_owned(),
            Value::String(pack_trimmed(skill.get("instructions"), 3000)),
        );
        normalized.insert(
            "assigned_agents".to_owned(),
            Value::Array(pack_string_list(skill.get("assigned_agents"), 60, 25)),
        );
        out.push(Value::Object(normalized));
    }
    out
}
// `workflows` normalizados por `validatecalmonBrainPack` (máx. 60).
fn pack_workflows(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(60) {
        let Some(workflow) = item.as_object() else {
            continue;
        };
        let title = pack_trimmed(workflow.get("title"), 100);
        if js_len(&title) < 2 {
            continue;
        }
        let id = match workflow.get("id") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => format!("wf_imp_{}", random_base36(6)),
        };
        let schedule_cron = match workflow.get("schedule_cron") {
            Some(Value::String(text)) => js_slice(js_trim(text), 40),
            _ => "0 8 * * *".to_owned(),
        };
        let nodes = match workflow.get("nodes") {
            Some(Value::Array(items)) => Value::Array(items.iter().take(30).cloned().collect()),
            _ => Value::Array(Vec::new()),
        };
        let edges = match workflow.get("edges") {
            Some(Value::Array(items)) => Value::Array(items.iter().take(50).cloned().collect()),
            _ => Value::Array(Vec::new()),
        };
        let mut normalized = Map::new();
        normalized.insert("id".to_owned(), Value::String(js_slice(js_trim(&id), 80)));
        normalized.insert("title".to_owned(), Value::String(title));
        normalized.insert(
            "description".to_owned(),
            Value::String(pack_trimmed(workflow.get("description"), 400)),
        );
        normalized.insert("schedule_cron".to_owned(), Value::String(schedule_cron));
        normalized.insert(
            "schedule_enabled".to_owned(),
            Value::Bool(
                workflow
                    .get("schedule_enabled")
                    .map(js_truthy)
                    .unwrap_or(false),
            ),
        );
        normalized.insert("nodes".to_owned(), nodes);
        normalized.insert("edges".to_owned(), edges);
        out.push(Value::Object(normalized));
    }
    out
}
// `knowledge` normalizado por `validatecalmonBrainPack` (máx. 100).
fn pack_knowledge(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(100) {
        let Some(knowledge) = item.as_object() else {
            continue;
        };
        let name = pack_trimmed(knowledge.get("name"), 120);
        let content = js_slice(&pack_text_or(knowledge.get("content"), ""), 40_000);
        if js_len(&name) < 2 || js_len(&content) == 0 {
            continue;
        }
        let mut normalized = Map::new();
        normalized.insert("name".to_owned(), Value::String(name));
        normalized.insert(
            "category".to_owned(),
            Value::String(pack_trimmed_or(knowledge.get("category"), "geral", 40)),
        );
        normalized.insert("content".to_owned(), Value::String(content));
        normalized.insert(
            "file_type".to_owned(),
            Value::String(pack_trimmed_or(knowledge.get("file_type"), "md", 16)),
        );
        out.push(Value::Object(normalized));
    }
    out
}
// Porte de `validatecalmonBrainPack` (`brainArchitectureEngine.ts`).
///
// Devolve o pacote normalizado (mesmos limites e defaults do Node) ou a
// mensagem literal que o `POST /import` responde como 400.
fn validate_brain_pack(raw: &Value, now: &str) -> Result<Value, String> {
    let Some(obj) = raw.as_object() else {
        return Err(
            "Arquivo inválido: o pacote .calmon-pack precisa ser um objeto JSON.".to_owned(),
        );
    };
    if obj.get("format").and_then(Value::as_str) != Some("calmon-brain-pack")
        || obj.get("schemaVersion").and_then(Value::as_str) != Some("1.0")
    {
        return Err(
            "Formato não reconhecido. Selecione um arquivo exportado pelo calmon (schemaVersion 1.0)."
                .to_owned(),
        );
    }
    let source = obj.get("sourceBrain").and_then(Value::as_object);
    let mode_raw = pack_text_or(source.and_then(|src| src.get("mode")), "local_sqlite");
    let mode = match mode_raw.as_str() {
        "docker_postgres" | "cloud" => mode_raw,
        _ => "local_sqlite".to_owned(),
    };
    let exported_at = match obj.get("exportedAt") {
        Some(Value::String(text)) => text.clone(),
        _ => now.to_owned(),
    };
    Ok(json!({
        "schemaVersion": "1.0",
        "format": "calmon-brain-pack",
        "exportedAt": exported_at,
        "sourceBrain": {
            "name": pack_trimmed_or(source.and_then(|src| src.get("name")), "Cérebro Importado", 80),
            "mode": mode,
            "databaseEngine": pack_trimmed_or(
                source.and_then(|src| src.get("databaseEngine")),
                "SQLite WAL",
                60,
            ),
            "version": pack_trimmed_or(source.and_then(|src| src.get("version")), "3.8.0", 24),
        },
        "agents": pack_agents(obj.get("agents")),
        "skills": pack_skills(obj.get("skills")),
        "workflows": pack_workflows(obj.get("workflows")),
        "knowledge": pack_knowledge(obj.get("knowledge")),
    }))
}
// Porte de `exportcalmonPack` (`brainTransferRepo.ts`).
///
// Lê as mesmas tabelas, na mesma ordem e com os mesmos limites do Node.
// `syncSnapshotBeforeExport` não é chamado: o SQLite já é a fonte da verdade.
fn build_brain_pack(repo: &BrainRepository) -> Result<Value, StorageError> {
    let now = repo.now_iso()?;
    let conn = repo.connection();
    // `getActiveBrainProfile()`: perfil `is_active` na ordem do Node
    // (`is_local_current DESC, created_at ASC`), com fallback para a
    // identidade quando a coluna está vazia.
    let mut profile_name = String::new();
    let mut profile_mode = String::new();
    let mut profile_engine = String::new();
    {
        let mut stmt = conn.prepare(
            "SELECT name, mode, database_engine FROM brain_profiles \
             ORDER BY is_active DESC, is_local_current DESC, created_at ASC LIMIT 1",
        )?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            profile_name = row.get::<_, Option<String>>(0)?.unwrap_or_default();
            profile_mode = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            profile_engine = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        }
    }
    let mut identity_name = String::new();
    let mut identity_mode = String::new();
    let mut identity_engine = String::new();
    {
        let mut stmt =
            conn.prepare("SELECT name, mode, database_engine FROM brain_identity LIMIT 1")?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            identity_name = row.get::<_, Option<String>>(0)?.unwrap_or_default();
            identity_mode = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            identity_engine = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        }
    }
    // `active?.name || identity.name` do Node.
    let active_name = if profile_name.is_empty() {
        identity_name
    } else {
        profile_name
    };
    let active_mode = if profile_mode.is_empty() {
        identity_mode
    } else {
        profile_mode
    };
    let active_engine = if profile_engine.is_empty() {
        identity_engine
    } else {
        profile_engine
    };
    let mut agents = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT role, name, handle, description, system_prompt, installed_skills_json, is_custom \
             FROM agents ORDER BY is_custom DESC, name ASC LIMIT 500",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let installed = row.get::<_, Option<String>>(5)?.unwrap_or_default();
            let mut agent = Map::new();
            agent.insert(
                "role".to_owned(),
                Value::String(row.get::<_, Option<String>>(0)?.unwrap_or_default()),
            );
            agent.insert(
                "name".to_owned(),
                Value::String(row.get::<_, Option<String>>(1)?.unwrap_or_default()),
            );
            agent.insert(
                "handle".to_owned(),
                Value::String(row.get::<_, Option<String>>(2)?.unwrap_or_default()),
            );
            agent.insert(
                "description".to_owned(),
                Value::String(row.get::<_, Option<String>>(3)?.unwrap_or_default()),
            );
            agent.insert(
                "system_prompt".to_owned(),
                Value::String(row.get::<_, Option<String>>(4)?.unwrap_or_default()),
            );
            agent.insert(
                "installed_skills".to_owned(),
                safe_json_parse(&installed, Value::Array(Vec::new())),
            );
            agent.insert(
                "is_custom".to_owned(),
                Value::Bool(row.get::<_, i64>(6)? != 0),
            );
            agents.push(Value::Object(agent));
        }
    }
    let mut links: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT agent_role, skill_id FROM agent_skills LIMIT 2000")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let agent_role = row.get::<_, Option<String>>(0)?.unwrap_or_default();
            let skill_id = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            links.entry(skill_id).or_default().push(agent_role);
        }
    }
    let mut skills = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, name, description, domain, instructions FROM skills \
             ORDER BY updated_at DESC LIMIT 500",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id = row.get::<_, Option<String>>(0)?.unwrap_or_default();
            let assigned = links.get(&id).cloned().unwrap_or_default();
            let domain = row
                .get::<_, Option<String>>(3)?
                .filter(|text| !text.is_empty())
                .unwrap_or_else(|| "geral".to_owned());
            let mut skill = Map::new();
            skill.insert("id".to_owned(), Value::String(id));
            skill.insert(
                "name".to_owned(),
                Value::String(row.get::<_, Option<String>>(1)?.unwrap_or_default()),
            );
            skill.insert(
                "description".to_owned(),
                Value::String(row.get::<_, Option<String>>(2)?.unwrap_or_default()),
            );
            skill.insert("domain".to_owned(), Value::String(domain));
            skill.insert(
                "instructions".to_owned(),
                Value::String(row.get::<_, Option<String>>(4)?.unwrap_or_default()),
            );
            skill.insert(
                "assigned_agents".to_owned(),
                Value::Array(assigned.into_iter().map(Value::String).collect()),
            );
            skills.push(Value::Object(skill));
        }
    }
    let mut workflows = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json \
             FROM workflows ORDER BY updated_at DESC LIMIT 500",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let cron = row.get::<_, Option<String>>(3)?.unwrap_or_default();
            let nodes = row.get::<_, Option<String>>(5)?.unwrap_or_default();
            let edges = row.get::<_, Option<String>>(6)?.unwrap_or_default();
            let mut workflow = Map::new();
            workflow.insert(
                "id".to_owned(),
                Value::String(row.get::<_, Option<String>>(0)?.unwrap_or_default()),
            );
            workflow.insert(
                "title".to_owned(),
                Value::String(row.get::<_, Option<String>>(1)?.unwrap_or_default()),
            );
            workflow.insert(
                "description".to_owned(),
                Value::String(row.get::<_, Option<String>>(2)?.unwrap_or_default()),
            );
            workflow.insert(
                "schedule_cron".to_owned(),
                Value::String(if cron.is_empty() {
                    "0 8 * * *".to_owned()
                } else {
                    cron
                }),
            );
            workflow.insert(
                "schedule_enabled".to_owned(),
                Value::Bool(row.get::<_, i64>(4)? != 0),
            );
            workflow.insert(
                "nodes".to_owned(),
                safe_json_parse(&nodes, Value::Array(Vec::new())),
            );
            workflow.insert(
                "edges".to_owned(),
                safe_json_parse(&edges, Value::Array(Vec::new())),
            );
            workflows.push(Value::Object(workflow));
        }
    }
    let mut knowledge = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT name, category, content, file_type FROM knowledge_documents \
             ORDER BY indexed_at DESC LIMIT 500",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let category = row
                .get::<_, Option<String>>(1)?
                .filter(|text| !text.is_empty())
                .unwrap_or_else(|| "geral".to_owned());
            let file_type = row
                .get::<_, Option<String>>(3)?
                .filter(|text| !text.is_empty())
                .unwrap_or_else(|| "md".to_owned());
            let mut document = Map::new();
            document.insert(
                "name".to_owned(),
                Value::String(row.get::<_, Option<String>>(0)?.unwrap_or_default()),
            );
            document.insert("category".to_owned(), Value::String(category));
            document.insert(
                "content".to_owned(),
                Value::String(row.get::<_, Option<String>>(2)?.unwrap_or_default()),
            );
            document.insert("file_type".to_owned(), Value::String(file_type));
            knowledge.push(Value::Object(document));
        }
    }
    let mut pack = Map::new();
    pack.insert("schemaVersion".to_owned(), Value::String("1.0".to_owned()));
    pack.insert(
        "format".to_owned(),
        Value::String("calmon-brain-pack".to_owned()),
    );
    pack.insert("exportedAt".to_owned(), Value::String(now));
    pack.insert(
        "sourceBrain".to_owned(),
        json!({
            "name": active_name,
            "mode": active_mode,
            "databaseEngine": active_engine,
            "version": "3.8.0-dual",
        }),
    );
    pack.insert("agents".to_owned(), Value::Array(agents));
    pack.insert("skills".to_owned(), Value::Array(skills));
    pack.insert("workflows".to_owned(), Value::Array(workflows));
    pack.insert("knowledge".to_owned(), Value::Array(knowledge));
    Ok(Value::Object(pack))
}
// Porte de `importcalmonPack` (`brainTransferRepo.ts`): valida, grava as
// cinco tabelas numa transação e audita `brain.pack.imported`.
fn apply_brain_pack(repo: &BrainRepository, raw: &Value) -> Result<Value, BrainError> {
    let now = repo.now_iso()?;
    let pack = validate_brain_pack(raw, &now).map_err(BrainError::Message)?;
    let conn = repo.connection();
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let outcome: Result<(u64, u64, u64, u64), BrainError> = (|| {
        let mut counts = (0_u64, 0_u64, 0_u64, 0_u64);
        if let Some(items) = pack.get("agents").and_then(Value::as_array) {
            for agent in items {
                let role = agent.get("role").and_then(Value::as_str).unwrap_or("");
                let exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM agents WHERE role = ?1",
                    [role],
                    |row| row.get(0),
                )?;
                if exists > 0 {
                    continue;
                }
                let name = agent.get("name").and_then(Value::as_str).unwrap_or("");
                let handle = match agent.get("handle").and_then(Value::as_str) {
                    Some(handle) if !handle.is_empty() => handle.to_owned(),
                    _ => format!("@{role}"),
                };
                let description = match agent.get("description").and_then(Value::as_str) {
                    Some(text) if !text.is_empty() => text.to_owned(),
                    _ => "Agente migrado via .calmon-pack.".to_owned(),
                };
                let system_prompt = match agent.get("system_prompt").and_then(Value::as_str) {
                    Some(text) if !text.is_empty() => text.to_owned(),
                    _ => "Responda sempre em português do Brasil.".to_owned(),
                };
                let installed = agent
                    .get("installed_skills")
                    .and_then(Value::as_array)
                    .and_then(|items| serde_json::to_string(items).ok())
                    .unwrap_or_else(|| "[]".to_owned());
                conn.execute(
                    "INSERT INTO agents (role, name, handle, description, system_prompt, \
                     preferred_model, autonomy_level, is_custom, installed_skills_json, version, updated_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, 'gemini-2.5-flash', 'confirm', 1, ?6, 1, ?7)",
                    (
                        role,
                        name,
                        handle.as_str(),
                        description.as_str(),
                        system_prompt.as_str(),
                        installed.as_str(),
                        now.as_str(),
                    ),
                )?;
                counts.0 += 1;
            }
        }
        if let Some(items) = pack.get("skills").and_then(Value::as_array) {
            for skill in items {
                let name = skill.get("name").and_then(Value::as_str).unwrap_or("");
                let exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM skills WHERE lower(name) = lower(?1)",
                    [name],
                    |row| row.get(0),
                )?;
                if exists > 0 {
                    continue;
                }
                let skill_id = match skill.get("id").and_then(Value::as_str) {
                    Some(id) if !id.is_empty() => id.to_owned(),
                    _ => format!("skill_pack_{}_{}", base36(now_ms), repo.random_hex(2)?),
                };
                let domain = skill
                    .get("domain")
                    .and_then(Value::as_str)
                    .unwrap_or("geral");
                let description = skill
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let instructions = skill
                    .get("instructions")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                conn.execute(
                    "INSERT INTO skills (id, name, origin, domain, description, instructions, is_approved, updated_at) \
                     VALUES (?1, ?2, 'custom', ?3, ?4, ?5, 1, ?6)",
                    (
                        skill_id.as_str(),
                        name,
                        domain,
                        description,
                        instructions,
                        now.as_str(),
                    ),
                )?;
                if let Some(assigned) = skill.get("assigned_agents").and_then(Value::as_array) {
                    for role in assigned {
                        let role = role.as_str().unwrap_or("");
                        let agent_exists: i64 = conn.query_row(
                            "SELECT COUNT(*) FROM agents WHERE role = ?1",
                            [role],
                            |row| row.get(0),
                        )?;
                        if agent_exists > 0 {
                            conn.execute(
                                "INSERT OR IGNORE INTO agent_skills (agent_role, skill_id, linked_at) \
                                 VALUES (?1, ?2, ?3)",
                                (role, skill_id.as_str(), now.as_str()),
                            )?;
                        }
                    }
                }
                counts.1 += 1;
            }
        }
        if let Some(items) = pack.get("workflows").and_then(Value::as_array) {
            for workflow in items {
                let title = workflow.get("title").and_then(Value::as_str).unwrap_or("");
                let exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM workflows WHERE lower(title) = lower(?1)",
                    [title],
                    |row| row.get(0),
                )?;
                if exists > 0 {
                    continue;
                }
                let workflow_id = match workflow.get("id").and_then(Value::as_str) {
                    Some(id) if !id.is_empty() => id.to_owned(),
                    _ => format!("wf_pack_{}_{}", base36(now_ms), repo.random_hex(2)?),
                };
                let description = workflow
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let cron = match workflow.get("schedule_cron").and_then(Value::as_str) {
                    Some(text) if !text.is_empty() => text.to_owned(),
                    _ => "0 8 * * *".to_owned(),
                };
                let enabled = if workflow
                    .get("schedule_enabled")
                    .map(js_truthy)
                    .unwrap_or(false)
                {
                    1_i64
                } else {
                    0_i64
                };
                let nodes = workflow
                    .get("nodes")
                    .and_then(Value::as_array)
                    .and_then(|items| serde_json::to_string(items).ok())
                    .unwrap_or_else(|| "[]".to_owned());
                let edges = workflow
                    .get("edges")
                    .and_then(Value::as_array)
                    .and_then(|items| serde_json::to_string(items).ok())
                    .unwrap_or_else(|| "[]".to_owned());
                conn.execute(
                    "INSERT INTO workflows (id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    (
                        workflow_id.as_str(),
                        title,
                        description,
                        cron.as_str(),
                        enabled,
                        nodes.as_str(),
                        edges.as_str(),
                        now.as_str(),
                    ),
                )?;
                counts.2 += 1;
            }
        }
        if let Some(items) = pack.get("knowledge").and_then(Value::as_array) {
            for document in items {
                let name = document.get("name").and_then(Value::as_str).unwrap_or("");
                let exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM knowledge_documents WHERE name = ?1",
                    [name],
                    |row| row.get(0),
                )?;
                if exists > 0 {
                    continue;
                }
                let category = document
                    .get("category")
                    .and_then(Value::as_str)
                    .unwrap_or("geral");
                let file_type = document
                    .get("file_type")
                    .and_then(Value::as_str)
                    .unwrap_or("md");
                let content = document
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let chunks = (((js_len(content) as f64) / 650.0).ceil() as i64).max(1);
                let size_bytes = content.len() as i64;
                conn.execute(
                    "INSERT INTO knowledge_documents (name, category, file_type, content, chunks, size_bytes, indexed_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    (
                        name,
                        category,
                        file_type,
                        content,
                        chunks,
                        size_bytes,
                        now.as_str(),
                    ),
                )?;
                counts.3 += 1;
            }
        }
        Ok(counts)
    })();
    match outcome {
        Ok((agents, skills, workflows, knowledge)) => {
            conn.execute_batch("COMMIT")?;
            let source_name = pack
                .get("sourceBrain")
                .and_then(|value| value.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("Cérebro Importado")
                .to_owned();
            let detail = format!(
                "+{agents} agentes, +{skills} skills, +{workflows} fluxos, +{knowledge} docs"
            );
            let audit_id = format!("aud_{}_{}", base36(now_ms), repo.random_hex(8)?);
            conn.execute(
                "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) \
                 VALUES (?1, 'brain.pack.imported', 'admin', ?2, ?3, ?4)",
                (
                    audit_id,
                    source_name.as_str(),
                    detail.as_str(),
                    now.as_str(),
                ),
            )?;
            Ok(json!({
                "imported": {
                    "agents": agents,
                    "skills": skills,
                    "workflows": workflows,
                    "knowledge": knowledge,
                },
                "message": format!(
                    "Migração de \"{source_name}\" gravada no SQLite local: +{agents} agentes, +{skills} habilidades, +{workflows} fluxos e +{knowledge} documentos."
                ),
            }))
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}
// 29. `POST /export`: pacote `.calmon-pack` montado do SQLite.
async fn export_brain_pack(State(state): State<AppState>) -> Result<Json<Value>, BrainRouteError> {
    match run_read(&state, build_brain_pack).await {
        Ok(pack) => Ok(Json(pack)),
        Err(error) => Err(BrainRouteError::Body {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: json!({
                "error": route_failure_text(error, "Falha ao exportar pacote .calmon-pack."),
            }),
        }),
    }
}
// 30. `POST /import`: valida e grava o pacote sob o lease `brain`.
async fn import_brain_pack(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, BrainRouteError> {
    let raw = body_value(body);
    let outcome = run_write(&state, move |repo| apply_brain_pack(repo, &raw)).await?;
    match outcome {
        Ok(payload) => Ok(Json(payload)),
        Err(BrainError::Message(message)) => Err(BrainRouteError::Body {
            status: StatusCode::BAD_REQUEST,
            body: json!({ "error": message }),
        }),
        Err(BrainError::Storage(err)) => {
            // `err?.message` do Node: a mensagem crua do SQLite, sem o prefixo
            // do Display do StorageError.
            let message = match &err {
                StorageError::Rusqlite(inner) => inner.to_string(),
                other => other.to_string(),
            };
            tracing::warn!(error = %err, "falha de SQLite na importação de pacote do Cérebro");
            Err(BrainRouteError::Body {
                status: StatusCode::BAD_REQUEST,
                body: json!({ "error": message }),
            })
        }
    }
}
#[cfg(test)]
mod tests {
    use super::parse_masked_postgres_url;
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    const BASE_DDL: &[&str] = &[
        "CREATE TABLE brain_identity (
            id TEXT PRIMARY KEY, name TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'local_sqlite',
            schema_version TEXT NOT NULL DEFAULT '2.3.0',
            database_engine TEXT NOT NULL DEFAULT 'SQLite WAL + FTS5 + Vetores',
            assistant_name TEXT NOT NULL DEFAULT 'calmon',
            mdns_service TEXT NOT NULL DEFAULT '_calmon-brain._tcp.local',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        "CREATE TABLE brain_profiles (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'local_sqlite', database_engine TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0,
            is_local_current INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'offline', latency_ms INTEGER, last_checked_at TEXT,
            capabilities_json TEXT NOT NULL DEFAULT '[]', version TEXT NOT NULL DEFAULT '3.9.0',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        "CREATE TABLE mcp_servers (
            id TEXT PRIMARY KEY, name TEXT NOT NULL,
            transport TEXT NOT NULL CHECK(transport IN ('stdio', 'http')),
            endpoint TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            is_approved INTEGER NOT NULL DEFAULT 0, is_builtin INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'standby', tools_json TEXT NOT NULL DEFAULT '[]',
            last_checked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        "CREATE TABLE mcp_tool_logs (
            id TEXT PRIMARY KEY,
            server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
            server_name TEXT NOT NULL, tool_name TEXT NOT NULL,
            arguments_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'success',
            output_summary TEXT NOT NULL DEFAULT '', duration_ms INTEGER NOT NULL DEFAULT 0,
            actor TEXT NOT NULL DEFAULT 'admin', created_at TEXT NOT NULL
        )",
        "CREATE TABLE audit_logs (
            id TEXT PRIMARY KEY, action TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'system',
            resource TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
        )",
        "CREATE TABLE agent_workspaces (
            slug TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            storage_subdir TEXT NOT NULL, db_filename TEXT NOT NULL DEFAULT 'state.db',
            is_active INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            owner_user_id TEXT NOT NULL DEFAULT 'admin'
        )",
        "CREATE TABLE scheduled_jobs (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT 'admin', name TEXT NOT NULL,
            cron_expr TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT 'agent_prompt',
            target_ref TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}',
            enabled INTEGER NOT NULL DEFAULT 1, last_run_at TEXT, last_status TEXT,
            next_run_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        "CREATE TABLE channel_bindings (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT 'admin', provider TEXT NOT NULL,
            label TEXT NOT NULL, external_chat_id TEXT NOT NULL,
            agent_role TEXT NOT NULL DEFAULT 'calmon_master',
            workspace_slug TEXT NOT NULL DEFAULT 'default',
            webhook_secret_hint TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
            last_message_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        // Espelho relacional gravado pelo `persist_run` e pelo sync do Node.
        "CREATE TABLE workflows (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            schedule_cron TEXT, schedule_enabled INTEGER NOT NULL DEFAULT 0,
            nodes_json TEXT NOT NULL DEFAULT '[]', edges_json TEXT NOT NULL DEFAULT '[]',
            updated_at TEXT NOT NULL
        )",
    ];
    struct Response {
        status: StatusCode,
        json: Value,
    }
    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(raw) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(raw.to_owned()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, json }
    }
    /// Resposta binária (downloads ZIP): status, headers e bytes crus.
    struct RawResponse {
        status: StatusCode,
        headers: axum::http::HeaderMap,
        bytes: Vec<u8>,
    }
    async fn send_raw(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> RawResponse {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(raw) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(raw.to_owned()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        RawResponse {
            status,
            headers,
            bytes,
        }
    }
    async fn brain_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        sqlx::query(
            "INSERT INTO brain_identity (id, name, assistant_name, created_at, updated_at)
             VALUES ('brain_local', 'Cérebro Local', 'calmon', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO brain_profiles (id, name, base_url, database_engine, is_local_current, is_active, created_at, updated_at)
             VALUES ('brain_local_primary', 'Local', 'http://localhost:3000', 'SQLite', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO mcp_servers (id, name, transport, endpoint, is_builtin, created_at, updated_at)
             VALUES ('mcp_builtin', 'MCP Nativo', 'stdio', 'builtin://memory', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        let fixture = builder.finish().await;
        (
            AppState::new("4.3.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    #[tokio::test]
    async fn memory_search_valida_query_e_exige_escritor() {
        let (state, _fixture) = brain_app().await;
        let auth = [("x-calmon-session", "sess-ana")];
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/memory/search",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            missing.json,
            json!({ "error": "Digite um termo ou pergunta para a busca híbrida." })
        );
        let no_writer = send(
            state,
            Method::POST,
            "/api/v1/brain/memory/search",
            &auth,
            Some(r#"{"query":"wal"}"#),
        )
        .await;
        assert_eq!(no_writer.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    #[tokio::test]
    async fn python_status_sem_ponte_sem_escritor_responde_503() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/python/status",
            &[("x-calmon-session", "sess-ana")],
            None,
        )
        .await;
        // No modo servidor (HTTP) o workspace ativo é aberto sob o lease
        // `brain`; sem escritor a rota responde 503 antes de falar com o worker.
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    #[tokio::test]
    async fn python_extract_facts_valida_texto_e_exige_escritor() {
        let (state, _fixture) = brain_app().await;
        let auth = [("x-calmon-session", "sess-ana")];
        let short = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/python/extract-facts",
            &auth,
            Some(r#"{"text":"curto"}"#),
        )
        .await;
        assert_eq!(short.status, StatusCode::BAD_REQUEST);
        assert!(short.json["error"].as_str().unwrap().contains("mínimo 15"));
        // A rota abre o workspace ativo (e fala com o worker): sem escritor
        // `brain`, a convenção é 503 antes de qualquer chamada externa.
        let no_writer = send(
            state,
            Method::POST,
            "/api/v1/brain/python/extract-facts",
            &auth,
            Some(r#"{"text":"um trecho de conversa bem maior"}"#),
        )
        .await;
        assert_eq!(no_writer.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    #[tokio::test]
    async fn python_reindex_sem_escritor_responde_503() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/python/reindex",
            &[("x-calmon-session", "sess-ana")],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    fn brain_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "brain",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }
    /// Escritores `brain` + `workflows` no MESMO coordenador de lease (como em
    /// produção, onde todos os domínios compartilham `writer.json`).
    fn scheduler_writers(
        db: &std::path::Path,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let coordinator =
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path()));
        let brain = std::sync::Arc::new(crate::writer::DomainWriter::new(
            "brain",
            db,
            coordinator.clone(),
            std::time::Duration::from_millis(500),
        ));
        let workflows = std::sync::Arc::new(crate::writer::DomainWriter::new(
            "workflows",
            db,
            coordinator,
            std::time::Duration::from_millis(500),
        ));
        (brain, workflows, lease_dir)
    }
    #[tokio::test]
    async fn leituras_sem_sessao_respondem_401() {
        let (state, _fixture) = brain_app().await;
        for uri in [
            "/api/v1/brain/profiles",
            "/api/v1/brain/mcp/servers",
            "/api/v1/brain/lanes",
            "/api/v1/brain/info",
            "/api/v1/brain/infra/diagnostics",
        ] {
            let response = send(state.clone(), Method::GET, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
        for uri in [
            "/api/v1/brain/bundle/preview",
            "/api/v1/brain/bundle.zip",
            "/api/v1/brain/infra/postgres/migrate",
        ] {
            let response = send(state.clone(), Method::POST, uri, &[], Some("{}")).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
        }
    }
    #[tokio::test]
    async fn leituras_devolvem_perfis_e_mcp() {
        let (state, _fixture) = brain_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let profiles = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/profiles",
            &auth,
            None,
        )
        .await;
        assert_eq!(profiles.status, StatusCode::OK);
        assert_eq!(profiles.json["activeProfileId"], "brain_local_primary");
        assert_eq!(profiles.json["profiles"][0]["isLocalCurrent"], true);
        let mcp = send(state, Method::GET, "/api/v1/brain/mcp/servers", &auth, None).await;
        assert_eq!(mcp.status, StatusCode::OK);
        assert_eq!(mcp.json["servers"][0]["id"], "mcp_builtin");
        assert_eq!(mcp.json["servers"][0]["is_builtin"], true);
        assert_eq!(mcp.json["logs"], json!([]));
    }
    #[tokio::test]
    async fn info_responde_identidade_contadores_e_infra() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "admin", "Perfil Admin", true);
        {
            let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
            chat.connection()
                .execute_batch(
                    "CREATE TABLE agents (role TEXT PRIMARY KEY);
                     INSERT INTO agents (role) VALUES ('ana'), ('beto');
                     CREATE TABLE chat_sessions (id TEXT PRIMARY KEY);",
                )
                .unwrap();
        }
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/info",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["brain_id"], "brain_local_primary");
        assert_eq!(response.json["name"], "Local");
        assert_eq!(response.json["version"], "3.9.0-polyglot");
        assert_eq!(response.json["schema_version"], "2.3.0");
        assert_eq!(response.json["mode"], "local_sqlite");
        assert_eq!(response.json["database_engine"], "SQLite");
        assert_eq!(response.json["active_profile_id"], "brain_local_primary");
        assert_eq!(response.json["active_workspace_slug"], "default");
        assert_eq!(response.json["active_workspace_name"], "Perfil Admin");
        assert_eq!(response.json["mdns_service"], "_calmon-brain._tcp.local");
        assert_eq!(response.json["backups_count"], 0);
        assert!(response.json["db_size_bytes"].as_u64().unwrap() > 0);
        assert!(response.json["uptime_seconds"].is_u64());
        assert_eq!(response.json["services"]["database"], "online");
        assert_eq!(
            response.json["infrastructure"]["database"]["active_engine"],
            "sqlite_wal"
        );
        assert_eq!(
            response.json["infrastructure"]["storage"]["driver"],
            "local_confined"
        );
        assert_eq!(
            response.json["infrastructure"]["sandbox"]["driver"],
            "local_confined"
        );
        assert_eq!(response.json["infrastructure"]["scheduled_jobs_count"], 0);
        assert_eq!(response.json["infrastructure"]["channel_bindings_count"], 0);
        assert_eq!(response.json["counts"]["agents"], 2);
        assert_eq!(response.json["counts"]["sessions"], 0);
        let hybrid_db_path = response.json["hybrid_index"]["db_path"]
            .as_str()
            .unwrap()
            .replace('\\', "/");
        assert!(hybrid_db_path.ends_with("workspaces/default/state.db"));
    }
    #[tokio::test]
    async fn info_funciona_sem_escritor_com_workspace_existente() {
        let (state, fixture) = brain_app().await;
        seed_workspace(&fixture, "default", "admin", "Padrão", true);
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/info",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["active_workspace_slug"], "default");
        assert!(response.json["hybrid_index"]["db_path"].is_string());
    }
    #[tokio::test]
    async fn infra_diagnostics_responde_adaptadores_locais() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/infra/diagnostics?probe=true",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let postgres = parse_masked_postgres_url(std::env::var("DATABASE_URL").ok().as_deref());
        assert_eq!(
            response.json["database"]["active_engine"],
            if postgres.is_some() {
                "postgres_pgvector"
            } else {
                "sqlite_wal"
            }
        );
        assert_eq!(response.json["storage"]["driver"], "local_confined");
        assert_eq!(response.json["sandbox"]["driver"], "local_confined");
        assert_eq!(response.json["scheduler_daemon"]["running"], false);
        assert_eq!(
            response.json["channel_outbound"]["telegram"]["env_vars"][0],
            "TELEGRAM_BOT_TOKEN"
        );
        assert!(response.json["pgvector_schema_ddl"]
            .as_str()
            .unwrap()
            .contains("CREATE EXTENSION IF NOT EXISTS vector"));
        let runtime = response.json["mcp_runtime"].as_array().unwrap();
        assert_eq!(runtime.len(), 1);
        assert_eq!(runtime[0]["server_id"], "mcp_builtin");
        // Servidor embutido sem aprovação: o probe o mantém em standby.
        assert_eq!(runtime[0]["runtime_state"], "standby");
        assert_eq!(
            runtime[0]["last_error"],
            "Aguardando aprovação administrativa."
        );
    }
    #[tokio::test]
    async fn postgres_migrate_sem_database_url_responde_schema_sqlite() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/infra/postgres/migrate",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        let postgres = parse_masked_postgres_url(std::env::var("DATABASE_URL").ok().as_deref());
        if postgres.is_some() {
            // Diferença declarada: sem driver PostgreSQL o schema não é aplicado.
            assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(response.json["ok"], false);
            assert_eq!(response.json["pgvector_ready"], false);
        } else {
            assert_eq!(response.status, StatusCode::OK);
            assert_eq!(
                response.json,
                json!({
                    "ok": true,
                    "detail": "Schema SQLite WAL já inicializado localmente. Defina DATABASE_URL para ativar PostgreSQL + pgvector.",
                    "pgvector_ready": false,
                })
            );
        }
    }
    /// Golden gerado do `buildDualModeServerArtifacts` real do Node (mesmo
    /// arquivo comparado pelo teste do módulo `brain_bundle`).
    const BUNDLE_GOLDEN: &str = include_str!("../../tests/golden/bundle_artifacts.golden.json");
    #[tokio::test]
    async fn bundle_preview_e_zip_espelham_o_bundle_do_node() {
        let (state, _fixture) = brain_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let golden: Value = serde_json::from_str(BUNDLE_GOLDEN).unwrap();
        let expected = &golden["cases"][0];
        let preview = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/bundle/preview",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(preview.status, StatusCode::OK);
        assert_eq!(preview.json["options"], expected["options"]);
        assert_eq!(preview.json["files"], expected["files"]);
        assert_eq!(
            preview.json["filename"],
            "calmon-brain-server-local-sqlite.zip"
        );
        assert!(preview.json["zip_size_bytes"].as_u64().unwrap() > 0);
        let download = send_raw(
            state,
            Method::POST,
            "/api/v1/brain/bundle.zip",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(download.status, StatusCode::OK);
        assert_eq!(
            download
                .headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap(),
            "application/zip"
        );
        assert_eq!(
            download
                .headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap(),
            "attachment; filename=\"calmon-brain-server-local-sqlite.zip\""
        );
        let entries = crate::control_plane::zip::read_zip(&download.bytes).unwrap();
        let env_entry = entries
            .iter()
            .find(|entry| entry.name == "calmon-brain-server/.env.example")
            .expect("entrada .env.example no ZIP");
        let expected_env = expected["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|file| file["path"] == ".env.example")
            .unwrap()["content"]
            .as_str()
            .unwrap();
        assert_eq!(
            String::from_utf8(env_entry.data.clone()).unwrap(),
            expected_env
        );
        assert!(entries
            .iter()
            .any(|entry| entry.name == "calmon-brain-server/src/db/" && entry.is_dir));
    }
    #[tokio::test]
    async fn bundle_preview_normaliza_opcoes_do_corpo() {
        let (state, _fixture) = brain_app().await;
        let preview = send(
            state,
            Method::POST,
            "/api/v1/brain/bundle/preview",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"mode":"docker_postgres","port":80,"enableOllama":false}"#),
        )
        .await;
        assert_eq!(preview.status, StatusCode::OK);
        assert_eq!(preview.json["options"]["mode"], "docker_postgres");
        assert_eq!(preview.json["options"]["port"], 1024);
        assert_eq!(preview.json["options"]["enableOllama"], false);
        assert_eq!(
            preview.json["filename"],
            "calmon-brain-server-docker-compose.zip"
        );
    }
    /// Cria `session_lane_jobs` no banco do fixture (schema de `models.ts`).
    fn create_lane_jobs_table(fixture: &Fixture) {
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        chat.connection()
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS session_lane_jobs (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    workspace_slug TEXT NOT NULL DEFAULT 'default',
                    job_type TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'completed',
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    summary TEXT NOT NULL DEFAULT '',
                    error_message TEXT,
                    created_at TEXT NOT NULL,
                    finished_at TEXT
                )",
            )
            .unwrap();
    }
    /// Semeia 3 jobs com `created_at` fora de ordem para exercitar o `ORDER BY`.
    fn seed_lane_jobs(fixture: &Fixture) {
        create_lane_jobs_table(fixture);
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        for (id, job_type, created_at) in [
            ("lane_1", "workspace.create", "2026-01-01T00:00:01.000Z"),
            (
                "lane_2",
                "python.hybrid_reindex",
                "2026-01-01T00:00:03.000Z",
            ),
            ("lane_3", "mcp.invoke", "2026-01-01T00:00:02.000Z"),
        ] {
            chat.connection()
                .execute(
                    "INSERT INTO session_lane_jobs (id, session_id, job_type, created_at)
                     VALUES (?1, 'sess-ana', ?2, ?3)",
                    [id, job_type, created_at],
                )
                .unwrap();
        }
    }
    #[tokio::test]
    async fn lanes_devolvem_snapshot_e_jobs_com_limite() {
        let (state, fixture) = brain_app().await;
        seed_lane_jobs(&fixture);
        let auth = [("x-calmon-session", SESSION)];
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/lanes?limit=2",
            &auth,
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["snapshot"],
            json!({
                "active_lanes": 0,
                "pending_jobs": 0,
                "total_executed": 0,
                "lanes": [],
            })
        );
        let jobs = response.json["jobs"].as_array().unwrap();
        assert_eq!(jobs.len(), 2);
        // `ORDER BY created_at DESC LIMIT 2`: os dois mais recentes.
        assert_eq!(jobs[0]["id"], "lane_2");
        assert_eq!(jobs[1]["id"], "lane_3");
        assert_eq!(jobs[0]["session_id"], "sess-ana");
        assert_eq!(jobs[0]["status"], "completed");
        assert!(jobs[0]["error_message"].is_null());
        assert!(jobs[0]["finished_at"].is_null());
        // `Number(limit) || 25` e a faixa 1..100 do repositório.
        for (uri, expected) in [
            ("/api/v1/brain/lanes", 3),
            ("/api/v1/brain/lanes?limit=0", 3),
            ("/api/v1/brain/lanes?limit=abc", 3),
            ("/api/v1/brain/lanes?limit=-5", 1),
            ("/api/v1/brain/lanes?limit=500", 3),
        ] {
            let response = send(state.clone(), Method::GET, uri, &auth, None).await;
            assert_eq!(response.status, StatusCode::OK, "{uri}");
            assert_eq!(
                response.json["jobs"].as_array().unwrap().len(),
                expected,
                "{uri}"
            );
        }
    }
    #[tokio::test]
    async fn lanes_snapshot_mostra_lane_ativa() {
        let (state, fixture) = brain_app().await;
        // Tabela vazia: o snapshot não depende de jobs, mas a leitura do SQLite
        // precisa da tabela criada pelo schema do Node.
        create_lane_jobs_table(&fixture);
        let gate = std::sync::Arc::new(tokio::sync::Notify::new());
        let started = std::sync::Arc::new(tokio::sync::Notify::new());
        let handle = state
            .lane_queue
            .enqueue(crate::lane_queue::LaneJobOptions::new(
                "sess-lanes",
                "job_longo",
                {
                    let gate = gate.clone();
                    let started = started.clone();
                    move || {
                        let gate = gate.clone();
                        let started = started.clone();
                        async move {
                            started.notify_one();
                            gate.notified().await;
                            Ok::<_, String>(())
                        }
                    }
                },
            ));
        // O job só termina quando o gate liberar: o snapshot é determinístico.
        started.notified().await;
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/lanes",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let snapshot = &response.json["snapshot"];
        assert_eq!(snapshot["active_lanes"], 1);
        assert_eq!(snapshot["pending_jobs"], 1);
        assert_eq!(snapshot["total_executed"], 0);
        assert_eq!(snapshot["lanes"][0]["session_id"], "sess-lanes");
        assert_eq!(snapshot["lanes"][0]["depth"], 1);
        assert_eq!(snapshot["lanes"][0]["running"], true);
        gate.notify_one();
        handle.await.unwrap();
    }
    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = brain_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let identity = send(
            state.clone(),
            Method::PATCH,
            "/api/v1/brain/identity",
            &auth,
            Some(r#"{"name":"X"}"#),
        )
        .await;
        assert_eq!(identity.status, StatusCode::NOT_FOUND);
        let create = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/profiles",
            &auth,
            Some(r#"{"name":"Novo","baseUrl":"http://localhost:4444"}"#),
        )
        .await;
        assert_eq!(create.status, StatusCode::METHOD_NOT_ALLOWED);
        let mcp = send(
            state,
            Method::POST,
            "/api/v1/brain/mcp/servers",
            &auth,
            Some(r#"{"name":"MCP","endpoint":"node x.js"}"#),
        )
        .await;
        assert_eq!(mcp.status, StatusCode::METHOD_NOT_ALLOWED);
    }
    #[tokio::test]
    async fn mcp_de_escrita_exige_papel_admin() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/mcp/servers",
            &[("x-calmon-session", "sess-carla")],
            Some(r#"{"name":"MCP","endpoint":"node x.js"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.json,
            json!({
                "detail": "Permissão insuficiente. Esta ação requer perfil: admin.",
                "code": "forbidden",
            })
        );
    }
    #[tokio::test]
    async fn mcp_discover_embutido_404_bloqueado_e_403() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let forbidden = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers/mcp_builtin/discover",
            &[("x-calmon-session", "sess-carla")],
            None,
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        assert_eq!(forbidden.json["code"], "forbidden");
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers/mcp_x/discover",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({ "error": "Servidor MCP não encontrado." })
        );
        let builtin = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers/mcp_builtin/discover",
            &auth,
            None,
        )
        .await;
        assert_eq!(builtin.status, StatusCode::OK);
        assert_eq!(builtin.json["server"]["id"], "mcp_builtin");
        assert_eq!(builtin.json["server"]["status"], "online");
        assert_eq!(
            builtin.json["detail"],
            "0 ferramentas nativas prontas para execução."
        );
        assert!(builtin.json["servers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|server| server["id"] == "mcp_builtin" && server["status"] == "online"));
        // Servidor externo com comando fora da allowlist: bloqueado e
        // persistido como standby.
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers",
            &auth,
            Some(r#"{"name":"MCP Bloqueado","transport":"stdio","endpoint":"bash"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let id = created.json["created"]["id"].as_str().unwrap().to_owned();
        let discovered = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/brain/mcp/servers/{id}/discover"),
            &auth,
            None,
        )
        .await;
        assert_eq!(discovered.status, StatusCode::OK);
        assert_eq!(discovered.json["server"]["status"], "standby");
        assert_eq!(discovered.json["protocol"], "JSON-RPC 2.0");
        assert_eq!(
            discovered.json["detail"],
            "Binário \"bash\" não está na allowlist MCP stdio (node, python3)."
        );
    }
    #[tokio::test]
    async fn mcp_invoke_bloqueado_sem_aprovacao_e_feliz_embutido() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let blocked = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers/mcp_builtin/invoke",
            &auth,
            Some(r#"{"tool_name":"native.ping","arguments":{"x":1}}"#),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::FORBIDDEN);
        assert_eq!(
            blocked.json["error"],
            "Este servidor MCP ainda não foi aprovado. Ative a aprovação antes de executar."
        );
        assert_eq!(blocked.json["log"]["status"], "blocked");
        assert_eq!(blocked.json["log"]["tool_name"], "native.ping");
        assert_eq!(blocked.json["log"]["arguments_json"], "{\"x\":1}");
        assert_eq!(blocked.json["log"]["actor"], "admin");
        let approved = send(
            state.clone(),
            Method::PATCH,
            "/api/v1/brain/mcp/servers/mcp_builtin/approval",
            &auth,
            Some(r#"{"is_approved":true}"#),
        )
        .await;
        assert_eq!(approved.status, StatusCode::OK);
        let invoked = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers/mcp_builtin/invoke",
            &auth,
            Some(r#"{"tool_name":"native.ping"}"#),
        )
        .await;
        assert_eq!(invoked.status, StatusCode::OK);
        assert_eq!(invoked.json["output"]["status"], "acknowledged");
        assert_eq!(invoked.json["output"]["server"], "MCP Nativo");
        assert_eq!(invoked.json["output"]["tool"], "native.ping");
        assert_eq!(
            invoked.json["summary"],
            "Ferramenta \"native.ping\" despachada via STDIO"
        );
        assert_eq!(invoked.json["log"]["status"], "success");
        assert_eq!(invoked.json["logs"].as_array().unwrap().len(), 2);
        let forbidden = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers/mcp_builtin/invoke",
            &[("x-calmon-session", "sess-carla")],
            Some(r#"{"tool_name":"native.ping"}"#),
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        assert_eq!(forbidden.json["code"], "forbidden");
    }
    #[tokio::test]
    async fn crud_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let identity = send(
            state.clone(),
            Method::PATCH,
            "/api/v1/brain/identity",
            &auth,
            Some(r#"{"name":"  Cérebro Novo  ","assistant_name":"Axum"}"#),
        )
        .await;
        assert_eq!(identity.status, StatusCode::OK);
        assert_eq!(identity.json["identity"]["name"], "Cérebro Novo");
        assert_eq!(identity.json["identity"]["assistant_name"], "Axum");
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/profiles",
            &auth,
            Some(r#"{"name":"Remoto","baseUrl":"http://localhost:4444/","mode":"cloud"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["created"]["baseUrl"], "http://localhost:4444");
        assert_eq!(created.json["created"]["mode"], "cloud");
        let id = created.json["created"]["id"].as_str().unwrap().to_owned();
        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/profiles/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        let missing = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/profiles/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"], "Cérebro não encontrado.");
        assert_eq!(missing.json["code"], "not_found");
        let mcp = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/mcp/servers",
            &auth,
            Some(r#"{"name":"MCP Teste","transport":"http","endpoint":"http://localhost:5555/"}"#),
        )
        .await;
        assert_eq!(mcp.status, StatusCode::CREATED);
        let mcp_id = mcp.json["created"]["id"].as_str().unwrap().to_owned();
        let approved = send(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/brain/mcp/servers/{mcp_id}/approval"),
            &auth,
            Some(r#"{"is_approved":true}"#),
        )
        .await;
        assert_eq!(approved.status, StatusCode::OK);
        assert_eq!(approved.json["server"]["is_approved"], true);
        let removed = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/mcp/servers/{mcp_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(removed.status, StatusCode::OK);
        let builtin = send(
            state,
            Method::DELETE,
            "/api/v1/brain/mcp/servers/mcp_builtin",
            &auth,
            None,
        )
        .await;
        assert_eq!(builtin.status, StatusCode::BAD_REQUEST);
        assert!(builtin.json["error"].as_str().unwrap().contains("nativos"));
    }
    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = brain_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "brain",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_brain_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::PATCH,
            "/api/v1/brain/identity",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"name":"Bloqueado"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
    /// Semeia uma linha de `agent_workspaces` pela conexão gravável do
    /// `ChatRepository` (o mesmo banco do fixture) e garante a raiz de
    /// workspaces em `<tempdir>/workspaces`, como o `workspacesDir` do Node.
    fn seed_workspace(fixture: &Fixture, slug: &str, owner: &str, name: &str, is_active: bool) {
        let workspaces_root = fixture._dir.path().join("workspaces");
        std::fs::create_dir_all(&workspaces_root).unwrap();
        // Cria o `state.db` no schema v1 (`user_version=1`) e semeia os três
        // Markdown + entrada inicial, como o runtime faz ao abrir um perfil.
        let mut store =
            calmon_storage::WorkspaceMemoryStore::open(&workspaces_root, slug, name, None).unwrap();
        store.close();
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let subdir = format!("workspaces/{slug}");
        let active = if is_active { "1" } else { "0" };
        chat.connection()
            .execute(
                "INSERT INTO agent_workspaces
                    (slug, owner_user_id, name, description, storage_subdir, db_filename, is_active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', ?4, 'state.db', ?5, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                [slug, owner, name, subdir.as_str(), active],
            )
            .unwrap();
    }
    /// App com escritor `brain` e a raiz de workspaces do fixture (o lease
    /// devolvido precisa viver até o fim do teste).
    async fn workspace_state() -> (AppState, Fixture, tempfile::TempDir) {
        let (state, fixture) = brain_app().await;
        let (writer, lease_dir) = brain_writer(fixture.db.path(), 500);
        std::fs::create_dir_all(fixture._dir.path().join("workspaces")).unwrap();
        (state.with_brain_writer(writer), fixture, lease_dir)
    }
    #[tokio::test]
    async fn workspaces_sem_sessao_respondem_401() {
        let (state, _fixture, _lease) = workspace_state().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/brain/workspaces"),
            (Method::POST, "/api/v1/brain/workspaces"),
            (Method::POST, "/api/v1/brain/workspaces/default/activate"),
        ] {
            let response = send(state.clone(), method, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
        }
    }
    #[tokio::test]
    async fn get_workspaces_funciona_sem_escritor() {
        let (state, fixture) = brain_app().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/workspaces",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["activeSlug"], "default");
        assert_eq!(response.json["workspaces"][0]["slug"], "default");
    }
    #[tokio::test]
    async fn get_workspaces_lista_e_abre_o_ativo_em_read_only() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/workspaces",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["activeSlug"], "default");
        assert_eq!(response.json["workspaces"][0]["slug"], "default");
        assert_eq!(response.json["workspaces"][0]["is_active"], 1);
        // `getIndexStats` do store ativo, já semeado (3 Markdown + entrada inicial).
        assert!(response.json["active_stats"]["chunks"].as_i64().unwrap() >= 3);
        assert_eq!(response.json["active_stats"]["markdown_files"], 3);
        assert!(response.json["active_stats"]["db_path"]
            .as_str()
            .unwrap()
            .contains("default"));
        assert!(fixture
            ._dir
            .path()
            .join("workspaces/default/state.db")
            .exists());
    }
    #[tokio::test]
    async fn post_workspaces_cria_perfil_isolado() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/workspaces",
            &auth,
            Some(r#"{"name":"Hermes Labs","description":"perfil de teste","slug":"hermes"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["created"]["slug"], "hermes");
        assert_eq!(created.json["created"]["name"], "Hermes Labs");
        assert_eq!(created.json["created"]["is_active"], 0);
        assert_eq!(created.json["activeSlug"], "default");
        assert!(created.json["active_stats"]["chunks"].as_i64().unwrap() >= 3);
        let dir = fixture._dir.path().join("workspaces/hermes");
        assert!(dir.join("state.db").exists());
        assert!(dir.join("SOUL.md").exists());
        // Validação do nome: 400 com a mensagem literal do Node.
        let invalid = send(
            state,
            Method::POST,
            "/api/v1/brain/workspaces",
            &auth,
            Some(r#"{"name":"x"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({ "error": "Informe um nome para o perfil isolado (mínimo 2 caracteres)." })
        );
    }
    #[tokio::test]
    async fn activate_workspace_troca_o_perfil_ativo() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        seed_workspace(&fixture, "hermes", "ana", "Hermes", false);
        let auth = [("x-calmon-session", SESSION)];
        let activated = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/workspaces/hermes/activate",
            &auth,
            None,
        )
        .await;
        assert_eq!(activated.status, StatusCode::OK);
        assert_eq!(activated.json["active"]["slug"], "hermes");
        assert_eq!(activated.json["active"]["is_active"], 1);
        assert_eq!(activated.json["activeSlug"], "hermes");
        assert_eq!(activated.json["workspaces"][0]["slug"], "hermes");
        assert!(activated.json["active_stats"]["db_path"]
            .as_str()
            .unwrap()
            .contains("hermes"));
        // A leitura seguinte reflete a troca.
        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/workspaces",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["activeSlug"], "hermes");
        // Slug inexistente: 404 com a mensagem literal do Node.
        let missing = send(
            state,
            Method::POST,
            "/api/v1/brain/workspaces/nao-existe/activate",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({ "error": "Perfil isolado não encontrado." })
        );
    }
    /// Worker Python falso (FastAPI em Axum) que responde `POST /embeddings`
    /// com um vetor de 3 dimensões por texto recebido.
    async fn fake_embeddings_worker() -> (String, tokio::task::JoinHandle<()>) {
        async fn handler(axum::Json(body): axum::Json<Value>) -> axum::Json<Value> {
            let count = body
                .get("texts")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            let vectors: Vec<Value> = (0..count).map(|_| json!([0.25, 0.5, 0.75])).collect();
            axum::Json(json!({
                "model": "fake-3d",
                "dimensions": 3,
                "vectors": vectors,
            }))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new().route("/embeddings", axum::routing::post(handler));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }
    /// Worker Python falso com `POST /rag/extract-facts` (corpo `{transcript}`)
    /// e `POST /embeddings` (vetor de 3 dimensões).
    async fn fake_facts_worker() -> (String, tokio::task::JoinHandle<()>) {
        async fn facts(axum::Json(body): axum::Json<Value>) -> axum::Json<Value> {
            let transcript = body.get("transcript").and_then(Value::as_str).unwrap_or("");
            axum::Json(json!({
                "facts": [{
                    "scope": "user",
                    "title": "Prefere WAL",
                    "content": transcript,
                    "tags": ["wal"],
                    "confidence": 0.9,
                }],
                "count": 1,
            }))
        }
        async fn embeddings(axum::Json(body): axum::Json<Value>) -> axum::Json<Value> {
            let count = body
                .get("texts")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            let vectors: Vec<Value> = (0..count).map(|_| json!([0.1, 0.2, 0.3])).collect();
            axum::Json(json!({
                "model": "fake-3d",
                "dimensions": 3,
                "vectors": vectors,
            }))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new()
            .route("/rag/extract-facts", axum::routing::post(facts))
            .route("/embeddings", axum::routing::post(embeddings));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }
    /// Corpo recebido pelo worker falso de OpenClaw.
    #[derive(Clone, Default)]
    struct OpenClawCapture {
        body: std::sync::Arc<std::sync::Mutex<Option<Value>>>,
    }
    /// Worker Python falso (FastAPI em Axum) que responde `POST /openclaw/sync`
    /// com o formato do worker real e guarda o corpo enviado.
    async fn fake_openclaw_worker() -> (String, OpenClawCapture, tokio::task::JoinHandle<()>) {
        async fn handler(
            axum::extract::State(captured): axum::extract::State<OpenClawCapture>,
            axum::Json(body): axum::Json<Value>,
        ) -> axum::Json<Value> {
            let slug = body.get("workspace_slug").cloned().unwrap_or(Value::Null);
            *captured.body.lock().unwrap() = Some(body);
            axum::Json(json!({
                "workspace_slug": slug,
                "files_synced": 2,
                "details": [
                    { "source_ref": "SOUL.md", "heading": "Geral" },
                    { "source_ref": "MEMORY.md", "heading": "Geral" },
                ],
            }))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let captured = OpenClawCapture::default();
        let app = axum::Router::new()
            .route("/openclaw/sync", axum::routing::post(handler))
            .with_state(captured.clone());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), captured, task)
    }
    #[tokio::test]
    async fn memoria_markdown_e_entradas_do_perfil_ativo() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let auth = [("x-calmon-session", SESSION)];
        let markdown = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/memory/markdown",
            &auth,
            None,
        )
        .await;
        assert_eq!(markdown.status, StatusCode::OK);
        assert_eq!(markdown.json["workspace"]["slug"], "default");
        assert_eq!(markdown.json["workspace"]["is_active"], 1);
        assert_eq!(markdown.json["files"].as_array().unwrap().len(), 3);
        assert_eq!(markdown.json["files"][0]["filename"], "SOUL.md");
        assert!(markdown.json["index_stats"]["chunks"].as_i64().unwrap() >= 3);
        assert_eq!(markdown.json["index_stats"]["markdown_files"], 3);
        let entries = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/memory/entries",
            &auth,
            None,
        )
        .await;
        assert_eq!(entries.status, StatusCode::OK);
        assert_eq!(entries.json["workspace_slug"], "default");
        assert_eq!(entries.json["entries"].as_array().unwrap().len(), 2);
        assert_eq!(entries.json["index_stats"]["entries_memory"], 1);
        assert_eq!(entries.json["index_stats"]["entries_user"], 1);
        // `scope` inválido lista tudo; `user` filtra pelo escopo.
        let user = send(
            state,
            Method::GET,
            "/api/v1/brain/memory/entries?scope=user",
            &auth,
            None,
        )
        .await;
        assert_eq!(user.status, StatusCode::OK);
        let user_entries = user.json["entries"].as_array().unwrap();
        assert_eq!(user_entries.len(), 1);
        assert_eq!(user_entries[0]["scope"], "user");
    }
    #[tokio::test]
    async fn put_markdown_salva_e_reindexa_com_worker_http() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let (worker_url, server) = fake_embeddings_worker().await;
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new(worker_url),
        );
        let auth = [("x-calmon-session", SESSION)];
        let saved = send(
            state.clone(),
            Method::PUT,
            "/api/v1/brain/memory/markdown/SOUL.md",
            &auth,
            Some(r##"{"content":"# Identidade\n\nNova diretriz."}"##),
        )
        .await;
        assert_eq!(saved.status, StatusCode::OK);
        assert_eq!(saved.json["file"]["filename"], "SOUL.md");
        assert!(saved.json["chunks_indexed"].as_i64().unwrap() >= 1);
        assert!(saved.json["index_stats"]["chunks"].as_i64().unwrap() >= 1);
        assert!(saved.json["python_elapsed_ms"].as_i64().is_some());
        assert_eq!(
            saved.json["lane_job"]["job_type"],
            "memory.markdown_save_reindex"
        );
        assert_eq!(saved.json["lane_job"]["session_id"], "memory:default");
        assert_eq!(saved.json["lane_job"]["workspace_slug"], "default");
        assert_eq!(saved.json["lane_job"]["status"], "completed");
        assert_eq!(
            std::fs::read_to_string(fixture._dir.path().join("workspaces/default/SOUL.md"))
                .unwrap(),
            "# Identidade\n\nNova diretriz."
        );
        // Nome fora de SOUL.md/MEMORY.md/USER.md: 400 literal do Node (o param
        // decodificado também não escapa do diretório do perfil).
        for filename in ["NOTES.md", "..%2F..%2Fsegredo"] {
            let invalid = send(
                state.clone(),
                Method::PUT,
                &format!("/api/v1/brain/memory/markdown/{filename}"),
                &auth,
                Some(r#"{"content":"x"}"#),
            )
            .await;
            assert_eq!(invalid.status, StatusCode::BAD_REQUEST, "{filename}");
            assert_eq!(
                invalid.json,
                json!({ "error": "Arquivo inválido. Permitidos: SOUL.md, MEMORY.md ou USER.md." })
            );
        }
        server.abort();
    }
    #[tokio::test]
    async fn python_reindex_e_extract_facts_pelo_worker_http() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let (worker_url, server) = fake_facts_worker().await;
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new(worker_url),
        );
        let auth = [("x-calmon-session", SESSION)];
        let reindexed = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/python/reindex",
            &auth,
            None,
        )
        .await;
        assert_eq!(reindexed.status, StatusCode::OK);
        assert!(reindexed.json["chunks_reindexed"].as_i64().unwrap() >= 1);
        assert_eq!(reindexed.json["markdown_files"], 3);
        assert_eq!(
            reindexed.json["lane_job"]["job_type"],
            "python.hybrid_reindex"
        );
        assert_eq!(reindexed.json["lane_job"]["session_id"], "python:default");
        let extracted = send(
            state,
            Method::POST,
            "/api/v1/brain/python/extract-facts",
            &auth,
            Some(r#"{"text":"Eu prefiro usar SQLite WAL no servidor"}"#),
        )
        .await;
        server.abort();
        assert_eq!(extracted.status, StatusCode::OK);
        assert_eq!(extracted.json["persisted_count"], 1);
        assert_eq!(extracted.json["saved_entries"][0]["title"], "Prefere WAL");
        assert_eq!(
            extracted.json["saved_entries"][0]["content"],
            "Eu prefiro usar SQLite WAL no servidor"
        );
        assert_eq!(
            extracted.json["lane_job"]["job_type"],
            "python.extract_facts"
        );
    }
    #[tokio::test]
    async fn post_e_delete_de_entrada_na_lane_serial() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let (worker_url, server) = fake_embeddings_worker().await;
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new(worker_url),
        );
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/memory/entries",
            &auth,
            Some(r#"{"scope":"user","title":"  Preferência  ","content":"  Usa WAL no SQLite  ","tags":["SQLite","wal"],"confidence":0.7,"source":"teste"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let entry = &created.json["created"];
        let id = entry["id"].as_str().unwrap().to_owned();
        assert_eq!(entry["scope"], "user");
        assert_eq!(entry["title"], "Preferência");
        assert_eq!(entry["content"], "Usa WAL no SQLite");
        assert_eq!(entry["tags"], json!(["sqlite", "wal"]));
        assert_eq!(entry["confidence"], 0.7);
        assert_eq!(entry["source"], "teste");
        assert_eq!(created.json["entries"].as_array().unwrap().len(), 3);
        assert_eq!(created.json["lane_job"]["job_type"], "memory.entry_add");
        assert_eq!(created.json["lane_job"]["session_id"], "memory:default");
        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/memory/entries/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json["entries"].as_array().unwrap().len(), 2);
        // Segunda remoção: a mensagem da task vira o 404 do Node.
        let missing = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/memory/entries/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({ "error": "Fato não encontrado na memória do perfil ativo." })
        );
        // Validação do store: título curto → 400 com a mensagem do Node.
        let invalid = send(
            state,
            Method::POST,
            "/api/v1/brain/memory/entries",
            &auth,
            Some(r#"{"title":"x","content":"conteúdo"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({ "error": "Informe título (mín. 2 caracteres) e conteúdo para salvar o fato na memória." })
        );
        server.abort();
    }
    #[tokio::test]
    async fn openclaw_sync_envia_o_workspace_ativo_e_devolve_o_worker() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let (worker_url, captured, server) = fake_openclaw_worker().await;
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new(worker_url),
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/openclaw/sync",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["workspace_slug"], "default");
        assert_eq!(response.json["files_synced"], 2);
        assert_eq!(response.json["details"].as_array().unwrap().len(), 2);
        // O corpo enviado ao worker carrega só o slug ativo do dono.
        assert_eq!(
            captured.body.lock().unwrap().as_ref().unwrap(),
            &json!({ "workspace_slug": "default" })
        );
        server.abort();
    }
    #[tokio::test]
    async fn openclaw_sync_com_worker_offline_responde_500() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new("http://127.0.0.1:1"),
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/openclaw/sync",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            response.json,
            json!({
                "error": "Worker Python indisponível no momento.",
                "code": "internal_error",
            })
        );
    }
    #[tokio::test]
    async fn openclaw_sync_sem_sessao_responde_401() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/openclaw/sync",
            &[],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn memoria_sem_sessao_responde_401() {
        let (state, fixture, _lease) = workspace_state().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        for (method, uri) in [
            (Method::GET, "/api/v1/brain/memory/markdown"),
            (Method::PUT, "/api/v1/brain/memory/markdown/SOUL.md"),
            (Method::GET, "/api/v1/brain/memory/entries"),
            (Method::POST, "/api/v1/brain/memory/entries"),
            (Method::DELETE, "/api/v1/brain/memory/entries/mem_x"),
        ] {
            let response = send(state.clone(), method, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }
    #[tokio::test]
    async fn memoria_le_sem_escritor_e_escrita_sem_flag_responde_404() {
        let (state, fixture) = brain_app().await;
        seed_workspace(&fixture, "default", "ana", "Perfil Principal", true);
        let auth = [("x-calmon-session", SESSION)];
        for uri in [
            "/api/v1/brain/memory/markdown",
            "/api/v1/brain/memory/entries",
        ] {
            // Leitura usa o store em modo read-only e funciona sem o lease brain.
            let response = send(state.clone(), Method::GET, uri, &auth, None).await;
            assert_eq!(response.status, StatusCode::OK, "{uri}");
        }
        // Escritas continuam sem rota sem a flag (o Express atende).
        let put = send(
            state,
            Method::PUT,
            "/api/v1/brain/memory/markdown/SOUL.md",
            &auth,
            Some(r#"{"content":"x"}"#),
        )
        .await;
        assert_eq!(put.status, StatusCode::NOT_FOUND);
    }
    /// Cria `sandbox_sessions` no banco do fixture e devolve o repositório.
    fn sandbox_repo(fixture: &Fixture) -> calmon_storage::DurableRunsRepository {
        let repo = calmon_storage::DurableRunsRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS sandbox_sessions (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL DEFAULT 'admin',
                    run_id TEXT,
                    driver TEXT NOT NULL DEFAULT 'local_confined',
                    command TEXT NOT NULL,
                    cwd TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'completed',
                    exit_code INTEGER,
                    stdout_excerpt TEXT NOT NULL DEFAULT '',
                    stderr_excerpt TEXT NOT NULL DEFAULT '',
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                )",
            )
            .unwrap();
        repo
    }
    fn sandbox_input(owner: &str, command: &str) -> calmon_storage::RecordSandboxSessionInput {
        calmon_storage::RecordSandboxSessionInput {
            id: None,
            user_id: owner.to_owned(),
            run_id: None,
            driver: "local_confined".to_owned(),
            command: command.to_owned(),
            cwd: "C:\\sandbox".to_owned(),
            status: "completed".to_owned(),
            exit_code: Some(0),
            stdout_excerpt: "ok".to_owned(),
            stderr_excerpt: String::new(),
            duration_ms: 3,
        }
    }
    #[tokio::test]
    async fn sandbox_sessions_lista_do_dono_com_diagnostico() {
        let (state, fixture) = brain_app().await;
        {
            let repo = sandbox_repo(&fixture);
            repo.record_sandbox_session(sandbox_input("ana", "pwd"))
                .unwrap();
            repo.record_sandbox_session(sandbox_input("carla", "ls"))
                .unwrap();
        }
        let sem_sessao = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/sandbox/sessions",
            &[],
            None,
        )
        .await;
        assert_eq!(sem_sessao.status, StatusCode::UNAUTHORIZED);
        assert_eq!(sem_sessao.json["code"], "unauthorized");
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/sandbox/sessions",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let sessions = response.json["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["user_id"], "ana");
        assert_eq!(sessions[0]["command"], "pwd");
        assert!(sessions[0]["run_id"].is_null());
        assert!(sessions[0]["id"].as_str().unwrap().starts_with("sbx_"));
        let diagnostics = &response.json["diagnostics"];
        assert_eq!(
            diagnostics["allowlisted_binaries"],
            json!(["node", "python3", "git", "ls", "cat", "wc", "pwd"])
        );
        assert_eq!(diagnostics["max_timeout_ms"], 12_000);
        let driver = diagnostics["driver"].as_str().unwrap();
        assert!(matches!(driver, "local_confined" | "docker_ephemeral"));
        assert_eq!(
            diagnostics["container_mode_enabled"],
            json!(driver == "docker_ephemeral")
        );
        assert!(diagnostics["workspace_root"]
            .as_str()
            .unwrap()
            .ends_with("sandbox_workspaces"));
        assert!(diagnostics["docker_available"].is_null());
        assert!(diagnostics["docker_version"].is_null());
        assert!(diagnostics["isolation_flags"]
            .as_array()
            .unwrap()
            .iter()
            .any(|flag| flag == "--network=none"));
    }
    #[tokio::test]
    async fn sandbox_exec_bloqueado_pela_allowlist_grava_a_sessao() {
        let (state, fixture) = brain_app().await;
        drop(sandbox_repo(&fixture));
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        // Corpo malformado: 400 do extractor JSON.
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/sandbox/exec",
            &auth,
            Some("{invalido"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        // Papel não-admin: 403 antes de executar.
        let forbidden = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/sandbox/exec",
            &[("x-calmon-session", "sess-carla")],
            Some(r#"{"command":"pwd"}"#),
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        assert_eq!(forbidden.json["code"], "forbidden");
        let blocked = send(
            state,
            Method::POST,
            "/api/v1/brain/sandbox/exec",
            &auth,
            Some(r#"{"command":"cat","args":["../segredo"],"timeout_ms":100}"#),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::FORBIDDEN);
        assert_eq!(blocked.json["allowed"], false);
        let reason = blocked.json["reason"].as_str().unwrap();
        assert!(reason.contains("Path traversal bloqueado"));
        assert_eq!(blocked.json["session"]["status"], "blocked");
        assert_eq!(blocked.json["session"]["stderr_excerpt"], reason);
        assert_eq!(blocked.json["session"]["command"], "cat ../segredo");
        assert_eq!(blocked.json["session"]["user_id"], "ana");
        assert_eq!(blocked.json["session"]["duration_ms"], 0);
        assert!(blocked.json["session"]["stdout_excerpt"]
            .as_str()
            .unwrap()
            .is_empty());
        assert!(blocked.json["session"]["run_id"].is_null());
        // A sessão bloqueada foi persistida (nenhum processo foi executado).
        let repo = calmon_storage::DurableRunsRepository::writable(fixture.db.path()).unwrap();
        let sessions = repo.list_sandbox_sessions(Some("ana"), None).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, "blocked");
        assert_eq!(sessions[0].exit_code, None);
        assert_eq!(
            sessions[0].id,
            blocked.json["session"]["id"].as_str().unwrap()
        );
        assert_eq!(sessions[0].stderr_excerpt, reason);
    }
    #[tokio::test]
    async fn scheduler_status_toggle_e_crud_de_rotinas() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let status = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/scheduler/status",
            &auth,
            None,
        )
        .await;
        assert_eq!(status.status, StatusCode::OK);
        assert_eq!(status.json["daemon"]["running"], false);
        assert_eq!(status.json["daemon"]["interval_ms"], 30_000);
        assert_eq!(status.json["daemon"]["tick_count"], 0);
        assert!(status.json["daemon"]["started_at"].is_null());
        assert!(status.json["daemon"].get("note").is_none());
        // Toggle liga o daemon (estado real) e desliga de novo.
        let started = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/toggle",
            &auth,
            Some(r#"{"enabled":true}"#),
        )
        .await;
        assert_eq!(started.status, StatusCode::OK);
        assert_eq!(started.json["daemon"]["running"], true);
        assert!(started.json["daemon"]["started_at"].is_string());
        let toggled = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/toggle",
            &auth,
            Some(r#"{"enabled":false}"#),
        )
        .await;
        assert_eq!(toggled.status, StatusCode::OK);
        assert_eq!(toggled.json["daemon"]["running"], false);
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/jobs",
            &auth,
            Some(r#"{"name":"Resumo","cron_expr":"*/15 * * * *","target_ref":"resuma o dia","payload":{"canal":"email"}}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let job = &created.json["job"];
        let id = job["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("job_"));
        assert_eq!(job["user_id"], "ana");
        assert_eq!(job["enabled"], true);
        assert_eq!(job["target_type"], "agent_prompt");
        assert_eq!(job["payload_json"], "{\"canal\":\"email\"}");
        assert!(job["next_run_at"].as_str().unwrap().ends_with('Z'));
        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/scheduler/jobs",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(listed.json["daemon"]["running"], false);
        // Outro dono não vê nem remove a rotina.
        let other = [("x-calmon-session", "sess-carla")];
        let other_list = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/scheduler/jobs",
            &other,
            None,
        )
        .await;
        assert_eq!(other_list.json["jobs"], json!([]));
        let other_delete = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/scheduler/jobs/{id}"),
            &other,
            None,
        )
        .await;
        assert_eq!(other_delete.status, StatusCode::OK);
        assert_eq!(other_delete.json, json!({ "deleted": false }));
        // Efeito colateral do Node: rotina de fluxo desliga o agendamento salvo.
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        chat.connection()
            .execute(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                 VALUES ('saved_workflows', '[{\"id\":\"wf_1\",\"schedule_enabled\":true}]', '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        drop(chat);
        let flow_job = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/jobs",
            &auth,
            Some(r#"{"name":"Fluxo","cron_expr":"0 9 * * *","target_type":"workflow","target_ref":"wf_1"}"#),
        )
        .await;
        assert_eq!(flow_job.status, StatusCode::CREATED);
        let flow_id = flow_job.json["job"]["id"].as_str().unwrap().to_owned();
        let flow_deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/scheduler/jobs/{flow_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(flow_deleted.json, json!({ "deleted": true }));
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let payload: String = chat
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'saved_workflows'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&payload).unwrap()[0]["schedule_enabled"],
            false
        );
        drop(chat);
        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/scheduler/jobs/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({ "deleted": true }));
        let again = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/scheduler/jobs/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(again.json, json!({ "deleted": false }));
        // Erros literais do serviço Node.
        let invalid_cron = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/jobs",
            &auth,
            Some(r#"{"name":"X","cron_expr":"99 * * * *","target_ref":"y"}"#),
        )
        .await;
        assert_eq!(invalid_cron.status, StatusCode::BAD_REQUEST);
        assert!(invalid_cron.json["error"]
            .as_str()
            .unwrap()
            .starts_with("Expressão cron inválida"));
        let missing_name = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/jobs",
            &auth,
            Some(r#"{"name":"  ","cron_expr":"* * * * *","target_ref":"y"}"#),
        )
        .await;
        assert_eq!(missing_name.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            missing_name.json["error"],
            "Informe um nome para a rotina agendada."
        );
        let missing_target = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/jobs",
            &auth,
            Some(r#"{"name":"X","cron_expr":"* * * * *","target_ref":""}"#),
        )
        .await;
        assert_eq!(missing_target.status, StatusCode::BAD_REQUEST);
        assert!(missing_target.json["error"]
            .as_str()
            .unwrap()
            .starts_with("Informe o destino"));
    }
    // ------------------------------------------ Agendador (execução)
    /// Schema mínimo de runs do agendador (`models.ts`, migração v3).
    const SCHEDULER_RUNS_DDL: &[&str] = &[
        "CREATE TABLE agent_runs (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            user_id TEXT NOT NULL DEFAULT 'admin',
            agent_role TEXT NOT NULL DEFAULT 'calmon_master',
            agent_name TEXT NOT NULL DEFAULT 'calmon',
            prompt TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            model_used TEXT NOT NULL DEFAULT '',
            execution_mode TEXT NOT NULL DEFAULT 'hybrid',
            current_step_index INTEGER NOT NULL DEFAULT 0,
            total_steps INTEGER NOT NULL DEFAULT 0,
            final_summary TEXT NOT NULL DEFAULT '',
            checkpoint_json TEXT NOT NULL DEFAULT '{}',
            error_message TEXT,
            started_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            finished_at TEXT
        )",
        "CREATE TABLE agent_run_steps (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
            step_index INTEGER NOT NULL,
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            duration_ms INTEGER NOT NULL DEFAULT 0,
            input_summary TEXT NOT NULL DEFAULT '',
            output_summary TEXT NOT NULL DEFAULT '',
            checkpoint_payload_json TEXT NOT NULL DEFAULT '{}',
            started_at TEXT NOT NULL,
            finished_at TEXT
        )",
    ];
    fn create_scheduler_runs_tables(fixture: &Fixture) {
        let runs = calmon_storage::DurableRunsRepository::writable(fixture.db.path()).unwrap();
        for statement in SCHEDULER_RUNS_DDL {
            runs.connection().execute(statement, []).unwrap();
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn seed_scheduled_job(
        fixture: &Fixture,
        id: &str,
        user_id: &str,
        target_type: &str,
        target_ref: &str,
        next_run_at: Option<&str>,
        enabled: bool,
    ) {
        let brain = calmon_storage::BrainRepository::writable(fixture.db.path()).unwrap();
        brain
            .connection()
            .execute(
                "INSERT INTO scheduled_jobs
                    (id, user_id, name, cron_expr, target_type, target_ref, payload_json,
                     enabled, next_run_at, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '* * * * *', ?4, ?5, '{}', ?6, ?7,
                         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                (
                    id,
                    user_id,
                    format!("Rotina {id}"),
                    target_type,
                    target_ref,
                    if enabled { 1 } else { 0 },
                    next_run_at,
                ),
            )
            .unwrap();
    }
    /// Linha de `scheduled_jobs` lida direto do SQLite.
    fn scheduled_job_row(
        fixture: &Fixture,
        id: &str,
    ) -> (Option<String>, Option<String>, Option<String>) {
        let brain = calmon_storage::BrainRepository::writable(fixture.db.path()).unwrap();
        brain
            .connection()
            .query_row(
                "SELECT last_run_at, last_status, next_run_at FROM scheduled_jobs WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap()
    }
    // Fake OpenAI-compatible local para exercitar o caminho de IA do executor.
    #[derive(Clone)]
    struct FakeProvider {
        scripts: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<String>>>,
        captured: std::sync::Arc<std::sync::Mutex<Vec<Value>>>,
    }
    async fn provider_handler(
        axum::extract::State(fake): axum::extract::State<FakeProvider>,
        body: axum::body::Bytes,
    ) -> axum::response::Response {
        fake.captured
            .lock()
            .map(|mut captured| captured.push(serde_json::from_slice(&body).unwrap_or(Value::Null)))
            .ok();
        let script = fake
            .scripts
            .lock()
            .ok()
            .and_then(|mut scripts| scripts.pop_front())
            .unwrap_or_default();
        axum::response::Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap_or_default()
    }
    async fn spawn_fake_provider(
        scripts: Vec<String>,
    ) -> (
        String,
        tokio::task::JoinHandle<()>,
        std::sync::Arc<std::sync::Mutex<Vec<Value>>>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: std::sync::Arc::new(std::sync::Mutex::new(scripts.into())),
            captured: std::sync::Arc::new(std::sync::Mutex::new(Vec::new())),
        };
        let captured = fake.captured.clone();
        let app = axum::Router::new()
            .route(
                "/v1/chat/completions",
                axum::routing::post(provider_handler),
            )
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task, captured)
    }
    fn sse(payload: Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }
    fn text_round(text: &str) -> String {
        [
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": text } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }
    fn assistant_runtime(
        base_url: String,
    ) -> std::sync::Arc<crate::control_plane::assistant_loop::AssistantRuntime> {
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .expect("cliente");
        std::sync::Arc::new(crate::control_plane::assistant_loop::AssistantRuntime {
            client,
            model: "test-model".to_owned(),
            max_steps: 1,
            fallback_clients: Vec::new(),
            is_local: false,
        })
    }
    #[tokio::test]
    async fn scheduler_tick_sem_jobs_devidos_nao_executa_nada() {
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        // Futura e desligada não são devidas.
        seed_scheduled_job(
            &fixture,
            "job_future",
            "ana",
            "agent_prompt",
            "x",
            Some("2999-01-01T00:00:00.000Z"),
            true,
        );
        seed_scheduled_job(
            &fixture,
            "job_off",
            "ana",
            "agent_prompt",
            "y",
            Some("2020-01-01T00:00:00.000Z"),
            false,
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/tick",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["executed"], json!([]));
        assert_eq!(response.json["status"]["running"], false);
        // O ciclo manual também alimenta o estado do daemon (tickCount).
        assert_eq!(response.json["status"]["tick_count"], 1);
        assert!(response.json["status"]["last_tick_at"].is_string());
        let runs = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        assert!(runs.list_agent_runs(None, None, None).unwrap().is_empty());
    }
    #[tokio::test]
    async fn scheduler_tick_executa_devidos_por_tipo_e_atualiza_datas() {
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let past = "2020-01-01T00:00:00.000Z";
        seed_scheduled_job(
            &fixture,
            "job_tick_ai",
            "ana",
            "agent_prompt",
            "resuma o dia",
            Some(past),
            true,
        );
        seed_scheduled_job(
            &fixture,
            "job_tick_mcp",
            "ana",
            "mcp_tool",
            "tool_x",
            Some(past),
            true,
        );
        seed_scheduled_job(
            &fixture,
            "job_tick_flow",
            "ana",
            "workflow",
            "wf_1",
            Some(past),
            true,
        );
        seed_scheduled_job(
            &fixture,
            "job_tick_future",
            "ana",
            "agent_prompt",
            "futuro",
            Some("2999-01-01T00:00:00.000Z"),
            true,
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/tick",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let executed = response.json["executed"].as_array().unwrap();
        assert_eq!(executed.len(), 3);
        for receipt in executed {
            // Sem IA/MCP e sem fluxo semeado, cada rotina vira falha registrada.
            assert_eq!(receipt["status"], "failed");
            assert!(receipt["runId"].as_str().unwrap().starts_with("run_"));
        }
        let by_target: std::collections::HashMap<String, Value> = executed
            .iter()
            .map(|receipt| {
                (
                    receipt["job"]["target_type"].as_str().unwrap().to_owned(),
                    receipt.clone(),
                )
            })
            .collect();
        assert!(by_target["agent_prompt"]["outputSummary"]
            .as_str()
            .unwrap()
            .contains("runtime de IA indisponível"));
        assert_eq!(
            by_target["mcp_tool"]["outputSummary"],
            "Nenhum servidor MCP aprovado encontrado para a ferramenta \"tool_x\"."
        );
        assert!(by_target["workflow"]["outputSummary"]
            .as_str()
            .unwrap()
            .contains("não encontrado para a rotina"));
        // As três rotinas devidas foram reagendadas e marcadas como falhas.
        for id in ["job_tick_ai", "job_tick_mcp", "job_tick_flow"] {
            let (last_run_at, last_status, next_run_at) = scheduled_job_row(&fixture, id);
            assert!(last_run_at.is_some(), "{id}");
            assert_eq!(last_status.as_deref(), Some("failed"), "{id}");
            assert_ne!(next_run_at.as_deref(), Some(past), "{id}");
        }
        // A futura não foi tocada.
        let (last_run_at, last_status, _) = scheduled_job_row(&fixture, "job_tick_future");
        assert!(last_run_at.is_none());
        assert!(last_status.is_none());
        let runs = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        let listed = runs.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 3);
        for run in listed {
            assert_eq!(run.status, "failed");
            assert_eq!(run.execution_mode, "scheduled_daemon");
            assert_eq!(run.total_steps, 2);
            let steps = runs.list_agent_run_steps(&run.id).unwrap();
            assert_eq!(steps.len(), 2);
            assert_eq!(steps[0].kind, "plan");
        }
    }
    #[tokio::test]
    async fn scheduler_rotina_de_workflow_executa_fluxo_e_registra_run() {
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (brain, workflows, _lease_dir) = scheduler_writers(fixture.db.path());
        let state = state
            .with_brain_writer(brain)
            .with_workflows_writer(workflows);
        // Fluxo semeado no mesmo snapshot que o runner lê.
        let agents = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        agents
            .save_namespace(
                calmon_storage::SAVED_WORKFLOWS_NAMESPACE,
                &json!([{
                    "id": "wf_sched",
                    "title": "Fluxo Agendado",
                    "description": "resumo diário",
                    "schedule_enabled": true,
                    "schedule_label": "Diário às 09:00",
                    "schedule_cron": "0 9 * * *",
                    "nodes": [
                        { "id": "n1", "title": "Gatilho", "type": "trigger" },
                        { "id": "n2", "title": "Entrega", "type": "memory" }
                    ]
                }]),
            )
            .unwrap();
        seed_scheduled_job(
            &fixture,
            "job_flow_tick",
            "ana",
            "workflow",
            "wf_sched",
            Some("2020-01-01T00:00:00.000Z"),
            true,
        );
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/tick",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let executed = response.json["executed"].as_array().unwrap();
        assert_eq!(executed.len(), 1);
        assert_eq!(executed[0]["status"], "completed");
        assert_eq!(executed[0]["job"]["last_status"], "completed");
        let summary = executed[0]["outputSummary"].as_str().unwrap();
        assert!(
            summary.contains("executado com sucesso (2/2 etapas"),
            "{summary}"
        );
        // Run persistido no snapshot e datas/status do fluxo atualizados.
        let repo = calmon_storage::WorkflowsRepository::read_only(fixture.db.path()).unwrap();
        let runs = repo.load_runs().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0]["workflow_id"], "wf_sched");
        assert_eq!(runs[0]["status"], "success");
        assert_eq!(runs[0]["steps"].as_array().unwrap().len(), 2);
        let saved = repo.load_workflows().unwrap();
        assert_eq!(saved[0]["last_run_status"], "success");
        assert!(saved[0]["last_run_at"].is_string());
        // A rotina foi reagendada e marcada como concluída.
        let (last_run_at, last_status, next_run_at) = scheduled_job_row(&fixture, "job_flow_tick");
        assert!(last_run_at.is_some());
        assert_eq!(last_status.as_deref(), Some("completed"));
        assert_ne!(next_run_at.as_deref(), Some("2020-01-01T00:00:00.000Z"));
        // O run durável do agendador (mesmo `PersistentSchedulerService` do
        // Node) registra `agent_runs` + passos mesmo quando o alvo é um fluxo.
        let durable = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        let listed = durable.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].status, "completed");
        assert_eq!(listed[0].execution_mode, "scheduled_daemon");
        assert_eq!(listed[0].agent_name, "Agendador 24/7");
        assert_eq!(listed[0].agent_role, "calmon_master");
        assert_eq!(
            listed[0].final_summary,
            "Fluxo \"Fluxo Agendado\" executado com sucesso (2/2 etapas concluídas)."
        );
        let steps = durable.list_agent_run_steps(&listed[0].id).unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].kind, "plan");
        assert_eq!(steps[1].kind, "model");
        assert_eq!(steps[1].status, "completed");
        // Disparo manual de fluxo inexistente: falha registrada, rota 200.
        seed_scheduled_job(
            &fixture,
            "job_flow_missing",
            "ana",
            "workflow",
            "wf_missing",
            None,
            true,
        );
        let missing = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/jobs/job_flow_missing/run",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json["status"], "failed");
        assert_eq!(
            missing.json["outputSummary"],
            "Fluxo \"wf_missing\" não encontrado para a rotina \"Rotina job_flow_missing\"."
        );
        assert_eq!(missing.json["job"]["last_status"], "failed");
        let (_, last_status, _) = scheduled_job_row(&fixture, "job_flow_missing");
        assert_eq!(last_status.as_deref(), Some("failed"));
        // O fluxo inexistente também fecha o run durável como falha.
        let listed = durable.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|run| run.status == "failed"));
    }
    #[tokio::test]
    async fn scheduler_job_run_feliz_com_runtime_de_ia() {
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        seed_scheduled_job(
            &fixture,
            "job_run_ai",
            "ana",
            "agent_prompt",
            "resuma o dia",
            Some("2999-01-01T00:00:00.000Z"),
            true,
        );
        let (base_url, server, captured) =
            spawn_fake_provider(vec![text_round("Resumo do dia pronto.")]).await;
        let state = state.with_assistant_loop(assistant_runtime(base_url));
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/jobs/job_run_ai/run",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "completed");
        assert_eq!(response.json["outputSummary"], "Resumo do dia pronto.");
        assert!(response.json["runId"].as_str().unwrap().starts_with("run_"));
        assert_eq!(response.json["job"]["last_status"], "completed");
        assert!(response.json["job"]["last_run_at"].is_string());
        let runs = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        let listed = runs.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].status, "completed");
        assert_eq!(listed[0].model_used, "test-model");
        assert_eq!(listed[0].final_summary, "Resumo do dia pronto.");
        assert_eq!(listed[0].execution_mode, "scheduled_manual");
        assert!(listed[0].error_message.is_none());
        let steps = runs.list_agent_run_steps(&listed[0].id).unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].kind, "plan");
        assert_eq!(steps[1].kind, "model");
        assert_eq!(steps[1].status, "completed");
        let requests = captured.lock().unwrap().clone();
        let sent = requests.first().expect("pedido ao provedor");
        assert_eq!(sent["messages"][1]["content"], "resuma o dia");
        assert!(sent["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("Agendador Autônomo 24/7"));
    }
    #[tokio::test]
    async fn scheduler_job_run_404_inexistente_ou_outro_dono() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        seed_scheduled_job(
            &fixture,
            "job_owner_ana",
            "ana",
            "agent_prompt",
            "x",
            Some("2999-01-01T00:00:00.000Z"),
            true,
        );
        let other_owner = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/scheduler/jobs/job_owner_ana/run",
            &[("x-calmon-session", "sess-carla")],
            None,
        )
        .await;
        assert_eq!(other_owner.status, StatusCode::NOT_FOUND);
        assert_eq!(
            other_owner.json,
            json!({
                "error": "Agendamento não encontrado para este usuário.",
                "code": "not_found",
            })
        );
        let missing = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/jobs/job_inexistente/run",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({
                "error": "Agendamento não encontrado para este usuário.",
                "code": "not_found",
            })
        );
    }
    #[tokio::test]
    async fn scheduler_job_com_ia_sem_runtime_registra_falha() {
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        seed_scheduled_job(
            &fixture,
            "job_no_ai",
            "ana",
            "agent_prompt",
            "sem runtime",
            Some("2999-01-01T00:00:00.000Z"),
            true,
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/scheduler/jobs/job_no_ai/run",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "failed");
        assert!(response.json["outputSummary"]
            .as_str()
            .unwrap()
            .contains("runtime de IA indisponível"));
        assert_eq!(response.json["job"]["last_status"], "failed");
        let runs = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        let listed = runs.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].status, "failed");
        assert!(listed[0]
            .error_message
            .as_deref()
            .unwrap()
            .contains("runtime de IA indisponível"));
        let steps = runs.list_agent_run_steps(&listed[0].id).unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[1].status, "failed");
    }
    #[tokio::test]
    async fn scheduler_tick_e_run_sem_sessao_respondem_401() {
        let (state, _fixture) = brain_app().await;
        for uri in [
            "/api/v1/brain/scheduler/tick",
            "/api/v1/brain/scheduler/jobs/job_x/run",
        ] {
            let response = send(state.clone(), Method::POST, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }
    #[tokio::test]
    async fn scheduler_tick_e_run_sem_escritor_respondem_503() {
        let (state, _fixture) = brain_app().await;
        for uri in [
            "/api/v1/brain/scheduler/tick",
            "/api/v1/brain/scheduler/jobs/job_x/run",
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                uri,
                &[("x-calmon-session", SESSION)],
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            assert_eq!(response.json["code"], "service_unavailable", "{uri}");
        }
    }
    #[tokio::test]
    async fn channels_bindings_crud_e_prontidao_de_saida() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/bindings",
            &auth,
            Some(r#"{"provider":"Telegram","external_chat_id":"@canal_1"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let binding = &created.json["binding"];
        let id = binding["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("chn_telegram_"));
        assert_eq!(binding["provider"], "telegram");
        assert_eq!(binding["external_chat_id"], "@canal_1");
        assert_eq!(binding["agent_role"], "calmon_master");
        assert_eq!(binding["workspace_slug"], "default");
        assert!(binding["webhook_secret_hint"]
            .as_str()
            .unwrap()
            .contains("CHANNEL_TELEGRAM_WEBHOOK_SECRET"));
        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/channels/bindings",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["bindings"].as_array().unwrap().len(), 1);
        assert_eq!(
            listed.json["outbound"]["telegram"]["env_vars"],
            json!(["TELEGRAM_BOT_TOKEN"])
        );
        assert!(listed.json["outbound"]["telegram"]["configured"].is_boolean());
        assert_eq!(
            listed.json["outbound"]["whatsapp"]["env_vars"],
            json!(["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"])
        );
        let invalid_provider = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/bindings",
            &auth,
            Some(r#"{"provider":"email","external_chat_id":"x"}"#),
        )
        .await;
        assert_eq!(invalid_provider.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid_provider.json["error"],
            "Canal inválido. Suportados: telegram, discord, slack, whatsapp."
        );
        let invalid_chat = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/bindings",
            &auth,
            Some(r#"{"provider":"telegram","external_chat_id":"tem espaço"}"#),
        )
        .await;
        assert_eq!(invalid_chat.status, StatusCode::BAD_REQUEST);
        assert!(invalid_chat.json["error"]
            .as_str()
            .unwrap()
            .starts_with("Informe um identificador válido"));
        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/channels/bindings/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.json, json!({ "deleted": true }));
        let again = send(
            state,
            Method::DELETE,
            &format!("/api/v1/brain/channels/bindings/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(again.json, json!({ "deleted": false }));
    }
    // ------------------------------------------ Webhook de canais
    /// Serializa os testes que leem `CHANNEL_TELEGRAM_WEBHOOK_SECRET`.
    static CHANNEL_WEBHOOK_SECRET: std::sync::Mutex<()> = std::sync::Mutex::new(());
    /// Trava a variável de ambiente do webhook de canais e a limpa no início e
    /// no fim (mesmo padrão do segredo HMAC do assistente).
    struct ChannelSecretGuard {
        _lock: std::sync::MutexGuard<'static, ()>,
    }
    impl ChannelSecretGuard {
        fn new() -> Self {
            let lock = CHANNEL_WEBHOOK_SECRET
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            std::env::remove_var("CHANNEL_TELEGRAM_WEBHOOK_SECRET");
            Self { _lock: lock }
        }
        fn set(&self, secret: &str) {
            std::env::set_var("CHANNEL_TELEGRAM_WEBHOOK_SECRET", secret);
        }
    }
    impl Drop for ChannelSecretGuard {
        fn drop(&mut self) {
            std::env::remove_var("CHANNEL_TELEGRAM_WEBHOOK_SECRET");
        }
    }
    /// Semeia um vínculo de canal direto no SQLite (sem passar pela validação
    /// do upsert, para cenários de linha legada).
    fn seed_channel_binding(
        fixture: &Fixture,
        id: &str,
        provider: &str,
        external_chat_id: &str,
        user_id: &str,
        enabled: bool,
    ) {
        let brain = calmon_storage::BrainRepository::writable(fixture.db.path()).unwrap();
        brain
            .connection()
            .execute(
                "INSERT INTO channel_bindings
                    (id, user_id, provider, label, external_chat_id, agent_role,
                     workspace_slug, webhook_secret_hint, enabled, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'Canal Teste', ?4, 'calmon_master', 'default', '', ?5,
                         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                (
                    id,
                    user_id,
                    provider,
                    external_chat_id,
                    if enabled { 1 } else { 0 },
                ),
            )
            .unwrap();
    }
    /// Pedido HTTP recebido pelo provedor falso de canal.
    #[derive(Debug, Clone)]
    struct CapturedOutbound {
        path: String,
        authorization: Option<String>,
        body: Value,
    }
    /// Provedor de canal falso (Axum local): captura caminho, autorização e
    /// corpo de cada pedido e responde com o status/corpo pedidos.
    async fn fake_outbound_provider(
        status: StatusCode,
        response_body: &'static str,
    ) -> (
        String,
        std::sync::Arc<std::sync::Mutex<Vec<CapturedOutbound>>>,
        tokio::task::JoinHandle<()>,
    ) {
        #[derive(Clone)]
        struct FakeProvider {
            requests: std::sync::Arc<std::sync::Mutex<Vec<CapturedOutbound>>>,
            status: StatusCode,
            body: &'static str,
        }
        async fn handler(
            axum::extract::State(fake): axum::extract::State<FakeProvider>,
            uri: axum::http::Uri,
            headers: axum::http::HeaderMap,
            body: axum::body::Bytes,
        ) -> axum::response::Response {
            fake.requests.lock().unwrap().push(CapturedOutbound {
                path: uri.path().to_owned(),
                authorization: headers
                    .get(axum::http::header::AUTHORIZATION)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned),
                body: serde_json::from_slice(&body).unwrap_or(Value::Null),
            });
            axum::response::Response::builder()
                .status(fake.status)
                .header("content-type", "application/json")
                .body(axum::body::Body::from(fake.body))
                .unwrap()
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let requests = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let fake = FakeProvider {
            requests: requests.clone(),
            status,
            body: response_body,
        };
        let app = axum::Router::new()
            .route("/{*path}", axum::routing::any(handler))
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), requests, task)
    }
    /// Endpoints todos apontando para o provedor falso local.
    fn outbound_endpoints(base: &str) -> super::ChannelOutboundEndpoints {
        super::ChannelOutboundEndpoints {
            telegram: base.to_owned(),
            discord: base.to_owned(),
            slack: base.to_owned(),
            whatsapp: base.to_owned(),
        }
    }
    #[test]
    fn channel_webhook_token_compara_segredo_em_tempo_constante() {
        assert!(super::verify_channel_webhook_token(
            "segredo",
            Some("segredo")
        ));
        assert!(super::verify_channel_webhook_token(
            " segredo ",
            Some(" segredo ")
        ));
        assert!(!super::verify_channel_webhook_token(
            "errado",
            Some("segredo")
        ));
        assert!(!super::verify_channel_webhook_token("segredo", None));
        assert!(!super::verify_channel_webhook_token("", Some("segredo")));
        assert!(!super::verify_channel_webhook_token("segredo", Some("   ")));
        assert!(!super::verify_channel_webhook_token(
            "segredo-maior",
            Some("segredo")
        ));
    }
    #[tokio::test]
    async fn channel_webhook_provider_invalido_responde_400() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/webhook/email",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json,
            json!({ "error": "Canal inválido.", "code": "api_error" })
        );
    }
    #[tokio::test]
    async fn channel_webhook_segredo_ausente_ou_invalido_responde_401() {
        let secret = ChannelSecretGuard::new();
        let (state, _fixture) = brain_app().await;
        // Sem segredo no ambiente, qualquer token é inválido (provider
        // normalizado para minúsculas e chave em maiúsculas).
        let no_env = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/webhook/Telegram",
            &[("x-calmon-channel-secret", "qualquer")],
            Some("{}"),
        )
        .await;
        assert_eq!(no_env.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            no_env.json,
            json!({
                "error": "Assinatura de webhook ausente ou inválida (CHANNEL_TELEGRAM_WEBHOOK_SECRET).",
                "code": "unauthorized"
            })
        );
        // Com segredo configurado, token errado e header ausente continuam 401.
        secret.set("segredo-canal");
        let wrong = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[("x-calmon-channel-secret", "errado")],
            Some("{}"),
        )
        .await;
        assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
        let missing = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::UNAUTHORIZED);
    }
    #[tokio::test]
    async fn channel_webhook_binding_inexistente_ou_desligado_responde_404() {
        let secret = ChannelSecretGuard::new();
        secret.set("segredo-canal");
        let (state, fixture) = brain_app().await;
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[("x-calmon-channel-secret", "segredo-canal")],
            Some(r#"{"external_chat_id":"@nao_existe","text":"oi"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({ "error": "Nenhum vínculo ativo encontrado para telegram:@nao_existe.", "code": "not_found" })
        );
        // Vínculo desligado não é encontrado (`enabled = 1` no filtro).
        seed_channel_binding(&fixture, "chn_off", "telegram", "@desligado", "ana", false);
        let disabled = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[("x-calmon-channel-secret", "segredo-canal")],
            Some(r#"{"external_chat_id":"@desligado","text":"oi"}"#),
        )
        .await;
        assert_eq!(disabled.status, StatusCode::NOT_FOUND);
        assert_eq!(
            disabled.json,
            json!({ "error": "Nenhum vínculo ativo encontrado para telegram:@desligado.", "code": "not_found" })
        );
    }
    #[tokio::test]
    async fn channel_webhook_roteia_mensagem_com_ia_e_grava_run() {
        let secret = ChannelSecretGuard::new();
        secret.set("segredo-canal");
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        seed_channel_binding(&fixture, "chn_tg", "telegram", "@canal_1", "ana", true);
        let (base_url, server, captured) =
            spawn_fake_provider(vec![text_round("Resposta do canal")]).await;
        let state = state.with_assistant_loop(assistant_runtime(base_url));
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[("x-calmon-channel-secret", "segredo-canal")],
            Some(r#"{"external_chat_id":"@canal_1","sender_name":"Ana","text":"oi, tudo bem?"}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "routed");
        assert_eq!(response.json["user_id"], "ana");
        let run_id = response.json["run_id"].as_str().unwrap().to_owned();
        assert!(run_id.starts_with("run_"));
        let delivery = &response.json["delivery"];
        assert_eq!(delivery["provider"], "telegram");
        let delivery_status = delivery["status"].as_str().unwrap();
        assert!(
            delivery_status == "skipped_unconfigured" || delivery_status == "failed",
            "{delivery_status}"
        );
        // O pedido ao provedor levou a mensagem e a instrução do especialista.
        let requests = captured.lock().unwrap().clone();
        let sent = requests.first().expect("pedido ao provedor");
        assert_eq!(sent["messages"][1]["content"], "oi, tudo bem?");
        assert!(sent["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("especialista @calmon_master"));
        // Run durável com os três passos do gateway e o binding tocado.
        let runs = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        let listed = runs.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 1);
        let run = &listed[0];
        assert_eq!(run.id, run_id);
        assert_eq!(run.status, "completed");
        assert_eq!(run.model_used, "test-model");
        assert_eq!(run.execution_mode, "channel_24x7");
        assert_eq!(run.total_steps, 3);
        assert_eq!(run.session_id, "chn_telegram_@canal_1");
        assert_eq!(run.prompt, "[telegram/Ana] oi, tudo bem?");
        assert!(run
            .final_summary
            .starts_with("Resposta do canal [Saída telegram: "));
        assert!(run.checkpoint_json.contains("outbound_status"));
        let steps = runs.list_agent_run_steps(&run.id).unwrap();
        assert_eq!(steps.len(), 3);
        assert_eq!(steps[0].kind, "plan");
        assert_eq!(steps[0].title, "Mensagem recebida via TELEGRAM");
        assert_eq!(steps[1].kind, "model");
        assert!(steps[1].title.contains("@calmon_master"));
        assert_eq!(steps[1].output_summary, "Resposta do canal");
        assert_eq!(steps[2].kind, "response");
        assert_eq!(
            steps[2].status,
            if delivery_status == "failed" {
                "failed"
            } else {
                "completed"
            }
        );
        let brain = calmon_storage::BrainRepository::read_only(fixture.db.path()).unwrap();
        let last_message_at: Option<String> = brain
            .connection()
            .query_row(
                "SELECT last_message_at FROM channel_bindings WHERE id = 'chn_tg'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(last_message_at.is_some());
    }
    #[tokio::test]
    async fn channel_webhook_sem_runtime_usa_fallback_local() {
        let secret = ChannelSecretGuard::new();
        secret.set("segredo-canal");
        let (state, fixture) = brain_app().await;
        create_scheduler_runs_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        seed_channel_binding(
            &fixture,
            "chn_local",
            "telegram",
            "@canal_local",
            "ana",
            true,
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[("x-calmon-channel-secret", "segredo-canal")],
            Some(r#"{"external_chat_id":"@canal_local","sender_name":"Ana","text":"oi"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "routed");
        let runs = calmon_storage::DurableRunsRepository::read_only(fixture.db.path()).unwrap();
        let listed = runs.list_agent_runs(Some("ana"), None, None).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].model_used, "channel_local_fallback");
        let steps = runs.list_agent_run_steps(&listed[0].id).unwrap();
        assert!(steps[1].output_summary.starts_with(
            "[calmon @calmon_master] Mensagem de Ana registrada no workspace \"default\"."
        ));
    }
    #[tokio::test]
    async fn channel_webhook_sem_escritor_responde_503() {
        let secret = ChannelSecretGuard::new();
        secret.set("segredo-canal");
        let (state, fixture) = brain_app().await;
        seed_channel_binding(
            &fixture,
            "chn_nowriter",
            "telegram",
            "@canal_1",
            "ana",
            true,
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/webhook/telegram",
            &[("x-calmon-channel-secret", "segredo-canal")],
            Some(r#"{"external_chat_id":"@canal_1","text":"oi"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn channel_test_reply_busca_vinculo_e_formata_entrega() {
        let (state, fixture) = brain_app().await;
        seed_channel_binding(
            &fixture,
            "chn_tg_reply",
            "telegram",
            "@canal_1",
            "ana",
            true,
        );
        seed_channel_binding(
            &fixture,
            "chn_bad_chat",
            "discord",
            "id com espaço",
            "ana",
            true,
        );
        let auth = [("x-calmon-session", SESSION)];
        // A busca é leitura: a rota existe e responde sem escritor `brain`.
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/bindings/chn_tg_reply/test-reply",
            &auth,
            Some(r#"{"text":"ping"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["binding"]["id"], "chn_tg_reply");
        let delivery = &response.json["delivery"];
        assert_eq!(delivery["provider"], "telegram");
        let status = delivery["status"].as_str().unwrap();
        assert!(status != "sent", "{status}");
        let detail = delivery["detail"].as_str().unwrap();
        assert!(detail.contains("TELEGRAM_BOT_TOKEN"), "{detail}");
        // Validação literal do chat externo (linha legada fora do upsert).
        let bad_chat = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/channels/bindings/chn_bad_chat/test-reply",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(bad_chat.json["delivery"]["status"], "failed");
        assert_eq!(
            bad_chat.json["delivery"]["detail"],
            "Identificador de chat externo em formato inválido."
        );
        // Vínculo de outro dono/inexistente: 404 literal do Node.
        let missing = send(
            state,
            Method::POST,
            "/api/v1/brain/channels/bindings/chn_x/test-reply",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({
                "error": "Vínculo de canal não encontrado para este usuário.",
                "code": "not_found",
            })
        );
    }
    /// Envia por `send_channel_outbound_reply` contra o provedor falso local.
    async fn deliver(
        provider: &str,
        chat: &str,
        text: &str,
        env: &super::ChannelOutboundEnv,
        base: &str,
    ) -> Value {
        super::install_crypto_provider();
        let client = reqwest::Client::new();
        super::send_channel_outbound_reply(
            provider,
            chat,
            text,
            env,
            &outbound_endpoints(base),
            &client,
            std::time::Duration::from_millis(2_000),
        )
        .await
    }
    #[tokio::test]
    async fn outbound_telegram_monta_url_e_corpo() {
        let (base, requests, server) =
            fake_outbound_provider(StatusCode::OK, r#"{"ok":true}"#).await;
        let env = super::ChannelOutboundEnv {
            telegram_bot_token: "123:ABC".to_owned(),
            ..Default::default()
        };
        let delivery = deliver("telegram", " @canal_1 ", "  olá  ", &env, &base).await;
        server.abort();
        assert_eq!(
            delivery,
            json!({
                "provider": "telegram",
                "status": "sent",
                "http_status": 200,
                "detail": "Resposta entregue com sucesso via TELEGRAM.",
            })
        );
        let captured = requests.lock().unwrap();
        assert_eq!(captured.len(), 1);
        // `encodeURIComponent(token)` no caminho do Bot API.
        assert_eq!(captured[0].path, "/bot123%3AABC/sendMessage");
        assert_eq!(captured[0].authorization, None);
        assert_eq!(
            captured[0].body,
            json!({ "chat_id": "@canal_1", "text": "olá" })
        );
    }
    #[tokio::test]
    async fn outbound_discord_corta_em_unidades_utf16_e_autoriza_bot() {
        let (base, requests, server) = fake_outbound_provider(StatusCode::OK, "{}").await;
        let env = super::ChannelOutboundEnv {
            discord_bot_token: "tok".to_owned(),
            ..Default::default()
        };
        // 1000 emojis = 2000 unidades UTF-16; o corte de 1950 não parte o par.
        let text = "😀".repeat(1000);
        let delivery = deliver("discord", "@canal", &text, &env, &base).await;
        server.abort();
        assert_eq!(delivery["status"], "sent");
        let captured = requests.lock().unwrap();
        assert_eq!(captured[0].path, "/api/v10/channels/%40canal/messages");
        assert_eq!(captured[0].authorization.as_deref(), Some("Bot tok"));
        let content = captured[0].body["content"].as_str().unwrap();
        assert_eq!(content.encode_utf16().count(), 1950);
        assert_eq!(content.chars().count(), 975);
    }
    #[tokio::test]
    async fn outbound_slack_trata_recusa_da_api() {
        let (base, requests, server) = fake_outbound_provider(
            StatusCode::OK,
            r#"{"ok":false,"error":"channel_not_found"}"#,
        )
        .await;
        let env = super::ChannelOutboundEnv {
            slack_bot_token: "s".to_owned(),
            ..Default::default()
        };
        let delivery = deliver("slack", "G123", "oi", &env, &base).await;
        server.abort();
        assert_eq!(
            delivery,
            json!({
                "provider": "slack",
                "status": "failed",
                "http_status": 200,
                "detail": "Slack API recusou envio: channel_not_found",
            })
        );
        let captured = requests.lock().unwrap();
        assert_eq!(captured[0].path, "/api/chat.postMessage");
        assert_eq!(captured[0].authorization.as_deref(), Some("Bearer s"));
        assert_eq!(captured[0].body, json!({ "channel": "G123", "text": "oi" }));
    }
    #[tokio::test]
    async fn outbound_whatsapp_monta_url_e_corpo() {
        let (base, requests, server) = fake_outbound_provider(StatusCode::OK, "{}").await;
        let env = super::ChannelOutboundEnv {
            whatsapp_access_token: "wa".to_owned(),
            whatsapp_phone_number_id: "phone/1".to_owned(),
            ..Default::default()
        };
        let delivery = deliver("whatsapp", "5511999999999", "oi", &env, &base).await;
        server.abort();
        assert_eq!(delivery["status"], "sent");
        let captured = requests.lock().unwrap();
        assert_eq!(captured[0].path, "/v20.0/phone%2F1/messages");
        assert_eq!(captured[0].authorization.as_deref(), Some("Bearer wa"));
        assert_eq!(
            captured[0].body,
            json!({
                "messaging_product": "whatsapp",
                "to": "5511999999999",
                "type": "text",
                "text": { "body": "oi" },
            })
        );
    }
    #[tokio::test]
    async fn outbound_http_falho_vira_failed_com_status_e_corpo() {
        let (base, _requests, server) =
            fake_outbound_provider(StatusCode::INTERNAL_SERVER_ERROR, "boom").await;
        let env = super::ChannelOutboundEnv {
            telegram_bot_token: "t".to_owned(),
            ..Default::default()
        };
        let delivery = deliver("telegram", "@canal", "oi", &env, &base).await;
        server.abort();
        assert_eq!(
            delivery,
            json!({
                "provider": "telegram",
                "status": "failed",
                "http_status": 500,
                "detail": "API telegram respondeu HTTP 500: boom",
            })
        );
    }
    #[tokio::test]
    async fn outbound_sem_token_e_entrada_invalida_mantem_textos_do_node() {
        super::install_crypto_provider();
        let env = super::ChannelOutboundEnv::default();
        let client = reqwest::Client::new();
        // Nenhum pedido sai daqui: o provedor nem é resolvido.
        let endpoints = outbound_endpoints("http://127.0.0.1:1");
        for (provider, detail) in [
            (
                "telegram",
                "Defina TELEGRAM_BOT_TOKEN no servidor para enviar respostas ao Telegram.",
            ),
            (
                "discord",
                "Defina DISCORD_BOT_TOKEN no servidor para enviar respostas ao Discord.",
            ),
            (
                "slack",
                "Defina SLACK_BOT_TOKEN no servidor para enviar respostas ao Slack.",
            ),
            (
                "whatsapp",
                "Defina WHATSAPP_ACCESS_TOKEN e WHATSAPP_PHONE_NUMBER_ID no servidor para responder via WhatsApp.",
            ),
        ] {
            let delivery = super::send_channel_outbound_reply(
                provider,
                "@canal",
                "oi",
                &env,
                &endpoints,
                &client,
                std::time::Duration::from_millis(2_000),
            )
            .await;
            assert_eq!(
                delivery,
                json!({
                    "provider": provider,
                    "status": "skipped_unconfigured",
                    "detail": detail,
                }),
                "{provider}"
            );
        }
        let bad_chat = super::send_channel_outbound_reply(
            "telegram",
            "id com espaço",
            "oi",
            &env,
            &endpoints,
            &client,
            std::time::Duration::from_millis(2_000),
        )
        .await;
        assert_eq!(
            bad_chat,
            json!({
                "provider": "telegram",
                "status": "failed",
                "detail": "Identificador de chat externo em formato inválido.",
            })
        );
        let empty_text = super::send_channel_outbound_reply(
            "telegram",
            "@canal",
            "   ",
            &env,
            &endpoints,
            &client,
            std::time::Duration::from_millis(2_000),
        )
        .await;
        assert_eq!(
            empty_text,
            json!({
                "provider": "telegram",
                "status": "failed",
                "detail": "Texto da resposta de saída vazio.",
            })
        );
    }
    #[tokio::test]
    async fn backups_lista_e_cria_snapshot_sob_lease() {
        let (state, fixture) = brain_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/backups",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert!(listed.json["backups_dir"]
            .as_str()
            .unwrap()
            .ends_with("backups"));
        assert_eq!(listed.json["backups"], json!([]));
        // Sem escritor a rota de escrita não existe (como as demais).
        let no_writer = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/backup",
            &auth,
            None,
        )
        .await;
        assert_eq!(no_writer.status, StatusCode::NOT_FOUND);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/backup",
            &auth,
            None,
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let backup = &created.json["backup"];
        assert!(backup["filename"]
            .as_str()
            .unwrap()
            .starts_with("brain-backup-"));
        assert!(backup["size_bytes"].as_u64().unwrap() > 0);
        assert!(std::path::Path::new(backup["path"].as_str().unwrap()).exists());
        assert_eq!(created.json["backups"].as_array().unwrap().len(), 1);
        assert!(created.json["message"].as_str().unwrap().contains("KB"));
        let listed = send(state, Method::GET, "/api/v1/brain/backups", &auth, None).await;
        assert_eq!(listed.json["backups"].as_array().unwrap().len(), 1);
        assert_eq!(listed.json["backups"][0]["filename"], backup["filename"]);
    }
    #[tokio::test]
    async fn rotas_de_agendador_canais_e_backup_sem_sessao_respondem_401() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        for (method, uri) in [
            (Method::GET, "/api/v1/brain/scheduler/status"),
            (Method::POST, "/api/v1/brain/scheduler/toggle"),
            (Method::GET, "/api/v1/brain/scheduler/jobs"),
            (Method::POST, "/api/v1/brain/scheduler/jobs"),
            (Method::DELETE, "/api/v1/brain/scheduler/jobs/job_x"),
            (Method::GET, "/api/v1/brain/channels/bindings"),
            (Method::POST, "/api/v1/brain/channels/bindings"),
            (
                Method::POST,
                "/api/v1/brain/channels/bindings/chn_x/test-reply",
            ),
            (Method::DELETE, "/api/v1/brain/channels/bindings/chn_x"),
            (Method::GET, "/api/v1/brain/backups"),
            (Method::POST, "/api/v1/brain/backup"),
        ] {
            let response = send(state.clone(), method, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }
    /// Cria as tabelas que o `.calmon-pack` exporta/importa (subset de
    /// `models.ts`) no banco do fixture.
    fn create_pack_tables(fixture: &Fixture) {
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        chat.connection()
            .execute_batch(
                r#"
CREATE TABLE IF NOT EXISTS agents (
  role TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  preferred_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  autonomy_level TEXT NOT NULL DEFAULT 'confirm',
  is_custom INTEGER NOT NULL DEFAULT 0,
  installed_skills_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'system',
  domain TEXT NOT NULL DEFAULT 'geral',
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  is_approved INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  slug TEXT,
  version TEXT NOT NULL DEFAULT '1.0.0',
  when_to_use TEXT NOT NULL DEFAULT '',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  body_markdown TEXT NOT NULL DEFAULT '',
  content_hash TEXT,
  blueprint_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_skills (
  agent_role TEXT NOT NULL REFERENCES agents(role) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (agent_role, skill_id)
);
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  schedule_cron TEXT,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  nodes_json TEXT NOT NULL DEFAULT '[]',
  edges_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_documents (
  name TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'geral',
  file_type TEXT NOT NULL DEFAULT 'md',
  content TEXT NOT NULL,
  chunks INTEGER NOT NULL DEFAULT 1,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT NOT NULL
);
"#,
            )
            .unwrap();
    }
    /// Semeia as tabelas do pacote para o export.
    fn seed_pack_tables(fixture: &Fixture) {
        create_pack_tables(fixture);
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let conn = chat.connection();
        conn.execute(
            "INSERT INTO agents
                (role, name, handle, description, system_prompt, is_custom, installed_skills_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            (
                "tutor",
                "Tutor",
                "@tutor",
                "Ensina",
                "Seja claro.",
                0_i64,
                "[\"Pesquisa\"]",
                "2026-01-01T00:00:00.000Z",
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agents
                (role, name, handle, description, system_prompt, is_custom, installed_skills_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            (
                "artista",
                "Artista",
                "@artista",
                "",
                "",
                1_i64,
                "[]",
                "2026-01-02T00:00:00.000Z",
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO skills (id, name, description, domain, instructions, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            (
                "skill_pesquisa",
                "Pesquisa",
                "Busca fontes",
                "geral",
                "Passo a passo",
                "2026-01-03T00:00:00.000Z",
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agent_skills (agent_role, skill_id, linked_at) VALUES (?1, ?2, ?3)",
            ("tutor", "skill_pesquisa", "2026-01-03T00:00:00.000Z"),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workflows
                (id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            (
                "wf_1",
                "Fluxo Um",
                "desc",
                "0 8 * * *",
                1_i64,
                "[{\"id\":\"n1\"}]",
                "[]",
                "2026-01-04T00:00:00.000Z",
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO knowledge_documents
                (name, category, file_type, content, chunks, size_bytes, indexed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            (
                "manual.md",
                "geral",
                "md",
                "conteúdo do manual",
                1_i64,
                19_i64,
                "2026-01-05T00:00:00.000Z",
            ),
        )
        .unwrap();
    }
    #[tokio::test]
    async fn export_monta_o_pacote_a_partir_do_sqlite() {
        let (state, fixture) = brain_app().await;
        seed_pack_tables(&fixture);
        // Leitura: não exige o escritor `brain`.
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/export",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["schemaVersion"], "1.0");
        assert_eq!(response.json["format"], "calmon-brain-pack");
        assert!(response.json["exportedAt"].as_str().unwrap().ends_with('Z'));
        assert_eq!(response.json["sourceBrain"]["name"], "Local");
        assert_eq!(response.json["sourceBrain"]["mode"], "local_sqlite");
        assert_eq!(response.json["sourceBrain"]["databaseEngine"], "SQLite");
        assert_eq!(response.json["sourceBrain"]["version"], "3.8.0-dual");
        let agents = response.json["agents"].as_array().unwrap();
        assert_eq!(agents.len(), 2);
        // `ORDER BY is_custom DESC, name ASC`.
        assert_eq!(agents[0]["role"], "artista");
        assert_eq!(agents[0]["is_custom"], true);
        assert_eq!(agents[1]["role"], "tutor");
        assert_eq!(agents[1]["installed_skills"], json!(["Pesquisa"]));
        assert_eq!(response.json["skills"][0]["id"], "skill_pesquisa");
        assert_eq!(
            response.json["skills"][0]["assigned_agents"],
            json!(["tutor"])
        );
        assert_eq!(response.json["workflows"][0]["title"], "Fluxo Um");
        assert_eq!(
            response.json["workflows"][0]["nodes"],
            json!([{"id": "n1"}])
        );
        assert_eq!(response.json["knowledge"][0]["name"], "manual.md");
        assert_eq!(
            response.json["knowledge"][0]["content"],
            "conteúdo do manual"
        );
    }
    #[tokio::test]
    async fn import_restaura_as_tabelas_do_pacote_e_audita() {
        let (state, fixture) = brain_app().await;
        create_pack_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let pack = json!({
            "schemaVersion": "1.0",
            "format": "calmon-brain-pack",
            "exportedAt": "2026-01-01T00:00:00.000Z",
            "sourceBrain": {
                "name": "Cérebro Remoto",
                "mode": "docker_postgres",
                "databaseEngine": "PostgreSQL 16",
                "version": "3.9.0",
            },
            "agents": [
                {
                    "role": "tutor",
                    "name": "Tutor",
                    "handle": "@tutor",
                    "description": "Ensina",
                    "system_prompt": "Prompt",
                    "installed_skills": ["Pesquisa"],
                    "is_custom": false,
                },
                {
                    "role": "artista!",
                    "name": "Artista",
                    "description": "",
                    "system_prompt": "",
                },
                { "role": "x", "name": "Curto" },
            ],
            "skills": [
                {
                    "id": "skill_pesquisa",
                    "name": "Pesquisa",
                    "description": "Busca",
                    "domain": "geral",
                    "instructions": "Passos",
                    "assigned_agents": ["tutor", "fantasma"],
                },
                { "name": "Sem Id" },
            ],
            "workflows": [
                {
                    "id": "wf_imp",
                    "title": "Fluxo Importado",
                    "description": "",
                    "schedule_cron": "",
                    "schedule_enabled": true,
                    "nodes": [{ "id": "n" }],
                    "edges": [],
                },
            ],
            "knowledge": [
                {
                    "name": "doc.md",
                    "category": "geral",
                    "content": "conteúdo",
                    "file_type": "md",
                },
                { "name": "vazio.md", "content": "" },
            ],
        });
        let pack_body = pack.to_string();
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/import",
            &auth,
            Some(&pack_body),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["imported"],
            json!({ "agents": 2, "skills": 2, "workflows": 1, "knowledge": 1 })
        );
        assert_eq!(
            response.json["message"],
            "Migração de \"Cérebro Remoto\" gravada no SQLite local: +2 agentes, +2 habilidades, +1 fluxos e +1 documentos."
        );
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let conn = chat.connection();
        let agent: (String, i64, String) = conn
            .query_row(
                "SELECT preferred_model, is_custom, installed_skills_json FROM agents WHERE role = 'tutor'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(agent.0, "gemini-2.5-flash");
        // O import sempre grava `is_custom = 1`, como o Node.
        assert_eq!(agent.1, 1);
        assert_eq!(agent.2, "[\"Pesquisa\"]");
        let sanitized: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agents WHERE role = 'artista_'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sanitized, 1);
        let links: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_skills WHERE agent_role = 'tutor' AND skill_id = 'skill_pesquisa'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(links, 1);
        let workflow: (String, i64, String) = conn
            .query_row(
                "SELECT schedule_cron, schedule_enabled, nodes_json FROM workflows WHERE id = 'wf_imp'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        // `schedule_cron: ''` é falsy no Node: grava o default.
        assert_eq!(workflow.0, "0 8 * * *");
        assert_eq!(workflow.1, 1);
        assert_eq!(workflow.2, "[{\"id\":\"n\"}]");
        let document: (i64, i64) = conn
            .query_row(
                "SELECT chunks, size_bytes FROM knowledge_documents WHERE name = 'doc.md'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(document.0, 1);
        // "conteúdo" tem 8 caracteres e 9 bytes UTF-8.
        assert_eq!(document.1, 9);
        let audit: (String, String, String) = conn
            .query_row(
                "SELECT action, actor, detail FROM audit_logs ORDER BY created_at DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(audit.0, "brain.pack.imported");
        assert_eq!(audit.1, "admin");
        assert_eq!(audit.2, "+2 agentes, +2 skills, +1 fluxos, +1 docs");
        drop(chat);
        // Reimportar o mesmo pacote não duplica nada (mesmos critérios do Node).
        let again = send(
            state,
            Method::POST,
            "/api/v1/brain/import",
            &auth,
            Some(&pack_body),
        )
        .await;
        assert_eq!(again.status, StatusCode::OK);
        assert_eq!(
            again.json["imported"],
            json!({ "agents": 0, "skills": 0, "workflows": 0, "knowledge": 0 })
        );
    }
    #[tokio::test]
    async fn import_pacote_invalido_responde_400_com_as_mensagens_do_node() {
        let (state, fixture) = brain_app().await;
        create_pack_tables(&fixture);
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        for (body, expected) in [
            (
                "[]",
                "Arquivo inválido: o pacote .calmon-pack precisa ser um objeto JSON.",
            ),
            (
                r#"{"format":"calmon-brain-pack","schemaVersion":"2.0"}"#,
                "Formato não reconhecido. Selecione um arquivo exportado pelo calmon (schemaVersion 1.0).",
            ),
            (
                r#"{"format":"outro","schemaVersion":"1.0"}"#,
                "Formato não reconhecido. Selecione um arquivo exportado pelo calmon (schemaVersion 1.0).",
            ),
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/brain/import",
                &auth,
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(response.json, json!({ "error": expected }), "{body}");
        }
        // Sem corpo o `req.body` do Express é undefined e cai na mesma validação.
        let no_body = send(state, Method::POST, "/api/v1/brain/import", &auth, None).await;
        assert_eq!(no_body.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            no_body.json,
            json!({ "error": "Arquivo inválido: o pacote .calmon-pack precisa ser um objeto JSON." })
        );
    }
    #[tokio::test]
    async fn export_e_import_sem_sessao_respondem_401() {
        let (state, _fixture) = brain_app().await;
        for uri in ["/api/v1/brain/export", "/api/v1/brain/import"] {
            let response = send(state.clone(), Method::POST, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }
    #[tokio::test]
    async fn import_sem_escritor_responde_503() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/import",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"format":"calmon-brain-pack","schemaVersion":"1.0"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    // ============ SAÚDE, SCHEMA, PERFIL ATIVO & RUNTIME MCP ============
    /// Cria as tabelas core ausentes para o `getTableStats` exato do Node
    /// (`SELECT COUNT(*)` de cada `CORE_SQLITE_TABLES`).
    fn ensure_core_tables(fixture: &Fixture) {
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        for table in super::CORE_SQLITE_TABLES {
            chat.connection()
                .execute_batch(&format!("CREATE TABLE IF NOT EXISTS {table} (id TEXT)"))
                .unwrap();
        }
    }
    #[tokio::test]
    async fn health_publico_devolve_perfil_saude_e_workspace() {
        let (state, fixture) = brain_app().await;
        seed_workspace(&fixture, "default", "admin", "Padrão", true);
        // Sem sessão: `GET /health` é público no Node.
        let response = send(state, Method::GET, "/api/v1/brain/health", &[], None).await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "online");
        assert_eq!(response.json["brain_mode"], "local_sqlite");
        // O perfil do fixture tem `database_engine = 'SQLite'`.
        assert_eq!(response.json["database_engine"], "SQLite");
        assert_eq!(response.json["active_workspace"], "default");
        assert!(response.json["journal_mode"].is_string());
        assert!(response.json["sqlite_integrity"].is_string());
        assert!(response.json["db_size_bytes"].is_u64());
        assert!(response.json["gemini_configured"].is_boolean());
        assert!(response.json["uptime_seconds"].is_u64());
        assert!(response.json["timestamp"].as_str().unwrap().ends_with('Z'));
    }
    #[tokio::test]
    async fn health_sem_perfil_isolado_responde_500() {
        let (state, _fixture) = brain_app().await;
        let response = send(state, Method::GET, "/api/v1/brain/health", &[], None).await;
        assert_eq!(response.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            response.json,
            json!({ "error": "Nenhum perfil isolado para o dono \"admin\"." })
        );
    }
    #[tokio::test]
    async fn schema_sem_sessao_401_e_lista_tabelas_sem_escritor() {
        let (state, fixture) = brain_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let unauthorized = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/schema",
            &[],
            None,
        )
        .await;
        assert_eq!(unauthorized.status, StatusCode::UNAUTHORIZED);
        assert_eq!(unauthorized.json["code"], "unauthorized");
        ensure_core_tables(&fixture);
        seed_workspace(&fixture, "default", "admin", "Padrão", true);
        let response = send(state, Method::GET, "/api/v1/brain/schema", &auth, None).await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["mode"], "local_sqlite");
        assert_eq!(response.json["schema_version"], "2.3.0");
        assert!(response.json["storage_path"]
            .as_str()
            .unwrap()
            .ends_with("brain.db"));
        assert!(response.json["journal_mode"].is_string());
        assert!(response.json["db_size_bytes"].is_u64());
        let tables = response.json["tables"].as_array().unwrap();
        assert_eq!(tables.len(), super::CORE_SQLITE_TABLES.len() + 4);
        assert_eq!(tables[0]["table"], "brain_identity");
        assert_eq!(tables[0]["rows"], 1);
        assert!(tables
            .iter()
            .any(|item| item["table"] == "workspace.memory_entries"));
    }
    #[tokio::test]
    async fn activate_profile_sob_lease_marca_ativo_e_audita() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/profiles",
            &auth,
            Some(r#"{"name":"Remoto","baseUrl":"http://localhost:4444"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let id = created.json["created"]["id"].as_str().unwrap().to_owned();
        let activated = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/brain/profiles/{id}/activate"),
            &auth,
            None,
        )
        .await;
        assert_eq!(activated.status, StatusCode::OK);
        assert_eq!(activated.json["active"]["id"], id);
        assert_eq!(activated.json["activeProfileId"], id);
        assert_eq!(activated.json["profiles"].as_array().unwrap().len(), 2);
        // O banco reflete a troca (um único ativo) e o log de auditoria.
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let active_count: i64 = chat
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM brain_profiles WHERE is_active = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(active_count, 1);
        let active_id: String = chat
            .connection()
            .query_row(
                "SELECT id FROM brain_profiles WHERE is_active = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(active_id, id);
        let audit: (String, String) = chat
            .connection()
            .query_row(
                "SELECT action, actor FROM audit_logs WHERE action = 'brain.profile.activated'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(audit.0, "brain.profile.activated");
        assert_eq!(audit.1, "admin");
        drop(chat);
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/profiles/brain_x/activate",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"], "Cérebro não encontrado.");
        assert_eq!(missing.json["code"], "not_found");
        let unauthorized = send(
            state,
            Method::POST,
            &format!("/api/v1/brain/profiles/{id}/activate"),
            &[],
            None,
        )
        .await;
        assert_eq!(unauthorized.status, StatusCode::UNAUTHORIZED);
        assert_eq!(unauthorized.json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn activate_sem_flag_nao_e_exposto() {
        let (state, _fixture) = brain_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/profiles/brain_local_primary/activate",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
    }
    #[tokio::test]
    async fn ping_perfil_inexistente_responde_404() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/profiles/brain_x/ping",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(
            response.json,
            json!({ "error": "Cérebro não encontrado.", "code": "not_found" })
        );
    }
    #[tokio::test]
    async fn ping_do_perfil_local_responde_online_sem_rede() {
        let (state, fixture) = brain_app().await;
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        // `brain_local_primary` tem `is_local_current = 1`: o probe responde
        // online com latência 3 sem nenhuma chamada de rede.
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/profiles/brain_local_primary/ping",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["profile"]["id"], "brain_local_primary");
        assert_eq!(response.json["profile"]["status"], "online");
        assert_eq!(response.json["profile"]["latencyMs"], 3);
        assert!(response.json["profile"]["lastCheckedAt"].is_string());
        assert_eq!(response.json["profiles"].as_array().unwrap().len(), 1);
        assert_eq!(
            response.json["detail"],
            "Cérebro ativo respondendo localmente nesta instância."
        );
        // O banco reflete a saúde gravada.
        let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let (status, latency): (String, Option<i64>) = chat
            .connection()
            .query_row(
                "SELECT status, latency_ms FROM brain_profiles WHERE id = 'brain_local_primary'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "online");
        assert_eq!(latency, Some(3));
    }
    #[tokio::test]
    async fn ping_com_url_invalida_grava_offline_com_detalhe() {
        let (state, fixture) = brain_app().await;
        // Perfil remoto com URL inválida: o probe nem tenta rede.
        {
            let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
            repo.connection()
                .execute(
                    "INSERT INTO brain_profiles
                       (id, name, base_url, database_engine, created_at, updated_at)
                     VALUES ('brain_remoto', 'Remoto', 'ftp://example.com', 'PostgreSQL',
                             '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                    [],
                )
                .unwrap();
        }
        let (writer, _lease_dir) = brain_writer(fixture.db.path(), 500);
        let state = state.with_brain_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/profiles/brain_remoto/ping",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["profile"]["id"], "brain_remoto");
        assert_eq!(response.json["profile"]["status"], "offline");
        assert!(response.json["profile"]["latencyMs"].is_null());
        assert!(response.json["profile"]["lastCheckedAt"].is_string());
        assert_eq!(
            response.json["detail"],
            "Use apenas conexões http:// (rede local) ou https:// (remoto)."
        );
        assert_eq!(response.json["profiles"].as_array().unwrap().len(), 2);
    }
    #[tokio::test]
    async fn mcp_runtime_lista_o_supervisor_e_exige_sessao() {
        let (state, _fixture) = brain_app().await;
        let unauthorized = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/mcp/runtime",
            &[],
            None,
        )
        .await;
        assert_eq!(unauthorized.status, StatusCode::UNAUTHORIZED);
        assert_eq!(unauthorized.json["code"], "unauthorized");
        let auth = [("x-calmon-session", SESSION)];
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/brain/mcp/runtime",
            &auth,
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let runtime = response.json["runtime"].as_array().unwrap();
        assert_eq!(runtime.len(), 1);
        assert_eq!(runtime[0]["server_id"], "mcp_builtin");
        assert_eq!(runtime[0]["transport"], "stdio");
        assert_eq!(runtime[0]["is_approved"], false);
        assert_eq!(runtime[0]["runtime_state"], "standby");
        let probed = send(
            state,
            Method::GET,
            "/api/v1/brain/mcp/runtime?probe=true",
            &auth,
            None,
        )
        .await;
        assert_eq!(probed.status, StatusCode::OK);
        assert_eq!(probed.json["runtime"][0]["runtime_state"], "standby");
        assert_eq!(
            probed.json["runtime"][0]["last_error"],
            "Aguardando aprovação administrativa."
        );
    }
}
