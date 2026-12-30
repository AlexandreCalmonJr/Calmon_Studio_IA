//! Criptografia do cofre de credenciais de provedores, com paridade byte a
//! byte com o Node (`server/providers/providerEngine.ts`).
//!
//! ## Esquema do Node (fonte da verdade)
//!
//! - **Derivação da chave** (`deriveVaultKey`): `raw = (override ||
//!   KEYVAULT_MASTER_KEY || JWT_SECRET || '').trim()`; se `raw.length >= 16`
//!   (unidades UTF-16), `key = SHA-256("calmon-provider-vault-v1:" + raw)`.
//!   Sem segredo válido o Node usa um seed efêmero aleatório por processo
//!   (dados ilegíveis após reiniciar); o Rust **recusa** em vez de degradar em
//!   silêncio.
//! - **Cifra** (`encryptProviderSecret`): `clean = plaintext.trim()` (obrigatório
//!   não vazio), IV aleatório de 12 bytes, AES-256-GCM, tag de 16 bytes.
//! - **Envelope**: `v1:<iv b64>:<tag b64>:<ciphertext b64>` em base64 padrão
//!   com padding (o formato do `Buffer.toString('base64')`).
//! - **Cookie selado** (`sealVaultCookieEnvelope`): o JSON do cofre
//!   (`{ownerUserId, updatedAt, entries}`) é cifrado e o envelope inteiro vira
//!   `base64url` sem padding. Ao abrir, `ownerUserId` precisa ser o dono
//!   esperado e `entries` precisa ser `typeof === 'object'`.
//!
//! ## Diferenças intencionais
//!
//! - Sem fallback efêmero: sem segredo mestre válido o Rust retorna
//!   [`VaultCryptoError::MissingMasterSecret`].
//! - A decodificação base64 segue a tolerância do Node (aceita alfabetos
//!   padrão/url-safe, sem padding, ignora caracteres fora do alfabeto e bits
//!   residuais), mas um IV que não tenha 12 bytes ou uma tag que não tenha 16
//!   é recusado (`InvalidFormat`); o Node aceitaria outros tamanhos em casos
//!   construídos à mão.

use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{AeadCore, Aes256Gcm, Key, Nonce};
use base64::alphabet;
use base64::engine::general_purpose::{
    GeneralPurpose, GeneralPurposeConfig, STANDARD, URL_SAFE_NO_PAD,
};
use base64::engine::{DecodePaddingMode, Engine};
use sha2::{Digest, Sha256};

/// Prefixo do material derivado (`providerEngine.ts:189`).
pub const VAULT_KEY_DERIVATION_PREFIX: &str = "calmon-provider-vault-v1:";
/// Tamanho mínimo (UTF-16) do segredo mestre aceito pelo Node.
pub const VAULT_KEY_MIN_SECRET_LEN: usize = 16;
/// IV do AES-256-GCM no envelope.
pub const VAULT_IV_LEN: usize = 12;
/// Tag de autenticação do AES-256-GCM.
pub const VAULT_TAG_LEN: usize = 16;
/// Versão do envelope selado.
pub const VAULT_SEALED_VERSION: &str = "v1";
/// Nome do cookie HttpOnly do cofre.
pub const VAULT_COOKIE_NAME: &str = "calmon_provider_vault";
/// Path do cookie (o Express monta a API em `/api/v1`).
pub const VAULT_COOKIE_PATH: &str = "/api/v1";
/// Validade padrão do cookie: 30 dias.
pub const VAULT_COOKIE_MAX_AGE_SECONDS: i64 = 60 * 60 * 24 * 30;

