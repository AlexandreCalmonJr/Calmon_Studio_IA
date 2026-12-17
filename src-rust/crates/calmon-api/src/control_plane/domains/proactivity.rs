//! Proatividade com orçamento de interrupção (fatia 3e do ADR-017).
//!
//! Porte de `server/control-plane/proactivityService.ts` e
//! `proactivityScheduler.ts`: quiet hours, snooze, intervalo mínimo e no
//! máximo uma sugestão por janela. Na dúvida, não interromper.
//!
//! `controlPlaneState.proactivity` e a fila de candidatos viram
//! [`ProactivityState`] protegido por `Mutex`, sem variável estática. O horário
//! local (o `Date.getHours()` do Node) vem do relógio do SO no Windows
//! (`GetLocalTime`/`GetSystemTime`, já nas features do `windows-sys`); fora do
//! Windows usa UTC. O deslocamento é calculado no instante atual e aplicado a
//! qualquer instante: com DST haveria diferença de uma hora no outro período
//! (o Brasil não tem DST desde 2019).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::clock::{format_iso_ms, parse_iso_ms, Clock, IdSource};
use crate::control_plane::gateway::{ToolGateway, UndoRegistration};
use crate::control_plane::types::ApprovalRequest;

/// Teto de sugestões guardadas por usuário.
pub const MAX_SUGGESTIONS: usize = 50;
/// Teto de candidatos na fila.
pub const MAX_CANDIDATES: usize = 500;

/// Sugestão proativa (`prefs.suggestions[]`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Suggestion {
    /// `sug_<base36(ms)>_<6 hex>`.
    pub id: String,
    /// Título curto.
    pub title: String,
    /// Corpo opcional.
    pub body: String,
    /// ISO-8601 da criação.
    pub created_at: String,
    /// Aceite do usuário (`null` até decidir).
    pub accepted: Option<bool>,
}

/// Preferências de proatividade (`ProactivityPreferences` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Preferences {
    pub enabled: bool,
    pub min_interval_minutes: i64,
    pub quiet_hours_start: i64,
    pub quiet_hours_end: i64,
    pub snoozed_until: Option<String>,
    pub last_suggestion_at: Option<String>,
    pub suggestions: Vec<Suggestion>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: true,
            min_interval_minutes: 30,
            quiet_hours_start: 22,
            quiet_hours_end: 7,
            snoozed_until: None,
            last_suggestion_at: None,
            suggestions: Vec::new(),
        }
    }
}

/// Decisão de "posso interromper?" (`ProactivityDecision`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProactivityDecision {
    pub allowed: bool,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<Suggestion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_allowed_at: Option<String>,
}

impl ProactivityDecision {
    fn denied(reason: &str) -> Self {
        Self {
            allowed: false,
            reason: reason.to_owned(),
            suggestion: None,
            next_allowed_at: None,
        }
    }
}

/// Candidato a sugestão (`ProactiveCandidate`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProactiveCandidate {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_at: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<String>,
}

/// Entrada de `queueProactiveCandidate`.
#[derive(Debug, Clone, Default)]
pub struct CandidateInput {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub body: Option<String>,
    pub due_at: Option<String>,
}

/// Incidente aberto da Sentinela (lido pela coleta padrão).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SentinelIncident {
    pub id: String,
    pub title: String,
    pub status: String,
    pub created_at: String,
}

/// Resultado de um ciclo (`ProactivityTickResult`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TickResult {
    pub scanned: usize,
    pub sent: Vec<TickSent>,
    pub skipped: Vec<TickSkipped>,
}

/// Sugestão entregue no ciclo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TickSent {
    pub candidate: ProactiveCandidate,
    pub suggestion_id: String,
}

/// Candidato pulado no ciclo, com a decisão que o barrou.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TickSkipped {
    pub candidate: ProactiveCandidate,
    pub decision: ProactivityDecision,
}

/// Patch de `configure` já validado pelo schema.
#[derive(Debug, Clone, Copy, Default)]
pub struct ConfigurePatch {
    pub enabled: Option<bool>,
    pub min_interval_minutes: Option<i64>,
    pub quiet_hours_start: Option<i64>,
    pub quiet_hours_end: Option<i64>,
}

