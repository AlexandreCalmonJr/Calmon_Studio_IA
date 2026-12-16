//! Domínio `models` (server/routes/modelsRouter.ts) — Lote Q da Fase 4.
//!
//! ## Enumeração das 26 rotas
//!
//! | # | Rota | Auth | Estado / banco / rede | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /models` | sessão | cofre (payload da sessão) + probe Ollama | adiada (cofre + rede) |
//! | 2 | `GET /models/hardware` | sessão | estado do Node + worker Python (`/hardware/scan`) | adiada (worker Python + probe) |
//! | 3 | `POST /models/detect-provider` | sessão | função pura (prefixo da chave) | **migrada** |
//! | 4 | `PUT /models/hardware` | sessão | muta perfis de hardware do Node | adiada (estado do Node) |
//! | 5 | `PUT /models/providers` | sessão + admin | muta conectividade/config híbrida do Node | adiada (estado do Node) |
//! | 6 | `POST /models/recommendations/apply` | sessão | muta `agentsList`/`agentVersions` + advisor | adiada (estado do Node + multi-namespace) |
//! | 7 | `POST /models/arena` | sessão | IA (`runHybridInference`) + cofre | adiada (IA + cofre) |
//! | 8 | `GET /models/hybrid-config` | sessão | cofre (decifra/cookie) + estado | adiada (cofre/criptografia) |
//! | 9 | `POST /models/hybrid-config` | sessão | grava cofre (cifra) + cookie + estado | adiada (cofre/criptografia) |
//! | 10 | `POST /models/hybrid-config/test` | sessão | probes HTTP de provedores/Ollama | adiada (rede externa) |
//! | 11 | `GET /models/huggingface/curated` | sessão | `huggingface_connected` + perfil ativo (headers) | **migrada** |
//! | 12 | `GET /models/huggingface/search` | sessão | rede Hugging Face | adiada (rede externa) |
//! | 13 | `POST /models/huggingface/install` | sessão + admin | SSE + download no Ollama | adiada (download/SSE) |
//! | 14 | `GET /models/agent-recommendations` | sessão | advisor (probe Ollama) via header interno | **migrada** |
//! | 15 | `GET /settings/provider-keys` | sessão | cofre + cookie selado + cota | adiada (cofre/criptografia) |
//! | 16 | `PUT /settings/provider-keys/:provider` | sessão | cifra chave, grava cofre, sela cookie, probe | adiada (cofre/criptografia) |
//! | 17 | `POST /settings/provider-keys/:provider/test` | sessão | probe HTTP + grava resultado no cofre | adiada (rede + cofre) |
//! | 18 | `POST /settings/provider-keys/health` | sessão | probes HTTP + grava cofre | adiada (rede + cofre) |
//! | 19 | `POST /settings/provider-keys/:provider/default` | sessão | grava cofre + sela cookie | adiada (cofre/criptografia) |
//! | 20 | `DELETE /settings/provider-keys/:provider` | sessão | apaga cofre + sela cookie | adiada (cofre/criptografia) |
//! | 21 | `GET /models/vault` | sessão | `SELECT` de METADADOS em `provider_vault_keys` | **migrada** |
//! | 22 | `POST /models/vault` | sessão | cifra chave, grava cofre, sela cookie | **migrada sob flag** (`models`, lease) |
//! | 23 | `DELETE /models/vault/:keyId` | sessão | apaga cofre + sela cookie | **migrada sob flag** (`models`, lease) |
//! | 24 | `POST /models/vault/:keyId/default` | sessão | grava cofre + sela cookie | adiada (cofre/criptografia) |
//! | 25 | `POST /models/vault/:keyId/test` | sessão | decifra chave + probe HTTP + grava cofre | adiada (cofre + rede) |
//! | 26 | `POST /models/calmon-ia/provision` | sessão + admin | cria modelo no Ollama (rede) | adiada (rede/download) |
//!
//! ## Fronteira
//!
//! A criptografia do cofre foi portada em `calmon-storage/src/vault_crypto.rs`
//! (paridade com o Node provada por `contract:vault-crypto`). `POST
//! /models/vault` e `DELETE /models/vault/:keyId` existem só com
//! `CALMON_RUST_WRITES=models` (lease/epoch do `DomainWriter`); as demais rotas
//! que cifram/decifram/selam continuam no Express, porque dependem de
//! `serverState` (hybrid-config), cotas, probes HTTP ou do PIN do cofre. A rota
//! 21 só faz `SELECT` de metadados (a coluna `encrypted_api_key` nem é lida).
//! As rotas 1/2/4–7/10/12/13/26 dependem de rede, IA, SSE, worker Python ou do
//! estado mutável do Node.
//!
//! ## Estado via headers internos (o Node segue fonte da verdade)
//!
//! - `GET /models/huggingface/curated`: `X-Calmon-Hf-Connected` (`0|1`) e, se
//!   conectado, `X-Calmon-Hardware-Profile` (JSON do perfil ativo, teto 2 KB).
//! - `GET /models/agent-recommendations`: `X-Calmon-Agent-Recommendations`
//!   (JSON de `[{agent_role, recommended_model, reason, execution_mode}]`,
//!   teto 12 KB) — o advisor roda no proxy porque faz probe do Ollama.
//!
//! Header ausente → 503 (o proxy cai no Express); inválido/acima do teto → 400.
//! O estado grande é OMITIDO, nunca truncado.
//!
//! ## Escrita sob flag
//!
//! `CALMON_RUST_WRITES=models` liga `POST /models/vault` e `DELETE
//! /models/vault/:keyId`: lease → epoch → conexão gravável → `BEGIN IMMEDIATE`,
//! com a mesma validação de provedor/URL, a mesma máscara, o mesmo envelope
//! selado no cookie e a mesma auditoria do Express. Sem a chave mestre
//! (`KEYVAULT_MASTER_KEY`/`JWT_SECRET`) a rota responde 503; o Node cairia num
//! seed efêmero. A fiação do proxy Express dessas duas rotas em `server.ts`
//! permanece pendente.

