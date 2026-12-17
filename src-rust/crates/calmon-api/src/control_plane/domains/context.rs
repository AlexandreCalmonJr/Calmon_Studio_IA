//! Contexto de tela com redação de PII (fatia 3e do ADR-017).
//!
//! Porte de `server/control-plane/contextService.ts` e das capacidades
//! `context.snapshot`/`context.describe`/`context.redact` de `liveMemory.ts`.
//! Nada é capturado continuamente: o cliente envia um recorte explícito e a PII
//! é removida antes de qualquer uso pelo modelo.
//!
//! O mapa global de snapshots do Node vira [`ContextService`] (estado em
//! `Mutex`, sem variável estática), com no máximo [`MAX_SNAPSHOTS`] recortes por
//! usuário, mais novo primeiro.
//!
//! As regras de PII são portadas verbatim, trocando `\d` por `[0-9]` (o `\d` do
//! Rust casa dígitos Unicode; o do JS é ASCII) e o `/i` por `(?i)`. O `slice`
//! do Node conta unidades UTF-16 e é reproduzido por
//! [`crate::control_plane::domains::text::slice_utf16`].

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::domains::text::{collapse_whitespace, slice_utf16};
use crate::control_plane::gateway::{CapabilityContext, ToolGateway};

/// Teto de snapshots por usuário (`MAX_SNAPSHOTS` do Node).
pub const MAX_SNAPSHOTS: usize = 20;

const MAX_APP: usize = 120;
const MAX_WINDOW_TITLE: usize = 240;
const MAX_TEXT: usize = 12_000;
const MAX_EXCERPT: usize = 600;

/// Recorte de tela registrado (`ContextSnapshotRecord` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSnapshotRecord {
    /// `ctx_<base36(ms)>_<6 hex>`.
    pub id: String,
    /// Dono do recorte.
    pub user_id: String,
    /// Aplicativo de origem.
    pub app: String,
    /// Título da janela.
    pub window_title: String,
    /// Texto já redigido, cortado em 12.000 unidades UTF-16.
    pub text: String,
    /// Nomes das regras de PII que casaram, na ordem de primeira ocorrência.
    pub pii_found: Vec<String>,
    /// ISO-8601 da captura.
    pub created_at: String,
}

/// Resultado da redação de PII (`{ text, found }` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Redaction {
    /// Texto com cada ocorrência trocada por `[NOME_REDACTED]`.
    pub text: String,
    /// Regras que casaram, na ordem de primeira ocorrência.
    pub found: Vec<String>,
}

struct PiiRule {
    name: &'static str,
    regex: Regex,
}

/// Estado em memória do domínio `context` (o `snapshots` do Node).
pub struct ContextService {
    rules: Vec<PiiRule>,
    snapshots: Mutex<HashMap<String, Vec<ContextSnapshotRecord>>>,
}

impl std::fmt::Debug for ContextService {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ContextService")
            .field("rules", &self.rules.len())
            .field("users_with_snapshots", &lock(&self.snapshots).len())
            .finish()
    }
}

impl Default for ContextService {
    fn default() -> Self {
        Self::new()
    }
}

