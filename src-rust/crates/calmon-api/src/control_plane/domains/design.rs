//! Capacidades de Design (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/design.ts`:
//! `studio.design.get_tokens`, `apply_tokens`, `check_contrast`,
//! `create_variant` e `export_spec`.
//!
//! `controlPlaneState.designTokens` vira [`DesignState`], protegido por `Mutex`
//! e semeado com o token set `brand_default` de `server/control-plane/state.ts`.
//! O artefato de `export_spec` é escrito no estado criativo compartilhado
//! (artefatos), via [`DesignState`]/[`crate::control_plane::domains::creative`].
//! Os handlers de `design` guardam o próprio catálogo de artefatos e o
//! `domains::register` liga os dois estados ao mesmo buffer.

use std::sync::{Arc, Mutex, MutexGuard};

use calmon_storage::{js_string, json_number};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::control_plane::domains::creative::CreativeState;
use crate::control_plane::domains::text::is_js_whitespace;
use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::control_plane::hash::format_f64_js;
use crate::control_plane::live_transport::base64_encode;

/// Id do token set semeado no boot (`controlPlaneState.designTokens[0]`).
pub const BRAND_DEFAULT_ID: &str = "brand_default";

/// Token set de marca (`DesignTokenSet` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DesignTokenSet {
    pub id: String,
    pub name: String,
    pub colors: Map<String, Value>,
    pub typography: Map<String, Value>,
    pub spacing: Vec<Value>,
    pub radius: Vec<Value>,
    pub updated_at: String,
}

/// Estado em memória dos tokens de design.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DesignState {
    /// Token sets, na ordem do estado do Node.
    pub tokens: Vec<DesignTokenSet>,
}

