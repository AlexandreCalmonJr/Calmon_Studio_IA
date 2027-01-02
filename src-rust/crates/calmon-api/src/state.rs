use std::sync::{Arc, Mutex};

use calmon_contracts::PonytailState;
use calmon_storage::{ReadOnlyDb, WriterCoordinator};

use crate::control_plane::assistant_loop::AssistantRuntime;
use crate::control_plane::assistant_metrics::AssistantMetrics;
use crate::control_plane::audit::AuditSink;
use crate::control_plane::clock::{OsIdSource, SystemClock};
use crate::control_plane::domains::FirstDomainState;
use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::realtime::RealtimeHub;
use crate::control_plane::registry::CapabilityRegistry;
use crate::event_bridge::{EventBridge, EventBridgeError, InternalToken, RealtimeEvent};
use crate::frontdoor::FrontdoorConfig;
use crate::platform::{ClipboardSnapshot, HostControl, NativeHost, SharedClipboard};
use crate::rate_limit::RateLimiter;
use crate::writer::DomainWriter;

/// Destino durável da auditoria do Control Plane.
///
/// A gravação é síncrona porque o contrato atual de AuditSink também é
/// síncrono. Ela sempre passa pelo lease do domínio security; falhas não são
/// convertidas em sucesso silencioso no log operacional.
struct SqliteControlPlaneAuditSink {
    writer: Arc<DomainWriter>,
}

impl AuditSink for SqliteControlPlaneAuditSink {
    fn append(&self, action: &str, actor: &str, resource: &str, detail: &str) {
        let result = self.writer.with_lease(|db_path| {
            let repo = calmon_storage::SecurityRepository::writable(db_path)?;
            let now = repo.now_iso()?;
            repo.append_audit_log(action, actor, resource, detail, &now)
        });
        if let Err(error) = result {
            tracing::error!(error = ?error, action, resource, "Falha ao persistir auditoria do Control Plane no SQLite");
        }
    }
}

/// Estado inicial do "ponytail" (mesmo objeto de `serverState.ts`).
pub fn default_ponytail() -> PonytailState {
    PonytailState {
        level: "senior".to_owned(),
        active: true,
        description: "Validação de contexto, integridade de patch e revisão de segurança antes de alterações críticas."
            .to_owned(),
    }
}

