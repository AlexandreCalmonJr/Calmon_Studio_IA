// Domínio `media` (server/routes/mediaRouter.ts) — Lote C da Fase 4.
// ## Enumeração das 11 rotas
// | Rota | Situação | Motivo |
// |---|---|---|
// | `GET /api/v1/spreadsheets` | **migrada** | só lê `serverState.spreadsheetStore` + `SPREADSHEET_PRESETS` (estado via headers) |
// | `GET /api/v1/media/videos/:jobId` | **migrada** | só lê `serverState.videoJobStore.get(jobId).job` (estado via header) |
// | `POST /api/v1/spreadsheets/generate` | adiada | gera spec (IA/credencial externa), renderiza XLSX e escreve em `spreadsheetStore` |
// | `GET /api/v1/spreadsheets/:id/download` | adiada | devolve `xlsxBuffer` binário (ou CSV) do estado do Node; não cabe em header |
// | `DELETE /api/v1/spreadsheets/:id` | adiada | muta `spreadsheetStore` no Node |
// | `GET /api/v1/media/youtube/search` | adiada | rede externa (YouTube/Deezer) + caches; portar duplicaria a regra do Node |
// | `GET /api/v1/media/assets` | adiada | `imageGallery` carrega `dataUrl` base64 (não cabe em header) + job store |
// | `POST /api/v1/media/images` | adiada | geração por IA + escrita em `imageGallery`/`assetOwners` |
// | `POST /api/v1/media/videos` | adiada | inicia job assíncrono e escreve em `videoJobStore` |
// | `GET /api/v1/media/videos/:jobId/file` | adiada | devolve o buffer binário do vídeo |
// | `DELETE /api/v1/media/assets/:id` | adiada | muta `imageGallery`/`videoJobStore`/`assetOwners` |
// O Node continua sendo o **único escritor** do SQLite (e dono do estado em
// memória) nesta fase: as 9 rotas restantes permanecem no Express e o Axum nem
// as expõe (o teste de fronteira garante 404). As 2 leituras recebem o estado
// atual do Node por headers internos injetados pelo proxy (`server.ts`), com
// teto de tamanho e validação; nada é truncado — se o estado não couber, o
// header é omitido e o Axum responde 503 para o proxy cair no Express.
// `GET /spreadsheets` envia presets e itens separados; o Axum ordena os itens
// por `createdAt` decrescente (mesmo comparador do Express) e devolve
// `{presets, items}`. `GET /media/videos/:jobId` espelha o job do Node: ausente
// → 404 no envelope literal do Express (`{error, code}`); presente → 200
// `{job}` com o JSON exatamente como o Node serializou.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::routes::control_plane::tool_context;
use crate::state::AppState;
use axum::extract::{Extension, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_contracts::{ErrorCodeBody, SpreadsheetsResponse};
use serde_json::{json, Value};
// `SPREADSHEET_PRESETS` (constante estática) serializada pelo proxy.
const SPREADSHEET_PRESETS_HEADER: &str = "x-calmon-spreadsheet-presets";
// Specs do `spreadsheetStore` (na ordem do Map) serializadas pelo proxy.
const SPREADSHEET_ITEMS_HEADER: &str = "x-calmon-spreadsheet-items";
// `entry.job` do `videoJobStore` serializado pelo proxy.
const VIDEO_JOB_HEADER: &str = "x-calmon-video-job";
// Marcador de job existente porém grande demais para o header (nunca truncado).
const VIDEO_JOB_OVERFLOW_HEADER: &str = "x-calmon-video-job-overflow";
// Presets são pequenos e estáveis (4 modelos prontos, ~1,4 KB hoje).
pub const MAX_SPREADSHEET_PRESETS_HEADER_BYTES: usize = 4_096;
// Mesmo teto da lista de skills: abaixo do limite de header HTTP.
pub const MAX_SPREADSHEET_ITEMS_HEADER_BYTES: usize = 12_288;
// Um job de vídeo é um objeto único; acima disso o proxy sinaliza overflow.
pub const MAX_VIDEO_JOB_HEADER_BYTES: usize = 4_096;
pub fn router(state: AppState) -> Router<AppState> {
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let session_routes = Router::new()
        .route("/api/v1/spreadsheets", get(list_spreadsheets))
        .route("/api/v1/media/assets", get(list_media_assets))
        .route("/api/v1/media/videos/{jobId}", get(video_job))
        .route("/api/v1/media/images", post(generate_image))
        .route("/api/v1/media/videos", post(generate_video))
        .route("/api/v1/media/music", post(generate_music))
        .route("/api/v1/media/slides", post(generate_slides))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
// Erro local: o 404 do mediaRouter sai `{error}` e o wrapper da API acrescenta
// `code`, forma que o envelope padrão [`ApiError`] não reproduz.
enum MediaError {
    Api(ApiError),
    NotFound { error: String },
}
impl From<ApiError> for MediaError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl IntoResponse for MediaError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::NotFound { error } => (
                StatusCode::NOT_FOUND,
                Json(ErrorCodeBody {
                    error,
                    code: "not_found".to_owned(),
                }),
            )
                .into_response(),
        }
    }
}
// Espelha `GET /spreadsheets`: presets do Node + itens ordenados por
// `createdAt` decrescente (comparador do Express).
async fn list_spreadsheets(headers: HeaderMap) -> Result<Json<SpreadsheetsResponse>, ApiError> {
    let presets_raw = state_header(
        &headers,
        SPREADSHEET_PRESETS_HEADER,
        MAX_SPREADSHEET_PRESETS_HEADER_BYTES,
        "invalid_spreadsheet_presets_header",
    )?;
    let items_raw = state_header(
        &headers,
        SPREADSHEET_ITEMS_HEADER,
        MAX_SPREADSHEET_ITEMS_HEADER_BYTES,
        "invalid_spreadsheet_items_header",
    )?;
    let presets: Vec<Value> = parse_array(presets_raw, SPREADSHEET_PRESETS_HEADER)?;
    let mut items: Vec<Value> = parse_array(items_raw, SPREADSHEET_ITEMS_HEADER)?;
    items.sort_by(|a, b| created_at(b).cmp(created_at(a)));
    Ok(Json(SpreadsheetsResponse { presets, items }))
}
// Espelha `GET /media/videos/:jobId`.
///
// O header é opcional: ausente significa job inexistente (404). O marcador de
// overflow existe porque omitir um job existente devolveria 404 indevido; com
// ele o Axum responde 503 e o proxy usa o handler Express (nunca truncando).
async fn video_job(headers: HeaderMap) -> Result<Response, MediaError> {
    if let Some(marker) = headers.get(VIDEO_JOB_OVERFLOW_HEADER) {
        let marker = marker.to_str().unwrap_or("");
        if marker == "1" {
            return Err(ApiError::service_unavailable(
                "Job de vídeo excede o teto do header interno; o Express atende esta requisição.",
            )
            .into());
        }
        return Err(ApiError::bad_request(
            "invalid_video_job_overflow_header",
            format!("Header {VIDEO_JOB_OVERFLOW_HEADER} deve ser \"1\" quando presente."),
        )
        .into());
    }
    let Some(value) = headers.get(VIDEO_JOB_HEADER) else {
        return Err(MediaError::NotFound {
            error: "Tarefa de vídeo não encontrada.".to_owned(),
        });
    };
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(
            "invalid_video_job_header",
            format!("Header {VIDEO_JOB_HEADER} inválido (não ASCII)."),
        )
    })?;
    if raw.len() > MAX_VIDEO_JOB_HEADER_BYTES {
        return Err(ApiError::bad_request(
            "invalid_video_job_header",
            format!("Header {VIDEO_JOB_HEADER} excede {MAX_VIDEO_JOB_HEADER_BYTES} bytes."),
        )
        .into());
    }
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_video_job_header",
            format!("Header {VIDEO_JOB_HEADER} deve ser o JSON do job de vídeo."),
        )
    })?;
    if !parsed.is_object() {
        return Err(ApiError::bad_request(
            "invalid_video_job_header",
            format!("Header {VIDEO_JOB_HEADER} deve ser um objeto JSON."),
        )
        .into());
    }
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        format!("{{\"job\":{raw}}}"),
    )
        .into_response())
}
/// POST /media/images — gera um job de imagem via capability agnóstica a
/// provedor (OpenAI se OPENAI_API_KEY estiver definida, senão local:studio).
async fn generate_image(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(v)| v).unwrap_or(Value::Null);
    let gateway = state.gateway.as_ref();
    let ctx = tool_context(gateway, &session, None, None, None);
    let result = gateway
        .invoke_capability("studio.creative.generate_image", Some(body), &ctx, None)
        .await;
    if result.status.as_str() != "executed" {
        return Err(ApiError::bad_request(
            "generation_failed",
            result
                .error
                .unwrap_or_else(|| "Falha ao gerar imagem.".to_owned()),
        ));
    }
    Ok(Json(result.output.unwrap_or(Value::Null)))
}