use axum::extract::rejection::JsonRejection;
use axum::extract::{Extension, Json, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::Router;
use calmon_contracts::{
    AgentRecommendationSummary, CuratedHfModel, DetectProviderResponse, JsNumber,
    ProviderVaultKeyItem, ProviderVaultKeysResponse,
};
use calmon_storage::{
    build_secure_vault_cookie_header, decrypt_provider_secret, encrypt_provider_secret,
    external_provider, external_provider_name, js_slice_range, js_string, js_trim, js_truthy,
    mask_api_key, normalize_provider_id, seal_vault_cookie_envelope, validate_provider_base_url,
    vault_key_from_env, CookieVaultEntry, CookieVaultEnvelope, ModelsRepository, StorageError,
    UpsertProviderVaultKeyInput, VaultRepoError, VaultRepository, VAULT_COOKIE_MAX_AGE_SECONDS,
};
use serde_json::{Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::DomainWriteError;

/// `serverState.providerConnectivity.huggingface_connected` (`0|1`).
pub const HF_CONNECTED_HEADER: &str = "x-calmon-hf-connected";
/// Perfil de hardware ativo serializado pelo proxy.
pub const HARDWARE_PROFILE_HEADER: &str = "x-calmon-hardware-profile";
/// Recomendações do advisor (projeção compacta) serializadas pelo proxy.
pub const AGENT_RECOMMENDATIONS_HEADER: &str = "x-calmon-agent-recommendations";

/// Teto do perfil de hardware (um objeto pequeno de 9 campos).
pub const MAX_HARDWARE_PROFILE_HEADER_BYTES: usize = 2_048;
/// Teto das recomendações compactas (31 agentes × ~300 B).
pub const MAX_AGENT_RECOMMENDATIONS_HEADER_BYTES: usize = 12_288;

pub fn router(state: AppState) -> Router<AppState> {
    // `GET /models/vault` é leitura migrada; `POST /models/vault` e
    // `DELETE /models/vault/:keyId` só existem com o escritor do domínio
    // `models` (CALMON_RUST_WRITES=models).
    let vault_routes = if state.models_writer.is_some() {
        Router::new()
            .route(
                "/api/v1/models/vault",
                get(list_vault_keys).post(create_vault_key),
            )
            .route("/api/v1/models/vault/{keyId}", delete(delete_vault_key))
    } else {
        Router::new().route("/api/v1/models/vault", get(list_vault_keys))
    };

    let session_routes = Router::new()
        .route("/api/v1/models/detect-provider", post(detect_provider))
        .route(
            "/api/v1/models/huggingface/curated",
            get(curated_huggingface),
        )
        .route(
            "/api/v1/models/agent-recommendations",
            get(agent_recommendations),
        )
        .merge(vault_routes)
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erro local do domínio: o parser de corpo do Express responde 400
/// `{error, detail, code:"invalid_json", status}` antes do handler.
enum ModelsError {
    Api(ApiError),
    InvalidJson,
    /// Rotas do cofre respondem só `{detail}` em validações (sem code).
    Detail(StatusCode, String),
}

impl From<ApiError> for ModelsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for ModelsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::InvalidJson => (
                axum::http::StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Bad Request",
                    "detail": "JSON inválido no corpo da requisição.",
                    "code": "invalid_json",
                    "status": 400,
                })),
            )
                .into_response(),
            Self::Detail(status, detail) => {
                (status, Json(serde_json::json!({ "detail": detail }))).into_response()
            }
        }
    }
}

/// `POST /api/v1/models/detect-provider` (função pura do prefixo da chave).
async fn detect_provider(
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<DetectProviderResponse>, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    // `String(req.body?.api_key || '').trim().toLowerCase()`.
    let raw = match body.get("api_key") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    };
    let key = raw.trim().to_lowercase();

    let provider = if key.starts_with("sk-ant-") {
        Some("anthropic")
    } else if key.starts_with("sk-or-") {
        Some("openrouter")
    } else if key.starts_with("gsk_") {
        Some("groq")
    } else if key.starts_with("xai-") || key.starts_with("xai_") {
        Some("xai")
    } else if key.starts_with("nvapi-") {
        Some("nvidia")
    } else if key.starts_with("sk-") {
        Some("openai")
    } else {
        None
    };

    Ok(Json(DetectProviderResponse {
        provider: provider.map(str::to_owned),
        detected: provider.is_some(),
    }))
}

/// `GET /api/v1/models/huggingface/curated`.
async fn curated_huggingface(
    headers: HeaderMap,
) -> Result<Json<Vec<CuratedHfModel>>, ApiError> {
    let connected = flag_header(
        &headers,
        HF_CONNECTED_HEADER,
        "invalid_hf_connected_header",
    )?;
    if !connected {
        // O Express devolve `[]` antes de olhar o hardware.
        return Ok(Json(Vec::new()));
    }

    let raw = state_header(
        &headers,
        HARDWARE_PROFILE_HEADER,
        MAX_HARDWARE_PROFILE_HEADER_BYTES,
        "invalid_hardware_profile_header",
    )?;
    let profile: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_hardware_profile_header",
            format!("Header {HARDWARE_PROFILE_HEADER} deve ser um objeto JSON."),
        )
    })?;
    if !profile.is_object() {
        return Err(ApiError::bad_request(
            "invalid_hardware_profile_header",
            format!("Header {HARDWARE_PROFILE_HEADER} deve ser um objeto JSON."),
        ));
    }

    Ok(Json(curated_huggingface_for_hardware(
        &HardwareProfile::from_json(&profile),
    )))
}

/// `GET /api/v1/models/agent-recommendations`.
async fn agent_recommendations(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let raw = state_header(
        &headers,
        AGENT_RECOMMENDATIONS_HEADER,
        MAX_AGENT_RECOMMENDATIONS_HEADER_BYTES,
        "invalid_agent_recommendations_header",
    )?;
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_agent_recommendations_header",
            format!("Header {AGENT_RECOMMENDATIONS_HEADER} deve ser um array JSON."),
        )
    })?;
    let items = parsed.as_array().ok_or_else(|| {
        ApiError::bad_request(
            "invalid_agent_recommendations_header",
            format!("Header {AGENT_RECOMMENDATIONS_HEADER} deve ser um array JSON."),
        )
    })?;

    // `map[rec.agent_role] = {...}`: a ordem de inserção é a do array e uma
    // chave repetida mantém a posição original com o último valor (JS).
    let mut map = Map::new();
    for item in items {
        let object = item.as_object().ok_or_else(recommendation_error)?;
        let text = |key: &str| {
            object
                .get(key)
                .and_then(Value::as_str)
                .ok_or_else(recommendation_error)
        };
        let summary = AgentRecommendationSummary {
            model: text("recommended_model")?.to_owned(),
            reason: text("reason")?.to_owned(),
            execution_mode: text("execution_mode")?.to_owned(),
        };
        map.insert(
            text("agent_role")?.to_owned(),
            serde_json::to_value(summary).expect("summary serializa"),
        );
    }

    Ok(Json(Value::Object(map)))
}

