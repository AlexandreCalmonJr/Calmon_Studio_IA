//! Ponte entre o Modo Assistente e o Control Plane + catálogo de agentes.
//!
//! Porte de `server/control-plane/assistantBridge.ts`. O assistente usa o
//! MESMO plano multiagente do Chat ([`crate::control_plane::orchestration`]) e
//! o MESMO registro de comandos ([`crate::control_plane::commands`]), e executa
//! comandos de Studio pelo gateway ([`crate::control_plane::gateway`]), com
//! política, aprovação e undo.
//!
//! Cadeia portada:
//!
//! - [`build_assistant_orchestration`], [`summarize_orchestration`],
//!   [`orchestration_instruction`] e [`describe_output`] vêm de
//!   `assistantBridge.ts`;
//! - [`AssistantControlOutcome`] é o `AssistantControlOutcome` do Node;
//! - [`PendingIntent`]/[`PendingIntentStore`] vêm de `pendingIntentStore.ts`
//!   (TTL de 2 minutos, no máximo 2 tentativas);
//! - [`IdempotencyStore`] e [`stable_idempotency_key`] vêm de
//!   `idempotency.ts` (janela padrão de 2 s, teto de 500 chaves);
//! - [`try_handle_assistant_control_command`] encadeia tudo: casa a fala com o
//!   registry, respeita a rota `alexa_app` (`only_studio_navigation`), guarda a
//!   intenção pendente e executa pelo gateway com o [`ToolContext`] do turno.
//!
//! # Diferenças declaradas
//!
//! - O `pendingIntentStore` e o `idempotency.ts` do Node são `Map` globais em
//!   memória; aqui são [`PendingIntentStore`] e [`IdempotencyStore`] injetados
//!   por parâmetro, sem estado global e sem SQLite. O tempo (`now_ms`) entra
//!   por parâmetro no lugar de `Date.now()`.
//! - Sem `ctx`/gateway, a função devolve não tratado. O Node monta um contexto
//!   padrão somente leitura (`defaultContext`) quando nenhum é passado; esse
//!   fallback silencioso não existe aqui.
//! - O `req` do Express não participa da lógica (só é repassado ao contexto);
//!   por isso não existe na assinatura Rust.
//! - `resolveLatestReferences` lê `serverState`/`controlPlaneState` no Node;
//!   aqui o estado externo entra em [`LatestRefs`] (mesma função já portada em
//!   `commands.rs`).
//! - O catálogo de agentes (`serverState.agentsList`) entra por
//!   [`AssistantControlInput::agents`], como `ArgsContext` do registry.
//! - [`describe_output`] interpola valores ausentes como `undefined`/`null`
//!   (template literal do JS); números usam a formatação do ECMAScript.
//! - [`stable_idempotency_key`] ordena as chaves do objeto antes de serializar
//!   (o `serde_json` do workspace preserva a ordem de inserção); a ordem de
//!   ordenação é a de bytes do Rust e a do JS é UTF-16, idênticas para as
//!   chaves ASCII dos argumentos de comando.
//! - A projeção `result` mantém o [`ToolResult`] completo do gateway Rust
//!   (`capabilityId`, `undoId`, `approval`...), com a mesma serialização
//!   camelCase do Node.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use calmon_storage::js_truthy;

use crate::control_plane::commands::{
    command_help, match_commands, normalize_utterance, resolve_latest_refs, resolve_module_id,
    AgentRef, ArgsContext, CommandDefinition, LatestRefs,
};
use crate::control_plane::domains::studio_modules;
use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::hash::format_f64_js;
use crate::control_plane::orchestration::{
    plan_multi_agent_execution, MultiAgentPlan, PlanMultiAgentOptions,
};
use crate::control_plane::turn_context::TurnAgent;
use crate::control_plane::types::{ExecutionStatus, RiskLevel, ToolContext, ToolResult};

// ---------------------------------------------------------------------------
// Orquestração multiagente (assistantBridge.ts)
// ---------------------------------------------------------------------------

/// `buildAssistantOrchestration(prompt, assistantName, catalog)`.
///
/// Usa o mesmo [`plan_multi_agent_execution`] do Chat, com o catálogo de
/// agentes entrando por parâmetro (o `serverState.agentsList` do Node).
pub fn build_assistant_orchestration(
    prompt: &str,
    assistant_name: &str,
    catalog: &[TurnAgent],
) -> MultiAgentPlan {
    plan_multi_agent_execution(
        prompt,
        catalog,
        assistant_name,
        &PlanMultiAgentOptions::default(),
    )
}

/// Agente resumido do plano (`summarizeOrchestration().agents[]`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrchestrationSummaryAgent {
    /// Papel canônico.
    pub role: String,
    /// `proper_name || name`.
    pub name: String,
    /// Handle quando existir (o `undefined` do Node é omitido).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
}

/// Resumo do plano devolvido ao frontend (`summarizeOrchestration`).
///
/// `deliverable` é sempre presente, `null` quando não há entregável.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OrchestrationSummary {
    /// Nome do modo (`single`, `sequential`, `parallel`, `roundtable`,
    /// `deep_research`).
    pub mode: String,
    /// Resumo curto exibido no chat.
    pub summary: String,
    /// Especialistas invocados.
    pub agents: Vec<OrchestrationSummaryAgent>,
    /// Passos sugeridos.
    pub steps: Vec<String>,
    /// Entregável detectado (`pptx`/`pdf`/`png`) ou `null`.
    pub deliverable: Option<String>,
}

/// `summarizeOrchestration(plan)`.
pub fn summarize_orchestration(plan: &MultiAgentPlan) -> OrchestrationSummary {
    OrchestrationSummary {
        mode: plan.mode.as_str().to_owned(),
        summary: plan.summary.clone(),
        agents: plan
            .invoked_agents
            .iter()
            .map(|agent| OrchestrationSummaryAgent {
                role: agent.role.clone(),
                name: agent.display_name().to_owned(),
                handle: agent.handle.clone(),
            })
            .collect(),
        steps: plan.steps.clone(),
        deliverable: plan.deliverable.map(|kind| kind.as_str().to_owned()),
    }
}

