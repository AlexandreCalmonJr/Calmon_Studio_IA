//! Busca web nativa por Brave Search, Tavily e Exa.
//!
//! As credenciais são resolvidas e decifradas no backend pelo cofre de modelos.
//! O frontend recebe apenas metadados e resultados normalizados.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    middleware,
    routing::{get, post},
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

const ALLOWED_PROVIDERS: &[&str] = &["brave", "tavily", "exa"];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchBody {
    query: String,
    provider: Option<String>,
    max_results: Option<usize>,
    topic: Option<String>,
    country: Option<String>,
    language: Option<String>,
}

fn keyless_tavily() -> crate::routes::models::WebSearchCredential {
    crate::routes::models::WebSearchCredential {
        key_id: "tavily-keyless".to_owned(),
        provider: "tavily".to_owned(),
        api_key: String::new(),
        base_url: "https://api.tavily.com".to_owned(),
        is_default: false,
    }
}

fn search_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .connect_timeout(std::time::Duration::from_secs(5))
        .user_agent("CalmonStudio/4.0 WebSearch")
        .build()
        .map_err(|error| {
            ApiError::service_unavailable(format!("Cliente HTTP de busca indisponível: {error}"))
        })
}

pub fn router(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/api/v1/web-search/providers", get(list_providers))
        .route("/api/v1/web-search/search", post(search_web))
        .route("/api/v1/web-search/test/{key_id}", post(test_provider))
        // Mesma ordem dos outros domínios: a última camada aplicada roda
        // primeiro, então `require_session` precisa ser a última.
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}

async fn list_providers(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, ApiError> {
    let credentials =
        crate::routes::models::web_search_credentials(&state, &session.username).await?;
    let has_tavily_key = credentials
        .iter()
        .any(|credential| credential.provider == "tavily");
    let mut providers = credentials
        .into_iter()
        .map(|credential| {
            let name = match credential.provider.as_str() {
                "brave" => "Brave Search",
                "tavily" => "Tavily Search",
                "exa" => "Exa Search",
                _ => "Busca web",
            };
            json!({
                "provider": credential.provider,
                "name": name,
                "active": true,
                "is_default": credential.is_default,
                "keyless": false,
            })
        })
        .collect::<Vec<_>>();
    if !has_tavily_key {
        providers.push(json!({
            "provider": "tavily",
            "name": "Tavily Search (acesso gratuito sem chave)",
            "active": true,
            "is_default": false,
            "keyless": true,
        }));
    }
    Ok(Json(json!({ "providers": providers })))
}

async fn search_web(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<SearchBody>,
) -> Result<Json<Value>, ApiError> {
    let query = body.query.trim();
    if query.is_empty() || query.chars().count() > 600 {
        return Err(ApiError::bad_request(
            "invalid_search_query",
            "A consulta deve conter entre 1 e 600 caracteres.",
        ));
    }
    if body
        .topic
        .as_deref()
        .is_some_and(|topic| !matches!(topic, "general" | "news"))
    {
        return Err(ApiError::bad_request(
            "invalid_search_topic",
            "O tópico deve ser general ou news.",
        ));
    }
    if body
        .country
        .as_deref()
        .is_some_and(|country| country.len() != 2)
    {
        return Err(ApiError::bad_request(
            "invalid_search_country",
            "O país deve usar um código ISO de duas letras.",
        ));
    }
    if body
        .language
        .as_deref()
        .is_some_and(|language| !(2..=8).contains(&language.len()))
    {
        return Err(ApiError::bad_request(
            "invalid_search_language",
            "O idioma deve ter entre 2 e 8 caracteres.",
        ));
    }
    let credentials =
        crate::routes::models::web_search_credentials(&state, &session.username).await?;
    let chosen = if let Some(provider) = body.provider.as_deref() {
        if !ALLOWED_PROVIDERS.contains(&provider) {
            return Err(ApiError::bad_request(
                "invalid_search_provider",
                "Provedor de busca inválido.",
            ));
        }
        credentials
            .into_iter()
            .find(|item| item.provider == provider)
            .or_else(|| (provider == "tavily").then(keyless_tavily))
    } else if credentials.is_empty() {
        Some(keyless_tavily())
    } else {
        let ordered = credentials;
        ordered
            .iter()
            .find(|item| item.is_default)
            .cloned()
            .or_else(|| ordered.into_iter().next())
    }
    .ok_or_else(|| {
        ApiError::service_unavailable(
        "Nenhum provedor de busca ativo foi encontrado no cofre. Configure Brave, Tavily ou Exa.",
    )
    })?;

    let client = search_client()?;
    let result = calmon_services::web_search::search(
        &client,
        &chosen.provider,
        &chosen.base_url,
        &chosen.api_key,
        &calmon_services::web_search::WebSearchRequest {
            query: query.to_owned(),
            max_results: body.max_results,
            topic: body.topic,
            country: body.country,
            language: body.language,
        },
    )
    .await
    .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, "web_search_failed", error))?;
    serde_json::to_value(result)
        .map(Json)
        .map_err(|error| ApiError::internal(format!("Falha ao serializar busca: {error}")))
}

async fn test_provider(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(key_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let credentials =
        crate::routes::models::web_search_credentials(&state, &session.username).await?;
    let chosen = credentials
        .into_iter()
        .find(|item| item.key_id == key_id)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "search_key_not_found",
                "Chave de busca não encontrada ou inativa.",
            )
        })?;
    let client = search_client()?;
    let started = std::time::Instant::now();
    let result = calmon_services::web_search::search(
        &client,
        &chosen.provider,
        &chosen.base_url,
        &chosen.api_key,
        &calmon_services::web_search::WebSearchRequest {
            query: "Calmon Studio AI".to_owned(),
            max_results: Some(1),
            topic: Some("general".to_owned()),
            country: None,
            language: Some("pt".to_owned()),
        },
    )
    .await
    .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, "web_search_test_failed", error))?;
    Ok(Json(json!({
        "ok": true,
        "provider": result.provider,
        "latency_ms": started.elapsed().as_millis(),
        "results_count": result.results.len(),
    })))
}