fn recommendation_error() -> ApiError {
    ApiError::bad_request(
        "invalid_agent_recommendations_header",
        format!(
            "Header {AGENT_RECOMMENDATIONS_HEADER} deve conter \
             {{agent_role, recommended_model, reason, execution_mode}} em cada item."
        ),
    )
}

/// `GET /api/v1/models/vault` (metadados do cofre, sem decifrar nada).
async fn list_vault_keys(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<ProviderVaultKeysResponse>, ApiError> {
    let path = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para models.")
        })?;
    // `getOwnerUserId(req)`: no Axum a sessão é a única fonte do dono.
    let owner = session.username;

    let rows = tokio::task::spawn_blocking(move || {
        let repo = ModelsRepository::read_only(path)?;
        repo.list_provider_vault_keys(&owner)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de models falhou: {err}")))?
    .map_err(storage_error)?;

    let keys = rows
        .into_iter()
        .map(|row| ProviderVaultKeyItem {
            key_id: row.key_id,
            label: row.label,
            provider_name: external_provider_name(&row.provider).to_owned(),
            provider: row.provider,
            masked_key: row.masked_key,
            base_url: row.base_url,
            default_model: row.default_model.clone(),
            preferred_model: row.default_model,
            is_active: row.is_active,
            is_default: row.is_default,
            owner_user_id: row.owner_user_id,
            last_tested_at: row.last_tested_at,
            last_test_status: row.last_test_status,
            last_test_message: row.last_test_message,
        })
        .collect();

    Ok(Json(ProviderVaultKeysResponse { keys }))
}

// ---------------------------------------------------------------------------
// Escrita do cofre (CALMON_RUST_WRITES=models): POST /models/vault e
// DELETE /models/vault/:keyId. O Node continua dono das rotas de settings,
// hybrid-config e testes de provedor (estado do Node/rede).
// ---------------------------------------------------------------------------

/// `String(body?.[field] || '')` do Express.
fn body_string(body: &Value, field: &str) -> String {
    match body.get(field) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}

/// `req.secure || req.headers['x-forwarded-proto'].includes('https')`.
fn is_https_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_ascii_lowercase().contains("https"))
        .unwrap_or(false)
}

/// `syncVaultHttpOnlyCookie`: decifra os registros ativos do dono, monta o
/// envelope (ordem de inserção do objeto JS), sela e devolve o `Set-Cookie`.
fn sync_vault_cookie(
    repo: &VaultRepository,
    owner_user_id: &str,
    key: &[u8; 32],
    is_https: bool,
) -> Result<String, VaultRepoError> {
    let records = repo.list_all_encrypted_provider_vault_records(owner_user_id)?;
    let mut entries = Map::new();
    for record in records {
        let Some(provider) = normalize_provider_id(&record.provider) else {
            continue;
        };
        // Registro cifrado com outra chave (rotação) é ignorado, como o
        // try/catch do Node.
        let Ok(plain_key) = decrypt_provider_secret(&record.encrypted_api_key, key) else {
            continue;
        };
        let meta = external_provider(provider);
        let entry = CookieVaultEntry {
            provider: provider.to_owned(),
            api_key: plain_key,
            base_url: if record.base_url.is_empty() {
                meta.map(|meta| meta.default_base_url).unwrap_or("").to_owned()
            } else {
                record.base_url
            },
            default_model: if record.default_model.is_empty() {
                meta.map(|meta| meta.default_model).unwrap_or("").to_owned()
            } else {
                record.default_model
            },
            is_default: record.is_default,
            label: Some(record.label),
        };
        entries.insert(provider.to_owned(), serde_json::to_value(entry)?);
    }

    if entries.is_empty() {
        return Ok(build_secure_vault_cookie_header("", is_https, 0));
    }

    let envelope = CookieVaultEnvelope {
        owner_user_id: owner_user_id.to_owned(),
        updated_at: repo.now_iso()?,
        entries,
    };
    let json = serde_json::to_string(&envelope)?;
    let sealed = seal_vault_cookie_envelope(&json, key)?;
    Ok(build_secure_vault_cookie_header(
        &sealed,
        is_https,
        VAULT_COOKIE_MAX_AGE_SECONDS,
    ))
}

fn vault_write_error(err: VaultRepoError) -> ModelsError {
    match err {
        VaultRepoError::MissingSecret => ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Informe a chave de API para salvar este provedor no cofre da sessão.".to_owned(),
        ),
        VaultRepoError::Crypto(err) => ModelsError::Api(ApiError::service_unavailable(format!(
            "Criptografia do cofre indisponível: {err}"
        ))),
        VaultRepoError::Storage(err) => {
            ModelsError::Api(ApiError::internal(format!("Falha ao gravar no cofre: {err}")))
        }
        VaultRepoError::MissingRecord => ModelsError::Api(ApiError::internal(
            "Credencial não encontrada no cofre após a escrita.",
        )),
    }
}

fn json_with_cookie(status: StatusCode, payload: Value, cookie: &str) -> Response {
    let mut response = (status, Json(payload)).into_response();
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
    response
}