/// Estado em memória da proatividade.
#[derive(Debug, Default)]
pub struct ProactivityState {
    /// Preferências por usuário (`controlPlaneState.proactivity`).
    pub preferences: HashMap<String, Preferences>,
    /// Fila de candidatos em ordem de inserção (`candidates` do scheduler).
    pub candidates: Vec<ProactiveCandidate>,
    /// Incidentes da Sentinela (vazio até o domínio migrar).
    pub sentinel_incidents: Vec<SentinelIncident>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl ProactivityState {
    /// Preferências do usuário, semeadas com os defaults do Node.
    pub fn preferences(&mut self, user_id: &str) -> &mut Preferences {
        self.preferences.entry(user_id.to_owned()).or_default()
    }

    /// Decide se pode interromper agora (`evaluateProactivity`).
    pub fn evaluate(&mut self, user_id: &str, clock: &dyn Clock) -> ProactivityDecision {
        let now_ms = clock.now_ms();
        let hour = i64::from(local_hour(now_ms));
        let preferences = self.preferences(user_id).clone();

        if !preferences.enabled {
            return ProactivityDecision::denied("proactivity_disabled");
        }
        if let Some(snoozed_until) = &preferences.snoozed_until {
            if parse_iso_ms(snoozed_until).unwrap_or(0) > now_ms {
                return ProactivityDecision {
                    allowed: false,
                    reason: "snoozed".to_owned(),
                    suggestion: None,
                    next_allowed_at: Some(snoozed_until.clone()),
                };
            }
        }
        if is_within_quiet_hours(
            preferences.quiet_hours_start,
            preferences.quiet_hours_end,
            hour,
        ) {
            return ProactivityDecision::denied("quiet_hours");
        }
        if let Some(last) = &preferences.last_suggestion_at {
            let last_ms = parse_iso_ms(last).unwrap_or(0);
            let min_ms = preferences.min_interval_minutes.max(1) * 60_000;
            if now_ms - last_ms < min_ms {
                return ProactivityDecision {
                    allowed: false,
                    reason: "min_interval".to_owned(),
                    suggestion: None,
                    next_allowed_at: Some(format_iso_ms(last_ms.saturating_add(min_ms))),
                };
            }
        }
        ProactivityDecision {
            allowed: true,
            reason: "ok".to_owned(),
            suggestion: None,
            next_allowed_at: None,
        }
    }

    /// Cria uma sugestão quando a janela permite (`suggest`).
    pub fn suggest(
        &mut self,
        user_id: &str,
        title: &str,
        body: Option<&str>,
        clock: &dyn Clock,
        ids: &dyn IdSource,
    ) -> ProactivityDecision {
        let mut decision = self.evaluate(user_id, clock);
        if !decision.allowed {
            return decision;
        }
        let now_iso = clock.now_iso();
        let suggestion = Suggestion {
            id: ids.make_id("sug", clock.now_ms(), 3),
            title: crate::control_plane::domains::text::slice_utf16(title, 200),
            body: crate::control_plane::domains::text::slice_utf16(body.unwrap_or(""), 800),
            created_at: now_iso.clone(),
            accepted: None,
        };
        let preferences = self.preferences(user_id);
        preferences.suggestions.insert(0, suggestion.clone());
        preferences.suggestions.truncate(MAX_SUGGESTIONS);
        preferences.last_suggestion_at = Some(now_iso);
        decision.suggestion = Some(suggestion);
        decision
    }

    /// Silencia as sugestões por `minutes` (`snooze`).
    pub fn snooze(&mut self, user_id: &str, minutes: f64, clock: &dyn Clock) -> Value {
        let until = format_iso_ms(
            clock
                .now_ms()
                .saturating_add((minutes.max(1.0) * 60_000.0) as i64),
        );
        self.preferences(user_id).snoozed_until = Some(until.clone());
        json!({ "snoozed_until": until })
    }

    /// Ajusta as preferências com os limites do Node (`configure`).
    pub fn configure(&mut self, user_id: &str, patch: ConfigurePatch) -> Preferences {
        let preferences = self.preferences(user_id);
        if let Some(enabled) = patch.enabled {
            preferences.enabled = enabled;
        }
        if let Some(minutes) = patch.min_interval_minutes {
            preferences.min_interval_minutes = minutes.clamp(1, 1_440);
        }
        if let Some(hour) = patch.quiet_hours_start {
            preferences.quiet_hours_start = hour.clamp(0, 23);
        }
        if let Some(hour) = patch.quiet_hours_end {
            preferences.quiet_hours_end = hour.clamp(0, 23);
        }
        preferences.clone()
    }

    /// Preferências + decisão de agora (`status`).
    pub fn status(&mut self, user_id: &str, clock: &dyn Clock) -> Value {
        let decision = self.evaluate(user_id, clock);
        let preferences = self.preferences(user_id).clone();
        json!({ "preferences": preferences, "decision": decision })
    }

    /// Enfileira um candidato, com dedupe por `usuario:id` e teto de 500.
    pub fn queue_candidate(
        &mut self,
        input: CandidateInput,
        clock: &dyn Clock,
    ) -> ProactiveCandidate {
        let key = format!("{}:{}", input.user_id, input.id);
        if let Some(existing) = self
            .candidates
            .iter()
            .find(|item| format!("{}:{}", item.user_id, item.id) == key)
        {
            return existing.clone();
        }
        let candidate = ProactiveCandidate {
            id: input.id,
            user_id: input.user_id,
            title: crate::control_plane::domains::text::slice_utf16(&input.title, 200),
            body: crate::control_plane::domains::text::slice_utf16(
                input.body.as_deref().unwrap_or(""),
                800,
            ),
            due_at: input.due_at,
            created_at: clock.now_iso(),
            sent_at: None,
        };
        self.candidates.push(candidate.clone());
        if self.candidates.len() > MAX_CANDIDATES {
            self.candidates.remove(0);
        }
        candidate
    }

    /// Candidatos do usuário (`listProactiveCandidates`).
    pub fn list_candidates(&self, user_id: Option<&str>) -> Vec<ProactiveCandidate> {
        self.candidates
            .iter()
            .filter(|candidate| match user_id {
                Some(user) => candidate.user_id == user,
                None => true,
            })
            .cloned()
            .collect()
    }

    /// Prévia sem consumir a janela (`previewProactivity`).
    pub fn preview(&mut self, user_id: &str, clock: &dyn Clock) -> Value {
        let pending = self
            .candidates
            .iter()
            .filter(|candidate| candidate.user_id == user_id && candidate.sent_at.is_none())
            .count();
        let _ = clock;
        let preferences = self.preferences(user_id).clone();
        json!({ "preferences": preferences, "pending": pending })
    }

    /// Candidatos derivados do estado real (`collectDefaultCandidates`):
    /// aprovações pendentes há mais de 10 minutos e incidentes abertos da
    /// última hora.
    pub fn collect_default_candidates(
        &mut self,
        approvals: &[ApprovalRequest],
        clock: &dyn Clock,
    ) -> Vec<ProactiveCandidate> {
        let now_ms = clock.now_ms();
        let mut collected = Vec::new();
        let approval_age_ms = 10 * 60_000;
        for approval in approvals {
            if approval.status != crate::control_plane::types::ApprovalStatus::Pending {
                continue;
            }
            let Some(created_at) = parse_iso_ms(&approval.created_at) else {
                continue;
            };
            if now_ms - created_at < approval_age_ms {
                continue;
            }
            collected.push(self.queue_candidate(
                CandidateInput {
                    id: format!("approval:{}", approval.id),
                    user_id: if approval.user_id.is_empty() {
                        "admin".to_owned()
                    } else {
                        approval.user_id.clone()
                    },
                    title: "Aprovação aguardando você".to_owned(),
                    body: Some(format!(
                        "A ação \"{}\" está pendente desde {}.",
                        if approval.title.is_empty() {
                            approval.capability_id.clone()
                        } else {
                            approval.title.clone()
                        },
                        local_time_string(created_at)
                    )),
                    due_at: None,
                },
                clock,
            ));
        }

        let incident_age_ms = 60 * 60_000;
        let incidents = self.sentinel_incidents.clone();
        for incident in incidents {
            if incident.status != "open" {
                continue;
            }
            let Some(created_at) = parse_iso_ms(&incident.created_at) else {
                continue;
            };
            if now_ms - created_at > incident_age_ms {
                continue;
            }
            collected.push(self.queue_candidate(
                CandidateInput {
                    id: format!("incident:{}", incident.id),
                    user_id: "admin".to_owned(),
                    title: "Sentinela encontrou algo".to_owned(),
                    body: Some(if incident.title.is_empty() {
                        "Há um incidente aberto para revisar.".to_owned()
                    } else {
                        incident.title
                    }),
                    due_at: None,
                },
                clock,
            ));
        }
        collected
    }

    /// Um ciclo de entrega (`runProactivityTick`), sem agendar nada sozinho.
    pub fn run_tick(
        &mut self,
        automatic: bool,
        approvals: &[ApprovalRequest],
        clock: &dyn Clock,
        ids: &dyn IdSource,
        broadcast: &dyn Fn(&str, Value),
    ) -> TickResult {
        if automatic {
            self.collect_default_candidates(approvals, clock);
        }
        let now_ms = clock.now_ms();
        let mut result = TickResult::default();
        for index in 0..self.candidates.len() {
            let candidate = self.candidates[index].clone();
            if candidate.sent_at.is_some() {
                continue;
            }
            if let Some(due_at) = &candidate.due_at {
                if parse_iso_ms(due_at).unwrap_or(0) > now_ms {
                    continue;
                }
            }
            result.scanned += 1;
            let decision = self.suggest(
                &candidate.user_id,
                &candidate.title,
                Some(&candidate.body),
                clock,
                ids,
            );
            let Some(suggestion) = decision.suggestion.clone() else {
                result.skipped.push(TickSkipped {
                    candidate,
                    decision,
                });
                continue;
            };
            if !decision.allowed {
                result.skipped.push(TickSkipped {
                    candidate,
                    decision,
                });
                continue;
            }
            if let Some(slot) = self.candidates.get_mut(index) {
                slot.sent_at = Some(clock.now_iso());
            }
            let delivered = self.candidates[index].clone();
            broadcast(
                "proactivity_suggestion",
                json!({
                    "id": suggestion.id,
                    "user_id": candidate.user_id,
                    "title": suggestion.title,
                    "body": suggestion.body,
                    "created_at": suggestion.created_at,
                }),
            );
            result.sent.push(TickSent {
                candidate: delivered,
                suggestion_id: suggestion.id,
            });
        }
        result
    }
}

/// `isWithinQuietHours` do Node.
fn is_within_quiet_hours(start: i64, end: i64, hour: i64) -> bool {
    if start == end {
        return false;
    }
    if start < end {
        hour >= start && hour < end
    } else {
        hour >= start || hour < end
    }
}

/// Deslocamento do fuso local no instante atual (0 fora do Windows).
#[cfg(windows)]
fn local_offset_ms() -> i64 {
    use windows_sys::Win32::Foundation::SYSTEMTIME;
    use windows_sys::Win32::System::SystemInformation::{GetLocalTime, GetSystemTime};
    unsafe {
        let mut local = std::mem::zeroed::<SYSTEMTIME>();
        let mut utc = std::mem::zeroed::<SYSTEMTIME>();
        GetLocalTime(&mut local);
        GetSystemTime(&mut utc);
        systemtime_ms(&local) - systemtime_ms(&utc)
    }
}

#[cfg(not(windows))]
fn local_offset_ms() -> i64 {
    0
}

/// `SYSTEMTIME` em ms desde a epoch (campos UTC ou locais).
#[cfg(windows)]
fn systemtime_ms(value: &windows_sys::Win32::Foundation::SYSTEMTIME) -> i64 {
    let days = crate::control_plane::clock::days_from_civil(
        i64::from(value.wYear),
        i64::from(value.wMonth),
        i64::from(value.wDay),
    );
    days * 86_400_000
        + i64::from(value.wHour) * 3_600_000
        + i64::from(value.wMinute) * 60_000
        + i64::from(value.wSecond) * 1_000
        + i64::from(value.wMilliseconds)
}

/// Hora local (0–23) de um instante, como `new Date(ms).getHours()`.
pub fn local_hour(ms: i64) -> u32 {
    let local = ms.saturating_add(local_offset_ms());
    (local.div_euclid(3_600_000).rem_euclid(24)) as u32
}

/// Hora local `HH:MM:SS`, como `toLocaleTimeString('pt-BR')`.
pub fn local_time_string(ms: i64) -> String {
    let local = ms.saturating_add(local_offset_ms());
    let seconds = local.div_euclid(1_000).rem_euclid(86_400);
    format!(
        "{:02}:{:02}:{:02}",
        seconds / 3_600,
        (seconds / 60) % 60,
        seconds % 60
    )
}

/// Registra os quatro handlers do namespace `proactivity` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<ProactivityState>> {
    let state = Arc::new(Mutex::new(ProactivityState::default()));

