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

use rusqlite::{params, Connection, OpenFlags};

use crate::StorageError;

/// `vaultRepo.ts:41-49` — metadados do cofre do dono, default primeiro e
/// depois o mais recente.
pub const LIST_PROVIDER_VAULT_KEYS_SQL: &str = "\
SELECT id, owner_user_id, provider, label, masked_key, base_url, default_model,
       is_active, is_default, last_tested_at, last_test_status, last_test_message
FROM provider_vault_keys
WHERE owner_user_id = ?1
ORDER BY is_default DESC, updated_at DESC";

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
        "groq" => "Groq Cloud",
        "openrouter" => "OpenRouter",
        "xai" => "xAI (Grok)",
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
}

/// Ordem de `EXTERNAL_PROVIDER_IDS` (usada pelo payload de settings).
pub const EXTERNAL_PROVIDER_IDS: [&str; 8] = [
    "anthropic",
    "openai",
    "deepseek",
    "nvidia",
    "groq",
    "openrouter",
    "xai",
    "custom",
];

const EXTERNAL_PROVIDERS: [ExternalProviderMeta; 8] = [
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

    let parsed = url::Url::parse(candidate).map_err(|_| {
        "URL de endpoint inválida. Utilize o formato https://api.exemplo.com/v1."
    })?;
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
    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}

/// Repositório read-only do domínio `models`.
#[derive(Debug)]
pub struct ModelsRepository {
    conn: Connection,
}impl ModelsRepository {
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
                is_active INTEGER NOT NULL DEFAULT 1,
                is_default INTEGER NOT NULL DEFAULT 0,
                last_tested_at TEXT,
                last_test_status TEXT,
                last_test_message TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
             );",
        )
        .unwrap();
        for (id, owner, provider, is_default, updated) in [
            ("session_openai", "ana", "openai", 1, "2026-01-03T00:00:00.000Z"),
            ("session_groq", "ana", "groq", 0, "2026-01-02T00:00:00.000Z"),
            ("session_xai", "ana", "desconhecido", 0, "2026-01-01T00:00:00.000Z"),
            ("session_de_outro", "beto", "openai", 1, "2026-01-04T00:00:00.000Z"),
        ] {
            conn.execute(
                "INSERT INTO provider_vault_keys
                    (id, owner_user_id, provider, label, encrypted_api_key, masked_key,
                     base_url, default_model, is_active, is_default, last_tested_at,
                     last_test_status, last_test_message, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'cifrado', 'sk-***', 'https://api.exemplo', 'modelo-x',
                         1, ?5, '2026-01-05T00:00:00.000Z', 'ok', 'conectado',
                         '2026-01-01T00:00:00.000Z', ?6)",
                rusqlite::params![id, owner, provider, format!("Rótulo {id}"), is_default, updated],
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
        assert_eq!(external_provider_name("custom"), "Endpoint Compatível OpenAI");
        assert_eq!(external_provider_name("desconhecido"), "desconhecido");
        assert_eq!(external_provider_name("OpenAI"), "OpenAI");
        assert_eq!(external_provider_name(""), "");
    }
}
