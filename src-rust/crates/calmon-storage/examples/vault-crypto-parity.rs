//! Porta de paridade da criptografia do cofre (Node × Rust).
//!
//! Lê um array JSON de casos da entrada padrão e escreve um array JSON de
//! resultados. Usado só por `scripts/contract/vault-crypto-parity.mjs`; não
//! abre banco nem toca no runtime.
//!
//! Casos aceitos:
//! `{id, op:"derive", secret}`
//! `{id, op:"encrypt", secret, plaintext}`
//! `{id, op:"encrypt_iv", secret, plaintext, iv_b64}`
//! `{id, op:"decrypt", secret, sealed}`
//! `{id, op:"seal_cookie", secret, envelope_json}`
//! `{id, op:"seal_cookie_iv", secret, envelope_json, iv_b64}`
//! `{id, op:"unseal_cookie", secret, cookie, owner}`

use std::io::Read;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use calmon_storage::{
    decrypt_provider_secret, derive_vault_key, encrypt_provider_secret,
    encrypt_provider_secret_with_iv, seal_vault_cookie_envelope,
    seal_vault_cookie_envelope_with_iv, unseal_vault_cookie_envelope, VaultCryptoError,
};
use serde_json::{json, Value};

fn main() {
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        eprintln!("vault-crypto-parity: falha ao ler a entrada padrão");
        std::process::exit(1);
    }
    let cases: Vec<Value> = serde_json::from_str(&input).unwrap_or_else(|err| {
        eprintln!("vault-crypto-parity: entrada inválida: {err}");
        std::process::exit(1);
    });

    let results: Vec<Value> = cases.iter().map(run_case).collect();
    println!(
        "{}",
        serde_json::to_string(&results).expect("resultados serializam")
    );
}

fn error_result(id: &Value, err: VaultCryptoError) -> Value {
    json!({"id": id, "ok": false, "error": err.to_string()})
}

fn field<'a>(case: &'a Value, name: &str) -> &'a str {
    case.get(name).and_then(Value::as_str).unwrap_or("")
}

fn decode_iv(case: &Value) -> Result<[u8; 12], Value> {
    let raw = field(case, "iv_b64");
    let bytes = STANDARD
        .decode(raw)
        .map_err(|_| json!({"id": case.get("id"), "ok": false, "error": "iv_b64 inválido"}))?;
    bytes
        .try_into()
        .map_err(|_| json!({"id": case.get("id"), "ok": false, "error": "iv precisa de 12 bytes"}))
}

fn run_case(case: &Value) -> Value {
    let id = case.get("id").cloned().unwrap_or(Value::Null);
    let secret = field(case, "secret");
    let ok = |value: Value| json!({"id": id, "ok": true, "value": value});

    let key = match derive_vault_key(secret) {
        Ok(key) => key,
        Err(err) => return error_result(&id, err),
    };

    match field(case, "op") {
        "derive" => {
            let hex: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
            ok(Value::String(hex))
        }
        "encrypt" => match encrypt_provider_secret(field(case, "plaintext"), &key) {
            Ok(sealed) => ok(Value::String(sealed)),
            Err(err) => error_result(&id, err),
        },
        "encrypt_iv" => {
            let iv = match decode_iv(case) {
                Ok(iv) => iv,
                Err(err) => return err,
            };
            match encrypt_provider_secret_with_iv(field(case, "plaintext"), &key, &iv) {
                Ok(sealed) => ok(Value::String(sealed)),
                Err(err) => error_result(&id, err),
            }
        }
        "decrypt" => match decrypt_provider_secret(field(case, "sealed"), &key) {
            Ok(plaintext) => ok(Value::String(plaintext)),
            Err(err) => error_result(&id, err),
        },
        "seal_cookie" => match seal_vault_cookie_envelope(field(case, "envelope_json"), &key) {
            Ok(cookie) => ok(Value::String(cookie)),
            Err(err) => error_result(&id, err),
        },
        "seal_cookie_iv" => {
            let iv = match decode_iv(case) {
                Ok(iv) => iv,
                Err(err) => return err,
            };
            match seal_vault_cookie_envelope_with_iv(field(case, "envelope_json"), &key, &iv) {
                Ok(cookie) => ok(Value::String(cookie)),
                Err(err) => error_result(&id, err),
            }
        }
        "unseal_cookie" => {
            let opened = unseal_vault_cookie_envelope(
                Some(field(case, "cookie")),
                field(case, "owner"),
                &key,
            );
            ok(opened.unwrap_or(Value::Null))
        }
        other => json!({"id": id, "ok": false, "error": format!("op desconhecida: {other}")}),
    }
}