/// `POST /api/v1/models/vault` (só com `CALMON_RUST_WRITES=models`).
async fn create_vault_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let writer = state.models_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de models não configurado (CALMON_RUST_WRITES=models).",
        )
    })?;

    let provider = normalize_provider_id(&body_string(&body, "provider")).ok_or_else(|| {
        ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Provedor inválido. Use anthropic, openai, deepseek, groq, openrouter, xai ou custom (Gemini é gerenciado no servidor).".to_owned(),
        )
    })?;
    let meta = external_provider(provider).expect("provedor normalizado tem metadados");

    let raw_key = js_trim(&body_string(&body, "api_key")).to_owned();
    if raw_key.is_empty() {
        return Err(ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Informe uma chave de API válida.".to_owned(),
        ));
    }

    let base_url = validate_provider_base_url(provider, &body_string(&body, "base_url"))
        .map_err(|detail| ModelsError::Detail(StatusCode::BAD_REQUEST, detail.to_owned()))?;

    // `String(body?.key_id || 'session_<provider>').trim().toLowerCase()
    //  .replace(/[^a-z0-9_-]/g, '_').slice(0, 48)` (fallback quando vazio).
    let raw_key_id = match body.get("key_id") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => format!("session_{provider}"),
    };
    let lowered = js_trim(&raw_key_id).to_lowercase();
    let sanitized: String = lowered
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || character == '-'
                || character == '_'
            {
                character
            } else {
                '_'
            }
        })
        .collect();
    let key_id = {
        let sliced = js_slice_range(&sanitized, 0, 48);
        if sliced.is_empty() {
            format!("session_{provider}")
        } else {
            sliced
        }
    };

    let default_model = {
        let raw = match body.get("default_model") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => meta.default_model.to_owned(),
        };
        js_trim(&raw).to_owned()
    };
    let label = {
        let raw = match body.get("label") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => meta.name.to_owned(),
        };
        // O Express não repõe o nome quando o corte deixa vazio (só o PUT de
        // settings faz isso): `String(label || meta.name).trim().slice(0, 64)`.
        js_slice_range(js_trim(&raw), 0, 64)
    };
    let is_active = !matches!(body.get("is_active"), Some(Value::Bool(false)));
    let is_default = body.get("is_default").map(js_truthy).unwrap_or(false);

    let key = vault_key_from_env().map_err(|_| {
        ApiError::service_unavailable(
            "Cofre sem segredo mestre: defina KEYVAULT_MASTER_KEY (ou JWT_SECRET) com 16+ caracteres.",
        )
    })?;
    let encrypted = encrypt_provider_secret(&raw_key, &key)
        .map_err(|err| ApiError::internal(err.to_string()))?;
    let masked = mask_api_key(&raw_key);
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);

    let input = UpsertProviderVaultKeyInput {
        key_id,
        owner_user_id: owner.clone(),
        provider: provider.to_owned(),
        label,
        encrypted_api_key: Some(encrypted),
        masked_key: Some(masked),
        base_url,
        default_model: default_model.clone(),
        detected_models: None,
        enabled_models: None,
        is_active,
        is_default,
    };

    let owner_for_write = owner.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = VaultRepository::writable(db_path)?;
            let saved = repo.upsert_provider_vault_key(&input)?;
            let cookie = sync_vault_cookie(&repo, &owner_for_write, &key, is_https)?;
            Ok::<_, VaultRepoError>((saved, cookie))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de models falhou: {err}")))?;

    let (saved, cookie) = match outcome {
        Ok(value) => value,
        Err(DomainWriteError::Write(err)) => {
            return Err(ModelsError::Api(err.into_api_error("models")))
        }
        Err(DomainWriteError::Domain(err)) => return Err(vault_write_error(err)),
    };

    // `{...saved, provider_name, preferred_model}` na ordem do Express.
    let mut payload =
        serde_json::to_value(&saved).map_err(|err| ApiError::internal(err.to_string()))?;
    if let Some(map) = payload.as_object_mut() {
        map.insert(
            "provider_name".to_owned(),
            Value::String(meta.name.to_owned()),
        );
        map.insert(
            "preferred_model".to_owned(),
            Value::String(default_model),
        );
    }
    Ok(json_with_cookie(StatusCode::CREATED, payload, &cookie))
}

/// `DELETE /api/v1/models/vault/:keyId` (só com `CALMON_RUST_WRITES=models`).
async fn delete_vault_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(key_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ModelsError> {
    let writer = state.models_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de models não configurado (CALMON_RUST_WRITES=models).",
        )
    })?;
    let key = vault_key_from_env().map_err(|_| {
        ApiError::service_unavailable(
            "Cofre sem segredo mestre: defina KEYVAULT_MASTER_KEY (ou JWT_SECRET) com 16+ caracteres.",
        )
    })?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);

    let owner_for_write = owner.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = VaultRepository::writable(db_path)?;
            let deleted = repo.delete_provider_vault_key(&owner_for_write, &key_id)?;
            let cookie = sync_vault_cookie(&repo, &owner_for_write, &key, is_https)?;
            Ok::<_, VaultRepoError>((deleted, cookie))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de models falhou: {err}")))?;

    let (deleted, cookie) = match outcome {
        Ok(value) => value,
        Err(DomainWriteError::Write(err)) => {
            return Err(ModelsError::Api(err.into_api_error("models")))
        }
        Err(DomainWriteError::Domain(err)) => return Err(vault_write_error(err)),
    };

    Ok(json_with_cookie(
        StatusCode::OK,
        serde_json::json!({ "deleted": deleted }),
        &cookie,
    ))
}

fn storage_error(err: StorageError) -> ApiError {
    tracing::warn!(error = %err, "falha ao consultar o domínio models no SQLite");
    ApiError::internal("Falha ao consultar as credenciais do cofre.")
}

/// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
fn state_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<&'a str, ApiError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(invalid_code, format!("Header {name} inválido (não ASCII)."))
    })?;
    if raw.len() > max_bytes {
        return Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} excede {max_bytes} bytes."),
        ));
    }
    Ok(raw)
}

fn flag_header(
    headers: &HeaderMap,
    name: &str,
    invalid_code: &'static str,
) -> Result<bool, ApiError> {
    let raw = state_header(headers, name, 8, invalid_code)?;
    match raw {
        "1" => Ok(true),
        "0" => Ok(false),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser 0 ou 1."),
        )),
    }
}

// ---------------------------------------------------------------------------
// Porte fiel de src/services/providers/hardwareAdvisor.ts + catálogo curado de
// hybridAiEngine.ts (funções puras, sem rede).
// ---------------------------------------------------------------------------

/// Perfil de hardware no subconjunto usado pelo catálogo curado.
#[derive(Debug, Clone, PartialEq)]
pub struct HardwareProfile {
    pub gpu_name: String,
    pub vram_gb: f64,
    pub ram_gb: f64,
}

impl HardwareProfile {
    /// `gpu_name` como `String(...)`, `vram_gb` como `Math.max(0, Number(x) || 0)`
    /// e `ram_gb` como `Math.max(4, Number(x) || 8)`.
    pub fn from_json(value: &Value) -> Self {
        let object = value.as_object();
        let field = |key: &str| object.and_then(|map| map.get(key));
        Self {
            gpu_name: js_to_string(field("gpu_name")),
            vram_gb: js_number_or(field("vram_gb"), 0.0).max(0.0),
            ram_gb: js_number_or(field("ram_gb"), 8.0).max(4.0),
        }
    }
}

/// Avaliação de encaixe na VRAM (`VramFitEvaluation`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VramFit {
    pub tier: &'static str,
    pub label: &'static str,
    pub reason: String,
}

/// `estimateVramGbFromModelName` (hardwareAdvisor.ts:90-105).
pub fn estimate_vram_gb_from_model_name(model_id: &str) -> f64 {
    let lower = model_id.to_lowercase();
    if let Some(billions) = find_billions(&lower) {
        if billions <= 2.0 {
            return 1.6;
        }
        if billions <= 4.0 {
            return 2.8;
        }
        if billions <= 9.0 {
            return 5.4;
        }
        if billions <= 16.0 {
            return 9.6;
        }
        if billions <= 34.0 {
            return 20.0;
        }
        return 40.0;
    }
    if lower.contains("mini") || lower.contains("tiny") || lower.contains("small") {
        return 2.4;
    }
    if lower.contains("large") || lower.contains("70b") {
        return 38.0;
    }
    5.4
}