/// Falhas da criptografia do cofre.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum VaultCryptoError {
    /// Nem `KEYVAULT_MASTER_KEY` nem `JWT_SECRET` têm >= 16 caracteres.
    #[error("Segredo mestre do cofre ausente ou curto (mínimo 16 caracteres).")]
    MissingMasterSecret,
    /// `encryptProviderSecret` faz `trim()` e recusa string vazia.
    #[error("A chave de API não pode estar vazia.")]
    EmptyPlaintext,
    /// Envelope fora do formato `v1:<iv>:<tag>:<ciphertext>`.
    #[error("Formato de segredo criptografado inválido.")]
    InvalidFormat,
    /// Base64 ilegível ou tamanho de IV/tag impossível.
    #[error("Base64 inválido no segredo criptografado.")]
    InvalidBase64,
    /// Tag não confere: chave errada ou dado adulterado.
    #[error("Falha ao decifrar o segredo do cofre (chave errada ou dado adulterado).")]
    DecryptFailed,
    /// Cookie selado com JSON ilegível.
    #[error("JSON do cofre inválido.")]
    InvalidEnvelopeJson,
}

/// Base64 tolerante do `Buffer.from(str, 'base64')` do Node.
///
/// Aceita os dois alfabetos, padding opcional, ignora caracteres fora do
/// alfabeto e bits residuais não-zero; um grupo de 1 caractere é descartado
/// (o Node o ignora).
const NODE_BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

/// Decodifica como `Buffer.from(value, 'base64' | 'base64url')`.
fn node_base64_decode(value: &str) -> Result<Vec<u8>, base64::DecodeError> {
    let mut filtered = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '+' | '/' => filtered.push(character),
            '-' => filtered.push('+'),
            '_' => filtered.push('/'),
            // '=' e qualquer outro caractere são ignorados pelo Node.
            _ => {}
        }
    }
    // Um grupo incompleto de 1 caractere não representa byte algum.
    if filtered.len() % 4 == 1 {
        filtered.pop();
    }
    NODE_BASE64.decode(filtered)
}

/// `raw.trim()` do JS + exigência de 16 unidades UTF-16, como o Node.
///
/// Devolve `None` quando o segredo é curto/ausente (o Node cairia no seed
/// efêmero; ver a documentação do módulo).
pub fn vault_secret_is_usable(raw: &str) -> bool {
    let trimmed = crate::chat::js_trim(raw);
    trimmed.encode_utf16().count() >= VAULT_KEY_MIN_SECRET_LEN
}

/// `deriveVaultKey(secret)` do Node (sem o fallback efêmero).
pub fn derive_vault_key(secret: &str) -> Result<[u8; 32], VaultCryptoError> {
    let raw = crate::chat::js_trim(secret);
    if raw.encode_utf16().count() < VAULT_KEY_MIN_SECRET_LEN {
        return Err(VaultCryptoError::MissingMasterSecret);
    }
    let mut hasher = Sha256::new();
    hasher.update(VAULT_KEY_DERIVATION_PREFIX.as_bytes());
    hasher.update(raw.as_bytes());
    Ok(hasher.finalize().into())
}

/// Segredo mestre do ambiente com a precedência legada do Node.
/// O runtime Tauri injeta sempre KEYVAULT_MASTER_KEY do cofre nativo; o fallback
/// JWT permanece apenas para abrir dados antigos fora desse caminho, até existir
/// uma migração explícita de recriptografia do cofre.
pub fn vault_master_secret_from_env() -> Option<String> {
    for name in ["KEYVAULT_MASTER_KEY", "JWT_SECRET"] {
        if let Ok(value) = std::env::var(name) {
            if vault_secret_is_usable(&value) {
                return Some(value);
            }
        }
    }
    None
}

/// Deriva a chave a partir de `KEYVAULT_MASTER_KEY` ou do fallback legado `JWT_SECRET`.
pub fn vault_key_from_env() -> Result<[u8; 32], VaultCryptoError> {
    let secret = vault_master_secret_from_env().ok_or(VaultCryptoError::MissingMasterSecret)?;
    derive_vault_key(&secret)
}

/// `encryptProviderSecret(plaintext)` com IV aleatório de 12 bytes.
pub fn encrypt_provider_secret(
    plaintext: &str,
    key: &[u8; 32],
) -> Result<String, VaultCryptoError> {
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let iv: [u8; VAULT_IV_LEN] = nonce.into();
    encrypt_provider_secret_with_iv(plaintext, key, &iv)
}

