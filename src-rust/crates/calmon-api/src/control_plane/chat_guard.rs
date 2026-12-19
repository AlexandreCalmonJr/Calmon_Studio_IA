//! Guardas do chat: anexos multimodais e quota/rate limit (fatia 3f do ADR-017).
//!
//! Porte de `validateMultimodalAttachments` (`server/studios/chatStudioLogic.ts`)
//! e `checkChatRateAndQuota` (`server/services/chatSessionPersistence.ts`), com
//! relógio e persistência injetados: nada aqui lê o relógio global nem abre
//! SQLite. O relógio vem de [`Clock`] (`control_plane::clock`) e os registros que
//! o Node lê do `LocalSqliteBrainStore` vêm da trait [`ChatActivityStore`], com
//! uma implementação em memória ([`InMemoryChatActivityStore`]) para testes.
//!
//! # Origem Node
//!
//! - [`validate_multimodal_attachments`] reproduz
//!   `validateMultimodalAttachments(rawList: unknown)` de `chatStudioLogic.ts`:
//!   allowlist de MIME (imagens PNG/JPEG/WEBP, PDF e textos), limite de 10 MB
//!   por arquivo (estimado do base64) e de 6 anexos por mensagem, devolvendo as
//!   mesmas mensagens de erro em pt-BR. O parâmetro `unknown` do Node vira
//!   [`serde_json::Value`] já parseado (equivalente ao corpo JSON recebido).
//! - [`check_chat_rate_and_quota`] reproduz `checkChatRateAndQuota(store,
//!   ownerUserId, rateLimitMessage?)`: primeiro o rate limit em memória
//!   (`serverRateLimit('chat', ...)`, 60 mensagens por minuto por usuário), depois
//!   a cota por usuário (`user_quotas` + agregado do `usage_ledger` no dia/mês
//!   UTC + `evaluateUserQuotaStatus`), devolvendo `{ allowed }` ou
//!   `{ allowed: false, status: 429, body }` como o `chatRouter.ts` entrega ao
//!   cliente.
//!
//! # Diferenças declaradas
//!
//! - O relógio (`Date.now()`/`new Date()`) é sempre injetado; os limites de
//!   data são calculados como `Date.UTC` do Node (inclusive o mapeamento de anos
//!   `0..=99` para `1900..=1999`). O formato ISO do relógio cobre anos de 0000 a
//!   9999, como documentado em `clock.rs`.
// - `slice(0, N)` do JS corta unidades UTF-16; aqui o corte é por `char`
//   (nome do anexo: 140; texto: 120 000; dono: 64). Só diverge quando o limite
//   cai no meio de um par substituto (emoji) ou com caracteres fora do BMP.
// - `trim()` do JS é reproduzido com o conjunto exato de whitespace do
//   ECMAScript (inclui NBSP, BOM, U+2028 etc.).
// - Números em mensagens seguem `Number::toString` (`hash::format_f64_js`,
//   compartilhado com o porte de `canonicalize`) e `toFixed` é implementado com
//   arredondamento exato sobre o binário do `f64` (metade para cima, como o
//   ECMAScript), não com o `Display` do Rust.
// - `max_tokens_per_request` e os campos `warning`/`remaining`/percentuais da
//   avaliação de cota não são modelados: `checkChatRateAndQuota` só observa
//   `allowed` e `reason`, e é só isso que entra na resposta.
// - `SUM` do SQLite usa soma compensada para reais; aqui a soma é a do `f64` na
//   ordem dos registros (o golden usa valores exatamente representáveis).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::clock::{days_from_civil, format_iso_ms, Clock};
use super::hash::format_f64_js;

/// Limite de 10 MB por anexo (`MAX_ATTACHMENT_BYTES` do Node).
pub const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;

/// Limite de 6 anexos por mensagem (`MAX_ATTACHMENTS_PER_MESSAGE`).
pub const MAX_ATTACHMENTS_PER_MESSAGE: usize = 6;

/// Corte de `textContent` aplicado pelo Node antes de medir os bytes.
pub const MAX_TEXT_CONTENT_CHARS: usize = 120_000;

/// Corte do nome do anexo (140 unidades no Node; aqui 140 `char`).
pub const MAX_ATTACHMENT_NAME_CHARS: usize = 140;

/// `RATE_LIMITS.chat.limit`: 60 mensagens por minuto por usuário.
pub const CHAT_RATE_LIMIT: u32 = 60;

/// `RATE_LIMITS.chat.windowMs`: janela do rate limit do chat.
pub const CHAT_RATE_WINDOW_MS: i64 = 60_000;

/// `DEFAULT_USER_QUOTA.daily_request_limit`.
pub const DEFAULT_DAILY_REQUEST_LIMIT: f64 = 250.0;

/// `DEFAULT_USER_QUOTA.monthly_cost_limit_usd`.
pub const DEFAULT_MONTHLY_COST_LIMIT_USD: f64 = 25.0;

/// `DEFAULT_USER_QUOTA.max_tokens_per_request` (não usado pela guarda).
pub const DEFAULT_MAX_TOKENS_PER_REQUEST: f64 = 32_000.0;

/// Dono usado pelo store do Node quando o id vem vazio (`|| 'admin'`).
pub const DEFAULT_OWNER_USER_ID: &str = "admin";

/// Tamanho do corte do dono no store do Node (`.slice(0, 64)`).
pub const OWNER_USER_ID_MAX_CHARS: usize = 64;

const MS_PER_DAY: i64 = 86_400_000;

const ALLOWED_IMAGE_MIMES: &[&str] = &["image/png", "image/jpeg", "image/jpg", "image/webp"];
const ALLOWED_PDF_MIMES: &[&str] = &["application/pdf"];
const ALLOWED_TEXT_MIMES: &[&str] = &[
    "text/plain",
    "text/markdown",
    "text/csv",
    "text/html",
    "text/css",
    "text/javascript",
    "application/json",
    "application/xml",
    "application/javascript",
    "application/typescript",
];

// ===========================================================================
// Anexos multimodais
// ===========================================================================

