//! Capacidades de Mídia e voz (ADR-017).
//!
//! Porte do namespace `studio.media` de
//! `server/control-plane/capabilities/mediaVoice.ts`: `play`, `pause`, `next`,
//! `set_voice`, `read_cards` e `status`.
//!
//! `controlPlaneState.media` vira [`MediaState`], protegido por `Mutex` e
//! semeado com `{playing: false, track: null, volume: 70, voice: 'Calmon',
//! updated_at: nowIso()}`. `next` não muta estado e devolve `{...media,
//! advanced: true}` (paridade exata com o Node).

use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};

/// Volume inicial (`controlPlaneState.media.volume`).
pub const DEFAULT_VOLUME: i64 = 70;
/// Voz inicial (`controlPlaneState.media.voice`).
pub const DEFAULT_VOICE: &str = "Calmon";
/// Texto falado quando não há cartões visíveis.
pub const NO_CARDS_TEXT: &str = "Nenhum cartão visível para ler.";

/// Estado de mídia (`MediaState` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaState {
    pub playing: bool,
    pub track: Option<String>,
    pub volume: i64,
    pub voice: String,
    pub updated_at: String,
}

impl MediaState {
    /// Estado inicial do Node com `updated_at` no instante informado.
    pub fn new(updated_at: &str) -> Self {
        Self {
            playing: false,
            track: None,
            volume: DEFAULT_VOLUME,
            voice: DEFAULT_VOICE.to_owned(),
            updated_at: updated_at.to_owned(),
        }
    }

    /// Snapshot JSON na ordem dos campos do Node.
    fn snapshot(&self) -> Value {
        json!({
            "playing": self.playing,
            "track": self.track,
            "volume": self.volume,
            "voice": self.voice,
            "updated_at": self.updated_at,
        })
    }
}

impl Default for MediaState {
    fn default() -> Self {
        Self::new("")
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `studio.media.play`.
fn play(
    state: &Arc<Mutex<MediaState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let query = input
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let previous = {
        let mut media = lock(state);
        let previous = media.clone();
        media.playing = true;
        media.track = Some(query);
        media.updated_at = ctx.now_iso();
        previous
    };

    let undo_state = state.clone();
    ctx.register_undo(UndoRegistration::new(
        "Pausar mídia",
        Box::new(move || {
            let undo_state = undo_state.clone();
            let previous = previous.clone();
            Box::pin(async move {
                *lock(&undo_state) = previous;
                Ok(())
            })
        }),
    ));

    let snapshot = lock(state).snapshot();
    Ok(snapshot)
}

/// `studio.media.pause`.
fn pause(state: &Arc<Mutex<MediaState>>, ctx: &CapabilityContext) -> Result<Value, String> {
    let previous = {
        let mut media = lock(state);
        let previous = media.playing;
        media.playing = false;
        media.updated_at = ctx.now_iso();
        previous
    };

    let undo_state = state.clone();
    ctx.register_undo(UndoRegistration::new(
        "Retomar mídia",
        Box::new(move || {
            let undo_state = undo_state.clone();
            Box::pin(async move {
                lock(&undo_state).playing = previous;
                Ok(())
            })
        }),
    ));

    Ok(lock(state).snapshot())
}

/// `studio.media.next`: não muta estado.
fn next(state: &Mutex<MediaState>) -> Result<Value, String> {
    let media = lock(state);
    Ok(json!({
        "playing": media.playing,
        "track": media.track,
        "volume": media.volume,
        "voice": media.voice,
        "updated_at": media.updated_at,
        "advanced": true,
    }))
}

/// `studio.media.set_voice`.
fn set_voice(
    state: &Arc<Mutex<MediaState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let voice = input
        .get("voice")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let previous = {
        let mut media = lock(state);
        let previous = media.voice.clone();
        media.voice = voice.clone();
        media.updated_at = ctx.now_iso();
        previous
    };

    let undo_state = state.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Restaurar voz {previous}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let previous = previous.clone();
            Box::pin(async move {
                lock(&undo_state).voice = previous;
                Ok(())
            })
        }),
    ));

    let current = lock(state).voice.clone();
    Ok(json!({ "voice": current }))
}

/// `studio.media.read_cards`.
fn read_cards(state: &Mutex<MediaState>, input: &Value) -> Result<Value, String> {
    let cards = input
        .get("cards")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let card_count = cards.len();
    let spoken_text = if cards.is_empty() {
        NO_CARDS_TEXT.to_owned()
    } else {
        cards.join(". ")
    };
    let voice = lock(state).voice.clone();
    Ok(json!({
        "card_count": card_count,
        "spoken_text": spoken_text,
        "voice": voice,
    }))
}