/// POST /media/videos — gera um job de vídeo via capability agnóstica a
/// provedor (OpenAI se OPENAI_API_KEY estiver definida, senão local:studio).
async fn generate_video(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(v)| v).unwrap_or(Value::Null);
    let gateway = state.gateway.as_ref();
    let ctx = tool_context(gateway, &session, None, None, None);
    let result = gateway
        .invoke_capability("studio.creative.generate_video", Some(body), &ctx, None)
        .await;
    if result.status.as_str() != "executed" {
        return Err(ApiError::bad_request(
            "generation_failed",
            result
                .error
                .unwrap_or_else(|| "Falha ao gerar vídeo.".to_owned()),
        ));
    }
    Ok(Json(result.output.unwrap_or(Value::Null)))
}

/// POST /media/music — gera um job de áudio via capability agnóstica a
/// provedor (local:studio; OpenAI quando disponível).
async fn generate_music(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(v)| v).unwrap_or(Value::Null);
    let gateway = state.gateway.as_ref();
    let ctx = tool_context(gateway, &session, None, None, None);
    let result = gateway
        .invoke_capability("studio.creative.generate_music", Some(body), &ctx, None)
        .await;
    if result.status.as_str() != "executed" {
        return Err(ApiError::bad_request(
            "generation_failed",
            result
                .error
                .unwrap_or_else(|| "Falha ao gerar áudio.".to_owned()),
        ));
    }
    Ok(Json(result.output.unwrap_or(Value::Null)))
}