/// Mesma cifra com IV fixo: é a porta da paridade determinística com o Node.
pub fn encrypt_provider_secret_with_iv(
    plaintext: &str,
    key: &[u8; 32],
    iv: &[u8; VAULT_IV_LEN],
) -> Result<String, VaultCryptoError> {
    // `String(plaintext || '').trim()` do Node.
    let clean = crate::chat::js_trim(plaintext);
    if clean.is_empty() {
        return Err(VaultCryptoError::EmptyPlaintext);
    }
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));
    let mut sealed = cipher
        .encrypt(Nonce::from_slice(iv), clean.as_bytes())
        .map_err(|_| VaultCryptoError::DecryptFailed)?;
    let tag = sealed.split_off(sealed.len() - VAULT_TAG_LEN);
    Ok(format!(
        "{VAULT_SEALED_VERSION}:{}:{}:{}",
        STANDARD.encode(iv),
        STANDARD.encode(tag),
        STANDARD.encode(sealed)
    ))
}

/// `decryptProviderSecret(ciphertext)` do Node.
pub fn decrypt_provider_secret(sealed: &str, key: &[u8; 32]) -> Result<String, VaultCryptoError> {
    let parts: Vec<&str> = sealed.split(':').collect();
    if parts.len() != 4 || parts[0] != VAULT_SEALED_VERSION {
        return Err(VaultCryptoError::InvalidFormat);
    }
    let iv = node_base64_decode(parts[1]).map_err(|_| VaultCryptoError::InvalidBase64)?;
    let tag = node_base64_decode(parts[2]).map_err(|_| VaultCryptoError::InvalidBase64)?;
    let encrypted = node_base64_decode(parts[3]).map_err(|_| VaultCryptoError::InvalidBase64)?;
    if iv.len() != VAULT_IV_LEN || tag.len() != VAULT_TAG_LEN {
        return Err(VaultCryptoError::InvalidFormat);
    }
    let mut payload = encrypted;
    payload.extend_from_slice(&tag);

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));
    let decrypted = cipher
        .decrypt(Nonce::from_slice(&iv), payload.as_slice())
        .map_err(|_| VaultCryptoError::DecryptFailed)?;
    // `Buffer.toString('utf8')` do Node substitui sequências inválidas por
    // U+FFFD; `from_utf8_lossy` faz o mesmo.
    Ok(String::from_utf8_lossy(&decrypted).into_owned())
}

/// `sealVaultCookieEnvelope(envelope)`: JSON → cifra → base64url sem padding.
pub fn seal_vault_cookie_envelope(
    envelope_json: &str,
    key: &[u8; 32],
) -> Result<String, VaultCryptoError> {
    let sealed = encrypt_provider_secret(envelope_json, key)?;
    Ok(URL_SAFE_NO_PAD.encode(sealed.as_bytes()))
}

/// Mesma selagem com IV fixo (paridade determinística).
pub fn seal_vault_cookie_envelope_with_iv(
    envelope_json: &str,
    key: &[u8; 32],
    iv: &[u8; VAULT_IV_LEN],
) -> Result<String, VaultCryptoError> {
    let sealed = encrypt_provider_secret_with_iv(envelope_json, key, iv)?;
    Ok(URL_SAFE_NO_PAD.encode(sealed.as_bytes()))
}

/// `unsealVaultCookieEnvelope(cookie, expectedOwnerUserId)` do Node.
///
/// Devolve `None` em qualquer falha (formato, chave errada, dono diferente ou
/// `entries` que não seja `typeof === 'object'`), como os `catch`/checagens do
/// Node. Note que o JS aceita `null` e array como `typeof 'object'`; o porte
/// mantém esse comportamento.
pub fn unseal_vault_cookie_envelope(
    cookie: Option<&str>,
    expected_owner_user_id: &str,
    key: &[u8; 32],
) -> Option<serde_json::Value> {
    let cookie = cookie?;
    let raw = node_base64_decode(cookie).ok()?;
    let sealed = String::from_utf8(raw).ok()?;
    let json_text = decrypt_provider_secret(&sealed, key).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&json_text).ok()?;
    let object = parsed.as_object()?;
    if object.get("ownerUserId").and_then(|value| value.as_str()) != Some(expected_owner_user_id) {
        return None;
    }
    match object.get("entries")? {
        serde_json::Value::Object(_) | serde_json::Value::Array(_) | serde_json::Value::Null => {
            Some(parsed)
        }
        _ => None,
    }
}