/// Tipo do anexo validado (`kind` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AttachmentKind {
    /// Imagem PNG/JPEG/WEBP.
    Image,
    /// PDF.
    Pdf,
    /// Texto (MIME `text/*` ou da allowlist).
    Text,
}

/// Anexo aceito por [`validate_multimodal_attachments`].
///
/// Espelha `ValidatedMultimodalAttachment` do Node; `dataBase64` só existe em
/// imagem/PDF e `textContent` só em texto.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedMultimodalAttachment {
    /// Nome saneado (sem CR/LF/TAB, no máximo 140 caracteres).
    pub name: String,
    /// MIME normalizado (minúsculo, sem parâmetros, `image/jpg` → `image/jpeg`).
    pub mime_type: String,
    /// Tipo do anexo.
    pub kind: AttachmentKind,
    /// Conteúdo base64 (imagem/PDF), já sem o prefixo `data:...;base64,`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
    /// Conteúdo textual (texto), cortado em 120 000 caracteres.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_content: Option<String>,
    /// Tamanho estimado em bytes (base64 decodificado ou UTF-8 do texto).
    pub size_bytes: usize,
}

/// Resultado de [`validate_multimodal_attachments`] (`{ valid, errors }`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AttachmentsValidation {
    /// Anexos aceitos, na ordem de entrada.
    pub valid: Vec<ValidatedMultimodalAttachment>,
    /// Mensagens de erro, na ordem de entrada.
    pub errors: Vec<String>,
}

/// Valida os anexos de uma mensagem de chat.
///
/// Equivalente a `validateMultimodalAttachments(rawList)` de
/// `server/studios/chatStudioLogic.ts`. `raw_list` é o JSON já parseado que o
/// Node recebe como `unknown`: quando não é array (ou é array vazio) devolve
/// listas vazias. Acima de 6 itens, registra o erro de limite e valida só os 6
/// primeiros, como o `slice` do Node.
pub fn validate_multimodal_attachments(raw_list: &Value) -> AttachmentsValidation {
    let items = match raw_list {
        Value::Array(items) => items,
        _ => {
            return AttachmentsValidation {
                valid: Vec::new(),
                errors: Vec::new(),
            }
        }
    };
    if items.is_empty() {
        return AttachmentsValidation {
            valid: Vec::new(),
            errors: Vec::new(),
        };
    }

    let mut valid = Vec::new();
    let mut errors = Vec::new();

    if items.len() > MAX_ATTACHMENTS_PER_MESSAGE {
        errors.push(format!(
            "Limite máximo de {MAX_ATTACHMENTS_PER_MESSAGE} anexos por mensagem excedido."
        ));
    }

    for (index, item) in items.iter().take(MAX_ATTACHMENTS_PER_MESSAGE).enumerate() {
        // O Node rejeita null e tipos que não sejam `object`; arrays passam no
        // `typeof` e são tratados como objeto sem as propriedades lidas.
        match item {
            Value::Object(_) | Value::Array(_) => {}
            _ => {
                errors.push(format!("Anexo #{} inválido.", index + 1));
                continue;
            }
        }

        let fallback = format!("anexo_{}", index + 1);

        let mut name: String = js_string_or(item, "name", &fallback)
            .chars()
            .map(|character| match character {
                '\r' | '\n' | '\t' => ' ',
                other => other,
            })
            .collect();
        name = js_trim(&name)
            .chars()
            .take(MAX_ATTACHMENT_NAME_CHARS)
            .collect();
        if name.is_empty() {
            name = fallback;
        }

        let mime_type = normalize_mime_type(&js_string_or(item, "mimeType", "text/plain"));

        if ALLOWED_IMAGE_MIMES.contains(&mime_type.as_str()) {
            let data_base64 = strip_data_url_prefix(&js_string_or(item, "dataBase64", ""));
            if data_base64.is_empty() || !is_base64_text(&data_base64) {
                errors.push(format!("Imagem \"{name}\" sem conteúdo base64 válido."));
                continue;
            }
            let size_bytes = estimate_base64_bytes(&data_base64);
            if size_bytes == 0 || size_bytes > MAX_ATTACHMENT_BYTES {
                errors.push(format!("Imagem \"{name}\" excede o limite de 10 MB."));
                continue;
            }
            valid.push(ValidatedMultimodalAttachment {
                name,
                mime_type,
                kind: AttachmentKind::Image,
                data_base64: Some(data_base64),
                text_content: None,
                size_bytes,
            });
            continue;
        }

        if ALLOWED_PDF_MIMES.contains(&mime_type.as_str()) {
            let data_base64 = strip_data_url_prefix(&js_string_or(item, "dataBase64", ""));
            if data_base64.is_empty() || !is_base64_text(&data_base64) {
                errors.push(format!("PDF \"{name}\" sem conteúdo base64 válido."));
                continue;
            }
            let size_bytes = estimate_base64_bytes(&data_base64);
            if size_bytes == 0 || size_bytes > MAX_ATTACHMENT_BYTES {
                errors.push(format!("PDF \"{name}\" excede o limite de 10 MB."));
                continue;
            }
            valid.push(ValidatedMultimodalAttachment {
                name,
                mime_type,
                kind: AttachmentKind::Pdf,
                data_base64: Some(data_base64),
                text_content: None,
                size_bytes,
            });
            continue;
        }

        if ALLOWED_TEXT_MIMES.contains(&mime_type.as_str()) || mime_type.starts_with("text/") {
            let text_content: String = js_string_or(item, "textContent", "")
                .chars()
                .take(MAX_TEXT_CONTENT_CHARS)
                .collect();
            // Buffer.byteLength(text, 'utf8') == bytes UTF-8 da String do Rust.
            let size_bytes = text_content.len();
            if size_bytes > MAX_ATTACHMENT_BYTES {
                errors.push(format!("Arquivo \"{name}\" excede o limite de 10 MB."));
                continue;
            }
            valid.push(ValidatedMultimodalAttachment {
                name,
                mime_type,
                kind: AttachmentKind::Text,
                data_base64: None,
                text_content: Some(text_content),
                size_bytes,
            });
            continue;
        }

        errors.push(format!(
            "Tipo MIME não permitido para \"{name}\" ({}).",
            if mime_type.is_empty() {
                "desconhecido".to_owned()
            } else {
                mime_type
            }
        ));
    }

    AttachmentsValidation { valid, errors }
}

