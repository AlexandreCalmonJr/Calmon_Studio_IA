//! Leitura do domínio `models` (server/routes/modelsRouter.ts) — Lote Q.
//!
//! ## Fronteira
//!
//! O cofre de credenciais (`provider_vault_keys`) é cifrado pelo Node com
//! AES-256-GCM e um cookie selado; o porte dessa criptografia está em
//! [`crate::vault_crypto`] e o repositório de escrita em [`crate::vault`]. A
//! única leitura migrada aqui é `GET /api/v1/models/vault`, que lista
//! METADADOS (rótulo, provedor, chave mascarada, URL, modelo) sem nunca
//! decifrar a chave; `encrypted_api_key` não é selecionada.
//!
//! Toda operação que cifra/decifra, sela o cookie, sonda provedores, baixa
//! modelos, usa IA ou muta o estado do Node continua no Express.

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

use crate::vault::{sanitize_model_list, EncryptedVaultRecord, ProviderVaultKeyRecord};
use crate::StorageError;

/// `vaultRepo.ts:41-49` — metadados do cofre do dono, default primeiro e
/// depois o mais recente.
pub const LIST_PROVIDER_VAULT_KEYS_SQL: &str = "\
SELECT id, owner_user_id, provider, label, masked_key, base_url, default_model,
       is_active, is_default, last_tested_at, last_test_status, last_test_message
FROM provider_vault_keys
WHERE owner_user_id = ?1
ORDER BY is_default DESC, updated_at DESC";

/// Linha completa do cofre usada por `GET /settings/provider-keys` (inclui
/// modelos detectados/habilitados e o último teste; nunca a chave cifrada).
const LIST_PROVIDER_VAULT_RECORDS_SQL: &str = "\
SELECT id, owner_user_id, provider, label, masked_key, base_url, default_model,
       detected_models_json, enabled_models_json, is_active, is_default,
       last_tested_at, last_test_status, last_test_message, last_latency_ms,
       last_status_code, created_at, updated_at
FROM provider_vault_keys
WHERE owner_user_id = ?1
ORDER BY is_default DESC, updated_at DESC";

/// `getEncryptedProviderVaultRecord(owner, keyIdOrProvider)`.
const GET_ENCRYPTED_PROVIDER_VAULT_RECORD_SQL: &str = "\
SELECT id, owner_user_id, provider, label, encrypted_api_key, masked_key, base_url,
       default_model, detected_models_json, enabled_models_json, is_active, is_default
FROM provider_vault_keys
WHERE owner_user_id = ?1 AND (id = ?2 OR provider = ?2)
ORDER BY is_default DESC, updated_at DESC
LIMIT 1";

/// `getDefaultEncryptedProviderVaultRecord(owner)`.
const GET_DEFAULT_ENCRYPTED_PROVIDER_VAULT_RECORD_SQL: &str = "\
SELECT id, owner_user_id, provider, label, encrypted_api_key, masked_key, base_url,
       default_model, detected_models_json, enabled_models_json, is_active, is_default
FROM provider_vault_keys
WHERE owner_user_id = ?1 AND is_active = 1 AND is_default = 1
ORDER BY updated_at DESC
LIMIT 1";

/// Registros ativos do cofre, incluindo o material cifrado necessário ao
/// roteador. A consulta permanece limitada ao proprietário autenticado.
const LIST_ACTIVE_ENCRYPTED_PROVIDER_VAULT_RECORDS_SQL: &str = "SELECT id, owner_user_id, provider, label, encrypted_api_key, masked_key, base_url, default_model, detected_models_json, enabled_models_json, is_active, is_default FROM provider_vault_keys WHERE owner_user_id = ?1 AND is_active = 1 ORDER BY is_default DESC, updated_at DESC";

/// Linha do cofre no subconjunto consumido por `GET /models/vault`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderVaultKeyRow {
    pub key_id: String,
    pub owner_user_id: String,
    pub provider: String,
    pub label: String,
    pub masked_key: String,
    pub base_url: String,
    pub default_model: String,
    pub is_active: bool,
    pub is_default: bool,
    pub last_tested_at: Option<String>,
    pub last_test_status: Option<String>,
    pub last_test_message: Option<String>,
}