/// POST /media/slides — gera um job de slides via capability agnóstica a
/// provedor (OpenAI se OPENAI_API_KEY estiver definida, senão local:studio).
async fn generate_slides(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(v)| v).unwrap_or(Value::Null);
    let gateway = state.gateway.as_ref();
    let ctx = tool_context(gateway, &session, None, None, None);
    let result = gateway
        .invoke_capability("studio.creative.generate_slides", Some(body), &ctx, None)
        .await;
    if result.status.as_str() != "executed" {
        return Err(ApiError::bad_request(
            "generation_failed",
            result
                .error
                .unwrap_or_else(|| "Falha ao gerar slides.".to_owned()),
        ));
    }
    Ok(Json(result.output.unwrap_or(Value::Null)))
}

const MAX_GALLERY_IMAGES: usize = 24;
const MAX_GALLERY_VIDEOS: usize = 12;

fn gemini_configured() -> bool {
    std::env::var("GEMINI_API_KEY")
        .ok()
        .is_some_and(|value| !value.trim().is_empty())
}

fn metadata_text<'a>(job: &'a crate::control_plane::domains::creative::CreativeJob, key: &str) -> Option<&'a str> {
    job.metadata
        .as_ref()
        .and_then(|meta| meta.get(key))
        .and_then(Value::as_str)
}