/// Lê uma propriedade do item como o acesso `item.<key>` do JS.
///
/// Arrays passam no `typeof item === 'object'` do Node mas não têm as
/// propriedades lidas (`name`, `mimeType`, ...), então devolvem `None`.
fn field<'a>(item: &'a Value, key: &str) -> Option<&'a Value> {
    match item {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

/// `String(item[key] || fallback)`: valores falsy caem no fallback.
fn js_string_or(item: &Value, key: &str, fallback: &str) -> String {
    match field(item, key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// `Boolean(value)` do JS para valores vindos de JSON.
fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number
            .as_f64()
            .map(|number| number != 0.0 && !number.is_nan())
            .unwrap_or(true),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `String(value)` do JS para valores vindos de JSON.
///
/// Objetos viram `[object Object]`, arrays são juntados por vírgula (null vira
/// vazio) e números usam `Number::toString` (`hash::format_f64_js`).
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number
            .as_f64()
            .map(format_f64_js)
            .unwrap_or_else(|| number.to_string()),
        Value::String(text) => text.clone(),
        Value::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .map(|item| match item {
                    Value::Null => String::new(),
                    other => js_string(other),
                })
                .collect();
            parts.join(",")
        }
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// Caractere de espaço em branco do ECMAScript (`\s` e `trim()`).
fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        '\u{0009}'..='\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// `String.prototype.trim()` do JS.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `normalizeMimeType` do Node: trim, minúsculas, sem parâmetros e `jpg` → `jpeg`.
fn normalize_mime_type(raw: &str) -> String {
    let clean = js_trim(raw).to_lowercase();
    let base = clean.split(';').next().unwrap_or("");
    if base == "image/jpg" {
        "image/jpeg".to_owned()
    } else {
        base.to_owned()
    }
}

/// `stripDataUrlPrefix` do Node: remove `data:...;base64,` e apara as pontas.
fn strip_data_url_prefix(raw: &str) -> String {
    let trimmed = js_trim(raw);
    match trimmed.find("base64,") {
        Some(index) => js_trim(&trimmed[index + "base64,".len()..]).to_owned(),
        None => trimmed.to_owned(),
    }
}

/// Caractere aceito por `/^[A-Za-z0-9+/=\s]+$/`.
fn is_base64_char(character: char) -> bool {
    character.is_ascii_alphanumeric()
        || matches!(character, '+' | '/' | '=')
        || is_js_whitespace(character)
}

/// `/^[A-Za-z0-9+/=\s]+$/.test(text)` (o texto vazio é checado antes).
fn is_base64_text(text: &str) -> bool {
    text.chars().all(is_base64_char)
}

/// `estimateBase64Bytes`: bytes aproximados do base64, descontando padding.
fn estimate_base64_bytes(base64: &str) -> usize {
    let clean: String = base64
        .chars()
        .filter(|character| !is_js_whitespace(*character))
        .collect();
    if clean.is_empty() {
        return 0;
    }
    let padding = if clean.ends_with("==") {
        2
    } else if clean.ends_with('=') {
        1
    } else {
        0
    };
    // Só chega aqui texto já validado como base64 (ASCII), então len == chars.
    ((clean.len() * 3) / 4).saturating_sub(padding)
}

// ===========================================================================
// Telemetria estimada da inferência
// ===========================================================================

/// Telemetria estimada de um turno (`MessageTelemetry` de `chatStudioLogic.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageTelemetry {
    /// Modelo usado (ou `desconhecido`).
    pub model: String,
    /// Provedor, quando informado.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// Tempo até o primeiro token.
    pub ttft_ms: i64,
    /// Latência total.
    pub latency_ms: i64,
    /// Tokens de conclusão por segundo.
    pub tokens_per_sec: f64,
    /// Tokens de entrada.
    pub prompt_tokens: i64,
    /// Tokens de saída.
    pub completion_tokens: i64,
    /// Soma.
    pub total_tokens: i64,
    /// Custo estimado em USD.
    pub estimated_cost_usd: f64,
}

/// Entrada de [`estimate_inference_telemetry`].
#[derive(Debug, Clone, PartialEq)]
pub struct InferenceTelemetryInput {
    /// Modelo usado.
    pub model: String,
    /// Provedor.
    pub provider: Option<String>,
    /// Caracteres do prompt (pedido + instrução + histórico).
    pub prompt_chars: usize,
    /// Caracteres da resposta.
    pub completion_chars: usize,
    /// Latência total em ms.
    pub latency_ms: i64,
    /// TTFT opcional.
    pub ttft_ms: Option<i64>,
    /// Tokens do prompt medidos pelo provedor (opcional).
    pub prompt_tokens: Option<i64>,
    /// Tokens de conclusão medidos pelo provedor (opcional).
    pub completion_tokens: Option<i64>,
}

/// `MODEL_PRICING_PER_1M` do Node, na ordem de avaliação.
const MODEL_PRICING_PER_1M: &[(&str, f64, f64)] = &[
    (r"(?i)gemini-3\.1-flash-lite|flash-lite", 0.075, 0.30),
    (r"(?i)gemini-4-hydrogen|gemini-2\.5-flash|flash", 0.15, 0.60),
    (
        r"(?i)gemini-4-neon|gemini-4-carbon|gemini-4-argon|pro",
        1.25,
        5.0,
    ),
    (r"(?i)gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini", 0.15, 0.60),
    (r"(?i)gpt-4\.1|gpt-4o|gpt-5", 2.5, 10.0),
    (r"(?i)claude.*haiku", 0.8, 4.0),
    (r"(?i)claude.*sonnet", 3.0, 15.0),
    (r"(?i)claude.*opus", 15.0, 75.0),
    (r"(?i)deepseek", 0.27, 1.1),
    (r"(?i)ollama|qwen|llama|mistral|gemma|phi|local", 0.0, 0.0),
];

/// `estimateInferenceTelemetry` de `chatStudioLogic.ts`.
pub fn estimate_inference_telemetry(input: InferenceTelemetryInput) -> MessageTelemetry {
    let prompt_tokens = match input.prompt_tokens {
        Some(tokens) if tokens > 0 => tokens as f64,
        _ => f64::max(1.0, (f64::max(0.0, input.prompt_chars as f64) / 4.0).ceil()),
    };
    let prompt_tokens = prompt_tokens.round() as i64;
    let completion_tokens = match input.completion_tokens {
        Some(tokens) if tokens > 0 => tokens as f64,
        _ => f64::max(
            1.0,
            (f64::max(0.0, input.completion_chars as f64) / 4.0).ceil(),
        ),
    };
    let completion_tokens = completion_tokens.round() as i64;
    let total_tokens = prompt_tokens + completion_tokens;
    let safe_latency_ms = i64::max(1, (input.latency_ms.max(0) as f64).round() as i64);
    let safe_ttft_ms = match input.ttft_ms {
        Some(ttft) if ttft > 0 => safe_latency_ms.min(ttft),
        _ => i64::max(1, (safe_latency_ms as f64 * 0.28).round() as i64),
    };
    let generation_seconds = f64::max(
        0.05,
        (safe_latency_ms as f64 - safe_ttft_ms as f64 * 0.5) / 1000.0,
    );
    let tokens_per_sec = number_from_js_string(&js_to_fixed(
        completion_tokens as f64 / generation_seconds,
        1,
    ));

    let provider_lower = input.provider.as_deref().unwrap_or("").to_lowercase();
    let is_local = provider_lower.contains("ollama") || provider_lower.contains("local");
    let (input_usd, output_usd) = if is_local {
        (0.0, 0.0)
    } else {
        MODEL_PRICING_PER_1M
            .iter()
            .find(|(pattern, _, _)| {
                regex::Regex::new(pattern)
                    .map(|regex| regex.is_match(&input.model))
                    .unwrap_or(false)
            })
            .map(|(_, input_usd, output_usd)| (*input_usd, *output_usd))
            .unwrap_or((0.25, 1.0))
    };

    let estimated_cost_usd = number_from_js_string(&js_to_fixed(
        (prompt_tokens as f64 / 1_000_000.0) * input_usd
            + (completion_tokens as f64 / 1_000_000.0) * output_usd,
        6,
    ));

    MessageTelemetry {
        model: if input.model.is_empty() {
            "desconhecido".to_owned()
        } else {
            input.model
        },
        provider: input.provider,
        ttft_ms: safe_ttft_ms,
        latency_ms: safe_latency_ms,
        tokens_per_sec,
        prompt_tokens,
        completion_tokens,
        total_tokens,
        estimated_cost_usd,
    }
}

// ===========================================================================
// Rate limit e cota do chat
// ===========================================================================

/// Bucket do rate limiter em memória (`{ count, resetAt }` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitBucket {
    /// Requisições contadas na janela.
    pub count: u32,
    /// Instante (ms desde a epoch) em que a janela expira.
    pub reset_at_ms: i64,
}