/// Instrução curta anexada ao prompt do assistente para ele "saber" o plano.
pub fn orchestration_instruction(plan: &MultiAgentPlan) -> String {
    let agents = plan
        .invoked_agents
        .iter()
        .map(|agent| {
            let handle = agent
                .handle
                .as_deref()
                .filter(|handle| !handle.is_empty())
                .map(|handle| format!(", {handle}"))
                .unwrap_or_default();
            format!("{} ({}{})", agent.display_name(), agent.role, handle)
        })
        .collect::<Vec<_>>()
        .join("; ");
    [
        format!("Plano multi-agente atual: modo {}.", plan.mode.as_str()),
        format!("Especialistas disponíveis para este pedido: {agents}."),
        format!("Passos sugeridos: {}.", plan.steps.join(" → ")),
        "Delegue mentalmente ao especialista adequado e deixe claro quem respondeu quando fizer sentido. Não invente que executou ações de estúdio: quem executa é o Control Plane.".to_owned(),
    ]
    .join(" ")
}

// ---------------------------------------------------------------------------
// Descrição de saída (describeOutput)
// ---------------------------------------------------------------------------

/// `output?.<chave>` de um JSON possivelmente ausente.
fn field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value.and_then(|value| value.get(key))
}

/// `value?.<chave>` de um filho já opcional.
fn nested<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value.and_then(|value| value.get(key))
}

/// `String(value)` do JS para interpolação de template.
///
/// `None` é o `undefined` do Node; `null` vira `"null"`; arrays usam a
/// vírgula do `Array.prototype.toString`.
fn js_display(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_owned(),
        Some(Value::Null) => "null".to_owned(),
        Some(Value::Bool(flag)) => flag.to_string(),
        Some(Value::Number(number)) => number
            .as_f64()
            .map(format_f64_js)
            .unwrap_or_else(|| number.to_string()),
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| js_display(Some(item)))
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_owned(),
    }
}

/// Cadeia de `||`: o primeiro valor truthy, senão o fallback.
fn or_chain(values: &[Option<&Value>], fallback: &str) -> String {
    for value in values {
        if let Some(value) = value {
            if js_truthy(value) {
                return js_display(Some(value));
            }
        }
    }
    fallback.to_owned()
}

/// `value ?? fallback`: só `undefined`/`null` caem no fallback.
fn nullish_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        None | Some(Value::Null) => fallback.to_owned(),
        Some(value) => js_display(Some(value)),
    }
}

/// `array?.length` quando o valor é array (0 caso contrário).
fn array_len(value: Option<&Value>) -> usize {
    value.and_then(Value::as_array).map(Vec::len).unwrap_or(0)
}

/// `describeOutput(capabilityId, output)` do Node.
pub fn describe_output(capability_id: &str, output: Option<&Value>) -> String {
    match capability_id {
        "studio.navigation.open" | "studio.navigation.focus" => format!(
            "Abrindo {}.",
            or_chain(
                &[field(output, "label"), field(output, "active_module")],
                "o módulo"
            )
        ),
        "studio.navigation.close" => {
            if field(output, "closed").map(js_truthy).unwrap_or(false) {
                "Módulo fechado.".to_owned()
            } else {
                "Nenhum módulo estava aberto.".to_owned()
            }
        }
        "studio.navigation.back" => match field(output, "active_module") {
            Some(module) if js_truthy(module) => format!("Voltei para {}.", js_display(Some(module))),
            _ => "Voltei ao início do Studio.".to_owned(),
        },
        "studio.navigation.list" => format!(
            "Tenho {} módulos disponíveis. Diga \"abre\" e o nome do módulo.",
            array_len(field(output, "modules"))
        ),
        "studio.creative.generate_image" => format!(
            "Job de imagem criado ({}). Vou avisar quando a prévia estiver pronta.",
            js_display(field(output, "job_id"))
        ),
        "studio.creative.generate_video" => format!(
            "Job de vídeo criado ({}), custo estimado de US$ {}.",
            js_display(field(output, "job_id")),
            nullish_or(field(output, "estimated_cost_usd"), "0")
        ),
        "studio.creative.generate_music" => format!(
            "Job de áudio criado ({}).",
            js_display(field(output, "job_id"))
        ),
        "studio.creative.generate_slides" => format!(
            "Job de slides criado ({}).",
            js_display(field(output, "job_id"))
        ),
        "studio.creative.create_spreadsheet" => format!(
            "Planilha \"{}\" criada com {} linha(s).",
            js_display(field(output, "title")),
            nullish_or(field(output, "row_count"), "0")
        ),
        "studio.design.apply_tokens" => {
            "Tokens de design aplicados. Se quiser, peço a verificação de contraste.".to_owned()
        }
        "studio.design.check_contrast" => format!(
            "Contraste {}: {} em WCAG AA para texto normal.",
            js_display(field(output, "ratio")),
            if field(output, "aa_normal").map(js_truthy).unwrap_or(false) {
                "passa"
            } else {
                "não passa"
            }
        ),
        "studio.agents.create" => format!(
            "Agente {} criado em modo somente leitura. Peça para eu liberar ferramentas quando quiser.",
            or_chain(&[nested(field(output, "agent"), "proper_name")], "")
        ),
        "studio.agents.pause" => format!(
            "Agente {} pausado.",
            or_chain(&[field(output, "role")], "")
        ),
        "studio.agents.resume" => format!(
            "Agente {} retomado.",
            or_chain(&[field(output, "role")], "")
        ),
        "studio.agents.update_tools" => format!(
            "Ferramentas de {} atualizadas (versão {}).",
            or_chain(&[field(output, "role")], "agente"),
            nullish_or(field(output, "version"), "?")
        ),
        "studio.workflows.create" => format!(
            "Fluxo \"{}\" criado. Diga \"roda esse fluxo\" para testar.",
            or_chain(&[nested(field(output, "workflow"), "title")], "novo")
        ),
        "studio.workflows.run_now" => format!(
            "Fluxo executado: {}.",
            or_chain(&[nested(field(output, "run"), "summary")], "concluído")
        ),
        "studio.knowledge.save_memory" => format!(
            "Salvei \"{}\".",
            or_chain(&[field(output, "title")], "a memória")
        ),
        "studio.knowledge.search" => {
            let results = field(output, "results").and_then(Value::as_array);
            match results.filter(|items| !items.is_empty()) {
                Some(items) => format!(
                    "Encontrei {} resultado(s). O mais relevante: {}.",
                    items.len(),
                    js_display(items.first().and_then(|item| item.get("title")))
                ),
                None => "Não encontrei nada no conhecimento salvo.".to_owned(),
            }
        }
        "studio.media.play" => format!(
            "Tocando {}.",
            or_chain(&[field(output, "track")], "mídia")
        ),
        "studio.media.pause" => "Reprodução pausada.".to_owned(),
        "studio.media.set_voice" => format!(
            "Voz alterada para {}.",
            js_display(field(output, "voice"))
        ),
        "studio.media.read_cards" => {
            or_chain(&[field(output, "spoken_text")], "Nada para ler.")
        }
        "live.open" => format!(
            "Modo Live ativo. Sessão {}. Pode falar que eu interrompo quando você começar.",
            or_chain(&[nested(field(output, "session"), "id")], "")
        ),
        "live.close" => "Modo Live encerrado.".to_owned(),
        "live.set_mode" => format!(
            "Modo {}.",
            or_chain(&[nested(field(output, "session"), "mode")], "ajustado")
        ),
        "proactivity.snooze" => format!(
            "Sugestões silenciadas até {}.",
            or_chain(&[field(output, "snoozed_until")], "o horário definido")
        ),
        "studio.governance.pending_approvals" => {
            let approvals = array_len(field(output, "approvals"));
            if approvals > 0 {
                format!("Há {approvals} aprovação(ões) pendente(s).")
            } else {
                "Nenhuma aprovação pendente.".to_owned()
            }
        }
        "cost.read" => format!(
            "Custo estimado: US$ {}. Restam US$ {} do orçamento.",
            nullish_or(field(output, "estimatedUsd"), "0"),
            nullish_or(field(output, "remainingUsd"), "0")
        ),
        "metrics.read" => {
            let budget = match field(output, "budgetExceeded") {
                Some(value) if js_truthy(value) => format!(
                    "; {} execução(ões) fora do orçamento.",
                    js_display(Some(value))
                ),
                _ => "; orçamentos respeitados.".to_owned(),
            };
            format!(
                "Latência p50 {}ms, p95 {}ms, {} falha(s){}",
                nullish_or(field(output, "p50Ms"), "0"),
                nullish_or(field(output, "p95Ms"), "0"),
                nullish_or(field(output, "failures"), "0"),
                budget
            )
        }
        "studio.system.kill_switch" => {
            if field(output, "kill_switch_active")
                .map(js_truthy)
                .unwrap_or(false)
            {
                "Kill switch ativado. Tudo parado.".to_owned()
            } else {
                "Kill switch desativado.".to_owned()
            }
        }
        "studio.system.undo" => {
            if field(output, "ok").map(js_truthy).unwrap_or(false) {
                format!(
                    "Desfeito: {}.",
                    or_chain(&[nested(field(output, "entry"), "label")], "última ação")
                )
            } else {
                format!(
                    "Nada para desfazer ({}).",
                    or_chain(&[field(output, "error")], "ledger vazio")
                )
            }
        }
        _ => format!("Feito: {capability_id}."),
    }
}

