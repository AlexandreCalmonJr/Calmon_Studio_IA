//! Executor real de automações do Modo Assistente
//! (`server/maestro/automationExecutor.ts`).
//!
//! Cadeia portada: `assistantAutomationRoutes.ts` (webhook assinado e execução
//! manual) → `executeAutomationRule(db, deps, input)` →
//! `classifyAutomationAction` / `extractAutomationVolumeDirection` /
//! `extractAutomationMediaKey` → `buildDailySummary` / `insertOutboxItem` →
//! `ackAutomationOutboxItem`.
//!
//! O executor é puro em relação a banco, rede e relógio global: o acesso ao
//! SQLite e os efeitos (fila offline do cérebro local e outbox do dispositivo)
//! entram pela trait [`AutomationExecutorDeps`], e o tempo por [`Clock`]. A
//! implementação SQLite da trait pertence à rota (`routes/assistant.rs`): o
//! `INSERT` em `assistant_automation_outbox` e os três `COUNT` do resumo não
//! existem hoje em `calmon_storage::AssistantRepository`, que já cobre a fila
//! offline (`enqueue_offline_action`) e o ack do outbox (`ack_outbox_item`).
//!
//! # Diferenças declaradas
//!
//! - `ensureAutomationExecutorSchema` e `listAutomationOutbox` não são
//!   portados: schema e leitura do outbox vivem em `calmon-storage`/rotas
//!   (`AssistantRepository::list_outbox`); aqui fica só a execução e o ack.
//! - O `DatabaseSync` do Node é substituído pela trait
//!   [`AutomationExecutorDeps`]; o executor nunca abre SQLite. O id do outbox é
//!   gerado pela implementação (`aout_<uuid>` no Node) e devolvido por
//!   [`AutomationExecutorDeps::insert_outbox_item`].
//! - `Date.toLocaleDateString('pt-BR')` usa o fuso local do processo Node; aqui
//!   a data do resumo é calculada em UTC a partir de `now_ms` (o workspace não
//!   tem crate de fuso horário), com o mesmo `dd/mm/aaaa`.
//! - `toLowerCase().normalize('NFD')` é reproduzido pela dobra de acentos de
//!   `calmon_storage::normalize_cache_text` (mesma aproximação já declarada em
//!   outros portes); `\b` do JS é ASCII e aqui também é (`(?-u:\b)`).
//! - `slice` do JS corta unidades UTF-16; aqui é `slice_utf16`, que descarta um
//!   par substituto cortado ao meio (o Node deixaria um surrogate solto).
//! - Em `ackAutomationOutboxItem` o status é enum: o valor inválido que o Node
//!   rejeita em runtime não é representável. Id e dono seguem a mesma
//!   validação.
//! - O `catch` da rota (status `failed` com `Falha ao executar: ...`) fica na
//!   rota: [`execute_automation_rule`] propaga
//!   [`AutomationExecutorError`] e [`AutomationRunStatus::Failed`] só existe
//!   para a rota gravar o mesmo formato de retorno.
//! - A resolução da allowlist de apps reutiliza
//!   `crate::routes::assistant::resolve_allowed_app_launch` (mesma tabela do
//!   Node), sem duplicar a lista.

use std::sync::OnceLock;

use calmon_storage::normalize_cache_text;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::clock::{format_iso_ms, Clock};
use super::domains::text::{is_js_whitespace, slice_utf16};
use super::redaction::redact_secrets;

/// Teto de caracteres da regra executada (`MAX_RULE_CHARS`).
pub const MAX_RULE_CHARS: usize = 4_000;

/// Dono usado quando o id vem vazio (`String(userId || 'admin')`).
pub const DEFAULT_OWNER_USER_ID: &str = "admin";

/// Corte UTF-16 do dono (`.slice(0, 64)`).
pub const OWNER_USER_ID_MAX_CHARS: usize = 64;

/// Corte UTF-16 do id da automação (`.slice(0, 128)`).
pub const AUTOMATION_ID_MAX_CHARS: usize = 128;

/// Tipo de ação reconhecida pelo executor (`AutomationActionKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutomationActionKind {
    /// Lembrete na fila offline.
    Lembrete,
    /// Tarefa na fila offline.
    Tarefa,
    /// Nota na fila offline.
    Nota,
    /// Memória na fila offline.
    Memoria,
    /// Resumo diário calculado no servidor.
    Resumo,
    /// Controle de volume no outbox do dispositivo.
    Volume,
    /// Comando de mídia no outbox do dispositivo.
    Midia,
    /// Bloqueio da estação de trabalho.
    Lock,
    /// Abertura de app da allowlist.
    App,
    /// Nada reconhecido.
    Desconhecida,
}

impl AutomationActionKind {
    /// Nome usado pelo Node (`'lembrete'`, `'queued_for_client'`...).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lembrete => "lembrete",
            Self::Tarefa => "tarefa",
            Self::Nota => "nota",
            Self::Memoria => "memoria",
            Self::Resumo => "resumo",
            Self::Volume => "volume",
            Self::Midia => "midia",
            Self::Lock => "lock",
            Self::App => "app",
            Self::Desconhecida => "desconhecida",
        }
    }
}

/// Status de uma execução (`AutomationRunStatus`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutomationRunStatus {
    /// Ação de dados enfileirada ou resumo gerado.
    Executed,
    /// Ação de dispositivo enfileirada no outbox.
    QueuedForClient,
    /// Regra vazia, app fora da allowlist ou ação desconhecida.
    Skipped,
    /// Erro capturado pela rota.
    Failed,
}

impl AutomationRunStatus {
    /// Nome usado pelo Node (`'executed'`, `'queued_for_client'`...).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Executed => "executed",
            Self::QueuedForClient => "queued_for_client",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }
}

/// Direção do controle de volume.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VolumeDirection {
    /// Aumentar.
    Up,
    /// Abaixar.
    Down,
    /// Silenciar.
    Mute,
}

impl VolumeDirection {
    /// Nome usado pelo Node (`'up'`, `'down'`, `'mute'`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Mute => "mute",
        }
    }
}

/// Tecla de mídia.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaKey {
    /// Próxima faixa.
    Next,
    /// Faixa anterior.
    Prev,
    /// Play/pause.
    PlayPause,
}