/// Linha de `user_quotas` como o store do Node a lê (campos podem faltar/nulos).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct UserQuotaRow {
    /// Limite diário de requisições (valor bruto da coluna).
    pub daily_request_limit: Option<f64>,
    /// Orçamento mensal em USD (valor bruto da coluna).
    pub monthly_cost_limit_usd: Option<f64>,
    /// Máximo de tokens por requisição (não usado pela guarda).
    pub max_tokens_per_request: Option<f64>,
    /// `enforcement_mode` bruto (`warn_only` desativa o bloqueio).
    pub enforcement_mode: Option<String>,
}

/// Linha de `usage_ledger` como o store do Node a lê.
#[derive(Debug, Clone, PartialEq)]
pub struct UsageLedgerEntry {
    /// Dono do registro (filtrado pela consulta do store).
    pub owner_user_id: String,
    /// `created_at` ISO-8601 como gravado no SQLite (TEXT).
    pub created_at: String,
    /// Tokens totais consumidos.
    pub total_tokens: f64,
    /// Custo em USD.
    pub cost_usd: f64,
}

/// Estado que `checkChatRateAndQuota` lê do `LocalSqliteBrainStore`.
///
/// É o ponto de injeção: nenhuma implementação desta trait abre SQLite nem lê o
/// relógio. [`InMemoryChatActivityStore`] reproduz os registros nos testes.
pub trait ChatActivityStore {
    /// Bucket atual de `route::key` (equivalente ao `_buckets` do rate limiter).
    fn rate_limit_bucket(&self, route: &str, key: &str) -> Option<RateLimitBucket>;

    /// Grava o bucket de `route::key` (o Node muta o objeto em memória).
    fn save_rate_limit_bucket(&mut self, route: &str, key: &str, bucket: RateLimitBucket);

    /// Linha de `user_quotas` do dono; `None` quando não existe (usa defaults).
    fn user_quota_row(&self, owner_user_id: &str) -> Option<UserQuotaRow>;

    /// Linhas de `usage_ledger` do dono (`WHERE owner_user_id = ?`).
    fn usage_ledger_entries(&self, owner_user_id: &str) -> Vec<UsageLedgerEntry>;
}

/// Store em memória para testes, com os mesmos dados que o Node lê do SQLite.
#[derive(Debug, Default)]
pub struct InMemoryChatActivityStore {
    buckets: HashMap<String, RateLimitBucket>,
    quota_rows: HashMap<String, UserQuotaRow>,
    usage: Vec<UsageLedgerEntry>,
}

impl InMemoryChatActivityStore {
    /// Store vazio (sem buckets, sem cotas e sem uso).
    pub fn new() -> Self {
        Self::default()
    }

    /// Semeia o bucket de `route::key` como se já houvesse `count` chamadas.
    pub fn seed_rate_bucket(&mut self, route: &str, key: &str, bucket: RateLimitBucket) {
        self.buckets.insert(bucket_key(route, key), bucket);
    }