/// Gateway do control plane com o registro embutido e os domínios migrados.
///
/// É o executor padrão do processo: `POST /control-plane/invoke` e as rotas de
/// aprovação/undo usam este gateway, e o loop de ferramentas do assistente o
/// recebe quando a ligação no runtime for portada. O estado dos domínios
/// (navegação, sistema, contexto, memória, Live, proatividade, agentes,
/// criativo, design, conhecimento, mídia e QA) é devolvido junto para as rotas
/// e para os handlers que compartilham estado.
///
/// As leituras de governança e observabilidade (aprovações, auditoria,
/// telemetria e catálogo de agentes) usam o mesmo banco resolvido em
/// `calmon_storage::database_path_from_env()` para o domínio `agents`.
fn default_gateway(coordinator: Arc<WriterCoordinator>) -> (Arc<ToolGateway>, FirstDomainState) {
    let mut gateway = ToolGateway::new(
        Arc::new(CapabilityRegistry::embedded().clone()),
        Arc::new(SystemClock),
        Arc::new(OsIdSource),
    );
    // Auditoria só passa a ser gravada pelo Rust quando o domínio security
    // está habilitado; caso contrário, o Express continua sendo o escritor.
    if let Some(writer) = DomainWriter::from_env("security", coordinator.clone()) {
        gateway.set_audit_sink(Arc::new(SqliteControlPlaneAuditSink {
            writer: Arc::new(writer),
        }));
    }
    let db_path = calmon_storage::database_path_from_env();
    let agents = crate::control_plane::domains::agents::AgentsDomainState {
        db_path: db_path.clone(),
        writer: DomainWriter::from_env("agents", coordinator.clone()).map(Arc::new),
    };
    let writers = crate::control_plane::domains::DomainWriters {
        studios: DomainWriter::from_env("studios", coordinator.clone()).map(Arc::new),
        workflows: DomainWriter::from_env("workflows", coordinator).map(Arc::new),
    };
    let domains = crate::control_plane::domains::register(&mut gateway, agents, writers);

    // Busca web fica no mesmo gateway de ferramentas dos agentes. A chave é
    // decifrada sob demanda e limitada ao proprietário do ToolContext.
    let search_db_path = db_path.clone();
    let search_rate_limits = Arc::new(Mutex::new(std::collections::HashMap::<
        String,
        Vec<std::time::Instant>,
    >::new()));
    let web_search_handler: crate::control_plane::gateway::CapabilityHandler =
        Arc::new(move |input, capability| {
            let db_path = search_db_path.clone();
            let rate_limits = search_rate_limits.clone();
            Box::pin(async move {
                let query = input
                    .get("query")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_owned();
                if query.is_empty() || query.chars().count() > 600 {
                    return Err("A consulta deve conter entre 1 e 600 caracteres.".to_owned());
                }
                let requested_provider = input
                    .get("provider")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned);
                let requested_provider_for_lookup = requested_provider.clone();
                let owner = capability.tool.user_id.clone();
                {
                    let now = std::time::Instant::now();
                    let mut limits = rate_limits
                        .lock()
                        .unwrap_or_else(|poison| poison.into_inner());
                    let bucket = limits.entry(owner.clone()).or_default();
                    bucket.retain(|timestamp| {
                        now.duration_since(*timestamp) < std::time::Duration::from_secs(60)
                    });
                    if bucket.len() >= 12 {
                        return Err(
                            "Limite de pesquisa dos agentes: 12 consultas por minuto.".to_owned()
                        );
                    }
                    bucket.push(now);
                }
                let key = calmon_storage::vault_key_from_env().ok();
                let credentials = tokio::task::spawn_blocking(move || {
                    let Some(key) = key else {
                        return Ok::<_, String>(Vec::new());
                    };
                    let repo = calmon_storage::ModelsRepository::read_only(db_path)
                        .map_err(|error| error.to_string())?;
                    let records = repo
                        .list_active_encrypted_provider_vault_records(&owner)
                        .map_err(|error| error.to_string())?;
                    let mut credentials = Vec::new();
                    for record in records {
                        let Some(meta) = calmon_storage::external_provider(&record.provider) else {
                            continue;
                        };
                        if meta.protocol != "web_search" {
                            continue;
                        }
                        if requested_provider_for_lookup
                            .as_deref()
                            .is_some_and(|wanted| wanted != record.provider.as_str())
                        {
                            continue;
                        }
                        let Ok(api_key) = calmon_storage::decrypt_provider_secret(
                            &record.encrypted_api_key,
                            &key,
                        ) else {
                            continue;
                        };
                        if api_key.trim().is_empty() {
                            continue;
                        }
                        let Ok(base_url) = calmon_storage::validate_provider_base_url(
                            &record.provider,
                            &record.base_url,
                        ) else {
                            continue;
                        };
                        credentials.push((record.provider, api_key, base_url, record.is_default));
                    }
                    Ok::<_, String>(credentials)
                })
                .await
                .map_err(|error| format!("Leitura do cofre de busca falhou: {error}"))??;
                let chosen = credentials
                    .iter()
                    .find(|item| item.3)
                    .or_else(|| credentials.first())
                    .cloned()
                    .or_else(|| {
                        if requested_provider
                            .as_deref()
                            .map_or(true, |provider| provider == "tavily")
                        {
                            Some((
                                "tavily".to_owned(),
                                String::new(),
                                "https://api.tavily.com".to_owned(),
                                false,
                            ))
                        } else {
                            None
                        }
                    })
                    .ok_or_else(|| {
                        "Nenhum provedor de busca ativo foi encontrado no cofre.".to_owned()
                    })?;
                let client = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(20))
                    .connect_timeout(std::time::Duration::from_secs(5))
                    .user_agent("CalmonStudio/4.0 WebSearch")
                    .build()
                    .map_err(|error| format!("Cliente de busca indisponível: {error}"))?;
                let result = calmon_services::web_search::search(
                    &client,
                    &chosen.0,
                    &chosen.2,
                    &chosen.1,
                    &calmon_services::web_search::WebSearchRequest {
                        query,
                        max_results: input
                            .get("max_results")
                            .and_then(serde_json::Value::as_u64)
                            .map(|value| value as usize),
                        topic: input
                            .get("topic")
                            .and_then(serde_json::Value::as_str)
                            .map(str::to_owned),
                        country: input
                            .get("country")
                            .and_then(serde_json::Value::as_str)
                            .map(str::to_owned),
                        language: input
                            .get("language")
                            .and_then(serde_json::Value::as_str)
                            .map(str::to_owned),
                    },
                )
                .await?;
                serde_json::to_value(result).map_err(|error| error.to_string())
            })
        });
    gateway.register_handler("web.search", web_search_handler);
    (Arc::new(gateway), domains)
}