/// `encodeURIComponent` do JS (usado no valor do cookie).
pub fn js_encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'!'
            | b'~'
            | b'*'
            | b'\''
            | b'('
            | b')' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// `buildSecureVaultCookieHeader(value, isHttpsRequest, maxAgeSeconds)`.
pub fn build_secure_vault_cookie_header(
    value: &str,
    is_https_request: bool,
    max_age_seconds: i64,
) -> String {
    let mut header = format!(
        "{}={}; Path={}; HttpOnly; Max-Age={}; SameSite={}",
        VAULT_COOKIE_NAME,
        js_encode_uri_component(value),
        VAULT_COOKIE_PATH,
        max_age_seconds.max(0),
        if is_https_request { "None" } else { "Lax" }
    );
    if is_https_request {
        header.push_str("; Secure");
    }
    header
}

/// `maskApiKey(apiKey)` do Node, com semântica UTF-16 (length/slice).
pub fn mask_api_key(api_key: &str) -> String {
    let clean = crate::chat::js_trim(api_key);
    let units: Vec<u16> = clean.encode_utf16().collect();
    if units.len() <= 8 {
        return "••••••".to_owned();
    }
    let dash_index = units.iter().position(|unit| *unit == b'-' as u16);
    let prefix_len = match dash_index {
        Some(index) if index > 0 && index < 6 => index + 2,
        _ => 4,
    };
    let take = 6.min(prefix_len.max(3));
    let prefix = String::from_utf16_lossy(&units[..take]);
    let suffix = String::from_utf16_lossy(&units[units.len() - 4..]);
    format!("{prefix}••••{suffix}")
}

#[cfg(test)]
mod tests {
    use super::{
        build_secure_vault_cookie_header, decrypt_provider_secret, derive_vault_key,
        encrypt_provider_secret, encrypt_provider_secret_with_iv, mask_api_key,
        seal_vault_cookie_envelope_with_iv, unseal_vault_cookie_envelope, VaultCryptoError,
        VAULT_COOKIE_MAX_AGE_SECONDS,
    };
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    const SECRET: &str = "synthetic-master-key-0123456789";
    const KEY_HEX: &str = "8f80d3bbf471fd8b6c47264d92f4831fb5789af08b0e8f4797791333280464b8";
    const SEALED_UNICODE: &str =
        "v1:AAECAwQFBgcICQoL:Z+px/dsBHxvyEpmTmINOBA==:Ts3JA7CENHkrXZ4rll0YTehByPaYA5Mvc7d0vPI=";
    const SEALED_TRIMMED: &str =
        "v1:8OHSw7Sllod4aVpL:uAf4xuUY5PMBgY4T3fhknQ==:hHUwDs2NYqf4FIi8FW6ER2UVzG76hm7R7RaS";
    const IV_1: [u8; 12] = [
        0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b,
    ];
    const IV_2: [u8; 12] = [
        0xf0, 0xe1, 0xd2, 0xc3, 0xb4, 0xa5, 0x96, 0x87, 0x78, 0x69, 0x5a, 0x4b,
    ];