    /// Insere uma linha de `user_quotas` para o dono.
    pub fn insert_quota_row(&mut self, owner_user_id: &str, row: UserQuotaRow) {
        self.quota_rows.insert(owner_user_id.to_owned(), row);
    }

    /// Insere uma linha de `usage_ledger`.
    pub fn push_usage(&mut self, entry: UsageLedgerEntry) {
        self.usage.push(entry);
    }
}

impl ChatActivityStore for InMemoryChatActivityStore {
    fn rate_limit_bucket(&self, route: &str, key: &str) -> Option<RateLimitBucket> {
        self.buckets.get(&bucket_key(route, key)).copied()
    }

    fn save_rate_limit_bucket(&mut self, route: &str, key: &str, bucket: RateLimitBucket) {
        self.buckets.insert(bucket_key(route, key), bucket);
    }

    fn user_quota_row(&self, owner_user_id: &str) -> Option<UserQuotaRow> {
        self.quota_rows.get(owner_user_id).cloned()
    }

    fn usage_ledger_entries(&self, owner_user_id: &str) -> Vec<UsageLedgerEntry> {
        self.usage
            .iter()
            .filter(|entry| entry.owner_user_id == owner_user_id)
            .cloned()
            .collect()
    }
}

fn bucket_key(route: &str, key: &str) -> String {
    format!("{route}::{key}")
}

/// Corpo do 429 (`{ detail, quota_exceeded? }`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RateAndQuotaBody {
    /// Mensagem entregue ao cliente.
    pub detail: String,
    /// `true` quando o bloqueio veio da cota (não do rate limit).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota_exceeded: Option<bool>,
}

/// Resultado de [`check_chat_rate_and_quota`] (`RateAndQuotaCheckResult`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RateAndQuotaCheckResult {
    /// Se a requisição pode seguir.
    pub allowed: bool,
    /// HTTP 429 quando bloqueada.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    /// Detalhe do bloqueio.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<RateAndQuotaBody>,
}

/// Saída do rate limiter (subconjunto usado pela guarda).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RateLimitOutcome {
    allowed: bool,
    retry_after_ms: i64,
}

/// Configuração de cota já normalizada como `getUserQuota` do Node.
#[derive(Debug, Clone, PartialEq)]
struct UserQuotaConfig {
    daily_request_limit: f64,
    monthly_cost_limit_usd: f64,
    enforcement_mode: String,
}

/// Agregado de `usage_ledger` no dia/mês UTC (`getUserQuotaUsageSnapshot`).
#[derive(Debug, Clone, PartialEq)]
struct QuotaUsageSnapshot {
    requests_today: f64,
    tokens_today: f64,
    cost_month_usd: f64,
    requests_month: f64,
}

/// Avaliação da cota (`evaluateUserQuotaStatus`), só com o que a guarda observa.
#[derive(Debug, Clone, PartialEq)]
struct UserQuotaEvaluation {
    allowed: bool,
    reason: Option<String>,
}

/// `serverRateLimit(route, key, limit, windowMs)` com relógio injetado.
fn server_rate_limit(
    store: &mut dyn ChatActivityStore,
    route: &str,
    key: &str,
    limit: u32,
    window_ms: i64,
    now_ms: i64,
) -> RateLimitOutcome {
    match store.rate_limit_bucket(route, key) {
        Some(bucket) if now_ms <= bucket.reset_at_ms => {
            if bucket.count >= limit {
                RateLimitOutcome {
                    allowed: false,
                    retry_after_ms: bucket.reset_at_ms - now_ms,
                }
            } else {
                let count = bucket.count + 1;
                store.save_rate_limit_bucket(
                    route,
                    key,
                    RateLimitBucket {
                        count,
                        reset_at_ms: bucket.reset_at_ms,
                    },
                );
                RateLimitOutcome {
                    allowed: true,
                    retry_after_ms: 0,
                }
            }
        }
        _ => {
            store.save_rate_limit_bucket(
                route,
                key,
                RateLimitBucket {
                    count: 1,
                    reset_at_ms: now_ms.saturating_add(window_ms),
                },
            );
            RateLimitOutcome {
                allowed: true,
                retry_after_ms: 0,
            }
        }
    }
}

/// Normaliza o dono como o store: `String(id || 'admin').slice(0, 64)`.
fn normalize_owner(owner_user_id: &str) -> String {
    let base = if owner_user_id.is_empty() {
        DEFAULT_OWNER_USER_ID
    } else {
        owner_user_id
    };
    base.chars().take(OWNER_USER_ID_MAX_CHARS).collect()
}

/// `valor || fallback` do JS para números (`0`, `-0` e `NaN` são falsy).
fn js_or_number(value: f64, fallback: f64) -> f64 {
    if value == 0.0 || value.is_nan() {
        fallback
    } else {
        value
    }
}

/// `getUserQuota` do Node (linha ausente/campos falsy caem nos defaults).
fn get_user_quota(store: &dyn ChatActivityStore, owner_user_id: &str) -> UserQuotaConfig {
    match store.user_quota_row(owner_user_id) {
        None => UserQuotaConfig {
            daily_request_limit: DEFAULT_DAILY_REQUEST_LIMIT,
            monthly_cost_limit_usd: DEFAULT_MONTHLY_COST_LIMIT_USD,
            enforcement_mode: "enforce".to_owned(),
        },
        Some(row) => UserQuotaConfig {
            daily_request_limit: row
                .daily_request_limit
                .map(|value| js_or_number(value, DEFAULT_DAILY_REQUEST_LIMIT))
                .unwrap_or(DEFAULT_DAILY_REQUEST_LIMIT),
            monthly_cost_limit_usd: row
                .monthly_cost_limit_usd
                .map(|value| js_or_number(value, DEFAULT_MONTHLY_COST_LIMIT_USD))
                .unwrap_or(DEFAULT_MONTHLY_COST_LIMIT_USD),
            enforcement_mode: if row.enforcement_mode.as_deref() == Some("warn_only") {
                "warn_only".to_owned()
            } else {
                "enforce".to_owned()
            },
        },
    }
}