/// Estado em memória das rotas de companion migradas (o mesmo que o Node
/// guarda em `serverState`): código de pareamento, sessão de pareamento do app
/// Android, dispositivos do heartbeat e notificações de push recentes.
///
/// O proxy injeta o estado do Node por header interno; o que este processo
/// mutou vence o header (uma única fonte por campo enquanto os dois rodam).
#[derive(Debug, Clone, Default)]
pub struct CompanionState {
    /// `serverState.currentPairingCode` quando gerado aqui.
    pub pairing_code: Option<String>,
    /// `serverState.pairingExpiresAt` correspondente.
    pub pairing_expires_at: Option<String>,
    /// `serverState.activePairingSession` (`/devices/pair/*`).
    pub active_pairing: Option<serde_json::Value>,
    /// `serverState.companionDevices` (heartbeat), do mais novo ao mais antigo.
    pub devices: Vec<serde_json::Value>,
    /// `serverState.pairedDevicesList` depois de uma mutação local
    /// (`devices/pair/confirm` ou `DELETE /devices/:id`).
    pub paired_devices: Vec<serde_json::Value>,
    /// `true` quando `paired_devices` foi mutado aqui: a lista local passa a
    /// ser a fonte (o header do Node fica velho para este processo).
    pub devices_owned: bool,
    /// `serverState.recentPushNotifications` criadas aqui, mais novas primeiro.
    pub recent_push: Vec<serde_json::Value>,
}