    let s = state.clone();
    gateway.register_handler(
        "proactivity.suggest",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let title = input.get("title").and_then(Value::as_str).unwrap_or("");
                let body = input.get("body").and_then(Value::as_str);
                let decision = lock(&s).suggest(
                    &ctx.tool.user_id,
                    title,
                    body,
                    ctx.clock.as_ref(),
                    ctx.ids.as_ref(),
                );
                if let Some(suggestion) = &decision.suggestion {
                    let undo_state = s.clone();
                    let user = ctx.tool.user_id.clone();
                    let suggestion_id = suggestion.id.clone();
                    ctx.register_undo(UndoRegistration::new(
                        "Remover sugestão proativa",
                        Box::new(move || {
                            let undo_state = undo_state.clone();
                            let user = user.clone();
                            let suggestion_id = suggestion_id.clone();
                            Box::pin(async move {
                                if let Some(preferences) =
                                    lock(&undo_state).preferences.get_mut(&user)
                                {
                                    preferences
                                        .suggestions
                                        .retain(|item| item.id != suggestion_id);
                                }
                                Ok(())
                            })
                        }),
                    ));
                }
                Ok(serde_json::to_value(decision).unwrap_or(Value::Null))
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "proactivity.snooze",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let minutes = input.get("minutes").and_then(Value::as_f64).unwrap_or(1.0);
                let previous = lock(&s)
                    .preferences(&ctx.tool.user_id)
                    .snoozed_until
                    .clone();
                let result = lock(&s).snooze(&ctx.tool.user_id, minutes, ctx.clock.as_ref());
                let undo_state = s.clone();
                let user = ctx.tool.user_id.clone();
                ctx.register_undo(UndoRegistration::new(
                    "Restaurar proatividade",
                    Box::new(move || {
                        let undo_state = undo_state.clone();
                        let user = user.clone();
                        let previous = previous.clone();
                        Box::pin(async move {
                            if let Some(preferences) = lock(&undo_state).preferences.get_mut(&user)
                            {
                                preferences.snoozed_until = previous;
                            }
                            Ok(())
                        })
                    }),
                ));
                Ok(result)
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "proactivity.configure",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let patch = ConfigurePatch {
                    enabled: input.get("enabled").and_then(Value::as_bool),
                    min_interval_minutes: input.get("min_interval_minutes").and_then(Value::as_i64),
                    quiet_hours_start: input.get("quiet_hours_start").and_then(Value::as_i64),
                    quiet_hours_end: input.get("quiet_hours_end").and_then(Value::as_i64),
                };
                let (before, updated) = {
                    let mut state = lock(&s);
                    let before = state.preferences(&ctx.tool.user_id).clone();
                    let updated = state.configure(&ctx.tool.user_id, patch);
                    (before, updated)
                };
                let undo_state = s.clone();
                let user = ctx.tool.user_id.clone();
                ctx.register_undo(UndoRegistration::new(
                    "Restaurar configuração de proatividade",
                    Box::new(move || {
                        let undo_state = undo_state.clone();
                        let user = user.clone();
                        let before = before.clone();
                        Box::pin(async move {
                            if let Some(preferences) = lock(&undo_state).preferences.get_mut(&user)
                            {
                                *preferences = before;
                            }
                            Ok(())
                        })
                    }),
                ));
                Ok(serde_json::to_value(updated).unwrap_or(Value::Null))
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "proactivity.status",
        Arc::new(move |_input, ctx| {
            let s = s.clone();
            Box::pin(async move { Ok(lock(&s).status(&ctx.tool.user_id, ctx.clock.as_ref())) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::types::{ApprovalStatus, RiskLevel, ToolSource};

    const T0: i64 = 1_700_000_000_000;

    fn clock_at(ms: i64) -> FixedClock {
        FixedClock::new(ms)
    }

    fn ids() -> SequentialIdSource {
        SequentialIdSource::new(0)
    }

    #[test]
    fn quiet_hours_atravessa_a_meia_noite() {
        assert!(is_within_quiet_hours(22, 7, 23));
        assert!(is_within_quiet_hours(22, 7, 3));
        assert!(!is_within_quiet_hours(22, 7, 12));
        assert!(is_within_quiet_hours(9, 17, 12));
        assert!(!is_within_quiet_hours(9, 17, 18));
        assert!(!is_within_quiet_hours(9, 9, 9));
    }

    #[test]
    fn decisao_respeita_intervalo_e_snooze() {
        let mut state = ProactivityState::default();
        let clock = clock_at(T0);
        // Fora das quiet hours (hora local do instante fixo pode variar com o
        // fuso da máquina): desliga quiet hours para o teste ser determinístico.
        state.preferences("ana").quiet_hours_start = 0;
        state.preferences("ana").quiet_hours_end = 0;
        assert!(state.evaluate("ana", &clock).allowed);

        state.preferences("ana").last_suggestion_at = Some(format_iso_ms(T0 - 10 * 60_000));
        let decision = state.evaluate("ana", &clock);
        assert!(!decision.allowed);
        assert_eq!(decision.reason, "min_interval");
        assert_eq!(
            decision.next_allowed_at.as_deref(),
            Some(format_iso_ms(T0 + 20 * 60_000).as_str())
        );

        state.preferences("ana").snoozed_until = Some(format_iso_ms(T0 + 60_000));
        let decision = state.evaluate("ana", &clock);
        assert_eq!(decision.reason, "snoozed");

        state.preferences("ana").enabled = false;
        assert_eq!(state.evaluate("ana", &clock).reason, "proactivity_disabled");
    }

    #[test]
    fn sugere_limita_e_desfaz() {
        let mut state = ProactivityState::default();
        let clock = clock_at(T0);
        state.preferences("ana").quiet_hours_start = 0;
        state.preferences("ana").quiet_hours_end = 0;
        let ids = ids();
        let decision = state.suggest("ana", "Revisar build", Some("detalhe"), &clock, &ids);
        assert!(decision.allowed);
        let suggestion = decision.suggestion.expect("sugestão");
        assert!(suggestion.id.starts_with("sug_"));
        assert_eq!(state.preferences("ana").suggestions.len(), 1);
        assert!(state.preferences("ana").last_suggestion_at.is_some());

        // Logo em seguida: intervalo mínimo bloqueia.
        let blocked = state.suggest("ana", "Outra", None, &clock, &ids);
        assert_eq!(blocked.reason, "min_interval");

        for index in 0..MAX_SUGGESTIONS + 5 {
            state.preferences("ana").last_suggestion_at = None;
            state.suggest("ana", &format!("s{index}"), None, &clock, &ids);
        }
        assert_eq!(state.preferences("ana").suggestions.len(), MAX_SUGGESTIONS);
    }

    #[test]
    fn configura_com_limites_do_node() {
        let mut state = ProactivityState::default();
        let updated = state.configure(
            "ana",
            ConfigurePatch {
                enabled: Some(false),
                min_interval_minutes: Some(99_999),
                quiet_hours_start: Some(-5),
                quiet_hours_end: Some(42),
            },
        );
        assert!(!updated.enabled);
        assert_eq!(updated.min_interval_minutes, 1_440);
        assert_eq!(updated.quiet_hours_start, 0);
        assert_eq!(updated.quiet_hours_end, 23);
    }

    #[test]
    fn fila_dedupe_e_limita() {
        let mut state = ProactivityState::default();
        let clock = clock_at(T0);
        let first = state.queue_candidate(
            CandidateInput {
                id: "a".to_owned(),
                user_id: "ana".to_owned(),
                title: "Primeiro".to_owned(),
                ..CandidateInput::default()
            },
            &clock,
        );
        let again = state.queue_candidate(
            CandidateInput {
                id: "a".to_owned(),
                user_id: "ana".to_owned(),
                title: "Ignorado".to_owned(),
                ..CandidateInput::default()
            },
            &clock,
        );
        assert_eq!(first, again);
        assert_eq!(state.list_candidates(Some("ana")).len(), 1);
        assert!(state.list_candidates(Some("beto")).is_empty());

        for index in 0..MAX_CANDIDATES + 2 {
            state.queue_candidate(
                CandidateInput {
                    id: format!("c{index}"),
                    user_id: "ana".to_owned(),
                    title: "x".to_owned(),
                    ..CandidateInput::default()
                },
                &clock,
            );
        }
        assert_eq!(state.candidates.len(), MAX_CANDIDATES);
        assert_eq!(state.candidates[0].id, "c2");
    }

    #[test]
    fn tick_entrega_uma_sugestao_e_marca_sent_at() {
        let mut state = ProactivityState::default();
        let clock = clock_at(T0);
        let ids = ids();
        state.preferences("ana").quiet_hours_start = 0;
        state.preferences("ana").quiet_hours_end = 0;
        for index in 0..3 {
            state.queue_candidate(
                CandidateInput {
                    id: format!("c{index}"),
                    user_id: "ana".to_owned(),
                    title: format!("Título {index}"),
                    ..CandidateInput::default()
                },
                &clock,
            );
        }
        let delivered = Arc::new(Mutex::new(Vec::new()));
        let sink = delivered.clone();
        let broadcast = move |kind: &str, payload: Value| {
            if let Ok(mut items) = sink.lock() {
                items.push((kind.to_owned(), payload));
            }
        };
        let result = state.run_tick(false, &[], &clock, &ids, &broadcast);
        assert_eq!(result.scanned, 3);
        assert_eq!(result.sent.len(), 1, "uma sugestão por janela");
        assert_eq!(result.skipped.len(), 2);
        assert!(state.candidates[0].sent_at.is_some());
        assert_eq!(delivered.lock().map(|items| items.len()).unwrap_or(0), 1);
        // Segundo ciclo não reenvia o já entregue.
        let second = state.run_tick(false, &[], &clock, &ids, &broadcast);
        assert_eq!(second.scanned, 2);
    }

    #[test]
    fn coleta_aprovacao_antiga_como_candidato() {
        let mut state = ProactivityState::default();
        let clock = clock_at(T0);
        let approval = ApprovalRequest {
            id: "apr_1".to_owned(),
            capability_id: "studio.files.delete".to_owned(),
            title: "Apagar arquivo".to_owned(),
            summary: String::new(),
            risk: RiskLevel::Destructive,
            input: json!({}),
            actor: "ana".to_owned(),
            user_id: "ana".to_owned(),
            session_id: None,
            source: ToolSource::Api,
            status: ApprovalStatus::Pending,
            created_at: format_iso_ms(T0 - 11 * 60_000),
            expires_at: None,
            consumed_at: None,
            consumed_by: None,
            decided_at: None,
            decided_by: None,
            reason: None,
            request_context: None,
            execution: None,
        };
        let collected = state.collect_default_candidates(&[approval.clone()], &clock);
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0].id, "approval:apr_1");
        assert_eq!(collected[0].user_id, "ana");
        assert!(collected[0].body.contains("Apagar arquivo"));
        // Recente demais: nada.
        let mut recent = approval;
        recent.created_at = format_iso_ms(T0 - 60_000);
        assert!(state
            .collect_default_candidates(&[recent], &clock)
            .is_empty());
    }

    #[test]
    fn hora_local_e_hora_civil() {
        // A hora local depende do fuso da máquina, mas a string e a hora vêm
        // do mesmo deslocamento e precisam ser consistentes.
        for instant in [T0, T0 + 3_600_000, T0 + 86_400_000] {
            let hour = local_hour(instant) as i64;
            let text = local_time_string(instant);
            assert_eq!(text.len(), 8);
            assert_eq!(
                text.split(':').next().and_then(|h| h.parse::<i64>().ok()),
                Some(hour)
            );
        }
    }

    #[test]
    fn capacidades_registradas_no_gateway() {
        let mut gateway = ToolGateway::new(
            Arc::new(crate::control_plane::registry::CapabilityRegistry::embedded().clone()),
            Arc::new(clock_at(T0)),
            Arc::new(ids()),
        );
        let state = register(&mut gateway);
        assert!(state
            .lock()
            .map(|state| state.preferences.is_empty())
            .unwrap_or(false));
    }
}