fn image_asset_from_job(job: &crate::control_plane::domains::creative::CreativeJob) -> Value {
    let data_url = job.result_url.clone().unwrap_or_default();
    let mime_type = data_url
        .strip_prefix("data:")
        .and_then(|rest| rest.split(';').next())
        .filter(|value| !value.is_empty())
        .unwrap_or("image/png");
    let mut asset = serde_json::Map::new();
    asset.insert("id".to_owned(), Value::String(job.id.clone()));
    asset.insert("kind".to_owned(), Value::String("image".to_owned()));
    asset.insert("prompt".to_owned(), Value::String(job.prompt.clone()));
    asset.insert("model".to_owned(), Value::String(job.provider.clone()));
    asset.insert(
        "aspectRatio".to_owned(),
        Value::String(metadata_text(job, "aspect_ratio").unwrap_or("1:1").to_owned()),
    );
    if let Some(size) = metadata_text(job, "image_size") {
        asset.insert("imageSize".to_owned(), Value::String(size.to_owned()));
    }
    asset.insert("mimeType".to_owned(), Value::String(mime_type.to_owned()));
    asset.insert("dataUrl".to_owned(), Value::String(data_url));
    asset.insert("editedFromReference".to_owned(), Value::Bool(false));
    asset.insert("createdAt".to_owned(), Value::String(job.created_at.clone()));
    Value::Object(asset)
}

fn video_asset_from_job(job: &crate::control_plane::domains::creative::CreativeJob) -> Value {
    let status = match job.status.as_str() {
        "completed" => "completed",
        "failed" => "failed",
        _ => "running",
    };
    let data_or_url = job.result_url.clone();
    let mime_type = data_or_url
        .as_deref()
        .and_then(|value| value.strip_prefix("data:"))
        .and_then(|rest| rest.split(';').next())
        .filter(|value| !value.is_empty())
        .unwrap_or("video/mp4")
        .to_owned();
    let mut asset = serde_json::Map::new();
    asset.insert("id".to_owned(), Value::String(job.id.clone()));
    asset.insert("kind".to_owned(), Value::String("video".to_owned()));
    asset.insert("prompt".to_owned(), Value::String(job.prompt.clone()));
    asset.insert("model".to_owned(), Value::String(job.provider.clone()));
    asset.insert(
        "aspectRatio".to_owned(),
        Value::String(metadata_text(job, "aspect_ratio").unwrap_or("16:9").to_owned()),
    );
    asset.insert(
        "duration".to_owned(),
        Value::String(metadata_text(job, "duration").unwrap_or("8s").to_owned()),
    );
    asset.insert(
        "resolution".to_owned(),
        Value::String(metadata_text(job, "resolution").unwrap_or("720p").to_owned()),
    );
    asset.insert("status".to_owned(), Value::String(status.to_owned()));
    asset.insert(
        "progressMessage".to_owned(),
        Value::String(job.status.clone()),
    );
    if let Some(url) = data_or_url {
        asset.insert("videoUrl".to_owned(), Value::String(url));
        asset.insert("mimeType".to_owned(), Value::String(mime_type));
    }
    if let Some(error) = job
        .metadata
        .as_ref()
        .and_then(|meta| meta.get("error"))
        .and_then(Value::as_str)
    {
        asset.insert("error".to_owned(), Value::String(error.to_owned()));
    }
    asset.insert("createdAt".to_owned(), Value::String(job.created_at.clone()));
    if status == "completed" {
        asset.insert("completedAt".to_owned(), Value::String(job.updated_at.clone()));
    }
    Value::Object(asset)
}

