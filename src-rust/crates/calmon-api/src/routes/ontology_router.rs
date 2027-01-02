//! Integração nativa com o sidecar local Ontology Anything.
//!
//! O Axum é a única superfície pública: a URL do sidecar vem exclusivamente
//! de ONTOLOGY_ANYTHING_URL e é limitada a loopback. O frontend nunca escolhe
//! o destino da requisição.
//!
//! Contratos:
//! - GET  /api/v1/ontology/status
//! - POST /api/v1/ontology/extract
use std::net::IpAddr;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::DefaultBodyLimit;
use axum::http::StatusCode;
use axum::middleware;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use reqwest::redirect::Policy;
use serde::Serialize;
use serde_json::{json, Value};
use url::Url;

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;

const DEFAULT_ONTOLOGY_URL: &str = "http://127.0.0.1:8080";
const MAX_DECODED_BYTES: usize = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 12 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Serialize)]
struct OntologyStatus {
    available: bool,
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

fn configured_sidecar_url() -> Result<Url, &'static str> {
    let raw =
        std::env::var("ONTOLOGY_ANYTHING_URL").unwrap_or_else(|_| DEFAULT_ONTOLOGY_URL.to_owned());
    let mut url = Url::parse(raw.trim()).map_err(|_| "ONTOLOGY_ANYTHING_URL inválida.")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("O sidecar de ontologia precisa usar HTTP ou HTTPS.");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("ONTOLOGY_ANYTHING_URL não pode conter credenciais.");
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("ONTOLOGY_ANYTHING_URL não pode conter query ou fragmento.");
    }
    let host = url.host_str().ok_or("ONTOLOGY_ANYTHING_URL sem host.")?;
    let loopback = host == "localhost"
        || host
            .parse::<IpAddr>()
            .map(|address| address.is_loopback())
            .unwrap_or(false);
    if !loopback {
        return Err("O sidecar de ontologia deve estar em endereço loopback local.");
    }
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Ok(url)
}

fn http_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        // Impede que um sidecar local redirecione a chamada para destinos externos.
        .redirect(Policy::none())
        .build()
        .map_err(|_| {
            ApiError::internal("Não foi possível preparar o cliente do sidecar de ontologia.")
        })
}

pub fn router(state: AppState) -> Router<AppState> {
    let session_routes = Router::new()
        .route("/api/v1/ontology/status", get(ontology_status))
        .route("/api/v1/ontology/extract", post(extract_ontology))
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}

/// O contrato do frontend considera o sidecar disponível quando há qualquer
/// resposta HTTP, inclusive 404 na raiz; isso é apenas health de transporte.
async fn ontology_status() -> Json<OntologyStatus> {
    let url = match configured_sidecar_url() {
        Ok(url) => url,
        Err(detail) => {
            return Json(OntologyStatus {
                available: false,
                url: String::new(),
                detail: Some(detail.to_owned()),
            });
        }
    };
    let display_url = url.as_str().trim_end_matches('/').to_owned();
    let client = match http_client() {
        Ok(client) => client,
        Err(error) => {
            return Json(OntologyStatus {
                available: false,
                url: display_url,
                detail: Some(error.detail),
            });
        }
    };
    match client.get(url).send().await {
        Ok(_) => Json(OntologyStatus {
            available: true,
            url: display_url,
            detail: None,
        }),
        Err(_) => Json(OntologyStatus {
            available: false,
            url: display_url,
            detail: Some("Sidecar offline ou indisponível.".to_owned()),
        }),
    }
}

fn decoded_base64_len(value: &str) -> Option<usize> {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    let padding = if bytes.ends_with(b"==") {
        2
    } else if bytes.ends_with(b"=") {
        1
    } else {
        0
    };
    let content_len = bytes.len().checked_sub(padding)?;
    if bytes[..content_len]
        .iter()
        .any(|byte| !byte.is_ascii_alphanumeric() && !matches!(*byte, b'+' | b'/'))
        || bytes[content_len..].iter().any(|byte| *byte != b'=')
    {
        return None;
    }
    (bytes.len() / 4).checked_mul(3)?.checked_sub(padding)
}