impl MediaKey {
    /// Nome usado pelo Node (`'next'`, `'prev'`, `'play_pause'`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Next => "next",
            Self::Prev => "prev",
            Self::PlayPause => "play_pause",
        }
    }
}

/// Payload de uma ação de dispositivo gravada no outbox.
///
/// Reproduz a interface `AutomationOutboxPayload` do Node: o campo `type`
/// (`openApp`, `volume`, `lockWorkstation`, `mediaKey`) é a tag e os campos
/// opcionais do Node só existem na variante correspondente.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum AutomationOutboxPayload {
    /// Abrir app da allowlist (`{ type: 'openApp', target }`).
    #[serde(rename = "openApp")]
    OpenApp {
        /// Executável/URL resolvido pela allowlist.
        target: String,
    },
    /// Controle de volume (`{ type: 'volume', direction }`).
    #[serde(rename = "volume")]
    Volume {
        /// Direção extraída da regra.
        direction: VolumeDirection,
    },
    /// Bloquear a estação (`{ type: 'lockWorkstation' }`).
    #[serde(rename = "lockWorkstation")]
    LockWorkstation,
    /// Tecla de mídia (`{ type: 'mediaKey', key }`).
    #[serde(rename = "mediaKey")]
    MediaKey {
        /// Tecla extraída da regra.
        key: MediaKey,
    },
}

/// Resultado de [`execute_automation_rule`] (`AutomationExecutionResult`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationExecutionResult {
    /// Status da execução.
    pub status: AutomationRunStatus,
    /// Tipo de ação reconhecida.
    pub action_kind: AutomationActionKind,
    /// Resumo em pt-BR entregue ao usuário.
    pub summary_pt: String,
    /// Id do item criado no outbox (só ações de dispositivo).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outbox_id: Option<String>,
    /// Payload enfileirado (só ações de dispositivo).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<AutomationOutboxPayload>,
}

impl AutomationExecutionResult {
    fn skipped(action_kind: AutomationActionKind, summary_pt: &str) -> Self {
        Self {
            status: AutomationRunStatus::Skipped,
            action_kind,
            summary_pt: summary_pt.to_owned(),
            outbox_id: None,
            payload: None,
        }
    }
}

/// Entidade da fila offline aceita por `enqueueOfflineAction`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OfflineEntityType {
    /// Nota.
    Nota,
    /// Tarefa.
    Tarefa,
    /// Lembrete.
    Lembrete,
    /// Memória.
    Memoria,
}

impl OfflineEntityType {
    /// Nome usado pelo Node (`'nota'`, `'tarefa'`...).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Nota => "nota",
            Self::Tarefa => "tarefa",
            Self::Lembrete => "lembrete",
            Self::Memoria => "memoria",
        }
    }
}

/// Status aceito no ack de um item do outbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutboxAckStatus {
    /// Entregue ao cliente.
    Delivered,
    /// Confirmado pelo cliente.
    Acked,
    /// Falhou no cliente.
    Failed,
}

impl OutboxAckStatus {
    /// Nome usado pelo Node (`'delivered'`, `'acked'`, `'failed'`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Delivered => "delivered",
            Self::Acked => "acked",
            Self::Failed => "failed",
        }
    }
}

/// Entrada de [`AutomationExecutorDeps::insert_outbox_item`].
///
/// Espelha a linha de `assistant_automation_outbox`: a implementação gera o
/// `id`, serializa `payload` em `payload_json` e grava `status = 'pending'`.
#[derive(Debug, Clone)]
pub struct OutboxInsert<'a> {
    /// Dono normalizado (64 unidades UTF-16).
    pub user_id: &'a str,
    /// Automação de origem (128 unidades UTF-16).
    pub automation_id: &'a str,
    /// Tipo da ação (`volume`, `midia`, `lock`, `app`).
    pub action_kind: AutomationActionKind,
    /// Payload tipado da ação.
    pub payload: &'a AutomationOutboxPayload,
    /// Instante da execução (`now.toISOString()`).
    pub now_iso: &'a str,
}

/// Erro de banco/efeito devolvido pela implementação da trait.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutomationExecutorError {
    message: String,
}

impl AutomationExecutorError {
    /// Cria o erro com a mensagem da falha.
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    /// Mensagem da falha.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for AutomationExecutorError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AutomationExecutorError {}

/// Operações de banco e efeitos externos do executor.
///
/// No Node `executeAutomationRule` recebe o `DatabaseSync` e:
///
/// - chama `deps.enqueueOfflineAction` para lembrete/tarefa/nota/memória;
/// - faz `INSERT` em `assistant_automation_outbox` para volume/mídia/bloqueio/app;
/// - faz três `COUNT` (`assistant_automations` aprovadas, outbox pendente e
///   `offline_sync_queue` pendente) para o resumo;
/// - e `ackAutomationOutboxItem` faz `UPDATE ... WHERE status = 'pending'`.
///
/// A implementação SQLite fica na rota, não aqui: o executor só conhece esta
/// trait e o relógio injetado.
pub trait AutomationExecutorDeps {
    /// `enqueueOfflineAction(userId, entityType, payload)` do cérebro local.
    fn enqueue_offline_action(
        &mut self,
        user_id: &str,
        entity_type: OfflineEntityType,
        payload: &Value,
    ) -> Result<(), AutomationExecutorError>;

    /// `insertOutboxItem`: grava a ação de dispositivo pendente e devolve o id.
    ///
    /// A implementação gera o id no formato do Node (`aout_<uuid>`) e grava
    /// `payload_json`/`status = 'pending'`/`created_at`/`updated_at`.
    fn insert_outbox_item(
        &mut self,
        item: OutboxInsert<'_>,
    ) -> Result<String, AutomationExecutorError>;

    /// `SELECT COUNT(*) FROM assistant_automations WHERE user_id = ? AND status = 'approved'`.
    fn count_approved_automations(
        &self,
        user_id: &str,
    ) -> Result<u64, AutomationExecutorError>;

    /// `SELECT COUNT(*) FROM assistant_automation_outbox WHERE user_id = ? AND status = 'pending'`.
    fn count_pending_outbox(&self, user_id: &str) -> Result<u64, AutomationExecutorError>;

