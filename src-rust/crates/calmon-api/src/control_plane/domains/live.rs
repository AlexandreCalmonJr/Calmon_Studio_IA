//! Sessões de voz do Modo Live (fatia 3e do ADR-017).
//!
//! Porte de `server/control-plane/liveSessionManager.ts` e do namespace `live`
//! de `capabilities/liveMemory.ts`: ciclo de vida da sessão, token efêmero de
//! curta duração e contrato de barge-in/fallback. O transporte de áudio real
//! (WebRTC/WS) é negociado pelo cliente; aqui nunca trafega áudio bruto nem
//! chave de provedor.
//!
//! `controlPlaneState.liveSessions` (um `Map`) vira [`LiveState`] protegido por
//! `Mutex`; ids e timestamps vêm do relógio/fonte de ids injetados.

use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::clock::{format_iso_ms, Clock, IdSource};
use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};

/// Tempo de vida do token efêmero (`SESSION_TTL_MS`).
pub const SESSION_TTL_MS: i64 = 60_000;
/// Tempo ocioso até uma sessão não encerrada ser considerada órfã (aba
/// fechada/crash sem `live.stop`).
pub const DEFAULT_IDLE_TTL_MS: i64 = 30 * 60 * 1000;

/// TTL ocioso configurável por `CALMON_LIVE_SESSION_TTL_MS`.
pub fn idle_ttl_ms() -> i64 {
    std::env::var("CALMON_LIVE_SESSION_TTL_MS")
        .ok()
        .and_then(|raw| raw.trim().parse::<i64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(DEFAULT_IDLE_TTL_MS)
}

/// Status da sessão Live (`LiveSessionState['status']`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveStatus {
    Opening,
    Active,
    Muted,
    Closing,
    Closed,
}

/// Transporte negociado com o cliente.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveTransport {
    Webrtc,
    Websocket,
    Fallback,
}

/// Modo da sessão.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveMode {
    Live,
    Discreet,
    Focus,
}

/// Sessão de voz (`LiveSessionState` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSessionState {
    pub id: String,
    pub user_id: String,
    pub status: LiveStatus,
    pub transport: LiveTransport,
    pub mode: LiveMode,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_barge_in_at: Option<String>,
    pub fallback_to_text: bool,
    pub tool_calls: u64,
}

/// Retorno de `openLiveSession`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveOpenResult {
    pub session: LiveSessionState,
    pub ephemeral_token: String,
    pub expires_at: String,
    pub fallback_to_text: bool,
}

/// Parâmetros de abertura.
#[derive(Debug, Clone, Copy, Default)]
pub struct LiveOpenInput<'a> {
    pub user_id: &'a str,
    pub mode: Option<LiveMode>,
    pub transport: Option<LiveTransport>,
    pub resume_session_id: Option<&'a str>,
}

/// Estado em memória das sessões Live (o `Map` do Node, em ordem de inserção).
#[derive(Debug, Default)]
pub struct LiveState {
    sessions: Vec<LiveSessionState>,
}

impl LiveState {
    /// Fecha sessões sem atividade há `ttl_ms` (aba fechada/crash sem
    /// `live.stop`) e devolve quantas foram encerradas.
    pub fn prune_stale(&mut self, now_ms: i64, ttl_ms: i64) -> usize {
        let mut pruned = 0;
        for session in &mut self.sessions {
            if session.status == LiveStatus::Closed {
                continue;
            }
            let updated =
                crate::control_plane::clock::parse_iso_ms(&session.updated_at).unwrap_or(now_ms);
            if now_ms.saturating_sub(updated) > ttl_ms {
                session.status = LiveStatus::Closed;
                session.updated_at = format_iso_ms(now_ms);
                pruned += 1;
            }
        }
        pruned
    }

    /// Sessão pelo id (`getLiveSession`).
    pub fn get(&self, id: &str) -> Option<LiveSessionState> {
        self.sessions
            .iter()
            .find(|session| session.id == id)
            .cloned()
    }

    fn get_mut(&mut self, id: &str) -> Option<&mut LiveSessionState> {
        self.sessions.iter_mut().find(|session| session.id == id)
    }

    /// Sessões, opcionalmente de um usuário (`listLiveSessions`).
    pub fn list(&self, user_id: Option<&str>) -> Vec<LiveSessionState> {
        self.sessions
            .iter()
            .filter(|session| match user_id {
                Some(user) => session.user_id == user,
                None => true,
            })
            .cloned()
            .collect()
    }