/// Nome exibível de um provedor externo (`EXTERNAL_PROVIDERS[id]?.name`).
///
/// A busca é pela chave EXATA (o Express indexa o objeto sem normalizar): um
/// provedor desconhecido ou com caixa diferente cai no próprio id.
pub fn external_provider_name(provider: &str) -> &str {
    match provider {
        "anthropic" => "Anthropic (Claude)",
        "openai" => "OpenAI (GPT)",
        "deepseek" => "DeepSeek",
        "nvidia" => "NVIDIA NIM",
        "gemini" => "Google Gemini API",
        "cloudflare" => "Cloudflare Workers AI",
        "cohere" => "Cohere",
        "sambanova" => "SambaNova Cloud",
        "hetzner" => "Hetzner Inference API",
        "mistral" => "Mistral API",
        "groq" => "Groq Cloud",
        "openrouter" => "OpenRouter",
        "xai" => "xAI (Grok)",
        "brave" => "Brave Search",
        "tavily" => "Tavily Search",
        "exa" => "Exa Search",
        "custom" => "Endpoint Compatível OpenAI",
        _ => provider,
    }
}

/// Metadados de um provedor externo (`EXTERNAL_PROVIDERS` do providerEngine).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExternalProviderMeta {
    pub id: &'static str,
    pub name: &'static str,
    pub short_label: &'static str,
    pub tier: &'static str,
    pub default_base_url: &'static str,
    pub default_model: &'static str,
    pub env_var: &'static str,
    pub key_prefix_hint: &'static str,
    pub protocol: &'static str,
    /// `suggestedModels` do Node (array serializado no payload de settings).
    pub suggested_models: &'static [&'static str],
    /// `docsHint` do Node (texto exibido no painel de provedores).
    pub docs_hint: &'static str,
}

/// Ordem de `EXTERNAL_PROVIDER_IDS` (usada pelo payload de settings).
pub const EXTERNAL_PROVIDER_IDS: [&str; 20] = [
    "anthropic",
    "openai",
    "deepseek",
    "nvidia",
    "gemini",
    "groq",
    "openrouter",
    "cloudflare",
    "cohere",
    "sambanova",
    "hetzner",
    "mistral",
    "xai",
    "brave",
    "tavily",
    "exa",
    "huggingface",
    "freeai",
    "free_ai",
    "custom",
];