/// Estado compartilhado entre os handlers do processo Axum.
#[derive(Debug, Clone)]
pub struct AppState {
    pub app_version: String,
    /// Acesso somente leitura ao SQLite escrito pelo Node. `None` quando o
    /// banco não está disponível; rotas que exigem sessão respondem 503.
    pub storage: Option<Arc<ReadOnlyDb>>,
    /// Escritor do domínio `skills`: existe só quando `CALMON_RUST_WRITES`
    /// contém `skills` (ou quando o teste injeta um). Sem ele, as rotas de
    /// escrita não são registradas e o comportamento é o da Fase 4.
    pub skills_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `notebooks`: mesma regra, com `notebooks` na flag.
    pub notebooks_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `workflows`: mesma regra, com `workflows` na flag.
    pub workflows_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `workspace`: mesma regra, com `workspace` na flag.
    pub workspace_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `knowledge`: mesma regra, com `knowledge` na flag.
    pub knowledge_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `packs`: mesma regra, com `packs` na flag.
    pub packs_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `maestro`: mesma regra, com `maestro` na flag.
    pub maestro_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `remote-control`: mesma regra, com
    /// `remote-control` na flag (`POST /remote/wol` e `POST /remote/upload`;
    /// nenhuma grava no SQLite, o lease é a posse do domínio).
    pub remote_control_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `studios`: mesma regra, com `studios` na flag.
    pub studios_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `studio-extensions`: mesma regra, com
    /// `studio-extensions` na flag.
    pub studio_extensions_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `agents`: mesma regra, com `agents` na flag.
    pub agents_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `chat`: mesma regra, com `chat` na flag.
    pub chat_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `security`: mesma regra, com `security` na flag
    /// (as 3 escritas de estado/auditoria do domínio).
    pub security_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `voice`: mesma regra, com `voice` na flag
    /// (`PUT /push/config` e `DELETE /devices/:id`).
    pub voice_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `assistant`: mesma regra, com `assistant` na flag
    /// (sessões, governança, memórias, fila offline, notificações e automações).
    pub assistant_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `brain`: mesma regra, com `brain` na flag
    /// (identidade, perfis e registro MCP).
    pub brain_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `integrations`: mesma regra, com `integrations` na
    /// flag (conector e context sets).
    pub integrations_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `models`: mesma regra, com `models` na flag
    /// (cofre de credenciais: `POST /models/vault` e `DELETE /models/vault/:id`).
    pub models_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `brand-kits`: mesma regra, com `brand-kits` na flag
    /// (criação/edição/exclusão dos brand kits do Estúdio de Pacotes).
    pub brand_kits_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `presentations`: mesma regra, com `presentations`
    /// na flag (decks, slides e ajuste por IA do Estúdio de Apresentações).
    pub presentations_writer: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `auth` (usuários/sessões do cofre de autenticação),
    /// com `auth` em `CALMON_RUST_WRITES`.
    pub auth_writer: Option<Arc<DomainWriter>>,
    /// Estado em memória de `POST/GET /skills/ponytail` (o Node também não
    /// persiste isso no SQLite).
    pub ponytail: Arc<Mutex<PonytailState>>,
    /// Fallback em memória de `serverState.chatSessions` do `sync`: o
    /// `POST /sync/delta` mergeia as sessões do mobile aqui (o Node também não
    /// persiste esse merge) e o `GET /sync/delta` o prefere ao estado injetado
    /// pelo proxy. Compartilhado entre as duas rotas do processo.
    pub sync_chat: Arc<Mutex<std::collections::HashMap<String, serde_json::Value>>>,
    /// Estado em memória do companion (`/push/test`, `/companion/*`,
    /// `/devices/pair/*`): compartilhado pelas rotas do domínio `voice`.
    pub companion: Arc<Mutex<CompanionState>>,
    /// Fase 4b: presente só com `CALMON_AXUM_FRONTDOOR=1` e um Express interno
    /// configurado. `None` mantém a topologia da Fase 4 (Express na frente).
    pub frontdoor: Option<Arc<FrontdoorConfig>>,
    /// Ponte de eventos Axum → Express (clientes WS vivem no Express).
    /// Presente só com `CALMON_INTERNAL_EVENT_TOKEN` e uma URL loopback
    /// (`CALMON_EVENT_BRIDGE_URL` ou `CALMON_EXPRESS_INTERNAL_URL`).
    pub event_bridge: Option<Arc<EventBridge>>,
    /// Buckets do rate limit das rotas migradas (janela fixa por sessão).
    pub rate_limiter: Arc<RateLimiter>,
    /// Operações no SO do `remote-control` (Windows nativo). Os testes
    /// injetam um dublê para não tocar no host real.
    pub host: Arc<dyn HostControl>,
    /// Cache de clipboard compartilhado por `GET/POST /remote/clipboard` e
    /// `GET /remote/status` (antes, variáveis de módulo do router Express).
    pub remote_clipboard: SharedClipboard,
    /// Executor de capacidades do control plane (ADR-017, fatia 3f): o único
    /// caminho de execução, também usado pelo loop de ferramentas. Substituível
    /// nos testes por um gateway de capacidades falsas.
    pub gateway: Arc<ToolGateway>,
    /// Estado em memória dos domínios migrados (navegação, sistema, contexto e
    /// memória), compartilhado com os handlers do gateway.
    pub domains: FirstDomainState,
    /// Runtime de inferência do assistente. `None` mantém a rota
    /// `POST /control-plane/assistant/stream` fora do roteador (flag
    /// `CALMON_RUST_ASSISTANT_LOOP`).
    pub assistant_loop: Option<Arc<AssistantRuntime>>,
    /// Métricas do assistente antes guardadas em variáveis de módulo do Node
    /// (`assistantMetrics.ts`): comandos por status, duração p50/p95, rate
    /// limit, streams ativos e contadores internos de tokens/ferramentas/erros.
    /// Compartilhada pelas rotas de comando e por `GET /assistant/metrics`.
    pub assistant_metrics: Arc<AssistantMetrics>,
    /// Estado de rate limit/cota do chat (o SQLite do Node vira store em
    /// memória até a persistência sob lease ser portada).
    pub chat_activity: Arc<Mutex<crate::control_plane::chat_guard::InMemoryChatActivityStore>>,
    /// Configuração do cliente do worker Python (URL + token). `None` lê o
    /// ambiente a cada chamada; testes injetam uma URL local.
    pub python_worker: Option<Arc<calmon_services::python_worker::PythonWorkerConfig>>,
    /// Servidor HTTP do Kokoro (`KOKORO_TTS_URL`). `None` lê o ambiente na
    /// chamada (como o Node); testes injetam um servidor falso local.
    pub kokoro_tts_url: Option<String>,
    /// Ponte stdio do worker Python (`python_worker.py`). Quando presente, o
    /// cérebro a prefere ao cliente HTTP.
    pub python_bridge: Option<Arc<crate::python_bridge::PythonWorkerBridge>>,
    /// Supervisor do processo do worker Python (`server/python_sidecar/`).
    /// `None` mantém `GET /system/sidecar` lendo o estado pelo header interno e
    /// deixa `POST /system/sidecar/start|stop` fora do roteador. O processo dono
    /// injeta uma instância com [`AppState::with_python_supervisor`].
    pub python_supervisor: Option<Arc<crate::control_plane::python_supervisor::PythonSupervisor>>,
    /// Fila serial por sessão do processo (snapshot em `GET /python/status`).
    pub lane_queue: Arc<crate::lane_queue::SessionLaneQueue>,
    /// Execuções de fluxo ativas no processo (`activeWorkflowRuns` do Node):
    /// o run registra, `POST /workflows/:id/cancel` marca e o guard remove no
    /// fim.
    pub workflow_runs: Arc<crate::control_plane::workflow_runs::ActiveWorkflowRuns>,
    /// Estado do daemon 24/7 do agendador (`PersistentSchedulerService`):
    /// compartilhado pelas rotas `scheduler/*` e pelo loop em segundo plano.
    pub scheduler_daemon: Arc<crate::control_plane::scheduler_daemon::SchedulerDaemon>,
    /// Barramento dos clientes WebSocket atendidos pelo servidor nativo do
    /// Axum (`CALMON_RUST_WS=1`): registro, broadcast e entrega por alvo.
    /// Substituível nos testes por `with_realtime_hub`.
    pub realtime: Arc<RealtimeHub>,
    /// `CALMON_RUST_WS=1`: o Axum atende `/ws` e é o dono dos clientes WS,
    /// inclusive no runtime standalone sem frontdoor.
    pub native_ws: bool,
    /// Token do endpoint interno `POST /internal/realtime/broadcast` servido
    /// pelo Axum quando ele é dono dos clientes WS (o Express reencaminha os
    /// eventos dele para cá). `None` mantém o caminho 404 na borda.
    pub internal_event_token: Option<InternalToken>,
}