    /// Abre (ou retoma) a sessão (`openLiveSession`).
    pub fn open(
        &mut self,
        input: LiveOpenInput<'_>,
        clock: &dyn Clock,
        ids: &dyn IdSource,
    ) -> LiveOpenResult {
        let now_ms = clock.now_ms();
        let now = clock.now_iso();
        self.prune_stale(now_ms, idle_ttl_ms());
        let existing = input
            .resume_session_id
            .and_then(|id| self.get(id))
            .filter(|session| {
                session.status != LiveStatus::Closed && session.user_id.as_str() == input.user_id
            });
        let session = match existing {
            Some(mut session) => {
                session.status = LiveStatus::Active;
                session.updated_at = now;
                session
            }
            None => LiveSessionState {
                id: ids.make_id("live", now_ms, 3),
                user_id: input.user_id.to_owned(),
                status: LiveStatus::Active,
                transport: input.transport.unwrap_or(LiveTransport::Websocket),
                mode: input.mode.unwrap_or(LiveMode::Live),
                created_at: now.clone(),
                updated_at: now,
                last_barge_in_at: None,
                fallback_to_text: true,
                tool_calls: 0,
            },
        };
        match self.get_mut(&session.id) {
            Some(slot) => *slot = session.clone(),
            None => self.sessions.push(session.clone()),
        }
        LiveOpenResult {
            ephemeral_token: format!("eph_{}", base64url(&random_bytes(ids, 24))),
            expires_at: format_iso_ms(now_ms.saturating_add(SESSION_TTL_MS)),
            fallback_to_text: session.fallback_to_text,
            session,
        }
    }

    /// Fecha a sessão (`closeLiveSession`): marca `closed`, nunca remove.
    pub fn close(&mut self, id: &str, now: &str) -> Option<LiveSessionState> {
        let session = self.get_mut(id)?;
        session.status = LiveStatus::Closed;
        session.updated_at = now.to_owned();
        Some(session.clone())
    }

    /// Registra barge-in (`interruptLiveSession`).
    pub fn interrupt(&mut self, id: &str, now: &str) -> Option<LiveSessionState> {
        let session = self.get_mut(id)?;
        session.last_barge_in_at = Some(now.to_owned());
        session.updated_at = now.to_owned();
        Some(session.clone())
    }

    /// Muta/desmuta (`setLiveMuted`).
    pub fn set_muted(&mut self, id: &str, muted: bool, now: &str) -> Option<LiveSessionState> {
        let session = self.get_mut(id)?;
        session.status = if muted {
            LiveStatus::Muted
        } else {
            LiveStatus::Active
        };
        session.updated_at = now.to_owned();
        Some(session.clone())
    }

    /// Troca o modo (`setLiveMode`).
    pub fn set_mode(&mut self, id: &str, mode: LiveMode, now: &str) -> Option<LiveSessionState> {
        let session = self.get_mut(id)?;
        session.mode = mode;
        session.updated_at = now.to_owned();
        Some(session.clone())
    }