const EXTERNAL_PROVIDERS: [ExternalProviderMeta; 20] = [
    ExternalProviderMeta {
        id: "anthropic",
        name: "Anthropic (Claude)",
        short_label: "Anthropic",
        tier: "primary",
        default_base_url: "https://api.anthropic.com",
        default_model: "claude-sonnet-4-20250514",
        env_var: "ANTHROPIC_API_KEY",
        key_prefix_hint: "sk-ant-...",
        protocol: "anthropic",
        suggested_models: &[
            "claude-sonnet-4-20250514",
            "claude-3-7-sonnet-latest",
            "claude-3-5-haiku-latest",
        ],
        docs_hint: "Ideal para arquitetura de código, raciocínio longo e revisão técnica.",
    },
    ExternalProviderMeta {
        id: "openai",
        name: "OpenAI (GPT)",
        short_label: "OpenAI",
        tier: "primary",
        default_base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        env_var: "OPENAI_API_KEY",
        key_prefix_hint: "sk-proj-... ou sk-...",
        protocol: "openai_compatible",
        suggested_models: &["gpt-4o-mini", "gpt-4o", "o3-mini"],
        docs_hint: "Ecossistema amplo compatível com ferramentas, JSON estruturado e raciocínio rápido.",
    },
    ExternalProviderMeta {
        id: "deepseek",
        name: "DeepSeek",
        short_label: "DeepSeek",
        tier: "primary",
        default_base_url: "https://api.deepseek.com/v1",
        default_model: "deepseek-chat",
        env_var: "DEEPSEEK_API_KEY",
        key_prefix_hint: "sk-...",
        protocol: "openai_compatible",
        suggested_models: &["deepseek-chat", "deepseek-reasoner"],
        docs_hint: "Excelente relação custo/desempenho para engenharia de software e raciocínio passo a passo.",
    },
    ExternalProviderMeta {
        id: "nvidia",
        name: "NVIDIA NIM",
        short_label: "NVIDIA",
        tier: "primary",
        default_base_url: "https://integrate.api.nvidia.com/v1",
        default_model: "nvidia/nemotron-3.5-lightning-30b-a3b",
        env_var: "NVIDIA_API_KEY",
        key_prefix_hint: "nvapi-...",
        protocol: "openai_compatible",
        suggested_models: &[
            "nvidia/nemotron-3.5-lightning-30b-a3b",
            "mistralai/mistral-large-4-1t-a52b",
            "moonshotai/kimi-k3.1-pro",
            "minimaxai/minimax-m3.1-flash",
        ],
        docs_hint: "Inferência acelerada NVIDIA NIM (Nemotron, MiniMax, Kimi, Mistral).",
    },
    ExternalProviderMeta {
        id: "gemini",
        name: "Google Gemini API",
        short_label: "Gemini",
        tier: "primary",
        default_base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        default_model: "gemini-3.1-flash-lite",
        env_var: "GEMINI_API_KEY",
        key_prefix_hint: "AIza...",
        protocol: "openai_compatible",
        suggested_models: &["gemini-3.1-flash-lite", "gemini-4-hydrogen"],
        docs_hint: "API OpenAI-compatible do Gemini; a disponibilidade dos modelos e a cota gratuita dependem do projeto Google AI Studio.",
    },
    ExternalProviderMeta {
        id: "cloudflare",
        name: "Cloudflare Workers AI",
        short_label: "Cloudflare AI",
        tier: "secondary",
        default_base_url: "",
        default_model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        env_var: "CLOUDFLARE_API_TOKEN",
        key_prefix_hint: "token...",
        protocol: "openai_compatible",
        suggested_models: &["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/google/gemma-3-12b-it"],
        docs_hint: "Endpoint OpenAI-compatible por conta: informe a URL /accounts/{account_id}/ai/v1; cota diária em Neurons.",
    },
    ExternalProviderMeta {
        id: "cohere",
        name: "Cohere",
        short_label: "Cohere",
        tier: "secondary",
        default_base_url: "https://api.cohere.ai/compatibility/v1",
        default_model: "command-a-03-2025",
        env_var: "COHERE_API_KEY",
        key_prefix_hint: "...",
        protocol: "openai_compatible",
        suggested_models: &["command-a-03-2025", "command-r-08-2024"],
        docs_hint: "Endpoint de compatibilidade OpenAI; chaves trial possuem limites de avaliação.",
    },
    ExternalProviderMeta {
        id: "sambanova",
        name: "SambaNova Cloud",
        short_label: "SambaNova",
        tier: "secondary",
        default_base_url: "https://api.sambanova.ai/v1",
        default_model: "Meta-Llama-3.3-70B-Instruct",
        env_var: "SAMBANOVA_API_KEY",
        key_prefix_hint: "...",
        protocol: "openai_compatible",
        suggested_models: &["Meta-Llama-3.3-70B-Instruct"],
        docs_hint: "Inferência OpenAI-compatible; verificar cota gratuita ou créditos da conta.",
    },
    ExternalProviderMeta {
        id: "hetzner",
        name: "Hetzner Inference API",
        short_label: "Hetzner Inference",
        tier: "secondary",
        default_base_url: "https://inference.hetzner.com/api/v1",
        default_model: "Qwen/Qwen3.6-35B-A3B-FP8",
        env_var: "HETZNER_INFERENCE_API_KEY",
        key_prefix_hint: "...",
        protocol: "openai_compatible",
        suggested_models: &["Qwen/Qwen3.6-35B-A3B-FP8"],
        docs_hint: "Endpoint experimental OpenAI-compatible; sem SLA e sujeito a alteração.",
    },
    ExternalProviderMeta {
        id: "mistral",
        name: "Mistral API",
        short_label: "Mistral",
        tier: "secondary",
        default_base_url: "https://api.mistral.ai/v1",
        default_model: "mistral-small-latest",
        env_var: "MISTRAL_API_KEY",
        key_prefix_hint: "...",
        protocol: "openai_compatible",
        suggested_models: &["mistral-small-latest", "codestral-latest"],
        docs_hint: "API OpenAI-compatible; acesso gratuito depende do modo/limites habilitados na conta.",
    },
    ExternalProviderMeta {
        id: "groq",
        name: "Groq Cloud",
        short_label: "Groq",
        tier: "secondary",
        default_base_url: "https://api.groq.com/openai/v1",
        default_model: "llama-3.3-70b-versatile",
        env_var: "GROQ_API_KEY",
        key_prefix_hint: "gsk_...",
        protocol: "openai_compatible",
        suggested_models: &[
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
            "qwen-qwq-32b",
        ],
        docs_hint: "Inferência ultrarrápida em LPU para modelos abertos Llama e Qwen.",
    },
    ExternalProviderMeta {
        id: "openrouter",
        name: "OpenRouter",
        short_label: "OpenRouter",
        tier: "secondary",
        default_base_url: "https://openrouter.ai/api/v1",
        default_model: "anthropic/claude-3.5-sonnet",
        env_var: "OPENROUTER_API_KEY",
        key_prefix_hint: "sk-or-v1-...",
        protocol: "openai_compatible",
        suggested_models: &[
            "anthropic/claude-3.5-sonnet",
            "openai/gpt-4o-mini",
            "deepseek/deepseek-r1",
        ],
        docs_hint: "Roteador unificado com acesso a dezenas de modelos sob uma única chave.",
    },
    ExternalProviderMeta {
        id: "xai",
        name: "xAI (Grok)",
        short_label: "xAI Grok",
        tier: "secondary",
        default_base_url: "https://api.x.ai/v1",
        default_model: "grok-2-latest",
        env_var: "XAI_API_KEY",
        key_prefix_hint: "xai-...",
        protocol: "openai_compatible",
        suggested_models: &["grok-2-latest", "grok-beta"],
        docs_hint: "Modelos Grok com protocolo compatível OpenAI.",
    },
    ExternalProviderMeta {
        id: "brave",
        name: "Brave Search",
        short_label: "Brave Search",
        tier: "search",
        default_base_url: "https://api.search.brave.com",
        default_model: "web-search",
        env_var: "BRAVE_SEARCH_API_KEY",
        key_prefix_hint: "Brave API key",
        protocol: "web_search",
        suggested_models: &[],
        docs_hint: "Busca web independente. Usa X-Subscription-Token e endpoint /res/v1/web/search.",
    },
    ExternalProviderMeta {
        id: "tavily",
        name: "Tavily Search",
        short_label: "Tavily",
        tier: "search",
        default_base_url: "https://api.tavily.com",
        default_model: "web-search",
        env_var: "TAVILY_API_KEY",
        key_prefix_hint: "tvly-...",
        protocol: "web_search",
        suggested_models: &[],
        docs_hint: "Busca otimizada para agentes; basic usa 1 crédito e advanced 2 créditos por consulta.",
    },
    ExternalProviderMeta {
        id: "exa",
        name: "Exa Search",
        short_label: "Exa",
        tier: "search",
        default_base_url: "https://api.exa.ai",
        default_model: "web-search",
        env_var: "EXA_API_KEY",
        key_prefix_hint: "Exa API key",
        protocol: "web_search",
        suggested_models: &[],
        docs_hint: "Busca semântica para agentes com resultados e highlights de páginas.",
    },
    ExternalProviderMeta {
        id: "huggingface",
        name: "Hugging Face",
        short_label: "Hugging Face",
        tier: "secondary",
        default_base_url: "https://router.huggingface.co/v1",
        default_model: "Qwen/Qwen2.5-7B-Instruct",
        env_var: "HF_TOKEN",
        key_prefix_hint: "hf_...",
        protocol: "openai_compatible",
        suggested_models: &[
            "Qwen/Qwen2.5-7B-Instruct",
            "meta-llama/Llama-3.1-8B-Instruct",
        ],
        docs_hint: "Inferência de modelos abertos via API compatível OpenAI.",
    },
    ExternalProviderMeta {
        id: "freeai",
        name: "FreeAI",
        short_label: "FreeAI",
        tier: "secondary",
        default_base_url: "https://freeai.com/api/v1",
        default_model: "auto/coding:free",
        env_var: "FREEAI_API_KEY",
        key_prefix_hint: "FreeAI token",
        protocol: "openai_compatible",
        suggested_models: &[
            "auto/coding:free",
            "auto/chat:free",
            "auto/reasoning:free",
        ],
        docs_hint: "API gratuita compatível OpenAI, sem cartão de crédito e sem limite diário de requisições.",
    },
    ExternalProviderMeta {
        id: "free_ai",
        name: "Free.ai",
        short_label: "Free.ai",
        tier: "secondary",
        default_base_url: "https://api.free.ai/v1",
        default_model: "auto",
        env_var: "FREE_AI_API_KEY",
        key_prefix_hint: "sk-free-...",
        protocol: "openai_compatible",
        suggested_models: &[
            "auto",
            "qwen7b",
            "qwen-coder",
            "deepseek-r1",
        ],
        docs_hint: "Chat, imagem, vídeo, voz, música e tradução em uma só chave. Cota diária gratuita de 30.000 tokens.",
    },
    ExternalProviderMeta {
        id: "custom",
        name: "Endpoint Compatível OpenAI",
        short_label: "Custom API",
        tier: "secondary",
        default_base_url: "",
        default_model: "gpt-4o-mini",
        env_var: "CUSTOM_LLM_API_KEY",
        key_prefix_hint: "sk-...",
        protocol: "openai_compatible",
        suggested_models: &[],
        docs_hint: "Qualquer gateway HTTPS compatível com /v1/chat/completions (vLLM, LiteLLM, Together, Mistral).",
    },
];