// ---------------------------------------------------------------------------
// Intenção pendente (pendingIntentStore.ts)
// ---------------------------------------------------------------------------

/// TTL da intenção pendente (`TTL_MS` de `pendingIntentStore.ts`).
pub const PENDING_INTENT_TTL_MS: i64 = 2 * 60_000;
/// Tentativas antes de desistir (`MAX_ATTEMPTS`).
pub const PENDING_INTENT_MAX_ATTEMPTS: u32 = 2;

/// Intenção pendente por sessão (`PendingIntentState` do Node).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PendingIntent {
    /// Dono da intenção.
    pub user_id: String,
    /// Sessão (`default` quando vazia).
    pub session_id: String,
    /// Comando aguardando o slot.
    pub command_id: String,
    /// Capacidade do comando.
    pub capability_id: String,
    /// Título do comando.
    pub title: String,
    /// Nome do slot faltante (ex.: `module`).
    pub slot: String,
    /// Argumentos já extraídos.
    pub args: Value,
    /// Pergunta exibida ao usuário.
    pub question_pt: String,
    /// Opções sugeridas.
    pub options: Vec<String>,
    /// Instante de criação (ms).
    pub created_at: i64,
    /// Instante da última atualização (ms).
    pub updated_at: i64,
    /// Tentativas já feitas.
    pub attempts: u32,
}

/// `${userId || 'anon'}:${sessionId || 'default'}` do Node.
fn session_key(user_id: &str, session_id: &str) -> String {
    let user = if user_id.is_empty() { "anon" } else { user_id };
    let session = if session_id.is_empty() {
        "default"
    } else {
        session_id
    };
    format!("{user}:{session}")
}

/// `Map` de intenções pendentes, injetado (sem estado global).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PendingIntentStore {
    records: Vec<PendingIntent>,
}

impl PendingIntentStore {
    /// Store vazio.
    pub fn new() -> Self {
        Self::default()
    }

    /// Substitui o registro da sessão e preenche timestamps/tentativas
    /// (`setPendingIntent`).
    pub fn set(&mut self, mut record: PendingIntent, now_ms: i64) -> PendingIntent {
        record.created_at = now_ms;
        record.updated_at = now_ms;
        record.attempts = 0;
        self.replace(record.clone());
        record
    }

    /// Registro da sessão, descartando o expirado pelo TTL (`getPendingIntent`).
    pub fn get(&mut self, user_id: &str, session_id: &str, now_ms: i64) -> Option<PendingIntent> {
        let key = session_key(user_id, session_id);
        let index = self
            .records
            .iter()
            .position(|record| session_key(&record.user_id, &record.session_id) == key)?;
        if now_ms - self.records[index].updated_at > PENDING_INTENT_TTL_MS {
            self.records.remove(index);
            return None;
        }
        Some(self.records[index].clone())
    }

    /// Incrementa as tentativas e renova o `updatedAt` (`touchPendingIntent`).
    pub fn touch(&mut self, mut record: PendingIntent, now_ms: i64) -> PendingIntent {
        record.attempts += 1;
        record.updated_at = now_ms;
        self.replace(record.clone());
        record
    }

    /// Remove a intenção da sessão (`clearPendingIntent`).
    pub fn clear(&mut self, user_id: &str, session_id: &str) -> bool {
        let key = session_key(user_id, session_id);
        let before = self.records.len();
        self.records
            .retain(|record| session_key(&record.user_id, &record.session_id) != key);
        self.records.len() != before
    }

    /// Esvazia o store (`resetPendingIntents`).
    pub fn reset(&mut self) {
        self.records.clear();
    }

    /// `pendingIntentExpired(record)`.
    pub fn expired(&self, record: &PendingIntent, now_ms: i64) -> bool {
        now_ms - record.updated_at > PENDING_INTENT_TTL_MS
            || record.attempts >= PENDING_INTENT_MAX_ATTEMPTS
    }

    /// Quantidade de registros guardados.
    pub fn len(&self) -> usize {
        self.records.len()
    }

    /// `true` quando não há registros.
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    fn replace(&mut self, record: PendingIntent) {
        let key = session_key(&record.user_id, &record.session_id);
        match self
            .records
            .iter_mut()
            .find(|known| session_key(&known.user_id, &known.session_id) == key)
        {
            Some(known) => *known = record,
            None => self.records.push(record),
        }
    }
}

