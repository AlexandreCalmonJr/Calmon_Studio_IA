//! Redação defensiva de credenciais (`server/security/redaction.ts`).
//!
//! Remove padrões com aparência inequívoca de segredo (chaves prefixadas,
//! `Bearer`, atribuições `api_key=`/`password:`/`authorization`) de logs,
//! mensagens de erro e conteúdo persistido. É conservadora: só substitui o
//! que casa com os padrões do Node.
//!
//! # Diferenças declaradas
//!
//! - O padrão de atribuição com quote de fechamento (backreference `\3` do JS)
//!   é reproduzido por um scanner manual, já que o crate `regex` não suporta
//!   backreferences; o resultado é o mesmo texto do Node.

use std::sync::OnceLock;

use regex::Regex;

/// Texto que substitui o segredo.
pub const REDACTED: &str = "[REDACTED]";

/// Padrões de credencial, na ordem do Node.
fn secret_patterns() -> &'static [Regex] {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            r"\bnvapi-[A-Za-z0-9_-]{12,}",
            r"\bsk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{12,}",
            r"\bgsk_[A-Za-z0-9_-]{12,}",
            r"\bxai-[A-Za-z0-9_-]{12,}",
            r"\bAIza[0-9A-Za-z_-]{20,}",
            r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*",
        ]
        .iter()
        .map(|pattern| Regex::new(pattern).expect("regex de segredo válida"))
        .collect()
    })
}

/// Prefixo + separador + quote inicial da atribuição de segredo.
fn assignment_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r#"(?i)\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|authorization)\b(\s*[:=]\s*)(["']?)"#,
        )
        .expect("regex de atribuição válida")
    })
}

/// `redactSecrets(input)` do Node.
pub fn redact_secrets(input: &str) -> String {
    let mut text = input.to_owned();
    if text.is_empty() {
        return text;
    }
    for pattern in secret_patterns() {
        text = pattern.replace_all(&text, REDACTED).into_owned();
    }
    redact_assignments(&text)
}

/// Padrão de atribuição com backreference reproduzido manualmente.
fn redact_assignments(text: &str) -> String {
    let pattern = assignment_pattern();
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for caps in pattern.captures_iter(text) {
        let whole = caps.get(0).expect("match inteiro");
        let prefix = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let separator = caps.get(2).map(|m| m.as_str()).unwrap_or("");
        let quote = caps.get(3).map(|m| m.as_str()).unwrap_or("");
        let rest_start = whole.end();
        let rest = &text[rest_start..];
        let mut secret_end = 0;
        for (index, character) in rest.char_indices() {
            if character.is_whitespace()
                || matches!(character, '"' | '\'' | ',' | ';' | '}')
            {
                break;
            }
            secret_end = index + character.len_utf8();
        }
        if secret_end < 6 {
            continue;
        }
        if !quote.is_empty() && !rest[secret_end..].starts_with(quote) {
            continue;
        }
        out.push_str(&text[last..whole.start()]);
        out.push_str(prefix);
        out.push_str(separator);
        out.push_str(quote);
        out.push_str(REDACTED);
        out.push_str(quote);
        last = rest_start + secret_end;
        if !quote.is_empty() {
            last += quote.len();
        }
    }
    out.push_str(&text[last..]);
    out
}

/// `redactDeep` do Node: redige strings recursivamente (profundidade 6).
pub fn redact_deep(value: &serde_json::Value) -> serde_json::Value {
    redact_deep_at(value, 0)
}

fn redact_deep_at(value: &serde_json::Value, depth: usize) -> serde_json::Value {
    use serde_json::Value;
    if depth > 6 {
        return value.clone();
    }
    match value {
        Value::String(text) => Value::String(redact_secrets(text)),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| redact_deep_at(item, depth + 1))
                .collect(),
        ),
        Value::Object(fields) => {
            let mut out = serde_json::Map::new();
            for (key, item) in fields {
                let secret_key = is_secret_key_name(key);
                if secret_key && matches!(item, Value::String(text) if !text.trim().is_empty()) {
                    out.insert(key.clone(), Value::String(REDACTED.to_owned()));
                } else {
                    out.insert(key.clone(), redact_deep_at(item, depth + 1));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn is_secret_key_name(key: &str) -> bool {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN
        .get_or_init(|| {
            Regex::new(r"(?i)(api[_-]?key|token|secret|password|passwd|authorization|credential)")
                .expect("regex de nome de segredo válida")
        })
        .is_match(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redige_chaves_prefixadas() {
        assert_eq!(
            redact_secrets("chave sk-abcdefghijkl123 fim"),
            "chave [REDACTED] fim"
        );
        assert_eq!(
            redact_secrets("AIzaSyA1234567890abcdefghij"),
            "[REDACTED]"
        );
        assert_eq!(
            redact_secrets("Authorization: Bearer abcdefghijkl.mno"),
            "Authorization: [REDACTED]"
        );
        assert_eq!(redact_secrets("texto sem segredo"), "texto sem segredo");
    }

    #[test]
    fn redige_atribuicoes_mantendo_o_prefixo() {
        assert_eq!(
            redact_secrets("api_key=supersecret123"),
            "api_key=[REDACTED]"
        );
        assert_eq!(
            redact_secrets(r#"password: "minhasenha1""#),
            r#"password: "[REDACTED]""#
        );
        // Segredo curto (< 6) não é redigido, como no Node.
        assert_eq!(redact_secrets("api_key=abc"), "api_key=abc");
    }

    #[test]
    fn redacao_profunda_de_objetos() {
        let value = json!({
            "apiKey": "chave-qualquer",
            "nested": { "note": "sk-abcdefghijkl123", "count": 2 },
            "items": ["Bearer abcdefghijkl.mno"],
        });
        let redacted = redact_deep(&value);
        assert_eq!(redacted["apiKey"], "[REDACTED]");
        assert_eq!(redacted["nested"]["note"], "[REDACTED]");
        assert_eq!(redacted["nested"]["count"], 2);
        assert_eq!(redacted["items"][0], "[REDACTED]");
    }
}