/// `EXTERNAL_PROVIDERS[id]` pela chave exata.
pub fn external_provider(id: &str) -> Option<&'static ExternalProviderMeta> {
    EXTERNAL_PROVIDERS.iter().find(|meta| meta.id == id)
}

/// `normalizeProviderId(value)`: trim + minúsculas, aliases e ids conhecidos.
pub fn normalize_provider_id(value: &str) -> Option<&'static str> {
    let clean = crate::chat::js_trim(value).to_lowercase();
    if let Some(meta) = external_provider(&clean) {
        return Some(meta.id);
    }
    match clean.as_str() {
        "claude" => Some("anthropic"),
        "grok" => Some("xai"),
        "nim" | "nvidia-nim" => Some("nvidia"),
        _ => None,
    }
}

/// `isBlockedPrivateIp(host)` do providerEngine: locais, privados e metadados.
fn is_blocked_private_ip(host: &str) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr};

    let normalized = host
        .trim_matches(|character| character == '[' || character == ']')
        .to_lowercase();
    if normalized == "localhost"
        || normalized == "metadata.google.internal"
        || normalized == "metadata"
        || normalized.ends_with(".local")
        || normalized.ends_with(".internal")
    {
        return true;
    }

    if let Ok(ip) = normalized.parse::<Ipv4Addr>() {
        let octets = ip.octets();
        let (a, b) = (octets[0], octets[1]);
        if a == 0 || a == 10 || a == 127 {
            return true;
        }
        if a == 169 && b == 254 {
            return true;
        }
        if a == 172 && (16..=31).contains(&b) {
            return true;
        }
        if a == 192 && b == 168 {
            return true;
        }
        if a == 100 && (64..=127).contains(&b) {
            return true;
        }
        return false;
    }

    if normalized.parse::<Ipv6Addr>().is_ok() {
        if normalized == "::1"
            || normalized == "::"
            || normalized.starts_with("fc")
            || normalized.starts_with("fd")
            || normalized.starts_with("fe80")
            || normalized.starts_with("::ffff:127.")
            || normalized.starts_with("::ffff:10.")
            || normalized.starts_with("::ffff:169.254.")
            || normalized.starts_with("::ffff:192.168.")
        {
            return true;
        }
    }
    false
}