/// `matchPendingOption(options, text)`: opção exata ou a única parcial.
pub fn match_pending_option(options: &[String], text: &str) -> Option<String> {
    let norm = normalize_utterance(text);
    if norm.is_empty() {
        return None;
    }
    if let Some(exact) = options
        .iter()
        .find(|option| normalize_utterance(option) == norm)
    {
        return Some(exact.clone());
    }
    let partial: Vec<&String> = options
        .iter()
        .filter(|option| {
            let option_norm = normalize_utterance(option);
            option_norm.contains(&norm) || norm.contains(&option_norm)
        })
        .collect();
    if partial.len() == 1 {
        Some(partial[0].clone())
    } else {
        None
    }
}

/// `resolvePendingValue(record, text)`.
pub fn resolve_pending_value(record: &PendingIntent, text: &str) -> Option<String> {
    let raw = text.trim();
    if raw.is_empty() {
        return None;
    }
    if record.slot == "module" {
        resolve_module_id(raw).or_else(|| match_pending_option(&record.options, raw))
    } else {
        match_pending_option(&record.options, raw).or_else(|| Some(raw.to_owned()))
    }
}

/// Preenche o slot faltante nos argumentos (`completePendingArgs`).
fn complete_pending_args(pending: &PendingIntent, value: &str) -> Value {
    let mut args = match pending.args.clone() {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    if pending.slot == "module" {
        args.insert("module_id".to_owned(), json!(value));
    } else {
        args.insert(pending.slot.clone(), json!(value));
    }
    Value::Object(args)
}

// ---------------------------------------------------------------------------
// Idempotência (idempotency.ts)
// ---------------------------------------------------------------------------

/// Janela padrão de idempotência (`DEFAULT_WINDOW_MS`).
pub const DEFAULT_IDEMPOTENCY_WINDOW_MS: i64 = 2_000;
/// Teto de chaves guardadas (`MAX_KEYS`).
pub const MAX_IDEMPOTENCY_KEYS: usize = 500;

/// Janela deslizante de chaves já executadas, injetada (sem estado global).
#[derive(Debug, Clone, Default)]
pub struct IdempotencyStore {
    claims: Vec<(String, i64)>,
}

impl IdempotencyStore {
    /// Store vazio.
    pub fn new() -> Self {
        Self::default()
    }

    /// `claimIdempotencyKey(key, windowMs, now)`: `true` na primeira vez,
    /// `false` dentro da janela.
    pub fn claim(&mut self, key: &str, window_ms: i64, now_ms: i64) -> bool {
        let window = if window_ms > 0 {
            window_ms
        } else {
            DEFAULT_IDEMPOTENCY_WINDOW_MS
        };
        self.prune(now_ms, window);
        match self.claims.iter().position(|(known, _)| known == key) {
            Some(index) => {
                if now_ms - self.claims[index].1 < window {
                    return false;
                }
                // `Map.set` de uma chave existente preserva a posição.
                self.claims[index].1 = now_ms;
            }
            None => self.claims.push((key.to_owned(), now_ms)),
        }
        true
    }

    /// [`IdempotencyStore::claim`] com a janela padrão.
    pub fn claim_default(&mut self, key: &str, now_ms: i64) -> bool {
        self.claim(key, DEFAULT_IDEMPOTENCY_WINDOW_MS, now_ms)
    }

    /// Libera a chave após falha/negação (`releaseIdempotencyKey`).
    pub fn release(&mut self, key: &str) {
        self.claims.retain(|(known, _)| known != key);
    }

    /// Esvazia o store (`resetIdempotency`).
    pub fn reset(&mut self) {
        self.claims.clear();
    }

    /// Quantidade de chaves guardadas.
    pub fn len(&self) -> usize {
        self.claims.len()
    }

    /// `true` quando não há chaves.
    pub fn is_empty(&self) -> bool {
        self.claims.is_empty()
    }

    fn prune(&mut self, now_ms: i64, window_ms: i64) {
        self.claims.retain(|(_, at)| now_ms - at <= window_ms);
        if self.claims.len() > MAX_IDEMPOTENCY_KEYS {
            let overflow = self.claims.len() - MAX_IDEMPOTENCY_KEYS;
            self.claims.drain(..overflow);
        }
    }
}

/// `stableIdempotencyKey(parts)`: chaves ordenadas antes do JSON.
pub fn stable_idempotency_key(
    user_id: &str,
    session_id: Option<&str>,
    command_id: &str,
    args: &Value,
) -> String {
    let ordered = match args {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut sorted = Map::new();
            for key in keys {
                sorted.insert(key.clone(), map[key].clone());
            }
            Value::Object(sorted)
        }
        other => other.clone(),
    };
    let session = session_id.filter(|id| !id.is_empty()).unwrap_or("default");
    format!(
        "{user_id}|{session}|{command_id}|{}",
        serde_json::to_string(&ordered).unwrap_or_else(|_| "{}".to_owned())
    )
}

// ---------------------------------------------------------------------------
// Resultado do comando (AssistantControlOutcome)
// ---------------------------------------------------------------------------

/// Desambiguação devolvida ao assistente.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantDisambiguation {
    /// Pergunta em português.
    pub question_pt: String,
    /// Opções sugeridas.
    pub options: Vec<String>,
}

impl From<&crate::control_plane::commands::Disambiguation> for AssistantDisambiguation {
    fn from(disambiguation: &crate::control_plane::commands::Disambiguation) -> Self {
        Self {
            question_pt: disambiguation.question_pt.clone(),
            options: disambiguation.options.clone(),
        }
    }
}

/// Resultado de [`try_handle_assistant_control_command`].
///
/// Campos opcionais são omitidos na serialização, como o `undefined` do Node.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantControlOutcome {
    /// `true` quando a ponte tratou a fala.
    pub handled: bool,
    /// Resposta pronta para o chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    /// `executed`, `pending_approval`, `denied`, `failed` ou `disambiguation`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// Id do comando casado.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command_id: Option<String>,
    /// Confiança do casamento.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f64>,
    /// Resultado completo do gateway (com `capabilityId`, `undoId` e
    /// `approval`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<ToolResult>,
    /// Desambiguação pendente.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disambiguation: Option<AssistantDisambiguation>,
}

impl AssistantControlOutcome {
    /// Nada tratado (`{ handled: false }`).
    pub fn unhandled() -> Self {
        Self::default()
    }