impl DesignState {
    /// Estado inicial com o `brand_default` de `server/control-plane/state.ts`.
    pub fn seeded(now: &str) -> Self {
        let mut colors = Map::new();
        for (key, value) in [
            ("primary", "#f97316"),
            ("secondary", "#38bdf8"),
            ("background", "#0b1120"),
            ("surface", "#111827"),
            ("text", "#f8fafc"),
            ("muted", "#94a3b8"),
            ("success", "#10b981"),
            ("warning", "#f59e0b"),
            ("danger", "#ef4444"),
        ] {
            colors.insert(key.to_owned(), Value::String(value.to_owned()));
        }
        let mut typography = Map::new();
        typography.insert("font_family".to_owned(), json!("Inter"));
        typography.insert("base_size".to_owned(), json!(16));
        typography.insert("scale".to_owned(), json!(1.25));
        typography.insert("weight_regular".to_owned(), json!(400));
        typography.insert("weight_bold".to_owned(), json!(700));
        Self {
            tokens: vec![DesignTokenSet {
                id: BRAND_DEFAULT_ID.to_owned(),
                name: "Marca Padrão".to_owned(),
                colors,
                typography,
                spacing: vec![
                    json!(4),
                    json!(8),
                    json!(12),
                    json!(16),
                    json!(24),
                    json!(32),
                    json!(48),
                    json!(64),
                ],
                radius: vec![json!(4), json!(8), json!(12), json!(16), json!(999)],
                updated_at: now.to_owned(),
            }],
        }
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `parseInt(text, 16)` do JavaScript (NaN quando não há dígito hex).
fn parse_int_hex(text: &str) -> f64 {
    let trimmed = text.trim_start_matches(is_js_whitespace);
    let (sign, rest) = if let Some(rest) = trimmed.strip_prefix('-') {
        (-1.0, rest)
    } else if let Some(rest) = trimmed.strip_prefix('+') {
        (1.0, rest)
    } else {
        (1.0, trimmed)
    };
    let digits: String = rest
        .chars()
        .take_while(|character| character.is_ascii_hexdigit())
        .collect();
    if digits.is_empty() {
        return f64::NAN;
    }
    match u128::from_str_radix(&digits, 16) {
        Ok(value) => sign * (value as f64),
        Err(_) => sign * f64::INFINITY,
    }
}

/// `relativeLuminance` de `design.ts`.
pub fn relative_luminance(hex: &str) -> f64 {
    let clean = hex.replacen('#', "", 1);
    let full = if clean.encode_utf16().count() == 3 {
        clean
            .chars()
            .map(|character| format!("{character}{character}"))
            .collect::<String>()
    } else {
        let mut padded = clean;
        let length = padded.encode_utf16().count();
        if length < 6 {
            for _ in 0..(6 - length) {
                padded.push('0');
            }
        }
        padded
    };
    let units: Vec<u16> = full.encode_utf16().collect();
    let channels = [0_usize, 2, 4].map(|offset| {
        let end = (offset + 2).min(units.len());
        let slice = if offset >= end {
            String::new()
        } else {
            String::from_utf16_lossy(&units[offset..end])
        };
        parse_int_hex(&slice) / 255.0
    });
    let linear = channels.map(|value| {
        if value <= 0.03928 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

/// `Number(value.toFixed(2))` para o contraste.
fn round_to_digits(value: f64, digits: usize) -> f64 {
    if !value.is_finite() {
        return value;
    }
    calmon_storage::js_to_fixed(value, digits)
        .parse::<f64>()
        .unwrap_or(value)
}

/// `contrastRatio` de `design.ts`.
pub fn contrast_ratio(foreground: &str, background: &str) -> f64 {
    let a = relative_luminance(foreground);
    let b = relative_luminance(background);
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    let lighter = a.max(b);
    let darker = a.min(b);
    round_to_digits((lighter + 0.05) / (darker + 0.05), 2)
}

/// Valor interpolado em template literal do JS (`${value}`).
fn js_template_value(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number
            .as_f64()
            .map(format_f64_js)
            .unwrap_or_else(|| number.to_string()),
        Value::String(text) => text.clone(),
        other => js_string(other),
    }
}

/// `studio.design.get_tokens`.
fn get_tokens(state: &Mutex<DesignState>, input: &Value) -> Result<Value, String> {
    let state = lock(state);
    let token_set_id = input
        .get("token_set_id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty());
    let tokens = match token_set_id {
        Some(id) => state
            .tokens
            .iter()
            .filter(|set| set.id == id)
            .cloned()
            .collect::<Vec<_>>(),
        None => state.tokens.clone(),
    };
    Ok(json!({ "tokens": tokens }))
}

/// `studio.design.apply_tokens`.
fn apply_tokens(
    state: &Arc<Mutex<DesignState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let token_set_id = input
        .get("token_set_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let now = ctx.now_iso();
    let (snapshot, colors, typography) = {
        let mut state = lock(state);
        let Some(set) = state.tokens.iter_mut().find(|item| item.id == token_set_id) else {
            return Err("Token set não encontrado.".to_owned());
        };
        let snapshot = set.clone();
        if let Some(Value::Object(changes)) = input.get("colors") {
            for (key, value) in changes {
                set.colors.insert(key.clone(), value.clone());
            }
        }
        if let Some(Value::Object(changes)) = input.get("typography") {
            for (key, value) in changes {
                set.typography.insert(key.clone(), value.clone());
            }
        }
        set.updated_at = now;
        (snapshot, set.colors.clone(), set.typography.clone())
    };

    let undo_state = state.clone();
    let label = format!("Restaurar tokens de {}", snapshot.name);
    ctx.register_undo(UndoRegistration::new(
        label,
        Box::new(move || {
            let undo_state = undo_state.clone();
            let snapshot = snapshot.clone();
            Box::pin(async move {
                let mut state = lock(&undo_state);
                if let Some(slot) = state.tokens.iter_mut().find(|item| item.id == snapshot.id) {
                    *slot = snapshot;
                }
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "token_set_id": token_set_id,
        "colors": colors,
        "typography": typography,
    }))
}

/// `studio.design.check_contrast`.
fn check_contrast(input: &Value) -> Result<Value, String> {
    let foreground = input
        .get("foreground")
        .and_then(Value::as_str)
        .unwrap_or("");
    let background = input
        .get("background")
        .and_then(Value::as_str)
        .unwrap_or("");
    let ratio = contrast_ratio(foreground, background);
    Ok(json!({
        "ratio": json_number(ratio),
        "aa_normal": ratio >= 4.5,
        "aa_large": ratio >= 3.0,
        "aaa_normal": ratio >= 7.0,
        "foreground": foreground,
        "background": background,
    }))
}

/// `studio.design.create_variant`.
fn create_variant(
    state: &Arc<Mutex<DesignState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let base_id = input
        .get("base_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let name = input
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let overrides = match input.get("overrides") {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    let now = ctx.now_iso();
    let variant = {
        let mut state = lock(state);
        let Some(base) = state.tokens.iter().find(|item| item.id == base_id) else {
            return Err("Token set base não encontrado.".to_owned());
        };
        let mut variant = base.clone();
        variant.id = ctx.ids.make_id("tokens", ctx.now_ms(), 3);
        variant.name = name;
        for (key, value) in overrides {
            variant.colors.insert(key, value);
        }
        variant.updated_at = now;
        state.tokens.push(variant.clone());
        variant
    };

    let undo_state = state.clone();
    let variant_id = variant.id.clone();
    let label = format!("Remover variante {}", variant.name);
    ctx.register_undo(UndoRegistration::new(
        label,
        Box::new(move || {
            let undo_state = undo_state.clone();
            let variant_id = variant_id.clone();
            Box::pin(async move {
                lock(&undo_state)
                    .tokens
                    .retain(|item| item.id != variant_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "token_set_id": variant.id,
        "name": variant.name,
        "colors": variant.colors,
    }))
}

/// `studio.design.export_spec`.
fn export_spec(
    state: &Arc<Mutex<DesignState>>,
    creative: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let token_set_id = input
        .get("token_set_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    let set = {
        let state = lock(state);
        state
            .tokens
            .iter()
            .find(|item| item.id == token_set_id)
            .cloned()
    };
    let Some(set) = set else {
        return Err("Token set não encontrado.".to_owned());
    };

    let mut lines = vec![
        format!("# {}", set.name),
        String::new(),
        "## Cores".to_owned(),
    ];
    for (key, value) in &set.colors {
        lines.push(format!("- {key}: {}", js_template_value(value)));
    }
    lines.push(String::new());
    lines.push("## Tipografia".to_owned());
    for (key, value) in &set.typography {
        lines.push(format!("- {key}: {}", js_template_value(value)));
    }
    let markdown = lines.join("\n");
    let size_bytes = markdown.len();
    let artifact_id = ctx.ids.make_id("art", ctx.now_ms(), 3);
    let artifact = crate::control_plane::domains::creative::ArtifactRecord {
        id: artifact_id.clone(),
        kind: "spec".to_owned(),
        title: format!("Spec {}", set.name),
        mime_type: "text/markdown".to_owned(),
        size_bytes,
        url: Some(format!(
            "data:text/markdown;base64,{}",
            base64_encode(markdown.as_bytes())
        )),
        created_at: ctx.now_iso(),
    };
    let title = artifact.title.clone();
    lock(creative).push_artifact(artifact);

    let undo_creative = creative.clone();
    let undo_artifact_id = artifact_id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Remover spec {}", set.name),
        Box::new(move || {
            let undo_creative = undo_creative.clone();
            let artifact_id = undo_artifact_id.clone();
            Box::pin(async move {
                lock(&undo_creative).remove_artifact(&artifact_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({ "artifact_id": artifact_id, "title": title }))
}

/// Registra os cinco handlers de `studio.design`.
///
/// `creative` é o estado do domínio criativo, dono do buffer único de
/// artefatos (`controlPlaneState.artifacts` do Node). Sem ele, um estado novo
/// (só de artefatos) é criado para o domínio.
pub fn register(
    gateway: &mut ToolGateway,
    creative: Option<Arc<Mutex<CreativeState>>>,
) -> Arc<Mutex<DesignState>> {
    let now = gateway.clock().now_iso();
    let state = Arc::new(Mutex::new(DesignState::seeded(&now)));
    let creative = creative.unwrap_or_else(|| Arc::new(Mutex::new(CreativeState::default())));

    let s = state.clone();
    gateway.register_handler(
        "studio.design.get_tokens",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { get_tokens(&s, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.design.apply_tokens",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { apply_tokens(&s, &ctx, &input) })
        }),
    );

    gateway.register_handler(
        "studio.design.check_contrast",
        Arc::new(move |input, _ctx| Box::pin(async move { check_contrast(&input) })),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.design.create_variant",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_variant(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    let creative_for_handler = creative.clone();
    gateway.register_handler(
        "studio.design.export_spec",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            let creative = creative_for_handler.clone();
            Box::pin(async move { export_spec(&s, &creative, &ctx, &input) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway};
    use crate::control_plane::live_transport::base64_encode;
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_design() -> (
        Arc<ToolGateway>,
        Arc<Mutex<DesignState>>,
        Arc<Mutex<CreativeState>>,
    ) {
        let mut gateway = new_gateway();
        let creative = Arc::new(Mutex::new(CreativeState::default()));
        let design = register(&mut gateway, Some(creative.clone()));
        (Arc::new(gateway), design, creative)
    }

    #[tokio::test]
    async fn tokens_padrao_contraste_e_undo() {
        let (gateway, design, _creative) = gateway_with_design();
        let listed = invoke_auto(&gateway, "studio.design.get_tokens", json!({})).await;
        assert_eq!(listed.status, ExecutionStatus::Executed);
        let tokens = &listed.output.unwrap()["tokens"];
        assert_eq!(tokens.as_array().unwrap().len(), 1);
        assert_eq!(tokens[0]["id"], "brand_default");
        assert_eq!(tokens[0]["name"], "Marca Padrão");
        assert_eq!(tokens[0]["colors"]["primary"], "#f97316");
        assert_eq!(tokens[0]["typography"]["base_size"], 16);
        assert_eq!(tokens[0]["spacing"], json!([4, 8, 12, 16, 24, 32, 48, 64]));
        assert_eq!(tokens[0]["radius"], json!([4, 8, 12, 16, 999]));

        let filtered = invoke_auto(
            &gateway,
            "studio.design.get_tokens",
            json!({ "token_set_id": "desconhecido" }),
        )
        .await;
        assert!(filtered.output.unwrap()["tokens"]
            .as_array()
            .unwrap()
            .is_empty());

        let contrast = invoke_auto(
            &gateway,
            "studio.design.check_contrast",
            json!({ "foreground": "#000000", "background": "#ffffff" }),
        )
        .await;
        let output = contrast.output.unwrap();
        assert_eq!(output["ratio"], json!(21));
        assert_eq!(output["aa_normal"], true);
        assert_eq!(output["aa_large"], true);
        assert_eq!(output["aaa_normal"], true);
        assert_eq!(output["foreground"], "#000000");
        assert_eq!(output["background"], "#ffffff");

        // Hex curto e inválido: #fff equivale a #ffffff; inválido vira null.
        let short = invoke_auto(
            &gateway,
            "studio.design.check_contrast",
            json!({ "foreground": "#fff", "background": "#000" }),
        )
        .await;
        assert_eq!(short.output.unwrap()["ratio"], json!(21));
        let invalid = invoke_auto(
            &gateway,
            "studio.design.check_contrast",
            json!({ "foreground": "#zzz", "background": "#000" }),
        )
        .await;
        assert_eq!(invalid.output.unwrap()["ratio"], Value::Null);

        let applied = invoke_auto(
            &gateway,
            "studio.design.apply_tokens",
            json!({
                "token_set_id": "brand_default",
                "colors": { "primary": "#000000", "accent": "#ffffff" },
                "typography": { "base_size": 18 },
            }),
        )
        .await;
        assert_eq!(
            applied.status,
            ExecutionStatus::Executed,
            "{:?}",
            applied.error
        );
        let output = applied.output.unwrap();
        assert_eq!(output["colors"]["primary"], "#000000");
        assert_eq!(output["colors"]["accent"], "#ffffff");
        assert_eq!(output["typography"]["base_size"], 18);
        // Chaves existentes preservam posição; novas vão ao final.
        let color_keys: Vec<&String> = output["colors"].as_object().unwrap().keys().collect();
        assert_eq!(color_keys[0], "primary");
        assert_eq!(color_keys.last().unwrap().as_str(), "accent");
        {
            let design = lock(&design);
            assert_eq!(design.tokens[0].colors["primary"], "#000000");
            assert_eq!(design.tokens[0].colors.len(), 10);
            assert_eq!(design.tokens[0].updated_at, "2023-11-14T22:13:20.000Z");
        }

        let undo = gateway
            .perform_undo(applied.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        {
            let design = lock(&design);
            assert_eq!(design.tokens[0].colors["primary"], "#f97316");
            assert!(design.tokens[0].colors.get("accent").is_none());
            assert_eq!(design.tokens[0].typography["base_size"], 16);
        }

        let missing = invoke_auto(
            &gateway,
            "studio.design.apply_tokens",
            json!({ "token_set_id": "nao_existe" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Token set não encontrado."));
    }

    #[tokio::test]
    async fn variante_deriva_do_base_e_desfaz() {
        let (gateway, design, _creative) = gateway_with_design();
        let created = invoke_auto(
            &gateway,
            "studio.design.create_variant",
            json!({
                "base_id": "brand_default",
                "name": "Marca Escura",
                "overrides": { "primary": "#111111", "background": "#000000" },
            }),
        )
        .await;
        assert_eq!(
            created.status,
            ExecutionStatus::Executed,
            "{:?}",
            created.error
        );
        let output = created.output.clone().unwrap();
        assert_eq!(output["name"], "Marca Escura");
        assert_eq!(output["colors"]["primary"], "#111111");
        assert_eq!(output["colors"]["background"], "#000000");
        assert_eq!(output["colors"]["secondary"], "#38bdf8");
        let variant_id = output["token_set_id"].as_str().unwrap().to_owned();
        assert!(variant_id.starts_with("tokens_"));
        {
            let design = lock(&design);
            assert_eq!(design.tokens.len(), 2);
            assert_eq!(design.tokens[1].id, variant_id);
            assert_eq!(design.tokens[1].typography["font_family"], "Inter");
            assert_eq!(design.tokens[1].spacing, design.tokens[0].spacing);
        }

        let undo = gateway
            .perform_undo(created.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert_eq!(lock(&design).tokens.len(), 1);

        let missing = invoke_auto(
            &gateway,
            "studio.design.create_variant",
            json!({ "base_id": "ausente", "name": "x" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(
            missing.error.as_deref(),
            Some("Token set base não encontrado.")
        );
    }

    #[tokio::test]
    async fn export_spec_gera_markdown_e_artefato_desfazivel() {
        let (gateway, _design, creative) = gateway_with_design();
        let exported = invoke_auto(
            &gateway,
            "studio.design.export_spec",
            json!({ "token_set_id": "brand_default" }),
        )
        .await;
        assert_eq!(
            exported.status,
            ExecutionStatus::Executed,
            "{:?}",
            exported.error
        );
        let output = exported.output.clone().unwrap();
        assert_eq!(output["title"], "Spec Marca Padrão");
        assert!(output["artifact_id"].as_str().unwrap().starts_with("art_"));

        let expected_markdown = "# Marca Padrão\n\n## Cores\n- primary: #f97316\n- secondary: #38bdf8\n- background: #0b1120\n- surface: #111827\n- text: #f8fafc\n- muted: #94a3b8\n- success: #10b981\n- warning: #f59e0b\n- danger: #ef4444\n\n## Tipografia\n- font_family: Inter\n- base_size: 16\n- scale: 1.25\n- weight_regular: 400\n- weight_bold: 700";
        let artifact = lock(&creative).artifacts[0].clone();
        assert_eq!(artifact.kind, "spec");
        assert_eq!(artifact.title, "Spec Marca Padrão");
        assert_eq!(artifact.mime_type, "text/markdown");
        assert_eq!(artifact.size_bytes, expected_markdown.len());
        assert_eq!(
            artifact.url.as_deref(),
            Some(
                format!(
                    "data:text/markdown;base64,{}",
                    base64_encode(expected_markdown.as_bytes())
                )
                .as_str()
            )
        );

        let undo = gateway
            .perform_undo(exported.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert!(lock(&creative).artifacts.is_empty());

        let missing = invoke_auto(
            &gateway,
            "studio.design.export_spec",
            json!({ "token_set_id": "ausente" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Token set não encontrado."));
    }
}