/// `validateProviderBaseUrl(provider, rawUrl)`: normaliza ou devolve a
/// mensagem de erro exata do Express.
pub fn validate_provider_base_url(provider: &str, raw_url: &str) -> Result<String, &'static str> {
    let meta = external_provider(provider);
    let candidate = {
        let trimmed = crate::chat::js_trim(raw_url);
        if trimmed.is_empty() {
            meta.map(|meta| meta.default_base_url).unwrap_or("")
        } else {
            trimmed
        }
    };
    if candidate.is_empty() {
        return Err("Informe uma URL HTTPS válida para o endpoint personalizado.");
    }

    let parsed = url::Url::parse(candidate)
        .map_err(|_| "URL de endpoint inválida. Utilize o formato https://api.exemplo.com/v1.")?;
    if parsed.scheme() != "https" {
        return Err("Por segurança, endpoints de provedores externos devem usar HTTPS.");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Não inclua credenciais embutidas na URL do provedor.");
    }
    if let Some(host) = parsed.host_str() {
        if is_blocked_private_ip(host) {
            return Err(
                "Endereços locais, privados ou de metadados de nuvem não são permitidos como provedor externo.",
            );
        }
    }

    // `parsed.toString().replace(/\/+$/, '')`.
    if meta.is_some_and(|meta| meta.protocol == "web_search") {
        let expected_host = match provider {
            "brave" => "api.search.brave.com",
            "tavily" => "api.tavily.com",
            "exa" => "api.exa.ai",
            _ => "",
        };
        if parsed.host_str() != Some(expected_host)
            || parsed.path() != "/"
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err("Provedores de busca devem usar exclusivamente o endpoint HTTPS oficial.");
        }
    }

    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}