/// Busca de `/(\d+(?:\.\d+)?)\s*b\b/` sem dependência de regex.
fn find_billions(text: &str) -> Option<f64> {
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_digit() {
            index += 1;
            continue;
        }
        let start = index;
        let mut end = index;
        while end < bytes.len() && bytes[end].is_ascii_digit() {
            end += 1;
        }
        if end < bytes.len()
            && bytes[end] == b'.'
            && bytes.get(end + 1).is_some_and(u8::is_ascii_digit)
        {
            end += 1;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
        }
        let mut after = end;
        while after < bytes.len() && is_js_whitespace(bytes[after]) {
            after += 1;
        }
        if after < bytes.len() && bytes[after] == b'b' {
            let boundary = bytes
                .get(after + 1)
                .map(|byte| !is_js_word_byte(*byte))
                .unwrap_or(true);
            if boundary {
                if let Ok(value) = text[start..end].parse::<f64>() {
                    return Some(value);
                }
            }
        }
        // Qualquer sufixo do mesmo número termina na mesma fronteira: pular o
        // restante do run não perde um match que o regex encontraria.
        index = end;
    }
    None
}

fn is_js_whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c)
}

fn is_js_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// `evaluateVramFit` (hardwareAdvisor.ts:107-135).
pub fn evaluate_vram_fit(required_vram_gb: f64, hardware: &HardwareProfile) -> VramFit {
    let vram = hardware.vram_gb;
    let ram = hardware.ram_gb;

    if vram >= required_vram_gb + 0.8 {
        return VramFit {
            tier: "gpu_smooth",
            label: "Roda Liso em GPU",
            reason: format!(
                "Sua {} ({} GB VRAM) comporta os {} GB estimados com folga.",
                hardware.gpu_name,
                js_number_to_string(vram),
                to_fixed_1(required_vram_gb)
            ),
        };
    }

    if ram >= required_vram_gb * 2.2 {
        return VramFit {
            tier: "cpu_ok",
            label: "Roda em CPU / RAM",
            reason: format!(
                "Excede a VRAM dedicada ({} GB), mas roda em {} GB de RAM com velocidade moderada.",
                js_number_to_string(vram),
                js_number_to_string(ram)
            ),
        };
    }

    VramFit {
        tier: "recommend_online",
        label: "Recomendar Online",
        reason: format!(
            "Requer ~{} GB VRAM; excede {} ({} GB) e RAM livre. Use Gemini Online.",
            to_fixed_1(required_vram_gb),
            hardware.gpu_name,
            js_number_to_string(vram)
        ),
    }
}

/// Entrada do catálogo curado (`FALLBACK_HF_CATALOG`).
struct CatalogEntry {
    id: &'static str,
    model_tag: &'static str,
    display_name: &'static str,
    description: &'static str,
    downloads: i64,
    likes: i64,
    tag: &'static str,
}

const FALLBACK_HF_CATALOG: [CatalogEntry; 6] = [
    CatalogEntry {
        id: "Qwen/Qwen2.5-Coder-7B-Instruct",
        model_tag: "qwen2.5-coder:7b",
        display_name: "Qwen 2.5 Coder 7B",
        description: "Excelente geração de código e refatoração leve em GPUs de 8 GB.",
        downloads: 915_000,
        likes: 3_420,
        tag: "coding",
    },
    CatalogEntry {
        id: "meta-llama/Llama-3.1-8B-Instruct",
        model_tag: "llama3.1:8b",
        display_name: "Llama 3.1 8B Instruct",
        description: "Modelo versátil de baixa latência, ideal para auditoria local e segurança.",
        downloads: 1_420_000,
        likes: 5_890,
        tag: "security",
    },
    CatalogEntry {
        id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
        model_tag: "deepseek-r1:7b",
        display_name: "DeepSeek R1 Distill 7B",
        description: "Raciocínio passo a passo transparente compatível com notebooks de 8 GB VRAM.",
        downloads: 874_000,
        likes: 4_310,
        tag: "reasoning",
    },
    CatalogEntry {
        id: "Qwen/Qwen2.5-Coder-14B-Instruct",
        model_tag: "qwen2.5-coder:14b",
        display_name: "Qwen 2.5 Coder 14B",
        description: "Alta precisão arquitetural e engenharia de software (requer 12+ GB VRAM ou 32 GB RAM).",
        downloads: 612_000,
        likes: 2_650,
        tag: "coding",
    },
    CatalogEntry {
        id: "meta-llama/Llama-3.2-3B-Instruct",
        model_tag: "llama3.2:3b",
        display_name: "Llama 3.2 3B Ultra Leve",
        description: "Roda fluido até em notebooks sem GPU dedicada para notas, resumos e triagem.",
        downloads: 1_180_000,
        likes: 3_920,
        tag: "lightweight",
    },
    CatalogEntry {
        id: "Qwen/Qwen2.5-32B-Instruct",
        model_tag: "qwen2.5:32b",
        display_name: "Qwen 2.5 32B Instruct",
        description: "Raciocínio avançado para workstations com 24 GB VRAM; em notebooks comuns prefira Gemini Online.",
        downloads: 430_000,
        likes: 1_940,
        tag: "heavy",
    },
];

/// `getCuratedHuggingFaceForHardware(hardware)`.
pub fn curated_huggingface_for_hardware(hardware: &HardwareProfile) -> Vec<CuratedHfModel> {
    FALLBACK_HF_CATALOG
        .iter()
        .map(|raw| {
            let required_vram = estimate_vram_gb_from_model_name(raw.id);
            let fit = evaluate_vram_fit(required_vram, hardware);
            CuratedHfModel {
                id: raw.id.to_owned(),
                model_tag: raw.model_tag.to_owned(),
                display_name: raw.display_name.to_owned(),
                description: raw.description.to_owned(),
                downloads: raw.downloads,
                likes: raw.likes,
                tag: raw.tag.to_owned(),
                required_vram_gb: JsNumber(required_vram),
                fit_tier: fit.tier.to_owned(),
                fit_label: fit.label.to_owned(),
                fit_reason: fit.reason,
            }
        })
        .collect()
}