    /// Comando resolvido sem resultado de ferramenta.
    pub fn executed(command_id: &str, confidence: f64, reply: impl Into<String>) -> Self {
        Self {
            handled: true,
            reply: Some(reply.into()),
            status: Some("executed".to_owned()),
            command_id: Some(command_id.to_owned()),
            confidence: Some(confidence),
            ..Self::default()
        }
    }
}

// ---------------------------------------------------------------------------
// Entrada da ponte
// ---------------------------------------------------------------------------

/// Entrada de [`try_handle_assistant_control_command`].
///
/// O `req` do Express não entra: a lógica do Node só usa o contexto e a sessão.
pub struct AssistantControlInput<'a> {
    /// Fala do usuário.
    pub prompt: &'a str,
    /// Contexto do turno; sem ele a ponte devolve não tratado.
    pub ctx: Option<&'a ToolContext>,
    /// Gateway de execução; sem ele a ponte devolve não tratado.
    pub gateway: Option<&'a ToolGateway>,
    /// Sessão explícita (a do contexto quando vazia).
    pub session_id: Option<&'a str>,
    /// Rota `alexa_app`: só navegação do Studio (e cancelamento) passa.
    pub only_studio_navigation: bool,
    /// Catálogo de agentes (`serverState.agentsList`).
    pub agents: &'a [AgentRef],
    /// Estado externo das referências `latest`.
    pub latest_refs: LatestRefs<'a>,
}

impl<'a> AssistantControlInput<'a> {
    /// Entrada mínima: só a fala, sem contexto nem gateway.
    pub fn new(prompt: &'a str) -> Self {
        Self {
            prompt,
            ctx: None,
            gateway: None,
            session_id: None,
            only_studio_navigation: false,
            agents: &[],
            latest_refs: LatestRefs::default(),
        }
    }
}

/// Recorte do comando usado na execução (o Node monta um objeto equivalente
/// para a intenção pendente).
#[derive(Debug, Clone, Copy)]
struct ControlCommand<'a> {
    id: &'a str,
    title: &'a str,
    capability_id: &'a str,
}

impl<'a> From<&'a CommandDefinition> for ControlCommand<'a> {
    fn from(command: &'a CommandDefinition) -> Self {
        Self {
            id: command.id,
            title: command.title,
            capability_id: command.capability_id,
        }
    }
}

/// `tryHandleAssistantControlCommand(input)`.
///
/// Resolve o comando pelo registry, respeita `only_studio_navigation`, guarda a
/// intenção pendente quando falta um slot e executa pelo gateway com o
/// [`ToolContext`] do turno. Sem `ctx`/gateway devolve não tratado.
pub async fn try_handle_assistant_control_command(
    input: AssistantControlInput<'_>,
    pending: &mut PendingIntentStore,
    idempotency: &mut IdempotencyStore,
    now_ms: i64,
) -> AssistantControlOutcome {
    // Diferença declarada: o Node monta um contexto padrão; aqui, sem
    // gateway/contexto, nada é tratado.
    let (Some(ctx), Some(gateway)) = (input.ctx, input.gateway) else {
        return AssistantControlOutcome::unhandled();
    };

    let session_id = input
        .session_id
        .filter(|id| !id.is_empty())
        .or(ctx.session_id.as_deref())
        .unwrap_or("");
    let pending_intent = pending.get(&ctx.user_id, session_id, now_ms);
    let args_context = ArgsContext {
        agents: input.agents,
    };
    let best = match_commands(input.prompt, &args_context)
        .into_iter()
        .next();

    // Rota `alexa_app`: só navegação do Studio (e cancelamento) passa.
    if input.only_studio_navigation {
        if let Some(command_match) = &best {
            let command_id = command_match.command.id;
            let module_id = command_match
                .args
                .get("module_id")
                .and_then(Value::as_str)
                .unwrap_or("");
            let is_studio_navigation = command_id == "nav.close"
                || command_id == "nav.back"
                || command_id == "nav.list"
                || (command_id == "nav.open" && studio_modules::is_valid(module_id));
            if !is_studio_navigation && command_id != "universal.cancel" {
                return AssistantControlOutcome::unhandled();
            }
        }
    }

    if let Some(record) = pending_intent {
        // "Cancela" sempre encerra a intenção pendente.
        if let Some(command_match) = &best {
            if command_match.command.id == "universal.cancel" {
                pending.clear(&ctx.user_id, session_id);
                return AssistantControlOutcome::executed(
                    command_match.command.id,
                    command_match.confidence,
                    "Cancelei o comando pendente. Pode dizer o que precisa.",
                );
            }
        }

        // Um novo comando confiável abandona a intenção antiga e segue.
        let reliable = best
            .as_ref()
            .map(|command_match| {
                !command_match.needs_disambiguation && command_match.confidence >= 0.75
            })
            .unwrap_or(false);
        if reliable {
            pending.clear(&ctx.user_id, session_id);
        } else {
            if let Some(value) = resolve_pending_value(&record, input.prompt) {
                pending.clear(&ctx.user_id, session_id);
                let command = ControlCommand {
                    id: &record.command_id,
                    title: &record.title,
                    capability_id: &record.capability_id,
                };
                let args = complete_pending_args(&record, &value);
                return execute_control_command(
                    gateway,
                    command,
                    args,
                    0.98,
                    ctx,
                    &input.latest_refs,
                    idempotency,
                    now_ms,
                )
                .await;
            }

            let record = pending.touch(record, now_ms);
            if pending.expired(&record, now_ms) {
                pending.clear(&ctx.user_id, session_id);
                return AssistantControlOutcome {
                    handled: true,
                    status: Some("disambiguation".to_owned()),
                    command_id: Some(record.command_id.clone()),
                    confidence: Some(0.5),
                    reply: Some(
                        "Não consegui identificar a opção. Diga \"cancela\" e repita o comando completo."
                            .to_owned(),
                    ),
                    ..AssistantControlOutcome::default()
                };
            }

            return AssistantControlOutcome {
                handled: true,
                status: Some("disambiguation".to_owned()),
                command_id: Some(record.command_id.clone()),
                confidence: Some(0.5),
                disambiguation: Some(AssistantDisambiguation {
                    question_pt: record.question_pt.clone(),
                    options: record.options.clone(),
                }),
                reply: Some(format!(
                    "{} {}?",
                    record.question_pt,
                    record.options.join(", ")
                )),
                ..AssistantControlOutcome::default()
            };
        }
    }

    let Some(command_match) = best else {
        return AssistantControlOutcome::unhandled();
    };

    // Comandos universais que o assistente resolve sem ferramenta.
    if command_match.command.id == "universal.help" {
        return AssistantControlOutcome::executed(
            command_match.command.id,
            command_match.confidence,
            help_reply(),
        );
    }

    if command_match.command.id == "universal.cancel" {
        return AssistantControlOutcome::executed(
            command_match.command.id,
            command_match.confidence,
            "Nenhuma execução em andamento para cancelar.",
        );
    }

    if command_match.command.id == "universal.repeat" {
        return AssistantControlOutcome::unhandled();
    }

    if command_match.needs_disambiguation {
        // Só a navegação tem slot estruturado (módulo); guardamos para a
        // próxima fala.
        if command_match.command.id == "nav.open" {
            pending.set(
                PendingIntent {
                    user_id: ctx.user_id.clone(),
                    session_id: if session_id.is_empty() {
                        "default".to_owned()
                    } else {
                        session_id.to_owned()
                    },
                    command_id: command_match.command.id.to_owned(),
                    capability_id: command_match.command.capability_id.to_owned(),
                    title: command_match.command.title.to_owned(),
                    slot: "module".to_owned(),
                    args: command_match.args.clone(),
                    question_pt: command_match
                        .disambiguation
                        .as_ref()
                        .map(|disambiguation| disambiguation.question_pt.clone())
                        .unwrap_or_else(|| "Qual módulo você quer abrir?".to_owned()),
                    options: command_match
                        .disambiguation
                        .as_ref()
                        .map(|disambiguation| disambiguation.options.clone())
                        .unwrap_or_default(),
                    ..PendingIntent::default()
                },
                now_ms,
            );
        }
        return AssistantControlOutcome {
            handled: true,
            status: Some("disambiguation".to_owned()),
            command_id: Some(command_match.command.id.to_owned()),
            confidence: Some(command_match.confidence),
            disambiguation: command_match
                .disambiguation
                .as_ref()
                .map(AssistantDisambiguation::from),
            reply: Some(
                command_match
                    .disambiguation
                    .as_ref()
                    .map(|disambiguation| disambiguation.question_pt.clone())
                    .unwrap_or_else(|| "Pode especificar melhor?".to_owned()),
            ),
            ..AssistantControlOutcome::default()
        };
    }

    if command_match.command.capability_id.is_empty() || command_match.confidence < 0.75 {
        return AssistantControlOutcome::unhandled();
    }

    execute_control_command(
        gateway,
        ControlCommand::from(command_match.command),
        command_match.args.clone(),
        command_match.confidence,
        ctx,
        &input.latest_refs,
        idempotency,
        now_ms,
    )
    .await
}