/// Início do dia UTC em ms, como `Date.UTC(y, m, d)` do Node.
fn utc_day_start_ms(now_ms: i64) -> i64 {
    let iso = format_iso_ms(now_ms);
    date_utc_ms(
        parse_iso_part(&iso, 0, 4),
        parse_iso_part(&iso, 5, 7),
        parse_iso_part(&iso, 8, 10),
    )
}

/// Início do mês UTC em ms, como `Date.UTC(y, m, 1)` do Node.
fn utc_month_start_ms(now_ms: i64) -> i64 {
    let iso = format_iso_ms(now_ms);
    date_utc_ms(parse_iso_part(&iso, 0, 4), parse_iso_part(&iso, 5, 7), 1)
}

fn parse_iso_part(iso: &str, start: usize, end: usize) -> i64 {
    iso.get(start..end)
        .and_then(|part| part.parse::<i64>().ok())
        .unwrap_or(0)
}

/// `Date.UTC(year, month, day)` em ms.
///
/// Reproduz o mapeamento de anos `0..=99` para `1900..=1999` que o JS aplica em
/// `Date.UTC`, para casar com o cálculo do Node.
fn date_utc_ms(year: i64, month: i64, day: i64) -> i64 {
    let year = if (0..=99).contains(&year) {
        year + 1900
    } else {
        year
    };
    days_from_civil(year, month, day) * MS_PER_DAY
}

/// `getUserQuotaUsageSnapshot`: agrega `usage_ledger` do dono no dia e no mês.
///
/// As comparações são lexicográficas em `created_at`, como o `WHERE created_at
/// >= ?` TEXT do SQLite (strings ISO canônicas ordenam cronologicamente; datas
/// malformadas se comportam como no banco).
fn quota_usage_snapshot(
    store: &dyn ChatActivityStore,
    owner_user_id: &str,
    now_ms: i64,
) -> QuotaUsageSnapshot {
    let day_start_iso = format_iso_ms(utc_day_start_ms(now_ms));
    let month_start_iso = format_iso_ms(utc_month_start_ms(now_ms));

    let mut requests_today = 0.0_f64;
    let mut tokens_today = 0.0_f64;
    let mut cost_month = 0.0_f64;
    let mut requests_month = 0.0_f64;

    for entry in store.usage_ledger_entries(owner_user_id) {
        if entry.created_at.as_str() >= day_start_iso.as_str() {
            requests_today += 1.0;
            tokens_today += entry.total_tokens;
        }
        if entry.created_at.as_str() >= month_start_iso.as_str() {
            requests_month += 1.0;
            cost_month += entry.cost_usd;
        }
    }

    QuotaUsageSnapshot {
        requests_today,
        tokens_today,
        // `Number(Number(cost || 0).toFixed(6))` do Node.
        cost_month_usd: number_from_js_string(&js_to_fixed(cost_month, 6)),
        requests_month,
    }
}

/// `evaluateUserQuotaStatus` do Node.
fn evaluate_user_quota_status(
    quota: &UserQuotaConfig,
    usage: &QuotaUsageSnapshot,
) -> UserQuotaEvaluation {
    let daily_limit = f64::max(
        1.0,
        js_or_number(quota.daily_request_limit, DEFAULT_DAILY_REQUEST_LIMIT),
    );
    let monthly_budget = f64::max(
        0.01,
        js_or_number(quota.monthly_cost_limit_usd, DEFAULT_MONTHLY_COST_LIMIT_USD),
    );
    let requests_today = f64::max(0.0, js_or_number(usage.requests_today, 0.0));
    let cost_month = f64::max(0.0, js_or_number(usage.cost_month_usd, 0.0));

    let daily_exceeded = requests_today >= daily_limit;
    let budget_exceeded = cost_month >= monthly_budget;

    let reason = if daily_exceeded {
        Some(format!(
            "Cota diária atingida ({}/{} requisições hoje). Ajuste o limite em Uso & Custos ou aguarde a renovação diária.",
            format_f64_js(requests_today),
            format_f64_js(daily_limit)
        ))
    } else if budget_exceeded {
        Some(format!(
            "Orçamento mensal de IA atingido (US$ {} / US$ {}). Use modelos locais (Ollama) ou ajuste seu limite em Uso & Custos.",
            js_to_fixed(cost_month, 2),
            js_to_fixed(monthly_budget, 2)
        ))
    } else {
        None
    };

    let allowed = if quota.enforcement_mode == "warn_only" {
        true
    } else {
        !daily_exceeded && !budget_exceeded
    };

    UserQuotaEvaluation { allowed, reason }
}

/// Verifica rate limit e cota do chat para um usuário.
///
/// Equivalente a `checkChatRateAndQuota(store, ownerUserId, rateLimitMessage?)`
/// de `server/services/chatSessionPersistence.ts`:
///
/// 1. rate limit de 60 mensagens/minuto por usuário (janela fixa em memória);
/// 2. cota diária de requisições e orçamento mensal em USD do usuário.
///
/// Devolve `{ allowed: true }` ou `{ allowed: false, status: 429, body }` com as
/// mesmas mensagens do Node. `rate_limit_message` substitui a mensagem padrão do
/// rate limit (como no parâmetro opcional do Node; string vazia cai no padrão).
pub fn check_chat_rate_and_quota(
    store: &mut dyn ChatActivityStore,
    clock: &dyn Clock,
    owner_user_id: &str,
    rate_limit_message: Option<&str>,
) -> RateAndQuotaCheckResult {
    let now_ms = clock.now_ms();

    let rate = server_rate_limit(
        store,
        "chat",
        owner_user_id,
        CHAT_RATE_LIMIT,
        CHAT_RATE_WINDOW_MS,
        now_ms,
    );
    if !rate.allowed {
        let detail = match rate_limit_message {
            Some(message) if !message.is_empty() => message.to_owned(),
            _ => format!(
                "Limite de mensagens atingido ({CHAT_RATE_LIMIT}/min). Aguarde {}s.",
                rate.retry_after_ms.saturating_add(999) / 1_000
            ),
        };
        return RateAndQuotaCheckResult {
            allowed: false,
            status: Some(429),
            body: Some(RateAndQuotaBody {
                detail,
                quota_exceeded: None,
            }),
        };
    }

    let owner = normalize_owner(owner_user_id);
    let quota = get_user_quota(store, &owner);
    let usage = quota_usage_snapshot(store, &owner, now_ms);
    let evaluation = evaluate_user_quota_status(&quota, &usage);
    if !evaluation.allowed {
        return RateAndQuotaCheckResult {
            allowed: false,
            status: Some(429),
            body: Some(RateAndQuotaBody {
                detail: evaluation
                    .reason
                    .unwrap_or_else(|| "Cota de uso excedida.".to_owned()),
                quota_exceeded: Some(true),
            }),
        };
    }

    RateAndQuotaCheckResult {
        allowed: true,
        status: None,
        body: None,
    }
}