/// Repositório read-only do domínio `models`.
#[derive(Debug)]
pub struct ModelsRepository {
    conn: Connection,
}
impl ModelsRepository {
    /// Abre a cópia do banco em modo READ-ONLY (mesma postura do runtime).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// `listProviderVaultKeys(ownerUserId)` limitado às colunas da rota.
    pub fn list_provider_vault_keys(
        &self,
        owner_user_id: &str,
    ) -> Result<Vec<ProviderVaultKeyRow>, StorageError> {
        let mut statement = self.conn.prepare_cached(LIST_PROVIDER_VAULT_KEYS_SQL)?;
        let rows = statement.query_map(params![owner_user_id], |row| {
            // `r.last_tested_at ? String(r.last_tested_at) : null` no Node:
            // string vazia também vira null.
            let optional_text = |index: usize| -> rusqlite::Result<Option<String>> {
                Ok(row
                    .get::<_, Option<String>>(index)?
                    .filter(|value| !value.is_empty()))
            };
            Ok(ProviderVaultKeyRow {
                key_id: row.get(0)?,
                owner_user_id: row.get(1)?,
                provider: row.get(2)?,
                label: row.get(3)?,
                masked_key: row.get(4)?,
                base_url: row.get(5)?,
                default_model: row.get(6)?,
                is_active: row.get::<_, i64>(7)? != 0,
                is_default: row.get::<_, i64>(8)? != 0,
                last_tested_at: optional_text(9)?,
                last_test_status: optional_text(10)?,
                last_test_message: optional_text(11)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `listProviderVaultKeys(owner)` com todos os campos do payload de
    /// settings (a chave cifrada não é selecionada).
    pub fn list_provider_vault_key_records(
        &self,
        owner_user_id: &str,
    ) -> Result<Vec<ProviderVaultKeyRecord>, StorageError> {
        let mut statement = self.conn.prepare_cached(LIST_PROVIDER_VAULT_RECORDS_SQL)?;
        let rows = statement.query_map(params![owner_user_id], |row| {
            let optional_text = |column: &str| -> rusqlite::Result<Option<String>> {
                Ok(row
                    .get::<_, Option<String>>(column)?
                    .filter(|value| !value.is_empty()))
            };
            Ok(ProviderVaultKeyRecord {
                key_id: row.get("id")?,
                owner_user_id: row.get("owner_user_id")?,
                provider: row.get("provider")?,
                label: row.get("label")?,
                masked_key: row.get("masked_key")?,
                base_url: row
                    .get::<_, Option<String>>("base_url")?
                    .unwrap_or_default(),
                default_model: row
                    .get::<_, Option<String>>("default_model")?
                    .unwrap_or_default(),
                detected_models: parse_models_json(row.get("detected_models_json")?),
                enabled_models: parse_models_json(row.get("enabled_models_json")?),
                is_active: row.get::<_, i64>("is_active")? != 0,
                is_default: row.get::<_, i64>("is_default")? != 0,
                last_tested_at: optional_text("last_tested_at")?,
                last_test_status: optional_text("last_test_status")?,
                last_test_message: optional_text("last_test_message")?,
                last_latency_ms: rounded_metric(row.get("last_latency_ms")?),
                last_status_code: rounded_metric(row.get("last_status_code")?),
                created_at: row.get("created_at")?,
                updated_at: row.get("updated_at")?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `getEncryptedProviderVaultRecord(owner, keyIdOrProvider)`.
    pub fn get_encrypted_provider_vault_record(
        &self,
        owner_user_id: &str,
        key_id_or_provider: &str,
    ) -> Result<Option<EncryptedVaultRecord>, StorageError> {
        let mut statement = self
            .conn
            .prepare_cached(GET_ENCRYPTED_PROVIDER_VAULT_RECORD_SQL)?;
        Ok(statement
            .query_row(
                params![owner_user_id, key_id_or_provider],
                encrypted_from_row,
            )
            .optional()?)
    }

    /// `getDefaultEncryptedProviderVaultRecord(owner)`.
    pub fn get_default_encrypted_provider_vault_record(
        &self,
        owner_user_id: &str,
    ) -> Result<Option<EncryptedVaultRecord>, StorageError> {
        let mut statement = self
            .conn
            .prepare_cached(GET_DEFAULT_ENCRYPTED_PROVIDER_VAULT_RECORD_SQL)?;
        Ok(statement
            .query_row(params![owner_user_id], encrypted_from_row)
            .optional()?)
    }

    /// Lista todas as conexões ativas do usuário para seleção pelo HybridRouter.
    pub fn list_active_encrypted_provider_vault_records(
        &self,
        owner_user_id: &str,
    ) -> Result<Vec<EncryptedVaultRecord>, StorageError> {
        let mut statement = self
            .conn
            .prepare_cached(LIST_ACTIVE_ENCRYPTED_PROVIDER_VAULT_RECORDS_SQL)?;
        let rows = statement.query_map(params![owner_user_id], encrypted_from_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Lê evidências de capacidade persistidas para o proprietário autenticado.
    /// A chave do namespace é derivada por hash e o conteúdo não inclui segredos.
    pub fn list_provider_model_capability_evidence(
        &self,
        owner_user_id: &str,
    ) -> Result<serde_json::Value, StorageError> {
        let namespace = crate::vault::provider_model_capability_namespace(owner_user_id);
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                [namespace],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(raw) => serde_json::from_str(&raw).map_err(|error| {
                StorageError::InvalidPath(format!(
                    "Registro de capacidades persistido está inválido: {error}"
                ))
            }),
            None => Ok(serde_json::json!({ "schema_version": 1, "models": [] })),
        }
    }

    /// `nowIso()`: `new Date().toISOString()` com milissegundos, pelo SQLite.
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }
}

/// `sanitizeModelList(safeJsonParse(raw, []))` das colunas `*_models_json`.
fn parse_models_json(raw: Option<String>) -> Vec<String> {
    match raw
        .as_deref()
        .map(serde_json::from_str::<serde_json::Value>)
    {
        Some(Ok(serde_json::Value::Array(items))) => sanitize_model_list(&items, 250),
        _ => Vec::new(),
    }
}

/// `Math.round` de um número finito; `null` fora disso.
fn rounded_metric(value: Option<f64>) -> Option<i64> {
    value
        .filter(|value| value.is_finite())
        .map(|value| value.round() as i64)
}

/// Mesmo mapeamento de `listProviderVaultKeys` para a linha cifrada.
fn encrypted_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EncryptedVaultRecord> {
    Ok(EncryptedVaultRecord {
        key_id: row.get("id")?,
        owner_user_id: row.get("owner_user_id")?,
        provider: row.get("provider")?,
        label: row.get("label")?,
        encrypted_api_key: row.get("encrypted_api_key")?,
        masked_key: row.get("masked_key")?,
        base_url: row
            .get::<_, Option<String>>("base_url")?
            .unwrap_or_default(),
        default_model: row
            .get::<_, Option<String>>("default_model")?
            .unwrap_or_default(),
        detected_models: parse_models_json(row.get("detected_models_json")?),
        enabled_models: parse_models_json(row.get("enabled_models_json")?),
        is_active: row.get::<_, i64>("is_active")? != 0,
        is_default: row.get::<_, i64>("is_default")? != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::{external_provider_name, ModelsRepository};

    fn seeded_db(dir: &std::path::Path) -> std::path::PathBuf {
        let path = dir.join("brain.db");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE provider_vault_keys (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL,
                provider TEXT NOT NULL,
                label TEXT NOT NULL,
                encrypted_api_key TEXT NOT NULL,
                masked_key TEXT NOT NULL,
                base_url TEXT NOT NULL DEFAULT '',
                default_model TEXT NOT NULL DEFAULT '',
                detected_models_json TEXT NOT NULL DEFAULT '[]',
                enabled_models_json TEXT NOT NULL DEFAULT '[]',
                is_active INTEGER NOT NULL DEFAULT 1,
                is_default INTEGER NOT NULL DEFAULT 0,
                last_tested_at TEXT,
                last_test_status TEXT,
                last_test_message TEXT,
                last_latency_ms REAL,
                last_status_code REAL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
             );",
        )
        .unwrap();
        for (id, owner, provider, is_default, updated) in [
            (
                "session_openai",
                "ana",
                "openai",
                1,
                "2026-01-03T00:00:00.000Z",
            ),
            ("session_groq", "ana", "groq", 0, "2026-01-02T00:00:00.000Z"),
            (
                "session_xai",
                "ana",
                "desconhecido",
                0,
                "2026-01-01T00:00:00.000Z",
            ),
            (
                "session_de_outro",
                "beto",
                "openai",
                1,
                "2026-01-04T00:00:00.000Z",
            ),
        ] {
            conn.execute(
                "INSERT INTO provider_vault_keys
                    (id, owner_user_id, provider, label, encrypted_api_key, masked_key,
                     base_url, default_model, is_active, is_default, last_tested_at,
                     last_test_status, last_test_message, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'cifrado', 'sk-***', 'https://api.exemplo', 'modelo-x',
                         1, ?5, '2026-01-05T00:00:00.000Z', 'ok', 'conectado',
                         '2026-01-01T00:00:00.000Z', ?6)",
                rusqlite::params![
                    id,
                    owner,
                    provider,
                    format!("Rótulo {id}"),
                    is_default,
                    updated
                ],
            )
            .unwrap();
        }
        path
    }

    #[test]
    fn lista_metadados_do_dono_com_default_primeiro() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_db(dir.path());
        let repo = ModelsRepository::read_only(&path).unwrap();

        let rows = repo.list_provider_vault_keys("ana").unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].key_id, "session_openai");
        assert!(rows[0].is_default);
        // `updated_at DESC` entre os não-default.
        assert_eq!(rows[1].key_id, "session_groq");
        assert_eq!(rows[2].key_id, "session_xai");
        assert_eq!(rows[0].last_test_status.as_deref(), Some("ok"));
        assert!(repo.list_provider_vault_keys("ninguem").unwrap().is_empty());
    }

    #[test]
    fn nome_do_provedor_usa_chave_exata_com_fallback_para_o_id() {
        assert_eq!(external_provider_name("openai"), "OpenAI (GPT)");
        assert_eq!(
            external_provider_name("custom"),
            "Endpoint Compatível OpenAI"
        );
        assert_eq!(external_provider_name("desconhecido"), "desconhecido");
        assert_eq!(external_provider_name("OpenAI"), "OpenAI");
        assert_eq!(external_provider_name(""), "");
    }

    #[test]
    fn metadados_completos_do_cofre_alimentam_o_payload_de_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_db(dir.path());
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute(
            "UPDATE provider_vault_keys
             SET detected_models_json = '[\"m1\",\"m1\",\" m2 \"]',
                 enabled_models_json = '[\"e1\"]',
                 last_latency_ms = 12.4,
                 last_status_code = 200.9
             WHERE id = 'session_openai'",
            [],
        )
        .unwrap();
        drop(conn);

        let repo = ModelsRepository::read_only(&path).unwrap();
        let rows = repo.list_provider_vault_key_records("ana").unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].key_id, "session_openai");
        assert_eq!(rows[0].detected_models, vec!["m1", "m2"]);
        assert_eq!(rows[0].enabled_models, vec!["e1"]);
        assert_eq!(rows[0].last_latency_ms, Some(12));
        assert_eq!(rows[0].last_status_code, Some(201));
        assert_eq!(rows[0].last_test_status.as_deref(), Some("ok"));
        assert_eq!(rows[2].provider, "desconhecido");
    }

    #[test]
    fn registro_cifrado_e_default_respeitam_dono_e_atividade() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_db(dir.path());
        let repo = ModelsRepository::read_only(&path).unwrap();

        let by_id = repo
            .get_encrypted_provider_vault_record("ana", "session_groq")
            .unwrap()
            .unwrap();
        assert_eq!(by_id.provider, "groq");
        let by_provider = repo
            .get_encrypted_provider_vault_record("ana", "openai")
            .unwrap()
            .unwrap();
        assert_eq!(by_provider.key_id, "session_openai");
        assert_eq!(by_provider.encrypted_api_key, "cifrado");
        assert!(repo
            .get_encrypted_provider_vault_record("beto", "groq")
            .unwrap()
            .is_none());

        let default = repo
            .get_default_encrypted_provider_vault_record("ana")
            .unwrap()
            .unwrap();
        assert_eq!(default.key_id, "session_openai");
        assert!(default.is_default && default.is_active);

        let active = repo
            .list_active_encrypted_provider_vault_records("ana")
            .unwrap();
        assert_eq!(active.len(), 3);
        assert_eq!(active[0].key_id, "session_openai");
        assert!(active
            .iter()
            .all(|record| record.owner_user_id == "ana" && record.is_active));
        assert!(repo
            .list_active_encrypted_provider_vault_records("ninguem")
            .unwrap()
            .is_empty());
        assert_eq!(
            repo.get_default_encrypted_provider_vault_record("beto")
                .unwrap()
                .unwrap()
                .key_id,
            "session_de_outro"
        );
        assert!(repo
            .get_default_encrypted_provider_vault_record("ninguem")
            .unwrap()
            .is_none());
    }

    #[test]
    fn now_iso_segue_o_formato_do_to_iso_string() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_db(dir.path());
        let repo = ModelsRepository::read_only(&path).unwrap();
        let now = repo.now_iso().unwrap();
        assert_eq!(now.len(), "2026-01-01T00:00:00.000Z".len());
        assert!(now.contains('T') && now.ends_with('Z'), "{now}");
    }
}