/// Registra os seis handlers do namespace `studio.media` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<MediaState>> {
    let state = Arc::new(Mutex::new(MediaState::new(&gateway.clock().now_iso())));

    let s = state.clone();
    gateway.register_handler(
        "studio.media.play",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { play(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.media.pause",
        Arc::new(move |_input, ctx| {
            let s = s.clone();
            Box::pin(async move { pause(&s, &ctx) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.media.next",
        Arc::new(move |_input, _ctx| {
            let s = s.clone();
            Box::pin(async move { next(&s) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.media.set_voice",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { set_voice(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.media.read_cards",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { read_cards(&s, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.media.status",
        Arc::new(move |_input, _ctx| {
            let s = s.clone();
            Box::pin(async move { Ok(lock(&s).snapshot()) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, T0_ISO};
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_media() -> (Arc<ToolGateway>, Arc<Mutex<MediaState>>) {
        let mut gateway = new_gateway();
        let state = register(&mut gateway);
        (Arc::new(gateway), state)
    }

    #[tokio::test]
    async fn controla_reproducao_voz_e_cartoes_com_undo() {
        let (gateway, state) = gateway_with_media();

        let status = invoke_auto(&gateway, "studio.media.status", json!({})).await;
        assert_eq!(status.status, ExecutionStatus::Executed);
        assert_eq!(
            status.output.unwrap(),
            json!({
                "playing": false,
                "track": null,
                "volume": 70,
                "voice": "Calmon",
                "updated_at": T0_ISO,
            })
        );

        let played = invoke_auto(
            &gateway,
            "studio.media.play",
            json!({ "query": "lofi foco" }),
        )
        .await;
        assert_eq!(played.status, ExecutionStatus::Executed);
        assert_eq!(
            played.output.clone().unwrap(),
            json!({
                "playing": true,
                "track": "lofi foco",
                "volume": 70,
                "voice": "Calmon",
                "updated_at": T0_ISO,
            })
        );

        let next = invoke_auto(&gateway, "studio.media.next", json!({})).await;
        assert_eq!(next.status, ExecutionStatus::Executed);
        let next_output = next.output.unwrap();
        assert_eq!(next_output["playing"], true);
        assert_eq!(next_output["track"], "lofi foco");
        assert_eq!(next_output["advanced"], true);
        let keys: Vec<&String> = next_output.as_object().unwrap().keys().collect();
        assert_eq!(keys.last().unwrap().as_str(), "advanced");
        assert_eq!(lock(&state).track.as_deref(), Some("lofi foco"));

        let paused = invoke_auto(&gateway, "studio.media.pause", json!({})).await;
        assert_eq!(paused.status, ExecutionStatus::Executed);
        assert_eq!(paused.output.as_ref().unwrap()["playing"], false);
        assert_eq!(paused.output.as_ref().unwrap()["track"], "lofi foco");

        // Undo de pausa restaura só `playing`, não o `updated_at`.
        let undo = gateway
            .perform_undo(paused.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert!(lock(&state).playing);

        let voice = invoke_auto(
            &gateway,
            "studio.media.set_voice",
            json!({ "voice": "Clara" }),
        )
        .await;
        assert_eq!(voice.output.unwrap(), json!({ "voice": "Clara" }));
        assert_eq!(lock(&state).voice, "Clara");
        let undo = gateway
            .perform_undo(voice.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert_eq!(lock(&state).voice, "Calmon");

        let cards = invoke_auto(
            &gateway,
            "studio.media.read_cards",
            json!({ "cards": ["Primeiro cartão", "Segundo cartão"] }),
        )
        .await;
        let output = cards.output.unwrap();
        assert_eq!(output["card_count"], 2);
        assert_eq!(output["spoken_text"], "Primeiro cartão. Segundo cartão");
        assert_eq!(output["voice"], "Calmon");

        let empty_cards =
            invoke_auto(&gateway, "studio.media.read_cards", json!({ "cards": [] })).await;
        let output = empty_cards.output.unwrap();
        assert_eq!(output["card_count"], 0);
        assert_eq!(output["spoken_text"], NO_CARDS_TEXT);

        // Undo do play restaura o estado inteiro anterior.
        let undo = gateway
            .perform_undo(played.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        {
            let state = lock(&state);
            assert!(!state.playing);
            assert!(state.track.is_none());
        }
    }

    #[tokio::test]
    async fn entrada_invalida_vira_erro_de_ferramenta() {
        let (gateway, _state) = gateway_with_media();
        let invalid = invoke_auto(&gateway, "studio.media.set_voice", json!({})).await;
        assert_eq!(invalid.status, ExecutionStatus::Failed);
        assert!(invalid
            .error
            .as_deref()
            .unwrap_or_default()
            .starts_with("Entrada inválida: voice:"));
    }
}