impl AppState {
    pub fn new(app_version: impl Into<String>) -> Self {
        Self::new_with_coordinator(app_version, DomainWriter::coordinator_from_env())
    }

    fn new_with_coordinator(
        app_version: impl Into<String>,
        coordinator: Arc<WriterCoordinator>,
    ) -> Self {
        let (gateway, domains) = default_gateway(coordinator);
        Self {
            app_version: app_version.into(),
            storage: None,
            skills_writer: None,
            notebooks_writer: None,
            workflows_writer: None,
            workspace_writer: None,
            knowledge_writer: None,
            packs_writer: None,
            maestro_writer: None,
            remote_control_writer: None,
            studios_writer: None,
            studio_extensions_writer: None,
            agents_writer: None,
            chat_writer: None,
            security_writer: None,
            voice_writer: None,
            assistant_writer: None,
            brain_writer: None,
            integrations_writer: None,
            models_writer: None,
            brand_kits_writer: None,
            presentations_writer: None,
            auth_writer: None,
            ponytail: Arc::new(Mutex::new(default_ponytail())),
            sync_chat: Arc::new(Mutex::new(std::collections::HashMap::new())),
            companion: Arc::new(Mutex::new(CompanionState::default())),
            frontdoor: None,
            event_bridge: None,
            rate_limiter: Arc::new(RateLimiter::new()),
            host: Arc::new(NativeHost),
            remote_clipboard: Arc::new(Mutex::new(ClipboardSnapshot::default())),
            gateway,
            domains,
            assistant_loop: None,
            assistant_metrics: Arc::new(AssistantMetrics::new()),
            chat_activity: Arc::new(Mutex::new(
                crate::control_plane::chat_guard::InMemoryChatActivityStore::new(),
            )),
            python_worker: None,
            kokoro_tts_url: None,
            python_bridge: None,
            python_supervisor: None,
            lane_queue: Arc::new(crate::lane_queue::SessionLaneQueue::default()),
            workflow_runs: Arc::new(crate::control_plane::workflow_runs::ActiveWorkflowRuns::new()),
            scheduler_daemon: Arc::new(
                crate::control_plane::scheduler_daemon::SchedulerDaemon::new(),
            ),
            realtime: Arc::new(RealtimeHub::new()),
            native_ws: false,
            internal_event_token: None,
        }
    }

    /// Substitui o barramento em tempo real (testes podem observar o mesmo
    /// hub que o servidor `/ws` usa).
    pub fn with_realtime_hub(mut self, hub: Arc<RealtimeHub>) -> Self {
        self.realtime = hub;
        self
    }