    /// `SELECT COUNT(*) FROM offline_sync_queue WHERE user_id = ? AND status = 'pending'`.
    fn count_pending_offline_queue(
        &self,
        user_id: &str,
    ) -> Result<u64, AutomationExecutorError>;

    /// `UPDATE assistant_automation_outbox SET status = ?, updated_at = ?
    ///  WHERE id = ? AND user_id = ? AND status = 'pending'`.
    ///
    /// Devolve `true` quando alguma linha mudou.
    fn ack_outbox_item(
        &mut self,
        user_id: &str,
        id: &str,
        status: OutboxAckStatus,
        now_iso: &str,
    ) -> Result<bool, AutomationExecutorError>;
}

/// Entrada de [`execute_automation_rule`] (o `input` do Node).
#[derive(Debug, Clone, Copy)]
pub struct ExecuteAutomationInput<'a> {
    /// Id da automação (cortado em 128 unidades UTF-16).
    pub automation_id: &'a str,
    /// Dono (vazio vira `admin`; cortado em 64 unidades UTF-16).
    pub user_id: &'a str,
    /// Texto da regra aprovada.
    pub rule_text: &'a str,
    /// `now?` do Node; `None` usa o [`Clock`] injetado.
    pub now_ms: Option<i64>,
}

// ---------------------------------------------------------------------------
// Parsing da regra
// ---------------------------------------------------------------------------

const LOCK_VERB: &str = r"(?-u:\b)(bloquear|bloqueie|lock)(?-u:\b)";
const LOCK_TARGET: &str = r"(?-u:\b)(computador|pc|tela|windows|maquina)(?-u:\b)";
const VOLUME_HINT: &str =
    r"(?-u:\b)(volume|silenciar|silencie|mudo|mutar|abaixar|aumentar o som)(?-u:\b)";
const OPEN_VERB: &str = r"(?-u:\b)(abrir|abre|open)(?-u:\b)";
const MEDIA_HINT: &str =
    r"(?-u:\b)(musica|tocar|toca|playlist|spotify|youtube|podcast|media|pausar|pausa)(?-u:\b)";
const REMINDER_HINT: &str =
    r"(?-u:\b)(lembrar|lembre|lembrete|avise|avisar|notifique|notificar|alarme)(?-u:\b)";
const TASK_HINT: &str =
    r"(?-u:\b)(tarefa|tarefas|to-?do|afazer|lista de compras|adicionar na lista|por na lista)(?-u:\b)";
const NOTE_HINT: &str = r"(?-u:\b)(anotar|anote|anota|nota|bloco de notas|salve)(?-u:\b)";
const MEMORY_HINT: &str =
    r"(?-u:\b)(memorize|memorizar|memoria|guardar na memoria|lembre-se disso)(?-u:\b)";
const SUMMARY_HINT: &str =
    r"(?-u:\b)(resumo|resuma|briefing|relatorio do dia|balanco do dia)(?-u:\b)";
const VOLUME_MUTE: &str = r"(?-u:\b)(silenciar|silencie|mudo|mutar|mute)(?-u:\b)";
const VOLUME_DOWN: &str = r"(?-u:\b)(abaixar|diminuir|baixar)(?-u:\b)";
const VOLUME_UP: &str = r"(?-u:\b)(aumentar|subir|mais alto)(?-u:\b)";
const MEDIA_NEXT: &str = r"(?-u:\b)(proxima|proximo|pular|avancar|next)(?-u:\b)";
const MEDIA_PREV: &str = r"(?-u:\b)(anterior|voltar|prev)(?-u:\b)";

/// Compila um padrão estático uma vez por ponto de chamada e testa.
///
/// Cada expansão tem o próprio `OnceLock`, então padrões diferentes nunca
/// compartilham cache (mesmo padrão de `orchestration.rs`).
macro_rules! regex_matches {
    ($pattern:expr, $text:expr) => {{
        static RE: OnceLock<Option<Regex>> = OnceLock::new();
        RE.get_or_init(|| Regex::new($pattern).ok())
            .as_ref()
            .map(|regex| regex.is_match(&$text))
            .unwrap_or(false)
    }};
}

/// `normalizeText` do Node: minúsculas, sem acentos, espaços colapsados e trim.
///
/// `calmon_storage::normalize_cache_text` é exatamente essa cadeia.
fn normalize_rule_text(value: &str) -> String {
    normalize_cache_text(value)
}

/// `cleanRuleText`: redige segredos, corta em 4 000 unidades UTF-16 e apara.
fn clean_rule_text(rule_text: &str) -> String {
    let redacted = redact_secrets(rule_text);
    slice_utf16(&redacted, MAX_RULE_CHARS)
        .trim_matches(is_js_whitespace)
        .to_owned()
}

/// `resolveAllowedAppLaunch(query).allowed ? target : None`.
fn resolve_app_target(query: &str) -> Option<String> {
    let resolved = crate::routes::assistant::resolve_allowed_app_launch(query);
    if resolved.get("allowed").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    resolved
        .get("target")
        .and_then(Value::as_str)
        .filter(|target| !target.is_empty())
        .map(str::to_owned)
}

/// `classifyAutomationAction(ruleText)`.
pub fn classify_automation_action(rule_text: &str) -> AutomationActionKind {
    let norm = normalize_rule_text(rule_text);
    if norm.is_empty() {
        return AutomationActionKind::Desconhecida;
    }

    if regex_matches!(LOCK_VERB, norm) && regex_matches!(LOCK_TARGET, norm) {
        return AutomationActionKind::Lock;
    }
    if regex_matches!(VOLUME_HINT, norm) {
        return AutomationActionKind::Volume;
    }
    // Só vira ação de app quando o alvo está na allowlist de lançamento seguro.
    if regex_matches!(OPEN_VERB, norm) && resolve_app_target(&norm).is_some() {
        return AutomationActionKind::App;
    }
    if regex_matches!(MEDIA_HINT, norm) {
        return AutomationActionKind::Midia;
    }
    if regex_matches!(REMINDER_HINT, norm) {
        return AutomationActionKind::Lembrete;
    }
    if regex_matches!(TASK_HINT, norm) {
        return AutomationActionKind::Tarefa;
    }
    if regex_matches!(NOTE_HINT, norm) {
        return AutomationActionKind::Nota;
    }
    if regex_matches!(MEMORY_HINT, norm) {
        return AutomationActionKind::Memoria;
    }
    if regex_matches!(SUMMARY_HINT, norm) {
        return AutomationActionKind::Resumo;
    }
    AutomationActionKind::Desconhecida
}