// ===========================================================================
// Formatação numérica fiel ao JS
// ===========================================================================

/// `Number(text)` para o que [`js_to_fixed`] produz.
fn number_from_js_string(text: &str) -> f64 {
    match text {
        "NaN" => f64::NAN,
        "Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        other => other.parse::<f64>().unwrap_or(f64::NAN),
    }
}

/// `Number.prototype.toFixed(digits)` do ECMAScript.
///
/// Arredonda o valor binário exato do `f64` para `digits` casas decimais com
/// metade para cima (empate escolhe o maior inteiro), como o spec do JS, em vez
/// do arredondamento bancário do `format!`. Para `|x| >= 1e21` o JS devolve a
/// representação de `Number::toString`, reproduzida aqui por
/// [`format_f64_js`].
fn js_to_fixed(value: f64, digits: usize) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 {
            "Infinity".to_owned()
        } else {
            "-Infinity".to_owned()
        };
    }
    if value.abs() >= 1e21 {
        return format_f64_js(value);
    }

    let negative = value < 0.0;
    let magnitude = value.abs();
    let scaled = round_scaled_half_up(magnitude, digits);
    let mut text = scaled.to_string();
    if digits > 0 {
        if text.len() <= digits {
            text.insert_str(0, &"0".repeat(digits + 1 - text.len()));
        }
        let split = text.len() - digits;
        text.insert(split, '.');
    }
    if negative {
        format!("-{text}")
    } else {
        text
    }
}