impl ContextService {
    /// Compila as regras de PII do Node uma única vez por serviço.
    pub fn new() -> Self {
        // Mesmas regras e ordem do `PII_RULES` do Node.
        let patterns: [(&'static str, &str); 6] = [
            ("cpf", r"\b[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}\b"),
            (
                "cnpj",
                r"\b[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}\b",
            ),
            ("email", r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"),
            (
                "phone",
                r"(?:\+?55\s*)?\(?[0-9]{2}\)?\s*9?[0-9]{4}[-.\s]?[0-9]{4}\b",
            ),
            ("credit_card", r"\b(?:[0-9][ -]*?){13,16}\b"),
            (
                "api_key",
                r"\b(?:sk|pk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b",
            ),
        ];
        // Regra inválida é omitida (falha fechada apenas para aquela regra);
        // todas as regras do Node compilam, garantido pelos testes.
        let rules = patterns
            .into_iter()
            .filter_map(|(name, pattern)| {
                Regex::new(pattern)
                    .ok()
                    .map(|regex| PiiRule { name, regex })
            })
            .collect();
        Self {
            rules,
            snapshots: Mutex::new(HashMap::new()),
        }
    }

    /// Aplica as regras de PII na ordem do Node (`redactPii`).
    pub fn redact(&self, text: &str) -> Redaction {
        let mut output = text.to_owned();
        let mut found = Vec::new();
        for rule in &self.rules {
            if !rule.regex.is_match(&output) {
                continue;
            }
            found.push(rule.name.to_owned());
            let replacement = format!("[{}_REDACTED]", rule.name.to_uppercase());
            output = rule
                .regex
                .replace_all(&output, replacement.as_str())
                .into_owned();
        }
        Redaction {
            text: output,
            found,
        }
    }

    /// Registra um recorte redigido (`captureContext`).
    pub fn capture(
        &self,
        ctx: &CapabilityContext,
        app: Option<&str>,
        window_title: Option<&str>,
        text: Option<&str>,
    ) -> ContextSnapshotRecord {
        let redacted = self.redact(text.unwrap_or(""));
        let record = ContextSnapshotRecord {
            id: ctx.ids.make_id("ctx", ctx.now_ms(), 3),
            user_id: ctx.tool.user_id.clone(),
            app: slice_utf16(app.unwrap_or(""), MAX_APP),
            window_title: slice_utf16(window_title.unwrap_or(""), MAX_WINDOW_TITLE),
            text: slice_utf16(&redacted.text, MAX_TEXT),
            pii_found: redacted.found,
            created_at: ctx.now_iso(),
        };
        let mut snapshots = lock(&self.snapshots);
        let list = snapshots.entry(record.user_id.clone()).or_default();
        list.insert(0, record.clone());
        list.truncate(MAX_SNAPSHOTS);
        record
    }

    /// Último recorte do usuário (`getLatestContext`).
    pub fn latest(&self, user_id: &str) -> Option<ContextSnapshotRecord> {
        lock(&self.snapshots)
            .get(user_id)
            .and_then(|list| list.first())
            .cloned()
    }

    /// Todos os recortes do usuário, mais novo primeiro (para testes/UI).
    pub fn snapshots(&self, user_id: &str) -> Vec<ContextSnapshotRecord> {
        lock(&self.snapshots)
            .get(user_id)
            .cloned()
            .unwrap_or_default()
    }

    /// Resumo do último contexto já redigido (`describeContext`).
    pub fn describe(&self, user_id: &str, focus: Option<&str>) -> Value {
        let Some(snapshot) = self.latest(user_id) else {
            return json!({
                "available": false,
                "summary": "Nenhum contexto de tela capturado. Peça ao usuário para olhar a tela antes de continuar.",
            });
        };
        let focus_line = match focus {
            Some(focus) if !focus.is_empty() => format!(" Foco solicitado: {focus}."),
            _ => String::new(),
        };
        let excerpt = slice_utf16(collapse_whitespace(&snapshot.text).trim(), MAX_EXCERPT);
        let app = if snapshot.app.is_empty() {
            "desconhecido"
        } else {
            snapshot.app.as_str()
        };
        let window_title = if snapshot.window_title.is_empty() {
            "sem título"
        } else {
            snapshot.window_title.as_str()
        };
        json!({
            "available": true,
            "summary": format!(
                "App: {app} | Janela: {window_title}.{focus_line} Conteúdo (redigido): {excerpt}"
            ),
            "snapshot": snapshot,
        })
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Registra os três handlers de `context` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<ContextService> {
    let service = Arc::new(ContextService::new());

    let s = service.clone();
    gateway.register_handler(
        "context.snapshot",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                let record = s.capture(
                    &ctx,
                    input.get("app").and_then(Value::as_str),
                    input.get("window_title").and_then(Value::as_str),
                    input.get("text").and_then(Value::as_str),
                );
                serde_json::to_value(record)
                    .map_err(|error| format!("snapshot não serializável: {error}"))
            })
        }),
    );