/// `extractAutomationVolumeDirection(ruleText)`.
pub fn extract_automation_volume_direction(rule_text: &str) -> VolumeDirection {
    let norm = normalize_rule_text(rule_text);
    if regex_matches!(VOLUME_MUTE, norm) {
        return VolumeDirection::Mute;
    }
    if regex_matches!(VOLUME_DOWN, norm) {
        return VolumeDirection::Down;
    }
    if regex_matches!(VOLUME_UP, norm) {
        return VolumeDirection::Up;
    }
    VolumeDirection::Mute
}

/// `extractAutomationMediaKey(ruleText)`.
pub fn extract_automation_media_key(rule_text: &str) -> MediaKey {
    let norm = normalize_rule_text(rule_text);
    if regex_matches!(MEDIA_NEXT, norm) {
        return MediaKey::Next;
    }
    if regex_matches!(MEDIA_PREV, norm) {
        return MediaKey::Prev;
    }
    MediaKey::PlayPause
}

// ---------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------

/// `String(userId || 'admin').slice(0, 64)`.
fn owner_user_id(user_id: &str) -> String {
    let base = if user_id.is_empty() {
        DEFAULT_OWNER_USER_ID
    } else {
        user_id
    };
    slice_utf16(base, OWNER_USER_ID_MAX_CHARS)
}

/// `now.toLocaleDateString('pt-BR')` em UTC (`dd/mm/aaaa`).
fn date_pt_br(now_ms: i64) -> String {
    let iso = format_iso_ms(now_ms);
    match (iso.get(0..4), iso.get(5..7), iso.get(8..10)) {
        (Some(year), Some(month), Some(day)) => format!("{day}/{month}/{year}"),
        _ => String::new(),
    }
}

/// `buildDailySummary(db, userId, now)`.
///
/// Cada contagem é protegida por `try/catch` no Node: erro vira 0.
fn build_daily_summary(deps: &dyn AutomationExecutorDeps, user_id: &str, now_ms: i64) -> String {
    let approved = deps.count_approved_automations(user_id).unwrap_or(0);
    let pending_outbox = deps.count_pending_outbox(user_id).unwrap_or(0);
    let pending_queue = deps.count_pending_offline_queue(user_id).unwrap_or(0);
    format!(
        "Resumo de {}: {approved} automação(ões) ativa(s), {pending_outbox} ação(ões) de dispositivo pendente(s) e {pending_queue} item(ns) na fila offline.",
        date_pt_br(now_ms)
    )
}

/// Enfileira uma ação de dados na fila offline e monta o resultado.
fn enqueue_data_action(
    deps: &mut dyn AutomationExecutorDeps,
    user_id: &str,
    automation_id: &str,
    rule_text: &str,
    now_iso: &str,
    action_kind: AutomationActionKind,
    entity_type: OfflineEntityType,
    summary_pt: &str,
) -> Result<AutomationExecutionResult, AutomationExecutorError> {
    let payload = json!({
        "text": rule_text,
        "source": "automation",
        "automationId": automation_id,
        "executedAt": now_iso,
    });
    deps.enqueue_offline_action(user_id, entity_type, &payload)?;
    Ok(AutomationExecutionResult {
        status: AutomationRunStatus::Executed,
        action_kind,
        summary_pt: summary_pt.to_owned(),
        outbox_id: None,
        payload: None,
    })
}

/// Grava a ação de dispositivo no outbox e monta o resultado.
fn queue_device_action(
    deps: &mut dyn AutomationExecutorDeps,
    user_id: &str,
    automation_id: &str,
    now_iso: &str,
    action_kind: AutomationActionKind,
    payload: AutomationOutboxPayload,
    summary_pt: String,
) -> Result<AutomationExecutionResult, AutomationExecutorError> {
    let outbox_id = deps.insert_outbox_item(OutboxInsert {
        user_id,
        automation_id,
        action_kind,
        payload: &payload,
        now_iso,
    })?;
    Ok(AutomationExecutionResult {
        status: AutomationRunStatus::QueuedForClient,
        action_kind,
        summary_pt,
        outbox_id: Some(outbox_id),
        payload: Some(payload),
    })
}