/// Resposta do comando `universal.help`.
fn help_reply() -> String {
    let groups = command_help();
    let mut total = 0usize;
    let mut sample: Vec<String> = Vec::new();
    for (index, group) in groups.iter().enumerate() {
        let Some(commands) = group.get("commands").and_then(Value::as_array) else {
            continue;
        };
        total += commands.len();
        if index >= 4 {
            continue;
        }
        for command in commands.iter().take(2) {
            if sample.len() >= 6 {
                break;
            }
            if let Some(example) = command
                .get("examples")
                .and_then(Value::as_array)
                .and_then(|examples| examples.first())
                .and_then(Value::as_str)
            {
                sample.push(example.to_owned());
            }
        }
    }
    format!(
        "Tenho {total} comandos. Exemplos: {}. Diga \"ajuda\" a qualquer momento.",
        sample.join(" · ")
    )
}

/// Executa o comando pelo gateway (idempotência só para escrita).
async fn execute_control_command(
    gateway: &ToolGateway,
    command: ControlCommand<'_>,
    args: Value,
    confidence: f64,
    ctx: &ToolContext,
    latest_refs: &LatestRefs<'_>,
    idempotency: &mut IdempotencyStore,
    now_ms: i64,
) -> AssistantControlOutcome {
    let args = resolve_latest_refs(&args, latest_refs);
    let capability = gateway.registry().get(command.capability_id);

    // Idempotência só para escrita: leituras repetidas são inofensivas.
    let dedupe_key = match capability {
        Some(capability) if capability.risk != RiskLevel::Read => {
            stable_idempotency_key(&ctx.user_id, ctx.session_id.as_deref(), command.id, &args)
        }
        _ => String::new(),
    };

    if !dedupe_key.is_empty() && !idempotency.claim_default(&dedupe_key, now_ms) {
        return AssistantControlOutcome {
            handled: true,
            status: Some("executed".to_owned()),
            command_id: Some(command.id.to_owned()),
            confidence: Some(confidence),
            reply: Some(
                "Esse comando já foi executado agora há pouco. Aguarde alguns segundos antes de repetir."
                    .to_owned(),
            ),
            ..AssistantControlOutcome::default()
        };
    }

    let result = gateway
        .invoke_capability(command.capability_id, Some(args), ctx, None)
        .await;

    if !dedupe_key.is_empty() && result.status != ExecutionStatus::Executed {
        idempotency.release(&dedupe_key);
    }

    let reply = match result.status {
        ExecutionStatus::PendingApproval => format!(
            "Isso exige sua aprovação: {}. Abra a Central de Aprovações ou diga \"o que está pendente\".",
            command.title
        ),
        ExecutionStatus::Denied => describe_denial(command, result.error.as_deref()),
        _ if !result.ok => format!(
            "Não consegui concluir {}: {}.",
            command.title.to_lowercase(),
            result.error.as_deref().unwrap_or("erro inesperado")
        ),
        _ => describe_output(command.capability_id, result.output.as_ref()),
    };

    AssistantControlOutcome {
        handled: true,
        reply: Some(reply),
        status: Some(result.status.as_str().to_owned()),
        command_id: Some(command.id.to_owned()),
        confidence: Some(confidence),
        result: Some(result),
        disambiguation: None,
    }
}