/// `Number(value)` para os tipos que chegam em JSON; `None` equivale a `NaN`.
fn js_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Null => Some(0.0),
        Value::Bool(boolean) => Some(if *boolean { 1.0 } else { 0.0 }),
        Value::Number(number) => number.as_f64().filter(|value| value.is_finite()),
        Value::String(string) => {
            let trimmed = string.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok().filter(|value| value.is_finite())
            }
        }
        Value::Array(items) => match items.len() {
            0 => Some(0.0),
            1 => js_number(items.first()),
            _ => None,
        },
        Value::Object(_) => None,
    }
}

/// `Number(x) || fallback`.
fn js_number_or(value: Option<&Value>, fallback: f64) -> f64 {
    match js_number(value) {
        Some(number) if number != 0.0 => number,
        _ => fallback,
    }
}

/// `String(value)` com `undefined`/`null` do JS.
fn js_to_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_owned(),
        Some(Value::Null) => "null".to_owned(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                if item.is_null() {
                    String::new()
                } else {
                    js_to_string(Some(item))
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(other) => js_string(other),
    }
}

/// `Number.prototype.toString` para os valores pequenos do perfil.
fn js_number_to_string(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    if value.fract() == 0.0 && value.abs() < 1e21 {
        return format!("{}", value as i64);
    }
    format!("{value}")
}