/// Calcula `round(value * 10^digits)` (metade para cima) de forma exata.
///
/// `value` é decomposto em `mantissa * 2^expoente`; `value * 10^digits` vira
/// `mantissa * 5^digits * 2^(expoente + digits)`. O arredondamento compara o
/// resto com metade exata da potência de dois, sem passar por `f64`.
fn round_scaled_half_up(value: f64, digits: usize) -> u128 {
    if value == 0.0 {
        return 0;
    }
    let bits = value.to_bits();
    let exponent_bits = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1_u64 << 52) - 1);
    let (mantissa, exponent) = if exponent_bits == 0 {
        (fraction, -1074_i32)
    } else {
        (fraction | (1_u64 << 52), exponent_bits - 1023 - 52)
    };

    let mut numerator = u128::from(mantissa);
    for _ in 0..digits {
        numerator = numerator.saturating_mul(5);
    }
    let shift = exponent + digits as i32;

    if shift >= 0 {
        let shift = shift as u32;
        if numerator.leading_zeros() < shift {
            // Defensivo: só ocorreria fora da faixa |x| < 1e21 usada aqui.
            return u128::MAX;
        }
        numerator << shift
    } else {
        let k = (-shift) as u32;
        if k > 128 {
            return 0;
        }
        if k == 128 {
            return u128::from(numerator >= (1_u128 << 127));
        }
        let quotient = numerator >> k;
        let remainder = numerator & ((1_u128 << k) - 1);
        let half = 1_u128 << (k - 1);
        if remainder >= half {
            quotient + 1
        } else {
            quotient
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::FixedClock;
    use serde::Deserialize;
    use serde_json::{json, Value};

    const GOLDEN: &str = include_str!("../../tests/golden/chat_guard.golden.json");

    #[derive(Debug, Deserialize)]
    struct GoldenEntry {
        kind: String,
        input: Value,
        output: Value,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct QuotaCaseInput {
        owner_user_id: String,
        now_ms: i64,
        #[serde(default)]
        rate_limit_message: Option<String>,
        #[serde(default)]
        rate: Option<RateSeed>,
        #[serde(default)]
        quota_row: Option<QuotaRowInput>,
        #[serde(default)]
        usage: Vec<UsageInput>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RateSeed {
        prior_calls: u32,
        window_start_ms: i64,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct QuotaRowInput {
        #[serde(default)]
        daily_request_limit: Option<f64>,
        #[serde(default)]
        monthly_cost_limit_usd: Option<f64>,
        #[serde(default)]
        max_tokens_per_request: Option<f64>,
        #[serde(default)]
        enforcement_mode: Option<String>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct UsageInput {
        owner_user_id: String,
        created_at: String,
        total_tokens: f64,
        cost_usd: f64,
    }

    #[test]
    fn golden_casa_com_as_funcoes_do_node() {
        let entries: Vec<GoldenEntry> = serde_json::from_str(GOLDEN).expect("golden válido");
        assert!(entries.len() >= 40, "golden pequeno: {}", entries.len());

        for (index, entry) in entries.iter().enumerate() {
            match entry.kind.as_str() {
                "attachments" => {
                    let output =
                        serde_json::to_value(validate_multimodal_attachments(&entry.input))
                            .expect("validação serializável");
                    assert_eq!(output, entry.output, "anexos, caso {index}");
                }
                "quota" => {
                    let input: QuotaCaseInput =
                        serde_json::from_value(entry.input.clone()).expect("caso de quota válido");
                    let mut store = InMemoryChatActivityStore::new();
                    if let Some(rate) = &input.rate {
                        if rate.prior_calls > 0 {
                            store.seed_rate_bucket(
                                "chat",
                                &input.owner_user_id,
                                RateLimitBucket {
                                    // O limiter nunca conta acima do limite.
                                    count: rate.prior_calls.min(CHAT_RATE_LIMIT),
                                    reset_at_ms: rate
                                        .window_start_ms
                                        .saturating_add(CHAT_RATE_WINDOW_MS),
                                },
                            );
                        }
                    }
                    if let Some(row) = input.quota_row {
                        store.insert_quota_row(
                            &input.owner_user_id,
                            UserQuotaRow {
                                daily_request_limit: row.daily_request_limit,
                                monthly_cost_limit_usd: row.monthly_cost_limit_usd,
                                max_tokens_per_request: row.max_tokens_per_request,
                                enforcement_mode: row.enforcement_mode,
                            },
                        );
                    }
                    for usage in input.usage {
                        store.push_usage(UsageLedgerEntry {
                            owner_user_id: usage.owner_user_id,
                            created_at: usage.created_at,
                            total_tokens: usage.total_tokens,
                            cost_usd: usage.cost_usd,
                        });
                    }
                    let clock = FixedClock::new(input.now_ms);
                    let result = check_chat_rate_and_quota(
                        &mut store,
                        &clock,
                        &input.owner_user_id,
                        input.rate_limit_message.as_deref(),
                    );
                    let output = serde_json::to_value(result).expect("resultado serializável");
                    assert_eq!(output, entry.output, "quota, caso {index}");
                }
                other => panic!("kind desconhecido no golden: {other}"),
            }
        }
    }

    #[test]
    fn texto_longo_e_cortado_em_120_mil_caracteres() {
        let content = "a".repeat(MAX_TEXT_CONTENT_CHARS + 5);
        let result = validate_multimodal_attachments(&json!([
            { "name": "grande.txt", "mimeType": "text/plain", "textContent": content }
        ]));
        assert!(result.errors.is_empty());
        assert_eq!(result.valid.len(), 1);
        assert_eq!(result.valid[0].size_bytes, MAX_TEXT_CONTENT_CHARS);
        assert_eq!(
            result.valid[0]
                .text_content
                .as_deref()
                .map(str::len)
                .unwrap_or(0),
            MAX_TEXT_CONTENT_CHARS
        );
    }

    #[test]
    fn texto_conta_bytes_utf8_como_o_buffer_do_node() {
        let result = validate_multimodal_attachments(&json!([
            { "name": "acentos.txt", "mimeType": "text/plain", "textContent": "ééé" }
        ]));
        assert_eq!(result.valid[0].size_bytes, 6);
    }

    #[test]
    fn imagem_acima_de_10_mb_e_rejeitada() {
        // 13 981 015 chars base64 → floor(3n/4) = 10 485 761 bytes > 10 MiB.
        let huge = "A".repeat(13_981_015);
        let result = validate_multimodal_attachments(&json!([
            { "name": "gigante.png", "mimeType": "image/png", "dataBase64": huge }
        ]));
        assert!(result.valid.is_empty());
        assert_eq!(
            result.errors,
            vec!["Imagem \"gigante.png\" excede o limite de 10 MB.".to_owned()]
        );
    }

    #[test]
    fn to_fixed_arredonda_metade_para_cima_como_o_js() {
        // Valores conferidos com `(x).toFixed(n)` do Node.
        assert_eq!(js_to_fixed(0.125, 2), "0.13");
        assert_eq!(js_to_fixed(0.375, 2), "0.38");
        assert_eq!(js_to_fixed(1.005, 2), "1.00");
        assert_eq!(js_to_fixed(2.5, 0), "3");
        assert_eq!(js_to_fixed(0.0, 2), "0.00");
        assert_eq!(js_to_fixed(-0.0, 2), "0.00");
        assert_eq!(js_to_fixed(-0.001, 2), "-0.00");
        assert_eq!(js_to_fixed(12.345, 2), "12.35");
        assert_eq!(js_to_fixed(25.0, 2), "25.00");
    }

    #[test]
    fn rate_limit_respeita_janela_e_limite() {
        let clock = FixedClock::new(1_000);
        let mut store = InMemoryChatActivityStore::new();
        for expected in 0..CHAT_RATE_LIMIT {
            let result = check_chat_rate_and_quota(&mut store, &clock, "u", None);
            assert!(result.allowed, "chamada {expected} deveria passar");
        }
        let blocked = check_chat_rate_and_quota(&mut store, &clock, "u", None);
        assert!(!blocked.allowed);
        assert_eq!(blocked.status, Some(429));
        assert_eq!(
            blocked.body.map(|body| body.detail),
            Some("Limite de mensagens atingido (60/min). Aguarde 60s.".to_owned())
        );
        // Janela expirada libera de novo.
        clock.advance(CHAT_RATE_WINDOW_MS + 1);
        assert!(check_chat_rate_and_quota(&mut store, &clock, "u", None).allowed);
    }

    #[test]
    fn telemetria_estima_como_o_node() {
        let telemetry = estimate_inference_telemetry(InferenceTelemetryInput {
            model: "gemini-4-hydrogen".to_owned(),
            provider: Some("gemini".to_owned()),
            prompt_chars: 400,
            completion_chars: 100,
            latency_ms: 1000,
            ttft_ms: None,
            prompt_tokens: None,
            completion_tokens: None,
        });
        assert_eq!(telemetry.prompt_tokens, 100);
        assert_eq!(telemetry.completion_tokens, 25);
        assert_eq!(telemetry.total_tokens, 125);
        assert_eq!(telemetry.ttft_ms, 280);
        assert_eq!(telemetry.latency_ms, 1000);
        assert_eq!(telemetry.tokens_per_sec, 29.1);
        assert_eq!(telemetry.estimated_cost_usd, 0.00003);

        let local = estimate_inference_telemetry(InferenceTelemetryInput {
            model: "qwen".to_owned(),
            provider: Some("Ollama".to_owned()),
            prompt_chars: 4,
            completion_chars: 4,
            latency_ms: 1,
            ttft_ms: Some(1),
            prompt_tokens: Some(2),
            completion_tokens: Some(3),
        });
        assert_eq!(local.prompt_tokens, 2);
        assert_eq!(local.completion_tokens, 3);
        assert_eq!(local.ttft_ms, 1);
        assert_eq!(local.estimated_cost_usd, 0.0);
        assert_eq!(local.model, "qwen");
    }
}