    /// Conta uma tool call (`countLiveToolCall`).
    pub fn count_tool_call(&mut self, id: &str) {
        if let Some(session) = self.get_mut(id) {
            session.tool_calls += 1;
        }
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Bytes aleatórios a partir do hex do [`IdSource`].
fn random_bytes(ids: &dyn IdSource, count: usize) -> Vec<u8> {
    let hex = ids.random_hex(count);
    hex.as_bytes()
        .chunks(2)
        .filter_map(|pair| {
            let text = std::str::from_utf8(pair).ok()?;
            u8::from_str_radix(text, 16).ok()
        })
        .collect()
}

/// `Buffer.toString('base64url')` sem padding.
fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut output = String::new();
    for chunk in bytes.chunks(3) {
        let first = u32::from(chunk.first().copied().unwrap_or(0));
        let second = u32::from(chunk.get(1).copied().unwrap_or(0));
        let third = u32::from(chunk.get(2).copied().unwrap_or(0));
        let value = (first << 16) | (second << 8) | third;
        output.push(ALPHABET[(value >> 18) as usize & 63] as char);
        output.push(ALPHABET[(value >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            output.push(ALPHABET[(value >> 6) as usize & 63] as char);
        }
        if chunk.len() > 2 {
            output.push(ALPHABET[value as usize & 63] as char);
        }
    }
    output
}

/// Registra os seis handlers do namespace `live` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<LiveState>> {
    let state = Arc::new(Mutex::new(LiveState::default()));

    let s = state.clone();
    gateway.register_handler(
        "live.open",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { open_capability(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "live.close",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let id = input
                    .get("session_id")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Ok(json!({ "session": lock(&s).close(id, &ctx.now_iso()) }))
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "live.interrupt",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let id = input
                    .get("session_id")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Ok(json!({
                    "session": lock(&s).interrupt(id, &ctx.now_iso()),
                    "action": "stop_playback_and_truncate",
                    "budget_ms": 150,
                }))
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "live.mute",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let id = input
                    .get("session_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let muted = input.get("muted").and_then(Value::as_bool).unwrap_or(false);
                let now = ctx.now_iso();
                let (previous, session) = {
                    let mut state = lock(&s);
                    let previous = state.get(&id).map(|session| session.status);
                    let session = state.set_muted(&id, muted, &now);
                    (previous, session)
                };
                let undo_state = s.clone();
                ctx.register_undo(UndoRegistration::new(
                    "Restaurar mute da sessão",
                    Box::new(move || {
                        let undo_state = undo_state.clone();
                        let id = id.clone();
                        let now = now.clone();
                        Box::pin(async move {
                            if let Some(previous) = previous {
                                lock(&undo_state).set_muted(
                                    &id,
                                    previous == LiveStatus::Muted,
                                    &now,
                                );
                            }
                            Ok(())
                        })
                    }),
                ));
                Ok(json!({ "session": session }))
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "live.set_mode",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let id = input
                    .get("session_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let mode = input
                    .get("mode")
                    .and_then(|mode| serde_json::from_value::<LiveMode>(mode.clone()).ok())
                    .unwrap_or(LiveMode::Live);
                let now = ctx.now_iso();
                let (previous, session) = {
                    let mut state = lock(&s);
                    let previous = state.get(&id).map(|session| session.mode);
                    let session = state.set_mode(&id, mode, &now);
                    (previous, session)
                };
                let undo_state = s.clone();
                ctx.register_undo(UndoRegistration::new(
                    "Restaurar modo da sessão",
                    Box::new(move || {
                        let undo_state = undo_state.clone();
                        let id = id.clone();
                        let now = now.clone();
                        Box::pin(async move {
                            if let Some(previous) = previous {
                                lock(&undo_state).set_mode(&id, previous, &now);
                            }
                            Ok(())
                        })
                    }),
                ));
                Ok(json!({ "session": session }))
            })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "live.status",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move {
                let state = lock(&s);
                let session = input
                    .get("session_id")
                    .and_then(Value::as_str)
                    .and_then(|id| state.get(id));
                Ok(json!({ "session": session, "sessions": state.list(None) }))
            })
        }),
    );

    state
}

/// `live.open`: abre e registra undo para encerrar a sessão criada.
fn open_capability(
    state: &Arc<Mutex<LiveState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let opened = lock(state).open(
        LiveOpenInput {
            user_id: &ctx.tool.user_id,
            mode: input
                .get("mode")
                .and_then(|mode| serde_json::from_value::<LiveMode>(mode.clone()).ok()),
            transport: input.get("transport").and_then(|transport| {
                serde_json::from_value::<LiveTransport>(transport.clone()).ok()
            }),
            resume_session_id: input
                .get("resume_session_id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty()),
        },
        ctx.clock.as_ref(),
        ctx.ids.as_ref(),
    );
    let session_state = state.clone();
    let session_id = opened.session.id.clone();
    let now = ctx.now_iso();
    ctx.register_undo(UndoRegistration::new(
        "Encerrar sessão Live",
        Box::new(move || {
            let session_state = session_state.clone();
            let session_id = session_id.clone();
            let now = now.clone();
            Box::pin(async move {
                lock(&session_state).close(&session_id, &now);
                Ok(())
            })
        }),
    ));
    serde_json::to_value(opened).map_err(|error| format!("sessão não serializável: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};

    const T0: i64 = 1_700_000_000_000;
    const T0_ISO: &str = "2023-11-14T22:13:20.000Z";

    fn clock() -> FixedClock {
        FixedClock::new(T0)
    }

    fn ids() -> SequentialIdSource {
        SequentialIdSource::new(0)
    }

    #[test]
    fn abre_fecha_e_retoma_sessao() {
        let mut state = LiveState::default();
        let ids = ids();
        let opened = state.open(
            LiveOpenInput {
                user_id: "ana",
                ..LiveOpenInput::default()
            },
            &clock(),
            &ids,
        );
        assert_eq!(opened.session.status, LiveStatus::Active);
        assert_eq!(opened.session.transport, LiveTransport::Websocket);
        assert_eq!(opened.session.mode, LiveMode::Live);
        assert!(opened.ephemeral_token.starts_with("eph_"));
        assert_eq!(opened.expires_at, "2023-11-14T22:14:20.000Z");
        assert!(opened.fallback_to_text);

        let resumed = state.open(
            LiveOpenInput {
                user_id: "ana",
                mode: Some(LiveMode::Focus),
                resume_session_id: Some(&opened.session.id),
                transport: None,
            },
            &clock(),
            &ids,
        );
        assert_eq!(resumed.session.id, opened.session.id);
        assert_eq!(resumed.session.status, LiveStatus::Active);

        // Outro proprietário não pode retomar nem assumir o contexto da sessão.
        let foreign = state.open(
            LiveOpenInput {
                user_id: "beto",
                resume_session_id: Some(&opened.session.id),
                ..LiveOpenInput::default()
            },
            &clock(),
            &ids,
        );
        assert_ne!(foreign.session.id, opened.session.id);
        assert_eq!(state.get(&opened.session.id).unwrap().user_id, "ana");

        let closed = state.close(&opened.session.id, T0_ISO).expect("fecha");
        assert_eq!(closed.status, LiveStatus::Closed);
        // Retomar sessão fechada cria outra.
        let fresh = state.open(
            LiveOpenInput {
                user_id: "ana",
                resume_session_id: Some(&opened.session.id),
                ..LiveOpenInput::default()
            },
            &clock(),
            &ids,
        );
        assert_ne!(fresh.session.id, opened.session.id);
        assert_eq!(state.list(Some("ana")).len(), 2);
        let foreign_sessions = state.list(Some("beto"));
        assert_eq!(foreign_sessions.len(), 1);
        assert_eq!(foreign_sessions[0].id, foreign.session.id);
        assert_ne!(foreign_sessions[0].id, opened.session.id);
    }

    #[test]
    fn sessao_ociosa_e_encerrada_pelo_ttl() {
        let mut state = LiveState::default();
        let ids = ids();
        let opened = state.open(
            LiveOpenInput {
                user_id: "ana",
                ..LiveOpenInput::default()
            },
            &clock(),
            &ids,
        );
        let id = opened.session.id;
        // Atividade recente: nada a podar.
        assert_eq!(state.prune_stale(T0 + 1_000, 60_000), 0);
        assert_ne!(state.get(&id).map(|s| s.status), Some(LiveStatus::Closed));
        // Ociosa além do TTL: encerra (nunca remove).
        assert_eq!(state.prune_stale(T0 + 61_000, 60_000), 1);
        let pruned = state.get(&id).expect("sessão continua no estado");
        assert_eq!(pruned.status, LiveStatus::Closed);
        assert_eq!(state.list(None).len(), 1);
        // Já encerrada: não conta de novo.
        assert_eq!(state.prune_stale(T0 + 120_000, 60_000), 0);
    }

    #[test]
    fn muta_modo_e_conta_tool_calls() {
        let mut state = LiveState::default();
        let ids = ids();
        let opened = state.open(
            LiveOpenInput {
                user_id: "ana",
                ..LiveOpenInput::default()
            },
            &clock(),
            &ids,
        );
        let id = opened.session.id;
        assert_eq!(
            state
                .set_muted(&id, true, T0_ISO)
                .map(|session| session.status),
            Some(LiveStatus::Muted)
        );
        assert_eq!(
            state
                .set_mode(&id, LiveMode::Discreet, T0_ISO)
                .map(|session| session.mode),
            Some(LiveMode::Discreet)
        );
        let interrupted = state.interrupt(&id, T0_ISO).expect("interrompe");
        assert_eq!(interrupted.last_barge_in_at.as_deref(), Some(T0_ISO));
        state.count_tool_call(&id);
        state.count_tool_call(&id);
        assert_eq!(state.get(&id).map(|session| session.tool_calls), Some(2));
        assert!(state.get("live_inexistente").is_none());
    }

    #[test]
    fn token_efemero_e_base64url() {
        assert_eq!(base64url(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b""), "");
        let token = format!("eph_{}", base64url(&random_bytes(&ids(), 24)));
        assert!(token.starts_with("eph_"));
        assert!(!token.contains('='));
        assert!(token
            .chars()
            .all(|character| character.is_ascii_alphanumeric()
                || character == '-'
                || character == '_'
                || character == 'e'
                || character == 'p'
                || character == 'h'));
    }
}