    let s = service.clone();
    gateway.register_handler(
        "context.describe",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move {
                Ok(s.describe(
                    &ctx.tool.user_id,
                    input.get("focus").and_then(Value::as_str),
                ))
            })
        }),
    );

    let s = service.clone();
    gateway.register_handler(
        "context.redact",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move {
                let text = input.get("text").and_then(Value::as_str).unwrap_or("");
                let redaction = s.redact(text);
                Ok(json!({ "text": redaction.text, "found": redaction.found }))
            })
        }),
    );

    service
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::types::{ActorRole, AutonomyLevel, ToolContext};

    const T0: i64 = 1_700_000_000_000;

    fn context() -> CapabilityContext {
        CapabilityContext::new(
            ToolContext::new(
                ActorRole::Admin,
                AutonomyLevel::Autonomous,
                vec!["*".to_owned()],
            ),
            Arc::new(FixedClock::new(T0)),
            Arc::new(SequentialIdSource::new(0)),
        )
    }

    #[test]
    fn regras_de_pii_compilam_e_redigem_na_ordem_do_node() {
        let service = ContextService::new();
        assert_eq!(service.rules.len(), 6, "todas as regras compilam");
        let redaction = service.redact(
            "CPF 123.456.789-09, e-mail foo@bar.com, telefone (11) 98765-4321, \
             cartão 4111 1111 1111 1111, chave sk-abcdefghijklmnop12345",
        );
        assert_eq!(redaction.found, vec!["cpf", "email", "phone", "api_key"]);
        assert!(redaction.text.contains("[CPF_REDACTED]"));
        assert!(redaction.text.contains("[EMAIL_REDACTED]"));
        assert!(redaction.text.contains("[API_KEY_REDACTED]"));
        // A regra de telefone roda antes do cartão e consome parte dele,
        // exatamente como no Node (conferido com o `redactPii` real).
        assert!(redaction.text.contains("41[PHONE_REDACTED] 1111"));
        assert!(!redaction.text.contains("foo@bar.com"));
    }

    #[test]
    fn sem_pii_o_texto_fica_intacto() {
        let service = ContextService::new();
        let redaction = service.redact("Nada sensível aqui.");
        assert_eq!(redaction.text, "Nada sensível aqui.");
        assert!(redaction.found.is_empty());
    }

    #[test]
    fn captura_limita_histórico_e_descreve() {
        let service = ContextService::new();
        let ctx = context();
        assert_eq!(
            service.describe(&ctx.tool.user_id, None)["available"],
            false
        );
        for index in 0..25 {
            service.capture(&ctx, Some("app"), None, Some(&format!("linha {index}")));
        }
        assert_eq!(service.snapshots(&ctx.tool.user_id).len(), MAX_SNAPSHOTS);
        let described = service.describe(&ctx.tool.user_id, Some("editor"));
        assert_eq!(described["available"], true);
        let summary = described["summary"].as_str().unwrap_or_default();
        assert!(summary.contains("Foco solicitado: editor."));
        assert!(summary.contains("linha 24"));
    }

    #[test]
    fn snapshot_corta_texto_e_guarda_pii() {
        let service = ContextService::new();
        let ctx = context();
        let long = "a".repeat(MAX_TEXT + 50);
        let record = service.capture(&ctx, None, None, Some(&format!("{long} a@b.com")));
        // O Node redige o texto inteiro ANTES de cortar: o e-mail no fim é
        // detectado, mas a substituição cai fora do corte de 12.000.
        assert_eq!(record.pii_found, vec!["email"]);
        assert_eq!(record.text.len(), MAX_TEXT);
        assert!(record.text.chars().all(|character| character == 'a'));
        assert!(record.id.starts_with("ctx_"));
        assert_eq!(record.app, "");
    }
}