    /// Liga o modo "Axum dono dos clientes WS" (`CALMON_RUST_WS=1`) sem tocar
    /// no ambiente (usado pelos testes).
    pub fn with_native_ws(mut self, enabled: bool) -> Self {
        self.native_ws = enabled;
        self
    }

    /// Configura o token do endpoint interno servido pelo Axum quando ele é
    /// dono dos clientes WS.
    pub fn with_internal_event_token(mut self, token: InternalToken) -> Self {
        self.internal_event_token = Some(token);
        self
    }

    /// Há um destino para eventos em tempo real: hub local (servidor WS
    /// nativo) ou ponte HTTP configurada.
    pub fn realtime_available(&self) -> bool {
        self.native_ws || self.event_bridge.is_some()
    }

    /// Entrega direto no [`RealtimeHub`] local e devolve quantos clientes
    /// receberam. A ordem das chamadas é a ordem de entrega (canal FIFO).
    pub fn publish_realtime(&self, event: &RealtimeEvent) -> usize {
        match event.target.as_ref() {
            Some(target) => self.realtime.send_to_target(
                &crate::control_plane::realtime::RealtimeTarget {
                    session_id: target.session_id.clone(),
                    username: target.username.clone(),
                },
                &event.event_type,
                event.payload.clone(),
            ),
            None => self
                .realtime
                .broadcast(&event.event_type, event.payload.clone()),
        }
    }

    /// Entrega o evento ao dono atual dos clientes WS: hub local quando o
    /// servidor nativo está ligado (`CALMON_RUST_WS=1`), senão a ponte HTTP
    /// para o Express. Sem destino o evento é descartado, como o
    /// `broadcastRealtimeEvent` do Node sem clientes (nunca falha a rota).
    pub async fn emit_realtime(&self, event: RealtimeEvent) -> Result<(), EventBridgeError> {
        if self.native_ws {
            self.publish_realtime(&event);
            return Ok(());
        }
        match self.event_bridge.as_ref() {
            Some(bridge) => bridge.send(&event).await,
            None => Ok(()),
        }
    }

    /// Substitui o executor do control plane (testes usam capacidades falsas).
    pub fn with_gateway(mut self, gateway: Arc<ToolGateway>) -> Self {
        self.gateway = gateway;
        self
    }

    /// Liga o runtime de inferência do assistente (flag do ambiente em
    /// produção, injeção direta nos testes).
    pub fn with_assistant_loop(mut self, runtime: Arc<AssistantRuntime>) -> Self {
        self.assistant_loop = Some(runtime);
        self
    }

    /// Anexa o acesso read-only ao SQLite compartilhado.
    pub fn with_storage(mut self, storage: Arc<ReadOnlyDb>) -> Self {
        self.storage = Some(storage);
        self
    }