/// `executeAutomationRule(db, deps, input)`.
///
/// Puro em relação a rede: nenhuma chamada externa e nenhum shell. Ações de
/// dispositivo vão para a outbox via [`AutomationExecutorDeps`].
pub fn execute_automation_rule(
    deps: &mut dyn AutomationExecutorDeps,
    clock: &dyn Clock,
    input: ExecuteAutomationInput<'_>,
) -> Result<AutomationExecutionResult, AutomationExecutorError> {
    let now_ms = input.now_ms.unwrap_or_else(|| clock.now_ms());
    let now_iso = format_iso_ms(now_ms);
    let user_id = owner_user_id(input.user_id);
    let automation_id = slice_utf16(input.automation_id, AUTOMATION_ID_MAX_CHARS);
    let rule_text = clean_rule_text(input.rule_text);
    let action_kind = classify_automation_action(&rule_text);

    if rule_text.is_empty() {
        return Ok(AutomationExecutionResult::skipped(
            AutomationActionKind::Desconhecida,
            "Automação sem texto de ação; nada foi executado.",
        ));
    }

    match action_kind {
        AutomationActionKind::Lembrete => enqueue_data_action(
            deps,
            &user_id,
            &automation_id,
            &rule_text,
            &now_iso,
            action_kind,
            OfflineEntityType::Lembrete,
            "Lembrete registrado na sua fila local.",
        ),
        AutomationActionKind::Tarefa => enqueue_data_action(
            deps,
            &user_id,
            &automation_id,
            &rule_text,
            &now_iso,
            action_kind,
            OfflineEntityType::Tarefa,
            "Tarefa criada na sua fila local.",
        ),
        AutomationActionKind::Nota => enqueue_data_action(
            deps,
            &user_id,
            &automation_id,
            &rule_text,
            &now_iso,
            action_kind,
            OfflineEntityType::Nota,
            "Nota salva na sua fila local.",
        ),
        AutomationActionKind::Memoria => enqueue_data_action(
            deps,
            &user_id,
            &automation_id,
            &rule_text,
            &now_iso,
            action_kind,
            OfflineEntityType::Memoria,
            "Informação guardada na memória local.",
        ),
        AutomationActionKind::Resumo => Ok(AutomationExecutionResult {
            status: AutomationRunStatus::Executed,
            action_kind,
            summary_pt: build_daily_summary(deps, &user_id, now_ms),
            outbox_id: None,
            payload: None,
        }),
        AutomationActionKind::Volume => {
            let direction = extract_automation_volume_direction(&rule_text);
            queue_device_action(
                deps,
                &user_id,
                &automation_id,
                &now_iso,
                action_kind,
                AutomationOutboxPayload::Volume { direction },
                format!(
                    "Controle de volume ({}) enfileirado para o dispositivo.",
                    direction.as_str()
                ),
            )
        }
        AutomationActionKind::Midia => {
            let key = extract_automation_media_key(&rule_text);
            queue_device_action(
                deps,
                &user_id,
                &automation_id,
                &now_iso,
                action_kind,
                AutomationOutboxPayload::MediaKey { key },
                format!(
                    "Comando de mídia ({}) enfileirado para o dispositivo.",
                    key.as_str()
                ),
            )
        }
        AutomationActionKind::Lock => queue_device_action(
            deps,
            &user_id,
            &automation_id,
            &now_iso,
            action_kind,
            AutomationOutboxPayload::LockWorkstation,
            "Bloqueio do computador enfileirado para o dispositivo.".to_owned(),
        ),
        AutomationActionKind::App => match resolve_app_target(&rule_text) {
            Some(target) => {
                let summary_pt =
                    format!("Abertura de \"{target}\" enfileirada para o dispositivo.");
                queue_device_action(
                    deps,
                    &user_id,
                    &automation_id,
                    &now_iso,
                    action_kind,
                    AutomationOutboxPayload::OpenApp { target },
                    summary_pt,
                )
            }
            None => Ok(AutomationExecutionResult::skipped(
                action_kind,
                "Aplicativo fora da lista segura; ação não executada.",
            )),
        },
        AutomationActionKind::Desconhecida => Ok(AutomationExecutionResult::skipped(
            AutomationActionKind::Desconhecida,
            "Ação não reconhecida pelo executor; nada foi executado.",
        )),
    }
}

/// `^aout_[A-Za-z0-9_-]{1,96}$` (o Node também faz `String(id || '')`).
fn is_valid_outbox_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("aout_") else {
        return false;
    };
    !rest.is_empty()
        && rest.len() <= 96
        && rest
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '-')
}