/// `GET /media/assets`: galeria real com as imagens e os jobs de vídeo
/// gerados neste processo (o estado criativo compartilhado do gateway).
async fn list_media_assets(State(state): State<AppState>) -> Json<Value> {
    let jobs = {
        let creative = state
            .domains
            .creative
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        creative.jobs.clone()
    };
    let images: Vec<Value> = jobs
        .iter()
        .filter(|job| job.kind == "image")
        .take(MAX_GALLERY_IMAGES)
        .map(image_asset_from_job)
        .collect();
    let videos: Vec<Value> = jobs
        .iter()
        .filter(|job| job.kind == "video")
        .take(MAX_GALLERY_VIDEOS)
        .map(video_asset_from_job)
        .collect();
    Json(json!({
        "gemini_configured": gemini_configured(),
        "images": images,
        "videos": videos,
    }))
}

fn created_at(value: &Value) -> &str {
    value
        .get("createdAt")
        .and_then(Value::as_str)
        .unwrap_or_default()
}
fn parse_array(raw: &str, header_name: &str) -> Result<Vec<Value>, ApiError> {
    let value: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_spreadsheet_header",
            format!("Header {header_name} deve ser um array JSON."),
        )
    })?;
    match value {
        Value::Array(items) => Ok(items),
        _ => Err(ApiError::bad_request(
            "invalid_spreadsheet_header",
            format!("Header {header_name} deve ser um array JSON."),
        )),
    }
}
// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e não
// há fallback local no Axum); não ASCII, acima do teto ou JSON inválido → 400.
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
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{fixture, Fixture};
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::json;
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    const PRESETS_RAW: &str = r#"[{"id":"financeiro_mensal","title":"Controle Financeiro Mensal","sheetNames":["Receitas","Despesas"]}]"#;
    const ITEM_OLD: &str =
        r#"{"id":"xls_old","title":"Antiga","createdAt":"2026-01-01T00:00:00.000Z"}"#;
    const ITEM_NEW: &str =
        r#"{"id":"xls_new","title":"Nova","createdAt":"2026-02-01T00:00:00.000Z"}"#;
    const JOB_RAW: &str = r#"{"id":"vid_abc123","kind":"video","prompt":"Cena","model":"gemini-omni-1.2-flash","aspectRatio":"16:9","duration":"8s","resolution":"720p","status":"running","progressMessage":"Renderizando","createdAt":"2026-01-01T00:00:00.000Z"}"#;
    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        body: String,
        json: serde_json::Value,
    }
    async fn request(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
        Response {
            status,
            content_type,
            body,
            json,
        }
    }
    async fn get(uri: &str, headers: &[(&str, &str)]) -> Response {
        request(AppState::new("4.2.1"), Method::GET, uri, headers).await
    }
    async fn request_with_body(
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
        builder = builder.header("Content-Type", "application/json");
        let response = build_app(state)
            .oneshot(builder.body(Body::from(body.to_owned())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
        Response {
            status,
            content_type,
            body,
            json,
        }
    }
    /// Estado com sessão válida. O `Fixture` precisa sobreviver ao teste para
    /// manter o banco temporário em disco.
    async fn authenticated_app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.2.1").with_storage(fixture.db.clone());
        (state, fixture)
    }
    #[tokio::test]
    async fn spreadsheets_sem_sessao_responde_401_mesmo_com_headers_de_estado() {
        let response = get(
            "/api/v1/spreadsheets",
            &[
                ("X-Calmon-Spreadsheet-Presets", PRESETS_RAW),
                ("X-Calmon-Spreadsheet-Items", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        // Mesma forma do requireAuth do Express: {detail, code}, sem `error`.
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn video_job_sem_sessao_responde_401() {
        let response = get(
            "/api/v1/media/videos/vid_abc123",
            &[("X-Calmon-Video-Job", JOB_RAW)],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn spreadsheets_ordena_por_created_at_decrescente_byte_a_byte() {
        let (state, _fixture) = authenticated_app().await;
        let items = format!("[{ITEM_OLD},{ITEM_NEW}]");
        let response = request(
            state,
            Method::GET,
            "/api/v1/spreadsheets",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Spreadsheet-Presets", PRESETS_RAW),
                ("X-Calmon-Spreadsheet-Items", &items),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(
            response.body,
            format!(r#"{{"presets":{PRESETS_RAW},"items":[{ITEM_NEW},{ITEM_OLD}]}}"#)
        );
    }
    #[tokio::test]
    async fn spreadsheets_com_lista_vazia_responde_200() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/spreadsheets",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Spreadsheet-Presets", PRESETS_RAW),
                ("X-Calmon-Spreadsheet-Items", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.body,
            format!(r#"{{"presets":{PRESETS_RAW},"items":[]}}"#)
        );
    }
    #[tokio::test]
    async fn spreadsheets_sem_header_de_estado_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/spreadsheets",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn spreadsheets_com_header_json_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/spreadsheets",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Spreadsheet-Presets", "{nao-e-json"),
                ("X-Calmon-Spreadsheet-Items", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_spreadsheet_header");
    }
    #[tokio::test]
    async fn spreadsheets_com_header_acima_do_teto_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let oversized = format!(
            r#"["{}"]"#,
            "x".repeat(super::MAX_SPREADSHEET_ITEMS_HEADER_BYTES)
        );
        let response = request(
            state,
            Method::GET,
            "/api/v1/spreadsheets",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Spreadsheet-Presets", PRESETS_RAW),
                ("X-Calmon-Spreadsheet-Items", &oversized),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_spreadsheet_items_header");
    }
    #[tokio::test]
    async fn video_job_presente_devolve_o_json_do_node_byte_a_byte() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/media/videos/vid_abc123",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Video-Job", JOB_RAW),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(response.body, format!(r#"{{"job":{JOB_RAW}}}"#));
    }
    #[tokio::test]
    async fn video_job_ausente_responde_404_no_envelope_literal_do_express() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/media/videos/vid_inexistente",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(
            response.body,
            r#"{"error":"Tarefa de vídeo não encontrada.","code":"not_found"}"#
        );
    }
    #[tokio::test]
    async fn video_job_com_overflow_responde_503_para_o_proxy_cair_no_express() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/media/videos/vid_abc123",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Video-Job-Overflow", "1"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn video_job_com_header_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        for raw in ["{nao-e-json", "[1,2]"] {
            let response = request(
                state.clone(),
                Method::GET,
                "/api/v1/media/videos/vid_abc123",
                &[("x-calmon-session", SESSION), ("X-Calmon-Video-Job", raw)],
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{raw}");
            assert_eq!(response.json["code"], "invalid_video_job_header", "{raw}");
        }
    }
    #[tokio::test]
    async fn media_com_cookie_de_sessao_nao_exige_csrf_em_get() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/media/videos/vid_abc123",
            &[
                ("cookie", "calmon_session=sess-ana"),
                ("X-Calmon-Video-Job", JOB_RAW),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.body, format!(r#"{{"job":{JOB_RAW}}}"#));
    }
    #[tokio::test]
    async fn media_com_troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/media/videos/vid_abc123",
            &[
                ("x-calmon-session", "sess-dora-troca"),
                ("X-Calmon-Video-Job", JOB_RAW),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
        assert_eq!(response.json["must_change_password"], true);
    }
    #[tokio::test]
    async fn post_media_images_chama_capability_provider_agnostic() {
        let (state, _fixture) = authenticated_app().await;
        let response = request_with_body(
            state,
            Method::POST,
            "/api/v1/media/images",
            &[("x-calmon-session", SESSION)],
            r#"{"prompt":"gato laranja"}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["kind"], "image");
        assert_eq!(response.json["status"], "queued");
        let provider = response.json["provider"].as_str().unwrap_or("");
        assert!(
            provider == "openai:gpt-image-1" || provider == "local:studio",
            "provedor inesperado: {provider}"
        );
        assert!(response.json["job_id"]
            .as_str()
            .unwrap_or("")
            .starts_with("job_"));
    }

    #[tokio::test]
    async fn post_media_videos_chama_capability_provider_agnostic() {
        let (state, _fixture) = authenticated_app().await;
        let response = request_with_body(
            state,
            Method::POST,
            "/api/v1/media/videos",
            &[("x-calmon-session", SESSION)],
            r#"{"prompt":"onda azul"}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["kind"], "video");
        assert_eq!(response.json["status"], "queued");
        let provider = response.json["provider"].as_str().unwrap_or("");
        assert!(
            provider == "openai:gpt-image-1" || provider == "local:studio",
            "provedor inesperado: {provider}"
        );
    }

    #[tokio::test]
    async fn post_media_images_sem_prompt_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let response = request_with_body(
            state,
            Method::POST,
            "/api/v1/media/images",
            &[("x-calmon-session", SESSION)],
            r#"{"prompt":"   "}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn media_assets_vazio_tem_galeria_real() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/media/assets",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert!(response.json["gemini_configured"].is_boolean());
        assert_eq!(response.json["images"], json!([]));
        assert_eq!(response.json["videos"], json!([]));
    }

    #[tokio::test]
    async fn media_assets_lista_imagens_e_videos_gerados() {
        let (state, _fixture) = authenticated_app().await;
        let image = request_with_body(
            state.clone(),
            Method::POST,
            "/api/v1/media/images",
            &[("x-calmon-session", SESSION)],
            r#"{"prompt":"gato laranja","aspectRatio":"16:9"}"#,
        )
        .await;
        assert_eq!(image.status, StatusCode::OK, "{}", image.body);
        let image_id = image.json["job_id"].as_str().unwrap().to_owned();
        let video = request_with_body(
            state.clone(),
            Method::POST,
            "/api/v1/media/videos",
            &[("x-calmon-session", SESSION)],
            r#"{"prompt":"onda azul","aspectRatio":"9:16"}"#,
        )
        .await;
        assert_eq!(video.status, StatusCode::OK, "{}", video.body);
        let video_id = video.json["job_id"].as_str().unwrap().to_owned();
        let gallery = request(
            state,
            Method::GET,
            "/api/v1/media/assets",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(gallery.status, StatusCode::OK, "{}", gallery.body);
        let images = gallery.json["images"].as_array().unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0]["id"], image_id);
        assert_eq!(images[0]["kind"], "image");
        assert_eq!(images[0]["prompt"], "gato laranja");
        let videos = gallery.json["videos"].as_array().unwrap();
        assert_eq!(videos.len(), 1);
        assert_eq!(videos[0]["id"], video_id);
        assert_eq!(videos[0]["kind"], "video");
        assert_eq!(videos[0]["status"], "running");
        assert_eq!(videos[0]["prompt"], "onda azul");
    }

    /// As 6 rotas restantes continuam no Express: o Axum não pode expô-las.
    #[tokio::test]
    async fn dominio_media_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = authenticated_app().await;
        let deferred: &[(Method, &str)] = &[
            (Method::POST, "/api/v1/spreadsheets/generate"),
            (Method::GET, "/api/v1/spreadsheets/xls_1/download"),
            (Method::DELETE, "/api/v1/spreadsheets/xls_1"),
            (Method::GET, "/api/v1/media/youtube/search?q=teste"),
            (Method::GET, "/api/v1/media/videos/vid_1/file"),
            (Method::DELETE, "/api/v1/media/assets/img_1"),
        ];
        for (method, uri) in deferred {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
            assert_eq!(
                response.json["detail"], response.json["error"],
                "{method} {uri}"
            );
        }
    }
}