    /// Anexa o escritor do domínio `skills` (habilita as rotas de escrita).
    pub fn with_skills_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.skills_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `notebooks` (habilita as rotas de escrita).
    pub fn with_notebooks_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.notebooks_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `workflows` (habilita as rotas de escrita).
    pub fn with_workflows_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.workflows_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `workspace` (habilita as rotas de escrita).
    pub fn with_workspace_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.workspace_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `knowledge` (habilita as rotas de escrita).
    pub fn with_knowledge_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.knowledge_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `packs` (habilita as rotas de escrita).
    pub fn with_packs_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.packs_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `maestro` (habilita as rotas de escrita).
    pub fn with_maestro_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.maestro_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `remote-control` (habilita `POST /remote/wol`).
    pub fn with_remote_control_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.remote_control_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `studios` (habilita as 5 escritas).
    pub fn with_studios_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.studios_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `studio-extensions` (habilita as 15 escritas).
    pub fn with_studio_extensions_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.studio_extensions_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `agents` (habilita as 5 escritas migradas).
    pub fn with_agents_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.agents_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `chat` (habilita as 4 escritas de sessão).
    pub fn with_chat_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.chat_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `security` (habilita as 3 escritas).
    pub fn with_security_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.security_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `voice` (habilita as 2 escritas).
    pub fn with_voice_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.voice_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `assistant` (habilita as 10 escritas).
    pub fn with_assistant_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.assistant_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `brain` (habilita as 6 escritas).
    pub fn with_brain_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.brain_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `integrations` (habilita as 4 escritas).
    pub fn with_integrations_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.integrations_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `models` (habilita as escritas do cofre).
    pub fn with_models_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.models_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `brand-kits` (habilita as 3 escritas).
    pub fn with_brand_kits_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.brand_kits_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `presentations` (habilita as 8 escritas).
    pub fn with_presentations_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.presentations_writer = Some(writer);
        self
    }

    /// Anexa o escritor do domínio `auth` (habilita as escritas de auth).
    pub fn with_auth_writer(mut self, writer: Arc<DomainWriter>) -> Self {
        self.auth_writer = Some(writer);
        self
    }

    /// Anexa a ponte de eventos Axum → Express (habilita rotas cujo efeito é
    /// emitir eventos WS, como `POST /remote/notification`).
    pub fn with_event_bridge(mut self, bridge: Arc<EventBridge>) -> Self {
        self.event_bridge = Some(bridge);
        self
    }

    /// Substitui o host de operações no SO (testes usam um dublê gravador).
    pub fn with_host(mut self, host: Arc<dyn HostControl>) -> Self {
        self.host = host;
        self
    }

    /// Anexa a configuração do worker Python (URL/token).
    pub fn with_python_worker(
        mut self,
        config: calmon_services::python_worker::PythonWorkerConfig,
    ) -> Self {
        self.python_worker = Some(Arc::new(config));
        self
    }

    /// Anexa a URL do Kokoro (testes usam um servidor falso local).
    pub fn with_kokoro_tts_url(mut self, url: impl Into<String>) -> Self {
        self.kokoro_tts_url = Some(url.into());
        self
    }

    /// Anexa a ponte stdio do worker Python.
    pub fn with_python_bridge(mut self, bridge: crate::python_bridge::PythonWorkerBridge) -> Self {
        self.python_bridge = Some(Arc::new(bridge));
        self
    }

    /// Anexa o supervisor do processo do worker Python (habilita as rotas
    /// `sidecar/start`/`stop` e faz `GET /system/sidecar` responder dele).
    pub fn with_python_supervisor(
        mut self,
        supervisor: Arc<crate::control_plane::python_supervisor::PythonSupervisor>,
    ) -> Self {
        self.python_supervisor = Some(supervisor);
        self
    }

    /// Lê `CALMON_APP_VERSION` com o mesmo fallback do Express (`3.9.0`).
    pub fn from_env() -> Self {
        let app_version = std::env::var("CALMON_APP_VERSION")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "3.9.0".to_owned());
        let coordinator = DomainWriter::coordinator_from_env();
        let mut state = Self::new_with_coordinator(app_version, coordinator.clone());
        state.frontdoor = FrontdoorConfig::from_env().map(Arc::new);
        // O WebSocket nativo é independente do frontdoor: no runtime standalone
        // o próprio Axum também precisa registrar e atender `/ws`.
        let explicit_ws = std::env::var("CALMON_RUST_WS").ok();
        let standalone =
            std::env::var("CALMON_AXUM_STANDALONE").ok().as_deref() == Some("1");
        state.native_ws = native_ws_flag(explicit_ws.as_deref(), standalone);
        state.internal_event_token = std::env::var("CALMON_INTERNAL_EVENT_TOKEN")
            .ok()
            .and_then(|raw| InternalToken::new(raw.trim()));
        state.event_bridge = EventBridge::from_env().map(Arc::new);
        state.assistant_loop = AssistantRuntime::from_env().map(Arc::new);
        // O mesmo coordenador já foi injetado no gateway do Control Plane;
        // os writers das rotas compartilham o mesmo lease/epoch.
        if let Some(writer) = DomainWriter::from_env("skills", coordinator.clone()) {
            state = state.with_skills_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("notebooks", coordinator.clone()) {
            state = state.with_notebooks_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("workflows", coordinator.clone()) {
            state = state.with_workflows_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("workspace", coordinator.clone()) {
            state = state.with_workspace_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("knowledge", coordinator.clone()) {
            state = state.with_knowledge_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("packs", coordinator.clone()) {
            state = state.with_packs_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("maestro", coordinator.clone()) {
            state = state.with_maestro_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("remote-control", coordinator.clone()) {
            state = state.with_remote_control_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("studios", coordinator.clone()) {
            state = state.with_studios_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("studio-extensions", coordinator.clone()) {
            state = state.with_studio_extensions_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("agents", coordinator.clone()) {
            state = state.with_agents_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("chat", coordinator.clone()) {
            state = state.with_chat_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("security", coordinator.clone()) {
            state = state.with_security_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("voice", coordinator.clone()) {
            state = state.with_voice_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("assistant", coordinator.clone()) {
            state = state.with_assistant_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("brain", coordinator.clone()) {
            state = state.with_brain_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("integrations", coordinator.clone()) {
            state = state.with_integrations_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("models", coordinator.clone()) {
            state = state.with_models_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("brand-kits", coordinator.clone()) {
            state = state.with_brand_kits_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("presentations", coordinator.clone()) {
            state = state.with_presentations_writer(Arc::new(writer));
        }
        if let Some(writer) = DomainWriter::from_env("auth", coordinator) {
            state = state.with_auth_writer(Arc::new(writer));
        }
        // Ponte stdio do worker Python (processo sobe na primeira chamada).
        // O modo default é o servidor FastAPI completo via HTTP
        // (`PYTHON_SIDECAR_URL`/`PYTHON_WORKER_URL`); a ponte stdio só entra
        // com `CALMON_PYTHON_WORKER_TRANSPORT=stdio`.
        let transport = std::env::var("CALMON_PYTHON_WORKER_TRANSPORT")
            .unwrap_or_else(|_| "http".to_owned())
            .trim()
            .to_lowercase();
        if transport == "stdio" {
            let python_bin =
                std::env::var("CALMON_PYTHON_BIN").unwrap_or_else(|_| "python3".to_owned());
            let worker_script = std::env::var("CALMON_PYTHON_WORKER_SCRIPT")
                .unwrap_or_else(|_| "server/brain/python_worker.py".to_owned());
            state.python_bridge = Some(Arc::new(crate::python_bridge::PythonWorkerBridge::new(
                crate::python_bridge::PythonBridgeConfig::new(vec![python_bin, worker_script])
                    .with_timeout(std::time::Duration::from_millis(15_000)),
            )));
        }
        state
    }
}

/// `CALMON_RUST_WS` explícito (`1` liga, `0` desliga) vence; sem a variável,
/// o servidor WebSocket nativo segue o modo standalone (`CALMON_AXUM_STANDALONE=1`).
fn native_ws_flag(value: Option<&str>, standalone: bool) -> bool {
    match value.map(str::trim) {
        Some("1") => true,
        Some("0") => false,
        _ => standalone,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tokio::sync::mpsc;

    use super::*;

    #[test]
    fn flag_do_servidor_nativo() {
        assert!(native_ws_flag(Some("1"), false));
        assert!(native_ws_flag(Some(" 1 "), false));
        assert!(!native_ws_flag(Some("0"), true));
        assert!(!native_ws_flag(Some(""), false));
        assert!(!native_ws_flag(None, false));
        assert!(native_ws_flag(None, true));
    }

    #[test]
    fn modo_local_entrega_no_hub_e_nao_na_ponte() {
        let state = AppState::new("test").with_native_ws(true);
        assert!(state.realtime_available());
        let (tx, mut rx) = mpsc::unbounded_channel();
        state.realtime.register(Some("ana".into()), None, tx);

        let delivered = state.publish_realtime(&RealtimeEvent::broadcast("probe", json!({"n": 1})));
        assert_eq!(delivered, 1);
        let frame: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "probe");
        assert_eq!(frame["payload"]["n"], 1);
    }

    #[tokio::test]
    async fn sem_destino_o_evento_e_descartado() {
        let state = AppState::new("test");
        assert!(!state.realtime_available());
        state
            .emit_realtime(RealtimeEvent::broadcast("probe", json!({})))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn hub_nativo_vence_a_ponte_quando_os_dois_estao_configurados() {
        // Listener parado: se a ponte fosse usada, haveria conexão.
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let bridge = Arc::new(EventBridge::new(
            "127.0.0.1",
            port,
            InternalToken::new("tok").unwrap(),
            std::time::Duration::from_millis(200),
        ));
        let state = AppState::new("test")
            .with_native_ws(true)
            .with_event_bridge(bridge);
        let (tx, mut rx) = mpsc::unbounded_channel();
        state.realtime.register(None, None, tx);

        state
            .emit_realtime(RealtimeEvent::broadcast("probe", json!({})))
            .await
            .unwrap();
        assert!(rx.try_recv().is_ok(), "evento deveria ir ao hub local");
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), listener.accept())
                .await
                .is_err(),
            "a ponte HTTP não deveria ser usada com o hub nativo ligado"
        );
    }
}