fn validate_extract_payload(value: Value) -> Result<Value, ApiError> {
    let object = value.as_object().ok_or_else(|| {
        ApiError::bad_request(
            "invalid_ontology_payload",
            "O corpo precisa ser um objeto JSON.",
        )
    })?;
    let filename = object
        .get("filename")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(str::to_owned)
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 255
                && !value.contains('/')
                && !value.contains('\\')
                && !value.contains('\0')
        })
        .ok_or_else(|| {
            ApiError::bad_request(
                "invalid_ontology_filename",
                "Informe um nome de arquivo válido (máximo 255 bytes, sem caminho).",
            )
        })?;
    let data = object
        .get("data_base64")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            ApiError::bad_request("invalid_ontology_data", "data_base64 é obrigatório.")
        })?;
    let decoded_len = decoded_base64_len(data).ok_or_else(|| {
        ApiError::bad_request(
            "invalid_ontology_base64",
            "data_base64 não contém Base64 válido.",
        )
    })?;
    if decoded_len > MAX_DECODED_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "ontology_file_too_large",
            "O arquivo excede o limite de 8 MiB.",
        ));
    }
    if let Some(mime) = object.get("mime_type") {
        if !mime.is_null() && (!mime.is_string() || mime.as_str().unwrap_or_default().len() > 160) {
            return Err(ApiError::bad_request(
                "invalid_ontology_mime_type",
                "mime_type inválido.",
            ));
        }
    }
    if let Some(options) = object.get("options") {
        if !options.is_null() && !options.is_object() {
            return Err(ApiError::bad_request(
                "invalid_ontology_options",
                "options precisa ser um objeto JSON.",
            ));
        }
        if serde_json::to_vec(options)
            .map(|bytes| bytes.len())
            .unwrap_or(usize::MAX)
            > 16 * 1024
        {
            return Err(ApiError::bad_request(
                "invalid_ontology_options",
                "options excede 16 KiB.",
            ));
        }
    }
    // Normaliza apenas o filename; preserva os demais campos opcionais do contrato.
    let mut normalized = value;
    if let Some(object) = normalized.as_object_mut() {
        object.insert("filename".to_owned(), json!(filename));
    }
    Ok(normalized)
}

async fn extract_ontology(body: Bytes) -> Result<Json<Value>, ApiError> {
    let payload: Value = serde_json::from_slice(&body).map_err(|_| {
        ApiError::bad_request(
            "invalid_ontology_payload",
            "O corpo da extração precisa ser JSON válido.",
        )
    })?;
    let payload = validate_extract_payload(payload)?;
    let base = configured_sidecar_url().map_err(|detail| {
        ApiError::service_unavailable(format!("Sidecar de ontologia indisponível: {detail}"))
    })?;
    let endpoint = base.join("v1/ontology/extract").map_err(|_| {
        ApiError::internal("Não foi possível montar a URL do sidecar de ontologia.")
    })?;
    let client = http_client()?;
    let response = client
        .post(endpoint)
        .json(&payload)
        .send()
        .await
        .map_err(|_| {
            ApiError::service_unavailable("Sidecar de ontologia offline ou indisponível.")
        })?;
    let status = response.status();
    if !status.is_success() {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "ontology_sidecar_error",
            format!("O sidecar de ontologia respondeu HTTP {}.", status.as_u16()),
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "ontology_response_too_large",
            "A resposta do sidecar excede o limite permitido.",
        ));
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "ontology_response_read_failed",
            "Falha ao ler a resposta do sidecar.",
        )
    })? {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(ApiError::new(
                StatusCode::BAD_GATEWAY,
                "ontology_response_too_large",
                "A resposta do sidecar excede o limite permitido.",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    let result = serde_json::from_slice::<Value>(&bytes).map_err(|_| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "invalid_ontology_response",
            "O sidecar retornou uma resposta JSON inválida.",
        )
    })?;
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::{configured_sidecar_url, decoded_base64_len};

    #[test]
    fn base64_decoded_size_accounts_for_padding() {
        assert_eq!(decoded_base64_len("QQ=="), Some(1));
        assert_eq!(decoded_base64_len("QUI="), Some(2));
        assert_eq!(decoded_base64_len("QUJD"), Some(3));
        assert_eq!(decoded_base64_len("not base64"), None);
    }

    #[test]
    fn sidecar_url_is_restricted_to_loopback() {
        std::env::set_var("ONTOLOGY_ANYTHING_URL", "http://127.0.0.1:8080");
        assert!(configured_sidecar_url().is_ok());
        std::env::set_var("ONTOLOGY_ANYTHING_URL", "https://example.com");
        assert!(configured_sidecar_url().is_err());
        std::env::remove_var("ONTOLOGY_ANYTHING_URL");
    }
}