/// `Number.prototype.toFixed(1)`.
fn to_fixed_1(value: f64) -> String {
    format!("{value:.1}")
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, HeaderMap, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use calmon_storage::{
        decrypt_provider_secret, mask_api_key, unseal_vault_cookie_envelope, vault_key_from_env,
        VaultRepository, WriterCoordinator, WriterMode,
    };

    const SESSION: &str = "sess-ana";
    const CURATED: &str = "/api/v1/models/huggingface/curated";
    const RECOMMENDATIONS: &str = "/api/v1/models/agent-recommendations";
    const DETECT: &str = "/api/v1/models/detect-provider";
    const VAULT: &str = "/api/v1/models/vault";
    const VAULT_KEY_ID: &str = "/api/v1/models/vault/session_openai";

    /// O segredo mestre é global do processo; os testes que escrevem no cofre
    /// fixam uma chave sintética uma única vez (nenhum outro teste a lê).
    fn init_vault_key_env() {
        use std::sync::Once;
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            std::env::set_var("KEYVAULT_MASTER_KEY", "test-master-key-0123456789");
        });
    }

    fn writer_for(fixture: &Fixture) -> Arc<DomainWriter> {
        Arc::new(DomainWriter::new(
            "models",
            fixture.db.path().to_path_buf(),
            Arc::new(WriterCoordinator::new(fixture._dir.path())),
            Duration::from_millis(500),
        ))
    }

    struct Response {
        status: StatusCode,
        headers: HeaderMap,
        body: String,
        json: serde_json::Value,
    }

    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: &str,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::from(body.to_owned())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
        Response {
            status,
            headers,
            body,
            json,
        }
    }

    fn json_headers<'a>(extra: Vec<(&'a str, &'a str)>) -> Vec<(&'a str, &'a str)> {
        let mut headers = vec![
            ("x-calmon-session", SESSION),
            ("content-type", "application/json"),
        ];
        headers.extend(extra);
        headers
    }

    async fn fixture() -> Fixture {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        sqlx::query(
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
            );
            CREATE TABLE audit_logs (
                id TEXT PRIMARY KEY,
                action TEXT NOT NULL,
                actor TEXT,
                resource TEXT NOT NULL,
                detail TEXT,
                created_at TEXT NOT NULL
            )",
        )
        .execute(pool)
        .await
        .unwrap();
        for (id, owner, provider, is_default, updated) in [
            ("session_openai", "ana", "openai", 1, "2026-01-03T00:00:00.000Z"),
            ("session_groq", "ana", "groq", 0, "2026-01-02T00:00:00.000Z"),
            ("session_custom", "ana", "desconhecido", 0, "2026-01-01T00:00:00.000Z"),
            ("session_beto", "beto", "openai", 1, "2026-01-04T00:00:00.000Z"),
        ] {
            sqlx::query(
                "INSERT INTO provider_vault_keys
                    (id, owner_user_id, provider, label, encrypted_api_key, masked_key,
                     base_url, default_model, is_active, is_default, last_tested_at,
                     last_test_status, last_test_message, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'cifrado', 'sk-***', 'https://api.exemplo/v1',
                         'modelo-x', 1, ?5, NULL, NULL, NULL,
                         '2026-01-01T00:00:00.000Z', ?6)",
            )
            .bind(id)
            .bind(owner)
            .bind(provider)
            .bind(format!("Rótulo {id}"))
            .bind(is_default)
            .bind(updated)
            .execute(pool)
            .await
            .unwrap();
        }
        builder.finish().await
    }

    async fn app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    #[tokio::test]
    async fn rotas_migradas_sem_sessao_respondem_401() {
        let (state, _fixture) = app().await;
        for (method, uri) in [
            (Method::GET, VAULT),
            (Method::GET, CURATED),
            (Method::GET, RECOMMENDATIONS),
            (Method::POST, DETECT),
        ] {
            let response = send(
                state.clone(),
                method,
                uri,
                &[("content-type", "application/json")],
                "{}",
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }

    #[tokio::test]
    async fn detect_provider_reconhece_prefixos_na_ordem_do_express() {
        let (state, _fixture) = app().await;
        for (api_key, expected) in [
            ("sk-ant-123", serde_json::json!({"provider":"anthropic","detected":true})),
            ("SK-OR-v1-abc", serde_json::json!({"provider":"openrouter","detected":true})),
            ("gsk_abc", serde_json::json!({"provider":"groq","detected":true})),
            ("xai-abc", serde_json::json!({"provider":"xai","detected":true})),
            ("xai_abc", serde_json::json!({"provider":"xai","detected":true})),
            ("nvapi-abc", serde_json::json!({"provider":"nvidia","detected":true})),
            ("sk-proj-abc", serde_json::json!({"provider":"openai","detected":true})),
            ("AIzaSy", serde_json::json!({"provider":null,"detected":false})),
            ("", serde_json::json!({"provider":null,"detected":false})),
        ] {
            let body = serde_json::json!({ "api_key": api_key }).to_string();
            let response = send(
                state.clone(),
                Method::POST,
                DETECT,
                &json_headers(vec![]),
                &body,
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{api_key}");
            assert_eq!(response.json, expected, "{api_key}");
        }
    }

    #[tokio::test]
    async fn detect_provider_com_corpo_invalido_responde_400_invalid_json() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            DETECT,
            &json_headers(vec![]),
            "{nao-e-json",
        )
        .await;

        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_json");
        assert_eq!(response.json["error"], "Bad Request");
        assert_eq!(response.json["status"], 400);
    }

    #[tokio::test]
    async fn detect_provider_cookie_sem_csrf_responde_403_como_o_express() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            DETECT,
            &[
                ("cookie", "calmon_session=sess-ana"),
                ("content-type", "application/json"),
            ],
            "{}",
        )
        .await;

        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "forbidden");
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn curated_hf_desligado_devolve_lista_vazia_sem_exigir_hardware() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            CURATED,
            &[("x-calmon-session", SESSION), ("x-calmon-hf-connected", "0")],
            "",
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.body, "[]");
    }

    #[tokio::test]
    async fn curated_exige_header_de_conectividade_e_perfil() {
        let (state, _fixture) = app().await;
        let missing_flag = send(
            state.clone(),
            Method::GET,
            CURATED,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(missing_flag.status, StatusCode::SERVICE_UNAVAILABLE);

        let missing_profile = send(
            state.clone(),
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "1"),
            ],
            "",
        )
        .await;
        assert_eq!(missing_profile.status, StatusCode::SERVICE_UNAVAILABLE);

        let invalid_flag = send(
            state.clone(),
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "sim"),
            ],
            "",
        )
        .await;
        assert_eq!(invalid_flag.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_flag.json["code"], "invalid_hf_connected_header");

        let invalid_profile = send(
            state,
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "1"),
                ("x-calmon-hardware-profile", "{nao-e-json"),
            ],
            "",
        )
        .await;
        assert_eq!(invalid_profile.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid_profile.json["code"],
            "invalid_hardware_profile_header"
        );
    }

    #[tokio::test]
    async fn curated_serializa_o_catalogo_como_o_express() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "1"),
                (
                    "x-calmon-hardware-profile",
                    r#"{"id":"nb-1","gpu_name":"RTX 4060","vram_gb":8,"ram_gb":32}"#,
                ),
            ],
            "",
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        let items = response.json.as_array().unwrap();
        assert_eq!(items.len(), 6);
        assert_eq!(items[0]["id"], "Qwen/Qwen2.5-Coder-7B-Instruct");
        assert_eq!(items[0]["required_vram_gb"], serde_json::json!(5.4));
        assert_eq!(items[0]["fit_tier"], "gpu_smooth");
        // 20.0 precisa sair `20` (JSON.stringify do JS), não `20.0`.
        assert!(response.body.contains(r#""required_vram_gb":20,"#));
        assert_eq!(items[5]["fit_tier"], "recommend_online");
        assert_eq!(
            items[5]["fit_reason"],
            "Requer ~20.0 GB VRAM; excede RTX 4060 (8 GB) e RAM livre. Use Gemini Online."
        );
    }

    #[test]
    fn estimativa_de_vram_espelha_o_regex_do_engine() {
        use super::estimate_vram_gb_from_model_name;
        assert_eq!(estimate_vram_gb_from_model_name("Qwen/Qwen2.5-Coder-7B-Instruct"), 5.4);
        assert_eq!(estimate_vram_gb_from_model_name("Qwen/Qwen2.5-32B-Instruct"), 20.0);
        assert_eq!(estimate_vram_gb_from_model_name("meta-llama/Llama-3.2-3B-Instruct"), 2.8);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-1.5b"), 1.6);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-8 b"), 5.4);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-12b-x"), 9.6);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-70b"), 40.0);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-mini"), 2.4);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-large"), 38.0);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-sem-numero"), 5.4);
    }

    #[tokio::test]
    async fn agent_recommendations_monta_mapa_na_ordem_e_sobrescreve_repetido() {
        let (state, _fixture) = app().await;
        let raw = r#"[{"agent_role":"zeta","recommended_model":"m1","reason":"r1","execution_mode":"LOCAL","extra":"ignorado"},{"agent_role":"alfa","recommended_model":"m2","reason":"r2","execution_mode":"ONLINE"},{"agent_role":"zeta","recommended_model":"m3","reason":"r3","execution_mode":"ONLINE"}]"#;
        let response = send(
            state,
            Method::GET,
            RECOMMENDATIONS,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-agent-recommendations", raw),
            ],
            "",
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.body,
            r#"{"zeta":{"model":"m3","reason":"r3","execution_mode":"ONLINE"},"alfa":{"model":"m2","reason":"r2","execution_mode":"ONLINE"}}"#
        );
    }

    #[tokio::test]
    async fn agent_recommendations_header_ausente_503_e_invalido_400() {
        let (state, _fixture) = app().await;
        let missing = send(
            state.clone(),
            Method::GET,
            RECOMMENDATIONS,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);

        let invalid = send(
            state,
            Method::GET,
            RECOMMENDATIONS,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-agent-recommendations", r#"[{"agent_role":1}]"#),
            ],
            "",
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_agent_recommendations_header");
    }

    #[tokio::test]
    async fn vault_lista_metadados_do_dono_sem_a_chave_cifrada() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            VAULT,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        let keys = response.json["keys"].as_array().unwrap();
        assert_eq!(keys.len(), 3, "só as chaves da ana");
        assert_eq!(keys[0]["key_id"], "session_openai");
        assert_eq!(keys[0]["provider_name"], "OpenAI (GPT)");
        assert_eq!(keys[0]["preferred_model"], "modelo-x");
        assert_eq!(keys[0]["owner_user_id"], "ana");
        assert_eq!(keys[1]["provider_name"], "Groq Cloud");
        assert_eq!(keys[2]["provider_name"], "desconhecido");
        assert!(keys[0].get("encrypted_api_key").is_none());
        assert!(keys[0]["last_tested_at"].is_null());
    }

    #[tokio::test]
    async fn vault_de_outro_dono_nao_aparece() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            VAULT,
            &[("x-calmon-session", "sess-carla")],
            "",
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.body, r#"{"keys":[]}"#);
    }

    #[tokio::test]
    async fn vault_sem_storage_responde_503() {
        let response = send(
            AppState::new("4.2.1"),
            Method::GET,
            VAULT,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;

        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_bloqueia_as_rotas_migradas() {
        let (state, _fixture) = app().await;
        for (method, uri) in [
            (Method::GET, VAULT),
            (Method::GET, CURATED),
            (Method::GET, RECOMMENDATIONS),
            (Method::POST, DETECT),
        ] {
            let mut headers = vec![("x-calmon-session", "sess-dora-troca")];
            if method == Method::POST {
                headers.push(("content-type", "application/json"));
            }
            let response = send(state.clone(), method, uri, &headers, "{}").await;
            assert_eq!(response.status, StatusCode::FORBIDDEN, "{uri}");
            assert_eq!(response.json["code"], "password_change_required", "{uri}");
        }
    }

    #[tokio::test]
    async fn rotas_adiadas_nao_existem_no_axum() {
        let (state, _fixture) = app().await;
        // POST /models/vault compartilha o caminho do GET migrado → 405.
        let conflict = send(
            state.clone(),
            Method::POST,
            VAULT,
            &json_headers(vec![]),
            "{}",
        )
        .await;
        assert_eq!(conflict.status, StatusCode::METHOD_NOT_ALLOWED);

        for (method, uri) in [
            (Method::GET, "/api/v1/models"),
            (Method::GET, "/api/v1/models/hardware"),
            (Method::PUT, "/api/v1/models/hardware"),
            (Method::PUT, "/api/v1/models/providers"),
            (Method::POST, "/api/v1/models/recommendations/apply"),
            (Method::POST, "/api/v1/models/arena"),
            (Method::GET, "/api/v1/models/hybrid-config"),
            (Method::POST, "/api/v1/models/hybrid-config"),
            (Method::POST, "/api/v1/models/hybrid-config/test"),
            (Method::GET, "/api/v1/models/huggingface/search"),
            (Method::POST, "/api/v1/models/huggingface/install"),
            (Method::GET, "/api/v1/settings/provider-keys"),
            (Method::PUT, "/api/v1/settings/provider-keys/openai"),
            (Method::POST, "/api/v1/settings/provider-keys/openai/test"),
            (Method::POST, "/api/v1/settings/provider-keys/health"),
            (Method::POST, "/api/v1/settings/provider-keys/openai/default"),
            (Method::DELETE, "/api/v1/settings/provider-keys/openai"),
            (Method::DELETE, "/api/v1/models/vault/session_openai"),
            (Method::POST, "/api/v1/models/vault/session_openai/default"),
            (Method::POST, "/api/v1/models/vault/session_openai/test"),
            (Method::POST, "/api/v1/models/calmon-ia/provision"),
        ] {
            let response = send(state.clone(), method, uri, &json_headers(vec![]), "{}").await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(response.json["code"], "not_found", "{uri}");
        }
    }

    #[tokio::test]
    async fn vault_post_grava_sela_cookie_e_delete_remove() {
        init_vault_key_env();
        let fixture = fixture().await;
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer_for(&fixture));

        let response = send(
            state.clone(),
            Method::POST,
            VAULT,
            &json_headers(vec![]),
            r#"{"provider":"openai","api_key":" sk-sintetica-abc ","base_url":"https://api.openai.com/v1","default_model":"gpt-4o-mini","is_default":true}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED, "{}", response.body);
        assert_eq!(response.json["key_id"], "session_openai");
        assert_eq!(response.json["provider"], "openai");
        assert_eq!(response.json["provider_name"], "OpenAI (GPT)");
        assert_eq!(response.json["preferred_model"], "gpt-4o-mini");
        assert_eq!(response.json["masked_key"], mask_api_key("sk-sintetica-abc"));
        assert_eq!(response.json["owner_user_id"], "ana");
        assert!(response.json["last_tested_at"].is_null());
        assert!(
            !response.body.contains("sk-sintetica-abc"),
            "a chave em claro não pode vazar na resposta"
        );
        assert!(
            !response.body.contains("encrypted_api_key"),
            "a chave cifrada não pode vazar na resposta"
        );

        let key = vault_key_from_env().unwrap();
        let set_cookie = response
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(set_cookie.starts_with("calmon_provider_vault="));
        assert!(set_cookie.contains("Path=/api/v1"));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Lax"));
        assert!(!set_cookie.contains("Secure"), "HTTP local não leva Secure");
        let cookie_value = set_cookie.split(';').next().unwrap().split('=').nth(1).unwrap();
        let envelope = unseal_vault_cookie_envelope(Some(cookie_value), "ana", &key).unwrap();
        assert_eq!(envelope["entries"]["openai"]["apiKey"], "sk-sintetica-abc");

        let repo = VaultRepository::writable(fixture.db.path()).unwrap();
        let record = repo
            .get_encrypted_provider_vault_record("ana", "session_openai")
            .unwrap()
            .unwrap();
        assert_eq!(
            decrypt_provider_secret(&record.encrypted_api_key, &key).unwrap(),
            "sk-sintetica-abc"
        );

        let deleted = send(
            state,
            Method::DELETE,
            VAULT_KEY_ID,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK, "{}", deleted.body);
        assert_eq!(deleted.json["deleted"], true);
        assert!(repo
            .get_encrypted_provider_vault_record("ana", "session_openai")
            .unwrap()
            .is_none());
        // Sem credenciais decifráveis restantes, o cookie é esvaziado.
        let cookie_after = deleted
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(cookie_after.contains("Max-Age=0"));
    }

    #[tokio::test]
    async fn vault_post_valida_provedor_chave_e_url_como_o_express() {
        init_vault_key_env();
        let fixture = fixture().await;
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer_for(&fixture));

        for (body, expected) in [
            (
                r#"{"provider":"desconhecido","api_key":"x"}"#,
                "Provedor inválido.",
            ),
            (
                r#"{"provider":"openai","api_key":"   "}"#,
                "Informe uma chave de API válida.",
            ),
            (
                r#"{"provider":"openai","api_key":"x","base_url":"http://api.openai.com/v1"}"#,
                "devem usar HTTPS",
            ),
            (
                r#"{"provider":"openai","api_key":"x","base_url":"https://127.0.0.1/v1"}"#,
                "não são permitidos",
            ),
            (
                r#"{"provider":"custom","api_key":"x"}"#,
                "Informe uma URL HTTPS válida",
            ),
        ] {
            let response =
                send(state.clone(), Method::POST, VAULT, &json_headers(vec![]), body).await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert!(
                response.json["detail"]
                    .as_str()
                    .unwrap()
                    .contains(expected),
                "{}",
                response.body
            );
            assert!(
                response.json.get("code").is_none(),
                "o cofre responde só {{detail}}: {}",
                response.body
            );
        }
    }

    #[tokio::test]
    async fn vault_post_recusa_quando_outra_instancia_tem_o_lease() {
        init_vault_key_env();
        let fixture = fixture().await;
        let coordinator = Arc::new(WriterCoordinator::new(fixture._dir.path()));
        let held = coordinator.acquire(WriterMode::Rust).unwrap();
        let writer = Arc::new(DomainWriter::new(
            "models",
            fixture.db.path().to_path_buf(),
            coordinator,
            Duration::from_millis(150),
        ));
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer);

        let response = send(
            state,
            Method::POST,
            VAULT,
            &json_headers(vec![]),
            r#"{"provider":"openai","api_key":"sk-sintetica"}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