/// `ackAutomationOutboxItem(db, userId, id, status)`.
///
/// O id é validado antes de tocar no banco, e o status é o enum
/// [`OutboxAckStatus`]. Devolve `true` quando o item pendente foi atualizado.
pub fn ack_automation_outbox_item(
    deps: &mut dyn AutomationExecutorDeps,
    clock: &dyn Clock,
    user_id: &str,
    id: &str,
    status: OutboxAckStatus,
) -> Result<bool, AutomationExecutorError> {
    let owner = owner_user_id(user_id);
    if !is_valid_outbox_id(id) {
        return Ok(false);
    }
    deps.ack_outbox_item(&owner, id, status, &clock.now_iso())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::FixedClock;

    /// `2026-01-02T03:04:05.000Z`.
    const NOW_MS: i64 = 1_767_323_045_000;
    const NOW_ISO: &str = "2026-01-02T03:04:05.000Z";

    #[derive(Debug, Clone, PartialEq)]
    struct OfflineCall {
        user_id: String,
        entity_type: OfflineEntityType,
        payload: Value,
    }

    #[derive(Debug, Clone, PartialEq)]
    struct OutboxRow {
        id: String,
        user_id: String,
        automation_id: String,
        action_kind: AutomationActionKind,
        payload: AutomationOutboxPayload,
        now_iso: String,
    }

    #[derive(Debug, Clone, PartialEq)]
    struct AckCall {
        user_id: String,
        id: String,
        status: OutboxAckStatus,
        now_iso: String,
    }

    /// Dublê em memória da trait, com contadores e falhas controláveis.
    #[derive(Debug, Default)]
    struct FakeDeps {
        offline_calls: Vec<OfflineCall>,
        outbox_rows: Vec<OutboxRow>,
        next_outbox: u32,
        approved_automations: u64,
        pending_outbox: u64,
        pending_offline_queue: u64,
        count_error: bool,
        enqueue_error: bool,
        ack_calls: Vec<AckCall>,
        ack_changed: bool,
    }

    impl AutomationExecutorDeps for FakeDeps {
        fn enqueue_offline_action(
            &mut self,
            user_id: &str,
            entity_type: OfflineEntityType,
            payload: &Value,
        ) -> Result<(), AutomationExecutorError> {
            if self.enqueue_error {
                return Err(AutomationExecutorError::new("fila offline indisponível"));
            }
            self.offline_calls.push(OfflineCall {
                user_id: user_id.to_owned(),
                entity_type,
                payload: payload.clone(),
            });
            Ok(())
        }

        fn insert_outbox_item(
            &mut self,
            item: OutboxInsert<'_>,
        ) -> Result<String, AutomationExecutorError> {
            self.next_outbox += 1;
            let id = format!("aout_teste_{}", self.next_outbox);
            self.outbox_rows.push(OutboxRow {
                id: id.clone(),
                user_id: item.user_id.to_owned(),
                automation_id: item.automation_id.to_owned(),
                action_kind: item.action_kind,
                payload: item.payload.clone(),
                now_iso: item.now_iso.to_owned(),
            });
            Ok(id)
        }

        fn count_approved_automations(
            &self,
            _user_id: &str,
        ) -> Result<u64, AutomationExecutorError> {
            if self.count_error {
                Err(AutomationExecutorError::new("tabela indisponível"))
            } else {
                Ok(self.approved_automations)
            }
        }

        fn count_pending_outbox(&self, _user_id: &str) -> Result<u64, AutomationExecutorError> {
            if self.count_error {
                Err(AutomationExecutorError::new("tabela indisponível"))
            } else {
                Ok(self.pending_outbox)
            }
        }

        fn count_pending_offline_queue(
            &self,
            _user_id: &str,
        ) -> Result<u64, AutomationExecutorError> {
            if self.count_error {
                Err(AutomationExecutorError::new("tabela indisponível"))
            } else {
                Ok(self.pending_offline_queue)
            }
        }

        fn ack_outbox_item(
            &mut self,
            user_id: &str,
            id: &str,
            status: OutboxAckStatus,
            now_iso: &str,
        ) -> Result<bool, AutomationExecutorError> {
            self.ack_calls.push(AckCall {
                user_id: user_id.to_owned(),
                id: id.to_owned(),
                status,
                now_iso: now_iso.to_owned(),
            });
            Ok(self.ack_changed)
        }
    }

    fn run_rule(rule: &str, deps: &mut FakeDeps) -> AutomationExecutionResult {
        run_rule_with_now(rule, deps, None)
    }

    fn run_rule_with_now(
        rule: &str,
        deps: &mut FakeDeps,
        now_ms: Option<i64>,
    ) -> AutomationExecutionResult {
        let clock = FixedClock::new(NOW_MS);
        execute_automation_rule(
            deps,
            &clock,
            ExecuteAutomationInput {
                automation_id: "auto-1",
                user_id: "ana",
                rule_text: rule,
                now_ms,
            },
        )
        .expect("execução sem erro")
    }

    #[test]
    fn classifica_tipos_de_acao_e_precedencia() {
        let cases = [
            ("bloquear o computador", AutomationActionKind::Lock),
            ("bloqueie a tela do windows", AutomationActionKind::Lock),
            ("abaixar o volume", AutomationActionKind::Volume),
            ("aumentar o som", AutomationActionKind::Volume),
            ("silenciar", AutomationActionKind::Volume),
            ("abrir calculadora", AutomationActionKind::App),
            ("abre o spotify", AutomationActionKind::App),
            ("abrir navegador", AutomationActionKind::App),
            ("tocar música", AutomationActionKind::Midia),
            ("pausar a playlist", AutomationActionKind::Midia),
            ("me lembre de comprar pão", AutomationActionKind::Lembrete),
            ("adicionar tarefa na lista", AutomationActionKind::Tarefa),
            ("anote isso", AutomationActionKind::Nota),
            ("memorize isso", AutomationActionKind::Memoria),
            ("resumo do dia", AutomationActionKind::Resumo),
            ("qualquer coisa", AutomationActionKind::Desconhecida),
            ("", AutomationActionKind::Desconhecida),
            // Caixa e acentos são normalizados antes das regras.
            ("ABRIR CALCULADORA", AutomationActionKind::App),
            ("MEmorize ISSO", AutomationActionKind::Memoria),
            // Precedência do Node: lock antes de volume.
            ("bloquear o volume do pc", AutomationActionKind::Lock),
            // `abrir` sem alvo na allowlist não vira ação de app.
            (
                "abrir um programa qualquer",
                AutomationActionKind::Desconhecida,
            ),
        ];
        for (rule, expected) in cases {
            assert_eq!(
                classify_automation_action(rule),
                expected,
                "regra: {rule:?}"
            );
        }
    }

    #[test]
    fn extrai_direcao_de_volume() {
        assert_eq!(
            extract_automation_volume_direction("silenciar o som"),
            VolumeDirection::Mute
        );
        assert_eq!(
            extract_automation_volume_direction("mutar"),
            VolumeDirection::Mute
        );
        assert_eq!(
            extract_automation_volume_direction("abaixar o volume"),
            VolumeDirection::Down
        );
        assert_eq!(
            extract_automation_volume_direction("diminuir o som"),
            VolumeDirection::Down
        );
        assert_eq!(
            extract_automation_volume_direction("aumentar o volume"),
            VolumeDirection::Up
        );
        assert_eq!(
            extract_automation_volume_direction("subir o som"),
            VolumeDirection::Up
        );
        assert_eq!(
            extract_automation_volume_direction("mais alto"),
            VolumeDirection::Up
        );
        assert_eq!(
            extract_automation_volume_direction("volume"),
            VolumeDirection::Mute
        );
        // Precedência: silenciar vence abaixar.
        assert_eq!(
            extract_automation_volume_direction("silenciar e abaixar"),
            VolumeDirection::Mute
        );
    }

    #[test]
    fn extrai_tecla_de_midia() {
        assert_eq!(extract_automation_media_key("próxima música"), MediaKey::Next);
        assert_eq!(extract_automation_media_key("pular faixa"), MediaKey::Next);
        assert_eq!(extract_automation_media_key("avançar"), MediaKey::Next);
        assert_eq!(extract_automation_media_key("faixa anterior"), MediaKey::Prev);
        assert_eq!(extract_automation_media_key("voltar"), MediaKey::Prev);
        assert_eq!(
            extract_automation_media_key("tocar música"),
            MediaKey::PlayPause
        );
        assert_eq!(extract_automation_media_key("pausar"), MediaKey::PlayPause);
    }

    #[test]
    fn executa_acoes_de_dados_na_fila_offline() {
        let cases = [
            (
                "lembrar de beber água",
                OfflineEntityType::Lembrete,
                "Lembrete registrado na sua fila local.",
            ),
            (
                "adicionar tarefa comprar pão",
                OfflineEntityType::Tarefa,
                "Tarefa criada na sua fila local.",
            ),
            (
                "anotar ideia",
                OfflineEntityType::Nota,
                "Nota salva na sua fila local.",
            ),
            (
                "memorize o código 42",
                OfflineEntityType::Memoria,
                "Informação guardada na memória local.",
            ),
        ];
        for (rule, entity_type, summary) in cases {
            let mut deps = FakeDeps::default();
            let result = run_rule(rule, &mut deps);
            assert_eq!(result.status, AutomationRunStatus::Executed);
            assert_eq!(result.summary_pt, summary);
            assert_eq!(result.outbox_id, None);
            assert_eq!(result.payload, None);
            assert_eq!(deps.offline_calls.len(), 1);
            let call = &deps.offline_calls[0];
            assert_eq!(call.user_id, "ana");
            assert_eq!(call.entity_type, entity_type);
            assert_eq!(
                call.payload,
                json!({
                    "text": rule,
                    "source": "automation",
                    "automationId": "auto-1",
                    "executedAt": NOW_ISO,
                })
            );
            assert!(deps.outbox_rows.is_empty());
        }
    }

    #[test]
    fn resumo_conta_aprovadas_outbox_e_fila_offline() {
        let mut deps = FakeDeps {
            approved_automations: 2,
            pending_outbox: 3,
            pending_offline_queue: 4,
            ..FakeDeps::default()
        };
        let result = run_rule("me dê um resumo do dia", &mut deps);
        assert_eq!(result.status, AutomationRunStatus::Executed);
        assert_eq!(result.action_kind, AutomationActionKind::Resumo);
        assert_eq!(
            result.summary_pt,
            "Resumo de 02/01/2026: 2 automação(ões) ativa(s), 3 ação(ões) de dispositivo pendente(s) e 4 item(ns) na fila offline."
        );
        assert!(deps.offline_calls.is_empty());
        assert!(deps.outbox_rows.is_empty());
    }

    #[test]
    fn resumo_zera_contagens_que_falham() {
        let mut deps = FakeDeps {
            count_error: true,
            ..FakeDeps::default()
        };
        let result = run_rule("resumo", &mut deps);
        assert_eq!(
            result.summary_pt,
            "Resumo de 02/01/2026: 0 automação(ões) ativa(s), 0 ação(ões) de dispositivo pendente(s) e 0 item(ns) na fila offline."
        );
    }

    #[test]
    fn enfileira_volume_no_outbox() {
        let mut deps = FakeDeps::default();
        let result = run_rule("abaixar o volume", &mut deps);
        assert_eq!(result.status, AutomationRunStatus::QueuedForClient);
        assert_eq!(result.action_kind, AutomationActionKind::Volume);
        assert_eq!(result.outbox_id.as_deref(), Some("aout_teste_1"));
        assert_eq!(
            result.summary_pt,
            "Controle de volume (down) enfileirado para o dispositivo."
        );
        assert_eq!(
            serde_json::to_value(result.payload.unwrap()).unwrap(),
            json!({ "type": "volume", "direction": "down" })
        );
        assert_eq!(
            deps.outbox_rows[0],
            OutboxRow {
                id: "aout_teste_1".to_owned(),
                user_id: "ana".to_owned(),
                automation_id: "auto-1".to_owned(),
                action_kind: AutomationActionKind::Volume,
                payload: AutomationOutboxPayload::Volume {
                    direction: VolumeDirection::Down,
                },
                now_iso: NOW_ISO.to_owned(),
            }
        );
    }

    #[test]
    fn enfileira_midia_bloqueio_e_app_no_outbox() {
        let mut deps = FakeDeps::default();

        let media = run_rule("próxima música", &mut deps);
        assert_eq!(media.action_kind, AutomationActionKind::Midia);
        assert_eq!(
            media.summary_pt,
            "Comando de mídia (next) enfileirado para o dispositivo."
        );
        assert_eq!(
            serde_json::to_value(media.payload.unwrap()).unwrap(),
            json!({ "type": "mediaKey", "key": "next" })
        );

        let lock = run_rule("bloquear o computador", &mut deps);
        assert_eq!(lock.action_kind, AutomationActionKind::Lock);
        assert_eq!(
            lock.summary_pt,
            "Bloqueio do computador enfileirado para o dispositivo."
        );
        assert_eq!(
            serde_json::to_value(lock.payload.unwrap()).unwrap(),
            json!({ "type": "lockWorkstation" })
        );

        let app = run_rule("abrir calculadora", &mut deps);
        assert_eq!(app.action_kind, AutomationActionKind::App);
        assert_eq!(
            app.summary_pt,
            "Abertura de \"calc.exe\" enfileirada para o dispositivo."
        );
        assert_eq!(
            serde_json::to_value(app.payload.unwrap()).unwrap(),
            json!({ "type": "openApp", "target": "calc.exe" })
        );

        // Ids incrementais do dublê, na ordem das ações.
        assert_eq!(deps.outbox_rows.len(), 3);
        assert_eq!(deps.outbox_rows[0].id, "aout_teste_1");
        assert_eq!(deps.outbox_rows[1].id, "aout_teste_2");
        assert_eq!(deps.outbox_rows[2].id, "aout_teste_3");
    }

    #[test]
    fn alvo_de_app_usa_a_allowlist_compartilhada() {
        assert_eq!(
            resolve_app_target("abrir calculadora").as_deref(),
            Some("calc.exe")
        );
        assert_eq!(
            resolve_app_target("abrir bloco de notas").as_deref(),
            Some("notepad.exe")
        );
        assert_eq!(resolve_app_target("abrir vscode").as_deref(), Some("code"));
        assert_eq!(resolve_app_target("abrir programa xyz"), None);
    }

    #[test]
    fn regra_vazia_ou_so_espacos_e_ignorada() {
        for rule in ["", "   ", "\t\n"] {
            let mut deps = FakeDeps::default();
            let result = run_rule(rule, &mut deps);
            assert_eq!(result.status, AutomationRunStatus::Skipped);
            assert_eq!(result.action_kind, AutomationActionKind::Desconhecida);
            assert_eq!(
                result.summary_pt,
                "Automação sem texto de ação; nada foi executado."
            );
            assert!(deps.offline_calls.is_empty());
            assert!(deps.outbox_rows.is_empty());
        }
    }

    #[test]
    fn acao_desconhecida_e_ignorada() {
        let mut deps = FakeDeps::default();
        let result = run_rule("fazer café", &mut deps);
        assert_eq!(result.status, AutomationRunStatus::Skipped);
        assert_eq!(result.action_kind, AutomationActionKind::Desconhecida);
        assert_eq!(
            result.summary_pt,
            "Ação não reconhecida pelo executor; nada foi executado."
        );
        assert!(deps.offline_calls.is_empty());
        assert!(deps.outbox_rows.is_empty());
    }

    #[test]
    fn regra_e_redigida_e_cortada_em_4000() {
        let mut deps = FakeDeps::default();
        let result = run_rule("lembrar api_key=supersecret123", &mut deps);
        assert_eq!(result.action_kind, AutomationActionKind::Lembrete);
        assert_eq!(
            deps.offline_calls[0].payload["text"],
            json!("lembrar api_key=[REDACTED]")
        );

        let long = format!("lembrar {}", "a".repeat(MAX_RULE_CHARS + 100));
        let mut deps = FakeDeps::default();
        run_rule(&long, &mut deps);
        let text = deps.offline_calls[0].payload["text"]
            .as_str()
            .expect("texto da regra");
        assert_eq!(text.chars().count(), MAX_RULE_CHARS);
    }

    #[test]
    fn resultado_serializa_no_formato_do_node() {
        let mut deps = FakeDeps::default();
        let executed = run_rule("anotar", &mut deps);
        assert_eq!(
            serde_json::to_value(&executed).unwrap(),
            json!({
                "status": "executed",
                "actionKind": "nota",
                "summaryPt": "Nota salva na sua fila local.",
            })
        );

        let mut deps = FakeDeps::default();
        let queued = run_rule("bloquear o computador", &mut deps);
        assert_eq!(
            serde_json::to_value(&queued).unwrap(),
            json!({
                "status": "queued_for_client",
                "actionKind": "lock",
                "summaryPt": "Bloqueio do computador enfileirado para o dispositivo.",
                "outboxId": "aout_teste_1",
                "payload": { "type": "lockWorkstation" },
            })
        );
    }

    #[test]
    fn now_explicito_e_cortes_de_dono_e_automacao() {
        let mut deps = FakeDeps::default();
        let clock = FixedClock::new(NOW_MS);
        let long_owner = "u".repeat(70);
        let long_automation = "a".repeat(130);
        let result = execute_automation_rule(
            &mut deps,
            &clock,
            ExecuteAutomationInput {
                automation_id: &long_automation,
                user_id: &long_owner,
                rule_text: "anotar",
                now_ms: Some(0),
            },
        )
        .unwrap();
        assert_eq!(result.status, AutomationRunStatus::Executed);
        let call = &deps.offline_calls[0];
        assert_eq!(call.user_id.chars().count(), OWNER_USER_ID_MAX_CHARS);
        assert_eq!(
            call.payload["automationId"],
            json!("a".repeat(AUTOMATION_ID_MAX_CHARS))
        );
        assert_eq!(
            call.payload["executedAt"],
            json!("1970-01-01T00:00:00.000Z")
        );
    }

    #[test]
    fn dono_vazio_vira_admin() {
        let mut deps = FakeDeps::default();
        let clock = FixedClock::new(NOW_MS);
        execute_automation_rule(
            &mut deps,
            &clock,
            ExecuteAutomationInput {
                automation_id: "",
                user_id: "",
                rule_text: "anotar",
                now_ms: None,
            },
        )
        .unwrap();
        assert_eq!(deps.offline_calls[0].user_id, "admin");
        assert_eq!(deps.offline_calls[0].payload["automationId"], json!(""));
    }

    #[test]
    fn erro_do_banco_chega_a_rota() {
        let mut deps = FakeDeps {
            enqueue_error: true,
            ..FakeDeps::default()
        };
        let clock = FixedClock::new(NOW_MS);
        let error = execute_automation_rule(
            &mut deps,
            &clock,
            ExecuteAutomationInput {
                automation_id: "auto-1",
                user_id: "ana",
                rule_text: "lembrar de beber água",
                now_ms: None,
            },
        )
        .unwrap_err();
        assert_eq!(error.message(), "fila offline indisponível");
        assert_eq!(error.to_string(), "fila offline indisponível");
    }

    #[test]
    fn ack_valida_id_e_normaliza_dono() {
        let clock = FixedClock::new(NOW_MS);
        let mut deps = FakeDeps {
            ack_changed: true,
            ..FakeDeps::default()
        };
        assert!(ack_automation_outbox_item(
            &mut deps,
            &clock,
            "ana",
            "aout_abc-1_2",
            OutboxAckStatus::Acked
        )
        .unwrap());
        assert_eq!(
            deps.ack_calls,
            vec![AckCall {
                user_id: "ana".to_owned(),
                id: "aout_abc-1_2".to_owned(),
                status: OutboxAckStatus::Acked,
                now_iso: NOW_ISO.to_owned(),
            }]
        );

        // Ids inválidos não chegam ao banco.
        let too_long = format!("aout_{}", "a".repeat(97));
        for bad in ["", "abc", "aout_", "aout_emoji😀", too_long.as_str()] {
            let mut deps = FakeDeps::default();
            assert!(!ack_automation_outbox_item(
                &mut deps,
                &clock,
                "ana",
                bad,
                OutboxAckStatus::Delivered
            )
            .unwrap());
            assert!(deps.ack_calls.is_empty(), "id inválido aceito: {bad:?}");
        }

        // Dono vazio vira admin; dono longo é cortado em 64.
        let mut deps = FakeDeps::default();
        ack_automation_outbox_item(
            &mut deps,
            &clock,
            "",
            "aout_x",
            OutboxAckStatus::Delivered,
        )
        .unwrap();
        let long_owner = "u".repeat(70);
        ack_automation_outbox_item(
            &mut deps,
            &clock,
            &long_owner,
            "aout_x",
            OutboxAckStatus::Failed,
        )
        .unwrap();
        assert_eq!(deps.ack_calls[0].user_id, "admin");
        assert_eq!(
            deps.ack_calls[1].user_id.chars().count(),
            OWNER_USER_ID_MAX_CHARS
        );
        // O dublê devolve `ack_changed = false` por padrão.
        assert!(!ack_automation_outbox_item(
            &mut deps,
            &clock,
            "ana",
            "aout_x",
            OutboxAckStatus::Acked
        )
        .unwrap());
    }
}