/// Mensagem amigável para uma negação (`describeDenial`).
fn describe_denial(command: ControlCommand<'_>, error: Option<&str>) -> String {
    let base = error
        .filter(|message| !message.is_empty())
        .unwrap_or("bloqueado pela política");
    let lower = base.to_lowercase();
    let title = command.title.to_lowercase();
    if lower.contains("somente leitura") || lower.contains("read_only") {
        format!(
            "Seu perfil está em modo somente leitura, então não posso {title}. Peça a um administrador para liberar a escrita."
        )
    } else if lower.contains("escopo insuficiente") {
        format!("Falta permissão para {title}. Seu perfil não tem o escopo necessário.")
    } else if lower.contains("kill switch") {
        "O kill switch está ativo, então nenhuma ação pode ser executada. Desative-o com aprovação para continuar."
            .to_owned()
    } else {
        format!("Não posso executar {title}: {base}.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::gateway::{CapabilityHandler, ToolGateway};
    use crate::control_plane::orchestration::{OrchestrationMode, OrchestratorAgentRef};
    use crate::control_plane::registry::CapabilityRegistry;
    use crate::control_plane::turn_context::{Mascot, TurnAgent};
    use crate::control_plane::types::{ActorRole, AutonomyLevel};

    const T0: i64 = 1_700_000_000_000;

    /// Gateway de capacidades falsas no padrão dos testes de `control_plane.rs`.
    fn fixture() -> (Arc<ToolGateway>, Arc<AtomicUsize>) {
        let manifest = json!({
            "capabilities": [
                {
                    "id": "studio.navigation.open", "namespace": "studio",
                    "title": "Abrir módulo", "description": "Navegação.",
                    "risk": "read", "undoable": true, "requiresApproval": false,
                    "scopes": ["studio:read"],
                    "inputSchema": {
                        "type": "object",
                        "properties": { "module_id": { "type": "string" } },
                        "additionalProperties": false
                    }
                },
                {
                    "id": "studio.media.pause", "namespace": "studio",
                    "title": "Pausar mídia", "description": "Escrita reversível.",
                    "risk": "write", "undoable": true, "requiresApproval": false,
                    "scopes": ["studio:write"],
                    "inputSchema": {
                        "type": "object", "properties": {},
                        "additionalProperties": false
                    }
                },
                {
                    "id": "studio.workflows.run_now", "namespace": "studio",
                    "title": "Rodar fluxo", "description": "Destrutiva.",
                    "risk": "destructive", "undoable": false,
                    "requiresApproval": true, "scopes": ["studio:write"],
                    "inputSchema": {
                        "type": "object",
                        "properties": { "id": { "type": "string" } },
                        "additionalProperties": false
                    }
                }
            ]
        });
        let registry = Arc::new(
            CapabilityRegistry::from_manifest_json(&manifest.to_string()).expect("manifesto"),
        );
        let mut gateway = ToolGateway::new(
            registry,
            Arc::new(FixedClock::new(T0)),
            Arc::new(SequentialIdSource::new(0)),
        );

        let navigation: CapabilityHandler = Arc::new(|input, _ctx| {
            Box::pin(async move {
                let module_id = input
                    .get("module_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let label = match module_id.as_str() {
                    "design" => "Design Studio",
                    "agents" => "Central de Agentes",
                    other => other,
                };
                Ok(json!({ "active_module": module_id, "label": label }))
            })
        });
        gateway.register_handler("studio.navigation.open", navigation);

        let pauses = Arc::new(AtomicUsize::new(0));
        let counter = pauses.clone();
        gateway.register_handler(
            "studio.media.pause",
            Arc::new(move |_input, _ctx| {
                counter.fetch_add(1, Ordering::SeqCst);
                Box::pin(async move { Ok(json!({ "paused": true })) })
            }),
        );
        gateway.register_handler(
            "studio.workflows.run_now",
            Arc::new(|input, _ctx| Box::pin(async move { Ok(input) })),
        );
        (Arc::new(gateway), pauses)
    }

    fn admin_ctx() -> ToolContext {
        let mut ctx = ToolContext::new(
            ActorRole::Admin,
            AutonomyLevel::Autonomous,
            vec!["*".to_owned()],
        );
        ctx.session_id = Some("s1".to_owned());
        ctx
    }

    fn input<'a>(
        prompt: &'a str,
        ctx: &'a ToolContext,
        gateway: &'a ToolGateway,
    ) -> AssistantControlInput<'a> {
        AssistantControlInput {
            ctx: Some(ctx),
            gateway: Some(gateway),
            ..AssistantControlInput::new(prompt)
        }
    }

    #[tokio::test]
    async fn comando_tratado_com_sucesso() {
        let (gateway, _) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();
        let outcome = try_handle_assistant_control_command(
            input("Abre o Design Studio", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(outcome.handled);
        assert_eq!(outcome.status.as_deref(), Some("executed"));
        assert_eq!(outcome.command_id.as_deref(), Some("nav.open"));
        assert_eq!(outcome.reply.as_deref(), Some("Abrindo Design Studio."));
        let result = outcome.result.expect("resultado do gateway");
        assert_eq!(result.capability_id, "studio.navigation.open");
        assert_eq!(result.status, ExecutionStatus::Executed);
        assert_eq!(
            result.output,
            Some(json!({ "active_module": "design", "label": "Design Studio" }))
        );
    }

    #[tokio::test]
    async fn comando_nao_encontrado_devolve_nao_tratado() {
        let (gateway, _) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();
        let outcome = try_handle_assistant_control_command(
            input("conta uma piada", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(!outcome.handled);
        // Só `handled` é serializado, como o `{handled:false}` do Node.
        assert_eq!(
            serde_json::to_value(&outcome).expect("json"),
            json!({ "handled": false })
        );
    }

    #[tokio::test]
    async fn desambiguacao_de_modulo_continua_na_proxima_fala() {
        let (gateway, _) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();

        let first = try_handle_assistant_control_command(
            input("Abre o módulo secreto", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(first.handled);
        assert_eq!(first.status.as_deref(), Some("disambiguation"));
        assert_eq!(first.command_id.as_deref(), Some("nav.open"));
        assert!(first.reply.as_deref().unwrap_or("").contains("módulo"));
        assert!(first.disambiguation.is_some());
        assert!(pending.get(&ctx.user_id, "s1", T0).is_some());

        let second = try_handle_assistant_control_command(
            input("design", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(second.handled);
        assert_eq!(second.command_id.as_deref(), Some("nav.open"));
        assert_eq!(second.status.as_deref(), Some("executed"));
        assert!(second
            .reply
            .as_deref()
            .unwrap_or("")
            .contains("Design Studio"));
        assert!(pending.get(&ctx.user_id, "s1", T0).is_none());
    }

    #[tokio::test]
    async fn comando_que_exige_aprovacao_fica_pendente() {
        let (gateway, _) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();
        let outcome = try_handle_assistant_control_command(
            input("Roda a rotina agora", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(outcome.handled);
        assert_eq!(outcome.status.as_deref(), Some("pending_approval"));
        assert_eq!(outcome.command_id.as_deref(), Some("workflows.run"));
        assert!(outcome.reply.as_deref().unwrap_or("").contains("aprovação"));
        let result = outcome.result.expect("resultado do gateway");
        assert_eq!(result.status, ExecutionStatus::PendingApproval);
        assert!(result.approval.is_some());
        assert_eq!(gateway.pending_approvals().len(), 1);
    }

    #[tokio::test]
    async fn so_navegacao_filtra_comandos_que_nao_sao_do_studio() {
        let (gateway, _) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();

        let blocked = try_handle_assistant_control_command(
            AssistantControlInput {
                only_studio_navigation: true,
                ..input("Abre o Spotify", &ctx, &gateway)
            },
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(!blocked.handled);

        let allowed = try_handle_assistant_control_command(
            AssistantControlInput {
                only_studio_navigation: true,
                ..input("Abre o Design Studio", &ctx, &gateway)
            },
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(allowed.handled);
        assert_eq!(allowed.command_id.as_deref(), Some("nav.open"));
        assert_eq!(allowed.status.as_deref(), Some("executed"));

        let cancel = try_handle_assistant_control_command(
            AssistantControlInput {
                only_studio_navigation: true,
                ..input("cancela", &ctx, &gateway)
            },
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(cancel.handled);
        assert_eq!(cancel.status.as_deref(), Some("executed"));
    }

    #[tokio::test]
    async fn escrita_duplicada_em_sequencia_e_bloqueada() {
        let (gateway, pauses) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();

        let first = try_handle_assistant_control_command(
            input("Pausa a música", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert_eq!(first.status.as_deref(), Some("executed"));
        assert!(first.result.is_some());

        let second = try_handle_assistant_control_command(
            input("Pausa a música", &ctx, &gateway),
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert_eq!(second.status.as_deref(), Some("executed"));
        assert!(second
            .reply
            .as_deref()
            .unwrap_or("")
            .contains("já foi executado"));
        assert!(second.result.is_none());
        assert_eq!(pauses.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn sem_gateway_ou_contexto_devolve_nao_tratado() {
        let (gateway, _) = fixture();
        let ctx = admin_ctx();
        let mut pending = PendingIntentStore::new();
        let mut idempotency = IdempotencyStore::new();

        let without_ctx = try_handle_assistant_control_command(
            AssistantControlInput {
                gateway: Some(&gateway),
                ..AssistantControlInput::new("Abre o Design Studio")
            },
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(!without_ctx.handled);

        let without_gateway = try_handle_assistant_control_command(
            AssistantControlInput {
                ctx: Some(&ctx),
                ..AssistantControlInput::new("Abre o Design Studio")
            },
            &mut pending,
            &mut idempotency,
            T0,
        )
        .await;
        assert!(!without_gateway.handled);
    }

    // ── Orquestração ────────────────────────────────────────────────────────

    fn agent(role: &str, name: &str, proper: &str, handle: &str) -> TurnAgent {
        TurnAgent {
            role: role.to_owned(),
            name: name.to_owned(),
            proper_name: proper.to_owned(),
            handle: handle.to_owned(),
            category: "test".to_owned(),
            mission: "missão de teste".to_owned(),
            preferred_model: "auto".to_owned(),
            routing_policy: "auto_hybrid".to_owned(),
            autonomy_level: "ask_approval".to_owned(),
            is_read_only: false,
            strict_focus: false,
            strict_topic: String::new(),
            delegation_targets: Vec::new(),
            allowed_tools: Vec::new(),
            system_prompt: String::new(),
            mascot: Mascot {
                id: "m".to_owned(),
                color: "#000000".to_owned(),
                accessory: String::new(),
                mood: "idle".to_owned(),
            },
            version: 1,
            updated_at: String::new(),
        }
    }

    fn catalog() -> Vec<TurnAgent> {
        vec![
            agent(
                "calmon_master",
                "Maestro Orquestrador",
                "Maestro",
                "@maestro",
            ),
            agent(
                "software_architect",
                "Arquiteto de Software",
                "Vega",
                "@vega",
            ),
            agent(
                "sentinel_security",
                "Segurança & Auditoria",
                "Kira",
                "@kira",
            ),
            agent("research_analyst", "Pesquisa & Análise", "Atlas", "@atlas"),
        ]
    }

    #[test]
    fn resumo_da_orquestracao_espelha_o_formato_do_node() {
        let catalog = catalog();
        let plan = build_assistant_orchestration("gere um banner em png", "Calmon", &catalog);
        let summary = summarize_orchestration(&plan);
        assert_eq!(
            serde_json::to_value(&summary).expect("json"),
            json!({
                "mode": "single",
                "summary": "Execução direta · Maestro",
                "agents": [
                    { "role": "calmon_master", "name": "Maestro", "handle": "@maestro" }
                ],
                "steps": [
                    "Especialista ativo: Maestro",
                    "Compilação de artefato .png pronto para download"
                ],
                "deliverable": "png"
            })
        );
    }

    #[test]
    fn resumo_multiagente_e_instrucao() {
        let catalog = catalog();
        let plan = build_assistant_orchestration("compara com @vega e @kira", "Calmon", &catalog);
        let summary = summarize_orchestration(&plan);
        assert_eq!(summary.mode, "sequential");
        assert_eq!(
            summary
                .agents
                .iter()
                .map(|agent| agent.name.as_str())
                .collect::<Vec<_>>(),
            vec!["Vega", "Kira"]
        );
        assert_eq!(
            summary.summary,
            "Multi-Orquestração Sequencial (Vega, Kira)"
        );

        let instruction = orchestration_instruction(&plan);
        assert!(instruction.starts_with("Plano multi-agente atual: modo sequential."));
        assert!(instruction.contains("Vega (software_architect, @vega)"));
        assert!(instruction.contains("Kira (sentinel_security, @kira)"));
        assert!(instruction.contains(
            "Não invente que executou ações de estúdio: quem executa é o Control Plane."
        ));
    }

    #[test]
    fn handle_ausente_e_omitido_e_deliverable_nulo_fica_explicito() {
        let plan = MultiAgentPlan {
            mode: OrchestrationMode::Single,
            invoked_agents: vec![OrchestratorAgentRef {
                role: "custom".to_owned(),
                name: "Agente Sem Handle".to_owned(),
                proper_name: None,
                handle: None,
                category: None,
                mission: None,
            }],
            deliverable: None,
            steps: Vec::new(),
            enable_web_search: false,
            summary: String::new(),
        };
        let summary = summarize_orchestration(&plan);
        let json = serde_json::to_value(&summary).expect("json");
        assert_eq!(
            json["agents"][0],
            json!({ "role": "custom", "name": "Agente Sem Handle" })
        );
        assert_eq!(json["deliverable"], Value::Null);
        let instruction = orchestration_instruction(&plan);
        assert!(instruction.contains("Agente Sem Handle (custom)"));
    }
}