    fn key() -> [u8; 32] {
        derive_vault_key(SECRET).unwrap()
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn derivacao_espelha_o_sha256_do_node() {
        assert_eq!(hex(&key()), KEY_HEX);
        // O Node faz trim antes de derivar.
        assert_eq!(
            derive_vault_key("  synthetic-master-key-0123456789  ").unwrap(),
            key()
        );
    }

    #[test]
    fn segredo_curto_e_recusado_sem_fallback_efemero() {
        assert_eq!(
            derive_vault_key("curto"),
            Err(VaultCryptoError::MissingMasterSecret)
        );
        assert_eq!(
            derive_vault_key(""),
            Err(VaultCryptoError::MissingMasterSecret)
        );
        // 16 unidades UTF-16 é o limite do Node: aceita.
        assert!(derive_vault_key("0123456789abcdef").is_ok());
        assert!(derive_vault_key("0123456789abcde").is_err());
    }

    #[test]
    fn cifra_com_iv_fixo_e_identica_ao_node() {
        assert_eq!(
            encrypt_provider_secret_with_iv("sk-sintetica-çã-日本-🔐", &key(), &IV_1).unwrap(),
            SEALED_UNICODE
        );
        // O Node faz trim do plaintext antes de cifrar.
        assert_eq!(
            encrypt_provider_secret_with_iv("  chave com espaços ao redor  ", &key(), &IV_2)
                .unwrap(),
            SEALED_TRIMMED
        );
    }

    #[test]
    fn decifra_envelopes_gerados_pelo_node() {
        assert_eq!(
            decrypt_provider_secret(SEALED_UNICODE, &key()).unwrap(),
            "sk-sintetica-çã-日本-🔐"
        );
        assert_eq!(
            decrypt_provider_secret(SEALED_TRIMMED, &key()).unwrap(),
            "chave com espaços ao redor"
        );
    }

    #[test]
    fn ida_e_volta_com_iv_aleatorio() {
        for plaintext in ["sk-sintetica", "çã-日本-🔐", &"x".repeat(100_000)] {
            let sealed = encrypt_provider_secret(plaintext, &key()).unwrap();
            assert_eq!(
                decrypt_provider_secret(&sealed, &key()).unwrap(),
                *plaintext
            );
        }
    }

    #[test]
    fn plaintext_vazio_e_recusado_na_cifra() {
        assert_eq!(
            encrypt_provider_secret("   ", &key()),
            Err(VaultCryptoError::EmptyPlaintext)
        );
    }

    #[test]
    fn chave_errada_e_tamper_sao_recusados() {
        let wrong = derive_vault_key("outra-chave-sintetica-012345").unwrap();
        assert_eq!(
            decrypt_provider_secret(SEALED_UNICODE, &wrong),
            Err(VaultCryptoError::DecryptFailed)
        );

        let parts: Vec<&str> = SEALED_UNICODE.split(':').collect();
        let mut tag = STANDARD.decode(parts[2]).unwrap();
        tag[0] ^= 0x01;
        let tampered_tag = format!("v1:{}:{}:{}", parts[1], STANDARD.encode(tag), parts[3]);
        assert_eq!(
            decrypt_provider_secret(&tampered_tag, &key()),
            Err(VaultCryptoError::DecryptFailed)
        );

        let mut iv = STANDARD.decode(parts[1]).unwrap();
        iv[0] ^= 0x01;
        assert_eq!(
            decrypt_provider_secret(
                &format!("v1:{}:{}:{}", STANDARD.encode(iv), parts[2], parts[3]),
                &key()
            ),
            Err(VaultCryptoError::DecryptFailed)
        );

        let mut ciphertext = STANDARD.decode(parts[3]).unwrap();
        ciphertext[0] ^= 0x01;
        assert_eq!(
            decrypt_provider_secret(
                &format!(
                    "v1:{}:{}:{}",
                    parts[1],
                    parts[2],
                    STANDARD.encode(ciphertext)
                ),
                &key()
            ),
            Err(VaultCryptoError::DecryptFailed)
        );
    }

    #[test]
    fn formato_invalido_e_recusado_antes_da_cifra() {
        for sealed in [
            "",
            "v2:a:b:c",
            "v1:a:b",
            "v1:a:b:c:d",
            // IV de 1 byte: tamanho impossível.
            "v1:AA==:AAAAAAAAAAAAAAAAAAAAAA==:AAAA",
        ] {
            assert!(
                matches!(
                    decrypt_provider_secret(sealed, &key()),
                    Err(VaultCryptoError::InvalidFormat | VaultCryptoError::InvalidBase64)
                ),
                "{sealed}"
            );
        }
    }

    #[test]
    fn base64_tolerante_espelha_o_buffer_do_node() {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let raw: Vec<u8> = (0..64u8).collect();
        let url_safe = URL_SAFE_NO_PAD.encode(&raw);
        assert_eq!(super::node_base64_decode(&url_safe).unwrap(), raw);
        // Padding e caracteres fora do alfabeto são ignorados.
        let standard = STANDARD.encode(&raw);
        assert_eq!(
            super::node_base64_decode(&format!(" {standard}\n")).unwrap(),
            raw
        );
        // Grupos incompletos: 1 caractere é descartado, 2/3 viram bytes.
        assert_eq!(super::node_base64_decode("QQ==").unwrap(), b"A");
        assert_eq!(super::node_base64_decode("QQ").unwrap(), b"A");
        assert_eq!(super::node_base64_decode("QQQ").unwrap(), [65, 4]);
        assert_eq!(super::node_base64_decode("QQQA").unwrap(), [65, 4, 0]);
    }

    #[test]
    fn cookie_selado_ida_e_volta_com_dono() {
        let envelope = r#"{"ownerUserId":"ana","updatedAt":"2026-12-16T00:00:00.000Z","entries":{"openai":{"provider":"openai","apiKey":"sk-sintetica","baseUrl":"https://api.openai.com/v1","defaultModel":"gpt-4o-mini","isDefault":true}}}"#;
        let cookie = seal_vault_cookie_envelope_with_iv(envelope, &key(), &IV_1).unwrap();
        assert!(!cookie.contains('='), "base64url sem padding");

        let opened = unseal_vault_cookie_envelope(Some(&cookie), "ana", &key()).unwrap();
        assert_eq!(opened["ownerUserId"], "ana");
        assert_eq!(opened["entries"]["openai"]["apiKey"], "sk-sintetica");

        // Dono diferente, chave errada, cookie adulterado e ausente → None.
        assert!(unseal_vault_cookie_envelope(Some(&cookie), "beto", &key()).is_none());
        let wrong = derive_vault_key("outra-chave-sintetica-012345").unwrap();
        assert!(unseal_vault_cookie_envelope(Some(&cookie), "ana", &wrong).is_none());
        let mut tampered = cookie.clone().into_bytes();
        let mid = tampered.len() / 2;
        tampered[mid] = if tampered[mid] == b'A' { b'B' } else { b'A' };
        let tampered = String::from_utf8(tampered).unwrap();
        assert!(unseal_vault_cookie_envelope(Some(&tampered), "ana", &key()).is_none());
        assert!(unseal_vault_cookie_envelope(None, "ana", &key()).is_none());
    }

    #[test]
    fn cookie_aceita_entries_null_como_o_typeof_object_do_js() {
        let envelope =
            r#"{"ownerUserId":"ana","updatedAt":"2026-12-16T00:00:00.000Z","entries":null}"#;
        let cookie = seal_vault_cookie_envelope_with_iv(envelope, &key(), &IV_1).unwrap();
        assert!(unseal_vault_cookie_envelope(Some(&cookie), "ana", &key()).is_some());
    }

    #[test]
    fn header_do_cookie_espelha_o_express() {
        assert_eq!(
            build_secure_vault_cookie_header("abc", false, VAULT_COOKIE_MAX_AGE_SECONDS),
            "calmon_provider_vault=abc; Path=/api/v1; HttpOnly; Max-Age=2592000; SameSite=Lax"
        );
        assert_eq!(
            build_secure_vault_cookie_header("", true, 0),
            "calmon_provider_vault=; Path=/api/v1; HttpOnly; Max-Age=0; SameSite=None; Secure"
        );
        // encodeURIComponent preserva o alfabeto do base64url.
        assert_eq!(
            super::js_encode_uri_component("a-b_c.~d!e*f'g(h)"),
            "a-b_c.~d!e*f'g(h)"
        );
        assert_eq!(super::js_encode_uri_component("çã/="), "%C3%A7%C3%A3%2F%3D");
    }

    #[test]
    fn mascara_da_chave_espelha_o_node() {
        assert_eq!(mask_api_key(""), "••••••");
        assert_eq!(mask_api_key("12345678"), "••••••");
        assert_eq!(mask_api_key("sk-proj-abcdefgh"), "sk-p••••efgh");
        assert_eq!(mask_api_key("nvapi-abcdefgh"), "nvapi-••••efgh");
        assert_eq!(mask_api_key("gsk_abcdefghij"), "gsk_••••ghij");
        assert_eq!(mask_api_key("sk-ant-abcdefgh"), "sk-a••••efgh");
    }
}
