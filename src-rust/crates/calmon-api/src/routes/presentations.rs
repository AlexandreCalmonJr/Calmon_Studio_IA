//! Domínio `presentations` (server/routes/presentationsRouter.ts).
//!
//! ## Enumeração das 10 rotas (todas com `requireAuth`)
//!
//! | # | Rota | Estado Node / SQLite | Corpo/resposta | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /presentations` | lê o namespace `presentation_decks` | `{decks}` | **migrada** |
//! | 2 | `GET /presentations/:id` | lê o namespace | `{deck}`; 404 | **migrada** |
//! | 3 | `POST /presentations` | grava o namespace | `{deck}`; 201 | **migrada sob flag** |
//! | 4 | `PUT /presentations/:id` | grava o namespace | `{deck}`; 200/404 | **migrada sob flag** |
//! | 5 | `DELETE /presentations/:id` | grava o namespace | `{deleted,id}`; 200/404 | **migrada sob flag** |
//! | 6 | `POST /presentations/:id/slides` | grava o namespace | `{slide,deck}`; 201/400/404 | **migrada sob flag** |
//! | 7 | `PATCH /presentations/:id/slides/:slideId` | grava o namespace | `{slide,deck}`; 200/404 | **migrada sob flag** |
//! | 8 | `DELETE /presentations/:id/slides/:slideId` | grava o namespace | `{deleted,deck}`; 200/404 | **migrada sob flag** |
//! | 9 | `POST /presentations/:id/ai-edit` | grava o namespace | `{deck,updated,model_used}`; 200/400/404/502 | **migrada sob flag** |
//! | 10 | `POST /presentations/:id/export` | lê o namespace | `{artifact}`; 200/400/404/502 | **migrada** |
//!
//! Além dessas, o backend Rust expõe uma rota própria, sem contraparte no
//! Node: `POST /presentations/:id/export/file` materializa o ARQUIVO binário
//! (PPTX/PDF) do deck persistido, sem IA. `kind:"png"` responde 501: o PNG
//! continua saindo como artefato estruturado (SVG) do export acima.
//!
//! ## Contrato
//!
//! Os decks são globais (sem escopo por dono), como `decks` no Node,
//! persistidos como JSON em `app_state_snapshots['presentation_decks']` pelo
//! [`calmon_storage::PresentationsRepository`]. Os limites são os do router:
//! 40 decks, 60 slides por deck, título de deck ≤ 120, de slide ≤ 140, 12
//! bullets de 280, tema ≤ 80, notas ≤ 600 e layout restrito à lista fechada.
//! Os erros de handler respondem `{detail, code}` como o Express: o handler
//! devolve `{detail}` e o wrapper do `/api` acrescenta o `code` (404 →
//! `not_found`, 5xx → `internal_error`, o restante → `api_error`).
//!
//! ## IA
//!
//! `ai-edit` usa o [`AssistantRuntime`] OpenAI-compatible injetado (mesmo
//! prompt do Node). `export` reusa o motor de artefatos: com runtime, chama o
//! modelo com os fallbacks determinísticos do próprio motor; sem runtime,
//! responde o template local (200), como o Node faz sem IA disponível.
//! Sem runtime o `ai-edit` responde 502 (não há JSON de slides no fallback
//! local do Node).
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `presentations`: lease → epoch →
//! conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a
//! flag as 8 rotas de escrita não existem aqui e o Express atende como hoje.

use axum::extract::{Path, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use calmon_services::provider::{ChatMessage, ChatRequest, StreamEvent};
use calmon_storage::{
    clean_presentation_text, js_string, js_trim, js_truthy, AddSlideOutcome, AiSlideEdit,
    DeleteSlideOutcome, PresentationsRepository, StorageError, UpdateSlideOutcome,
    MAX_AI_INSTRUCTION,
};
use serde_json::{json, Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::control_plane::artifact_engine::{
    generate_structured_artifact, generate_structured_artifact_fallback, ArtifactKind,
    StructuredArtifactInput,
};
use crate::control_plane::assistant_loop::AssistantRuntime;
use crate::control_plane::presentation_export::{
    build_presentation_pdf, build_presentation_pptx, presentation_file_slug, PresentationFileKind,
};
use crate::error::ApiError;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.presentations_writer.is_some();
    let mut routes = Router::new()
        // --- leituras migradas ---
        .route("/api/v1/presentations", get(list_decks))
        .route("/api/v1/presentations/{id}", get(get_deck))
        .route("/api/v1/presentations/{id}/export", post(export_deck))
        // Rota nova (só no Rust): arquivo binário PPTX/PDF, sem IA.
        .route(
            "/api/v1/presentations/{id}/export/file",
            post(export_deck_file),
        );
    if writes_enabled {
        routes = routes
            .route("/api/v1/presentations", post(create_deck))
            .route(
                "/api/v1/presentations/{id}",
                put(update_deck).delete(delete_deck),
            )
            .route("/api/v1/presentations/{id}/slides", post(add_slide))
            .route(
                "/api/v1/presentations/{id}/slides/{slide_id}",
                patch(update_slide).delete(delete_slide),
            )
            .route("/api/v1/presentations/{id}/ai-edit", post(ai_edit));
    }
    // Mesma ordem dos routers de domínio: sessão → CSRF/Origin → senha.
    let routes = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(routes)
}

/// Erro local: os 400/404/502 de handler do Express respondem só `{detail}`;
/// [`ApiError`] cobre 401/403/503/500.
enum PresentationsError {
    Api(ApiError),
    Detail { status: StatusCode, detail: String },
}

impl PresentationsError {
    fn detail(status: StatusCode, detail: impl Into<String>) -> Self {
        Self::Detail {
            status,
            detail: detail.into(),
        }
    }

    fn deck_not_found() -> Self {
        Self::detail(StatusCode::NOT_FOUND, "Apresentação não encontrada.")
    }

    fn slide_not_found() -> Self {
        Self::detail(StatusCode::NOT_FOUND, "Slide não encontrado.")
    }

    fn bad_gateway(detail: impl Into<String>) -> Self {
        Self::detail(StatusCode::BAD_GATEWAY, detail)
    }
}

impl From<ApiError> for PresentationsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for PresentationsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail { status, detail } => {
                // O wrapper do `/api` do Express acrescenta o `code` ao
                // `{detail}` do handler: 404 → not_found, 5xx → internal_error,
                // o restante → api_error.
                let code = if status == StatusCode::NOT_FOUND {
                    "not_found"
                } else if status.is_server_error() {
                    "internal_error"
                } else {
                    "api_error"
                };
                (status, Json(json!({ "detail": detail, "code": code }))).into_response()
            }
        }
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, PresentationsError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para presentations.")
                .into()
        })
}

fn storage_error(err: StorageError) -> PresentationsError {
    tracing::warn!(error = %err, "falha ao consultar presentations no SQLite");
    ApiError::internal("Falha ao consultar as apresentações.").into()
}

fn body_value(body: Option<Json<Value>>) -> Value {
    match body {
        Some(Json(value)) => value,
        None => Value::Object(Map::new()),
    }
}

/// Lê o namespace numa conexão READ-ONLY (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, PresentationsError>
where
    T: Send + 'static,
    F: FnOnce(&PresentationsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = PresentationsRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de presentations falhou: {err}")))?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, PresentationsError>
where
    T: Send + 'static,
    F: FnOnce(&PresentationsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.presentations_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de presentations não configurado (CALMON_RUST_WRITES=presentations).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = PresentationsRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de presentations falhou: {err}")))?
    .map_err(|err| PresentationsError::Api(err.into_api_error(domain)))
}

// ------------------------------------------------------------------ leituras

/// 1. `GET /presentations`.
async fn list_decks(State(state): State<AppState>) -> Result<Json<Value>, PresentationsError> {
    let decks = run_read(&state, |repo| repo.list_decks()).await?;
    Ok(Json(json!({ "decks": decks })))
}

/// 2. `GET /presentations/:id`.
async fn get_deck(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, PresentationsError> {
    let deck = run_read(&state, move |repo| repo.get_deck(&id)).await?;
    match deck {
        Some(deck) => Ok(Json(json!({ "deck": deck }))),
        None => Err(PresentationsError::deck_not_found()),
    }
}

// ------------------------------------------------------------------ escritas

/// 3. `POST /presentations`.
async fn create_deck(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), PresentationsError> {
    let body = body_value(body);
    let deck = run_write(&state, move |repo| repo.create_deck(&body)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "deck": deck }))))
}

/// 4. `PUT /presentations/:id`.
async fn update_deck(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, PresentationsError> {
    let body = body_value(body);
    let deck = run_write(&state, move |repo| repo.update_deck(&id, &body)).await?;
    match deck {
        Some(deck) => Ok(Json(json!({ "deck": deck }))),
        None => Err(PresentationsError::deck_not_found()),
    }
}

/// 5. `DELETE /presentations/:id`.
async fn delete_deck(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, PresentationsError> {
    let deleted_id = id.clone();
    let deleted = run_write(&state, move |repo| repo.delete_deck(&id)).await?;
    if !deleted {
        return Err(PresentationsError::deck_not_found());
    }
    Ok(Json(json!({ "deleted": true, "id": deleted_id })))
}

/// 6. `POST /presentations/:id/slides`.
async fn add_slide(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), PresentationsError> {
    let body = body_value(body);
    let outcome = run_write(&state, move |repo| repo.add_slide(&id, &body)).await?;
    match outcome {
        AddSlideOutcome::DeckMissing => Err(PresentationsError::deck_not_found()),
        AddSlideOutcome::SlideLimit => Err(PresentationsError::detail(
            StatusCode::BAD_REQUEST,
            "Limite de 60 slides por apresentação.",
        )),
        AddSlideOutcome::Added { slide, deck } => Ok((
            StatusCode::CREATED,
            Json(json!({ "slide": slide, "deck": deck })),
        )),
    }
}

/// 7. `PATCH /presentations/:id/slides/:slideId`.
async fn update_slide(
    State(state): State<AppState>,
    Path((id, slide_id)): Path<(String, String)>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, PresentationsError> {
    let body = body_value(body);
    let outcome = run_write(&state, move |repo| repo.update_slide(&id, &slide_id, &body)).await?;
    match outcome {
        UpdateSlideOutcome::Missing => Err(PresentationsError::slide_not_found()),
        UpdateSlideOutcome::Updated { slide, deck } => {
            Ok(Json(json!({ "slide": slide, "deck": deck })))
        }
    }
}

/// 8. `DELETE /presentations/:id/slides/:slideId`.
async fn delete_slide(
    State(state): State<AppState>,
    Path((id, slide_id)): Path<(String, String)>,
) -> Result<Json<Value>, PresentationsError> {
    let outcome = run_write(&state, move |repo| repo.delete_slide(&id, &slide_id)).await?;
    match outcome {
        DeleteSlideOutcome::DeckMissing => Err(PresentationsError::deck_not_found()),
        DeleteSlideOutcome::SlideMissing => Err(PresentationsError::slide_not_found()),
        DeleteSlideOutcome::Deleted(deck) => Ok(Json(json!({ "deleted": true, "deck": deck }))),
    }
}

// ---------------------------------------------------------------- IA

/// Instrução de sistema do ajuste por IA (mesma do Node).
const AI_EDIT_SYSTEM: &str = "Você é o editor de apresentações do Calmon Studio. Responda em português do Brasil, apenas com JSON válido.";

/// Chamada única ao modelo injetado, acumulando os deltas de texto.
async fn run_presentation_model(
    runtime: &AssistantRuntime,
    prompt: &str,
) -> Result<String, String> {
    let request = ChatRequest::new(vec![
        ChatMessage::system(AI_EDIT_SYSTEM),
        ChatMessage::user(prompt),
    ])
    .model(runtime.model.clone());
    let mut stream = runtime
        .client
        .stream_chat(request)
        .await
        .map_err(|err| err.to_string())?;
    let mut text = String::new();
    while let Some(event) = stream.recv().await {
        match event {
            StreamEvent::TextDelta(delta) => text.push_str(&delta),
            StreamEvent::Completed(_) => break,
            StreamEvent::Failed(err) => return Err(err.to_string()),
            StreamEvent::Started { .. }
            | StreamEvent::ReasoningDelta(_)
            | StreamEvent::ToolCallDelta(_) => {}
        }
    }
    Ok(text)
}

/// `String(text || '').replace(/^```.../, '').replace(/...$/, '').trim()` e
/// extração do primeiro `{` ao último `}` (mesma mensagem de erro do Node).
fn extract_json(text: &str) -> Result<Value, String> {
    let mut raw = text.to_owned();
    if let Some(rest) = raw.strip_prefix("```") {
        let fence_len = rest
            .char_indices()
            .take_while(|(_, ch)| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
            .last()
            .map(|(index, ch)| index + ch.len_utf8())
            .unwrap_or(0);
        let after = &rest[fence_len..];
        raw = after.strip_prefix('\n').unwrap_or(after).to_owned();
    }
    if let Some(head) = raw.strip_suffix("```") {
        raw = head.strip_suffix('\n').unwrap_or(head).to_owned();
    }
    let raw = js_trim(&raw);
    let (Some(start), Some(end)) = (raw.find('{'), raw.rfind('}')) else {
        return Err("A IA não retornou JSON válido.".to_owned());
    };
    if end <= start {
        return Err("A IA não retornou JSON válido.".to_owned());
    }
    serde_json::from_str(&raw[start..=end]).map_err(|_| "A IA não retornou JSON válido.".to_owned())
}

/// Itens de `parsed.slides` no formato do repositório (`item.id || ''`,
/// `title`/`bullets` só quando a chave existe, como `!== undefined`).
fn ai_slide_edits(parsed: &Value) -> Vec<AiSlideEdit> {
    let Some(slides) = parsed.get("slides").and_then(Value::as_array) else {
        return Vec::new();
    };
    slides
        .iter()
        .map(|item| AiSlideEdit {
            id: match item.get("id") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => String::new(),
            },
            title: item.get("title").cloned(),
            bullets: item.get("bullets").cloned(),
        })
        .collect()
}

/// Prompt do ajuste por IA, idêntico ao do `presentationsRouter.ts`.
fn build_ai_edit_prompt(deck: &Value, instruction: &str, target_slide_id: &str) -> String {
    let title = deck.get("title").map(js_string).unwrap_or_default();
    let subtitle_suffix = match deck.get("subtitle") {
        Some(value) if js_truthy(value) => format!(" — {}", js_string(value)),
        _ => String::new(),
    };
    let slides = deck.get("slides").and_then(Value::as_array);
    let slides_json = slides
        .map(|slides| {
            let mapped: Vec<Value> = slides
                .iter()
                .map(|slide| {
                    let mut item = Map::new();
                    if let Some(id) = slide.get("id") {
                        item.insert("id".to_owned(), id.clone());
                    }
                    if let Some(title) = slide.get("title") {
                        item.insert("title".to_owned(), title.clone());
                    }
                    if let Some(bullets) = slide.get("bullets") {
                        item.insert("bullets".to_owned(), bullets.clone());
                    }
                    Value::Object(item)
                })
                .collect();
            serde_json::to_string(&Value::Array(mapped)).unwrap_or_else(|_| "[]".to_owned())
        })
        .unwrap_or_else(|| "[]".to_owned());
    let target = slides.and_then(|slides| {
        slides
            .iter()
            .find(|slide| slide.get("id").and_then(Value::as_str) == Some(target_slide_id))
            .or_else(|| slides.first())
    });
    let target_line = target
        .and_then(|slide| slide.get("id"))
        .map(|id| format!("Foque especialmente no slide {}.", js_string(id)))
        .unwrap_or_default();
    [
        format!("Apresentação: {title}{subtitle_suffix}"),
        format!("Slides atuais: {slides_json}"),
        format!("Ajuste pedido: {instruction}"),
        target_line,
        "Responda SOMENTE JSON no formato {\"slides\":[{\"id\":\"<id existente>\",\"title\":\"...\",\"bullets\":[\"...\"]}]} atualizando apenas os slides citados.".to_owned(),
    ]
    .into_iter()
    .filter(|line| !line.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

/// 9. `POST /presentations/:id/ai-edit`.
async fn ai_edit(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, PresentationsError> {
    let body = body_value(body);
    // Ordem do Node: 404 do deck antes da validação da instrução.
    let deck = run_read(&state, {
        let id = id.clone();
        move |repo| repo.get_deck(&id)
    })
    .await?;
    let Some(deck) = deck else {
        return Err(PresentationsError::deck_not_found());
    };
    let instruction = clean_presentation_text(body.get("instruction"), MAX_AI_INSTRUCTION);
    if instruction.is_empty() {
        return Err(PresentationsError::detail(
            StatusCode::BAD_REQUEST,
            "Descreva o ajuste desejado para a IA.",
        ));
    }
    let runtime = state.assistant_loop.clone().ok_or_else(|| {
        PresentationsError::bad_gateway("Não foi possível ajustar a apresentação com IA.")
    })?;
    let target_slide_id = clean_presentation_text(body.get("slide_id"), 64);
    let prompt = build_ai_edit_prompt(&deck, &instruction, &target_slide_id);
    let text = run_presentation_model(&runtime, &prompt)
        .await
        .map_err(|err| {
            PresentationsError::bad_gateway(if err.is_empty() {
                "Não foi possível ajustar a apresentação com IA.".to_owned()
            } else {
                err
            })
        })?;
    let parsed = extract_json(&text).map_err(PresentationsError::bad_gateway)?;
    let edits = ai_slide_edits(&parsed);

    let outcome = run_write(&state, move |repo| repo.apply_ai_edit(&id, &edits)).await?;
    let Some(outcome) = outcome else {
        return Err(PresentationsError::deck_not_found());
    };
    if outcome.updated == 0 {
        return Err(PresentationsError::bad_gateway(
            "A IA não retornou slides reconhecíveis.",
        ));
    }
    Ok(Json(json!({
        "deck": outcome.deck,
        "updated": outcome.updated,
        "model_used": runtime.model,
    })))
}

// ---------------------------------------------------------------- exportação

/// Contexto do export: `slides.map(s => `${s.title}: ${s.bullets.join('; ')}`).join('\n')`.
fn deck_export_context(deck: &Value) -> String {
    let Some(slides) = deck.get("slides").and_then(Value::as_array) else {
        return String::new();
    };
    slides
        .iter()
        .map(|slide| {
            let title = slide.get("title").map(js_string).unwrap_or_default();
            let bullets = match slide.get("bullets") {
                Some(Value::Array(items)) => {
                    items.iter().map(js_string).collect::<Vec<_>>().join("; ")
                }
                _ => String::new(),
            };
            format!("{title}: {bullets}")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// 10. `POST /presentations/:id/export`.
async fn export_deck(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, PresentationsError> {
    let deck = run_read(&state, move |repo| repo.get_deck(&id)).await?;
    let Some(deck) = deck else {
        return Err(PresentationsError::deck_not_found());
    };
    let body = body_value(body);
    // `String(req.body?.kind || 'pptx').toLowerCase()` (sem trim, como o Node).
    let raw_kind = match body.get("kind") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "pptx".to_owned(),
    };
    let kind = match raw_kind.to_lowercase().as_str() {
        "pptx" => ArtifactKind::Pptx,
        "pdf" => ArtifactKind::Pdf,
        "png" => ArtifactKind::Png,
        _ => {
            return Err(PresentationsError::detail(
                StatusCode::BAD_REQUEST,
                "Formato inválido. Escolha pptx, pdf ou png.",
            ))
        }
    };
    let topic = deck.get("title").map(js_string).unwrap_or_default();
    let context = deck_export_context(&deck);
    let mut input =
        StructuredArtifactInput::new(kind, topic).now_ms(state.gateway.clock().now_ms());
    if !context.is_empty() {
        input = input.context(context);
    }

    let artifact = match state.assistant_loop.clone() {
        Some(runtime) => generate_structured_artifact(&runtime.client, &runtime.model, input)
            .await
            .map_err(|err| {
                PresentationsError::bad_gateway(if err.is_empty() {
                    "Não foi possível gerar a estrutura de exportação.".to_owned()
                } else {
                    err
                })
            })?,
        // Sem runtime: template determinístico (o Node responde localmente
        // quando a IA não está disponível).
        None => generate_structured_artifact_fallback(input),
    };
    Ok(Json(json!({ "artifact": artifact })))
}

/// 11. `POST /presentations/:id/export/file` (rota nova, só no backend Rust).
///
/// Materializa o arquivo binário PPTX/PDF do deck persistido, sem IA e sem
/// lease (só leitura). Body `{kind: "pptx" | "pdf"}`; sem body o default é
/// `pptx`, como no export estruturado. `png` responde 501 (o PNG continua
/// sendo o artefato SVG do export estruturado) e formato desconhecido 400.
async fn export_deck_file(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Response, PresentationsError> {
    // Ordem do export existente: 404 do deck antes da validação do formato.
    let deck = run_read(&state, move |repo| repo.get_deck(&id)).await?;
    let Some(deck) = deck else {
        return Err(PresentationsError::deck_not_found());
    };
    let body = body_value(body);
    // `String(req.body?.kind || 'pptx').toLowerCase()` (sem trim, como o Node).
    let raw_kind = match body.get("kind") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "pptx".to_owned(),
    };
    let kind = raw_kind.to_lowercase();
    if kind == "png" {
        return Err(PresentationsError::detail(
            StatusCode::NOT_IMPLEMENTED,
            "Export PNG binário não é gerado nesta rota. Use POST /api/v1/presentations/:id/export para obter o artefato PNG estruturado (SVG).",
        ));
    }
    let file_kind = PresentationFileKind::parse(&kind).ok_or_else(|| {
        PresentationsError::detail(
            StatusCode::BAD_REQUEST,
            "Formato inválido. Escolha pptx ou pdf.",
        )
    })?;

    let bytes = match file_kind {
        PresentationFileKind::Pptx => {
            build_presentation_pptx(&deck, state.gateway.clock().now_ms())
                .map_err(|err| ApiError::internal(format!("Falha ao montar o PPTX: {err}")))?
        }
        PresentationFileKind::Pdf => build_presentation_pdf(&deck),
    };

    let title = deck.get("title").map(js_string).unwrap_or_default();
    let filename = format!(
        "{}-{}.{}",
        presentation_file_slug(&title),
        file_kind.as_str(),
        file_kind.extension()
    );
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
        .map_err(|_| ApiError::internal("Nome de arquivo inválido para o header."))?;
    let mut response = Response::new(axum::body::Body::from(bytes));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(file_kind.content_type()),
    );
    headers.insert(header::CONTENT_DISPOSITION, disposition);
    Ok(response)
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use axum::body::{Body, Bytes};
    use axum::extract::State as AxumState;
    use axum::http::{header, Method, Request, StatusCode};
    use axum::routing::post;
    use axum::Router;
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use sqlx::Row;
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::control_plane::assistant_loop::AssistantRuntime;
    use crate::control_plane::zip::read_zip;
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use calmon_storage::WriterCoordinator;

    const SESSION: &str = "sess-ana";
    const PENDING_PASSWORD: &str = "sess-dora-troca";

    const BASE_DDL: &str = "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )";

    struct Response {
        status: StatusCode,
        body: String,
        json: Value,
    }

    /// Resposta crua (headers + corpo binário), para os exports de arquivo.
    struct RawResponse {
        status: StatusCode,
        headers: axum::http::HeaderMap,
        body: Vec<u8>,
    }

    async fn send_raw(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> RawResponse {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(raw) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(raw.to_owned()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        RawResponse {
            status,
            headers,
            body: body.to_vec(),
        }
    }

    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> Response {
        let raw = send_raw(state, method, uri, headers, body).await;
        let body = String::from_utf8_lossy(&raw.body).into_owned();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response {
            status: raw.status,
            body,
            json,
        }
    }

    /// Um deck semeado no namespace, no formato completo do contrato.
    fn seeded_decks() -> Value {
        json!([{
            "id": "deck_seed",
            "title": "Deck Semente",
            "subtitle": "Sub",
            "theme": "Tema",
            "slides": [
                {"id": "slide_seed", "title": "S1", "bullets": ["a", "b"], "layout": "titulo"}
            ],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }])
    }

    /// Deck com 60 slides (limite do router) para o 400 de `POST slides`.
    fn full_deck() -> Value {
        let slides: Vec<Value> = (0..60)
            .map(|index| {
                json!({
                    "id": format!("slide_{index}"),
                    "title": format!("S{index}"),
                    "bullets": [],
                    "layout": "topicos"
                })
            })
            .collect();
        json!([{
            "id": "deck_full",
            "title": "Cheio",
            "subtitle": "",
            "theme": "Tema",
            "slides": slides,
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }])
    }

    async fn presentations_app_with(seed: Option<Value>) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        sqlx::query(BASE_DDL).execute(builder.pool()).await.unwrap();
        if let Some(decks) = seed {
            sqlx::query(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                 VALUES ('presentation_decks', ?1, '2026-01-01T00:00:00.000Z')",
            )
            .bind(serde_json::to_string(&decks).unwrap())
            .execute(builder.pool())
            .await
            .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.3.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    fn presentations_writer(db: &Path, timeout_ms: u64) -> (Arc<DomainWriter>, tempfile::TempDir) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = DomainWriter::new(
            "presentations",
            db,
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(timeout_ms),
        );
        (Arc::new(writer), lease_dir)
    }

    /// Estado com escritor injetado (as rotas de escrita existem).
    async fn writable_app(seed: Option<Value>) -> (AppState, Fixture, tempfile::TempDir) {
        let (state, fixture) = presentations_app_with(seed).await;
        let (writer, lease_dir) = presentations_writer(fixture.db.path(), 500);
        (state.with_presentations_writer(writer), fixture, lease_dir)
    }

    /// Namespace `presentation_decks` gravado no SQLite.
    async fn stored_decks(fixture: &Fixture) -> Value {
        let rows = fixture
            .db
            .fetch_all(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'presentation_decks'",
                &[],
            )
            .await
            .unwrap();
        serde_json::from_str(rows[0].get::<String, _>("payload_json").as_str()).unwrap()
    }

    fn auth() -> Vec<(&'static str, &'static str)> {
        vec![("x-calmon-session", SESSION)]
    }

    #[tokio::test]
    async fn rotas_sem_sessao_respondem_401() {
        let (state, _fixture, _lease) = writable_app(None).await;
        for (method, uri) in [
            (Method::GET, "/api/v1/presentations"),
            (Method::GET, "/api/v1/presentations/deck_x"),
            (Method::POST, "/api/v1/presentations"),
            (Method::PUT, "/api/v1/presentations/deck_x"),
            (Method::DELETE, "/api/v1/presentations/deck_x"),
            (Method::POST, "/api/v1/presentations/deck_x/slides"),
            (Method::PATCH, "/api/v1/presentations/deck_x/slides/slide_x"),
            (
                Method::DELETE,
                "/api/v1/presentations/deck_x/slides/slide_x",
            ),
            (Method::POST, "/api/v1/presentations/deck_x/ai-edit"),
            (Method::POST, "/api/v1/presentations/deck_x/export"),
            (Method::POST, "/api/v1/presentations/deck_x/export/file"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = presentations_app_with(None).await;
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/presentations",
            &[("x-calmon-session", PENDING_PASSWORD)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
        assert_eq!(response.json["must_change_password"], true);

        // A rota de arquivo passa pelo mesmo gate de senha.
        let file = send(
            state,
            Method::POST,
            "/api/v1/presentations/deck_x/export/file",
            &[("x-calmon-session", PENDING_PASSWORD)],
            Some(r#"{"kind":"pptx"}"#),
        )
        .await;
        assert_eq!(file.status, StatusCode::FORBIDDEN);
        assert_eq!(file.json["code"], "password_change_required");
    }

    #[tokio::test]
    async fn leituras_devolvem_o_namespace_e_404_do_deck_ausente() {
        let (state, _fixture) = presentations_app_with(Some(seeded_decks())).await;
        let headers = auth();

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/presentations",
            &headers,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["decks"][0]["id"], "deck_seed");
        assert_eq!(listed.json["decks"][0]["slides"][0]["id"], "slide_seed");

        let one = send(
            state.clone(),
            Method::GET,
            "/api/v1/presentations/deck_seed",
            &headers,
            None,
        )
        .await;
        assert_eq!(one.status, StatusCode::OK);
        assert_eq!(one.json["deck"]["title"], "Deck Semente");

        let missing = send(
            state,
            Method::GET,
            "/api/v1/presentations/deck_nada",
            &headers,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        // O 404 de handler do Express sai `{detail, code: not_found}` (o
        // wrapper do `/api` acrescenta o code).
        assert_eq!(
            missing.json,
            json!({"detail": "Apresentação não encontrada.", "code": "not_found"})
        );
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = presentations_app_with(Some(seeded_decks())).await;
        let headers = auth();

        // POST /presentations: o caminho existe (GET), o método não.
        let create = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations",
            &headers,
            Some(r#"{"title":"Novo"}"#),
        )
        .await;
        assert_eq!(create.status, StatusCode::METHOD_NOT_ALLOWED);
        // PUT/DELETE do deck: o caminho existe para GET.
        for method in [Method::PUT, Method::DELETE] {
            let response = send(
                state.clone(),
                method.clone(),
                "/api/v1/presentations/deck_seed",
                &headers,
                (method == Method::PUT).then_some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::METHOD_NOT_ALLOWED, "{method}");
        }
        // Slides e ai-edit: caminhos só existem com o escritor ligado.
        for (method, uri) in [
            (Method::POST, "/api/v1/presentations/deck_seed/slides"),
            (
                Method::PATCH,
                "/api/v1/presentations/deck_seed/slides/slide_seed",
            ),
            (
                Method::DELETE,
                "/api/v1/presentations/deck_seed/slides/slide_seed",
            ),
            (Method::POST, "/api/v1/presentations/deck_seed/ai-edit"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &headers, Some("{}")).await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
        }
        // Export é leitura: existe sempre (400 do formato antes do deck? não:
        // o deck é 404 antes do formato).
        let export = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export",
            &headers,
            Some(r#"{"kind":"pptx"}"#),
        )
        .await;
        assert_eq!(export.status, StatusCode::OK);

        // Leituras continuam disponíveis.
        let listed = send(state, Method::GET, "/api/v1/presentations", &headers, None).await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["decks"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn crud_feliz_sob_lease() {
        let (state, fixture, _lease) = writable_app(None).await;
        let headers = auth();

        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations",
            &headers,
            Some(r#"{"title":"  Meu Deck  ","subtitle":"Sub"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
        let deck = &created.json["deck"];
        assert_eq!(deck["title"], "Meu Deck");
        assert_eq!(deck["subtitle"], "Sub");
        assert_eq!(deck["slides"].as_array().unwrap().len(), 1);
        assert_eq!(deck["slides"][0]["layout"], "titulo");
        let id = deck["id"].as_str().unwrap().to_owned();
        let slide_id = deck["slides"][0]["id"].as_str().unwrap().to_owned();

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/presentations",
            &headers,
            None,
        )
        .await;
        assert_eq!(listed.json["decks"].as_array().unwrap().len(), 1);

        let updated = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/presentations/{id}"),
            &headers,
            Some(r#"{"title":"Renomeado","theme":"Escuro"}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["deck"]["title"], "Renomeado");
        assert_eq!(updated.json["deck"]["theme"], "Escuro");
        assert_eq!(updated.json["deck"]["subtitle"], "Sub");

        let added = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/presentations/{id}/slides"),
            &headers,
            Some(r#"{"title":"Slide IA","bullets":["um","dois"],"layout":"metrica"}"#),
        )
        .await;
        assert_eq!(added.status, StatusCode::CREATED, "{}", added.body);
        assert_eq!(added.json["slide"]["title"], "Slide IA");
        assert_eq!(added.json["slide"]["layout"], "metrica");
        assert_eq!(added.json["deck"]["slides"].as_array().unwrap().len(), 2);
        let second_slide = added.json["slide"]["id"].as_str().unwrap().to_owned();

        let patched = send(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/presentations/{id}/slides/{second_slide}"),
            &headers,
            Some(r#"{"title":"Editado","notes":"nota","layout":"tabela"}"#),
        )
        .await;
        assert_eq!(patched.status, StatusCode::OK);
        assert_eq!(patched.json["slide"]["title"], "Editado");
        assert_eq!(patched.json["slide"]["notes"], "nota");
        assert_eq!(patched.json["slide"]["layout"], "tabela");
        assert_eq!(
            patched.json["deck"]["slides"][1]["id"],
            second_slide.as_str()
        );

        let deleted_slide = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/presentations/{id}/slides/{second_slide}"),
            &headers,
            None,
        )
        .await;
        assert_eq!(deleted_slide.status, StatusCode::OK);
        assert_eq!(deleted_slide.json["deleted"], true);
        assert_eq!(
            deleted_slide.json["deck"]["slides"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // O primeiro slide criado com o deck continua acessível por PATCH.
        let patched_first = send(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/presentations/{id}/slides/{slide_id}"),
            &headers,
            Some(r#"{"notes":"observação"}"#),
        )
        .await;
        assert_eq!(patched_first.status, StatusCode::OK);
        assert_eq!(patched_first.json["slide"]["id"], slide_id.as_str());
        assert_eq!(patched_first.json["slide"]["notes"], "observação");

        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/presentations/{id}"),
            &headers,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({ "deleted": true, "id": id }));

        let gone = send(
            state,
            Method::GET,
            &format!("/api/v1/presentations/{id}"),
            &headers,
            None,
        )
        .await;
        assert_eq!(gone.status, StatusCode::NOT_FOUND);
        // Namespace persistido vazio (o delete gravou a lista sem o deck).
        assert_eq!(stored_decks(&fixture).await, json!([]));
    }

    #[tokio::test]
    async fn limites_400_e_404_das_mutacoes() {
        let (state, _fixture, _lease) = writable_app(Some(full_deck())).await;
        let headers = auth();

        let limited = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_full/slides",
            &headers,
            Some(r#"{"title":"Além"}"#),
        )
        .await;
        assert_eq!(limited.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            limited.json,
            json!({"detail": "Limite de 60 slides por apresentação.", "code": "api_error"})
        );

        // ai-edit: deck 404 vem antes; instrução vazia é 400.
        let no_instruction = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_full/ai-edit",
            &headers,
            Some(r#"{"instruction":"   "}"#),
        )
        .await;
        assert_eq!(no_instruction.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            no_instruction.json,
            json!({"detail": "Descreva o ajuste desejado para a IA.", "code": "api_error"})
        );
        let missing_deck = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_nada/ai-edit",
            &headers,
            Some("{}"),
        )
        .await;
        assert_eq!(missing_deck.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing_deck.json,
            json!({"detail": "Apresentação não encontrada.", "code": "not_found"})
        );

        // PATCH de slide inexistente: 404 de slide (mesmo com deck ausente).
        let no_slide = send(
            state.clone(),
            Method::PATCH,
            "/api/v1/presentations/deck_full/slides/slide_nada",
            &headers,
            Some("{}"),
        )
        .await;
        assert_eq!(no_slide.status, StatusCode::NOT_FOUND);
        assert_eq!(
            no_slide.json,
            json!({"detail": "Slide não encontrado.", "code": "not_found"})
        );
        let no_deck_slide = send(
            state.clone(),
            Method::PATCH,
            "/api/v1/presentations/deck_nada/slides/slide_nada",
            &headers,
            Some("{}"),
        )
        .await;
        assert_eq!(no_deck_slide.status, StatusCode::NOT_FOUND);
        assert_eq!(
            no_deck_slide.json,
            json!({"detail": "Slide não encontrado.", "code": "not_found"})
        );

        // DELETE de slide: deck ausente → 404 de apresentação; slide ausente
        // → 404 de slide.
        let delete_deck_missing = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/presentations/deck_nada/slides/slide_0",
            &headers,
            None,
        )
        .await;
        assert_eq!(
            delete_deck_missing.json,
            json!({"detail": "Apresentação não encontrada.", "code": "not_found"})
        );
        let delete_slide_missing = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/presentations/deck_full/slides/slide_nada",
            &headers,
            None,
        )
        .await;
        assert_eq!(
            delete_slide_missing.json,
            json!({"detail": "Slide não encontrado.", "code": "not_found"})
        );

        // PUT/DELETE de deck ausente.
        let update_missing = send(
            state.clone(),
            Method::PUT,
            "/api/v1/presentations/deck_nada",
            &headers,
            Some(r#"{"title":"x"}"#),
        )
        .await;
        assert_eq!(update_missing.status, StatusCode::NOT_FOUND);
        let delete_missing = send(
            state,
            Method::DELETE,
            "/api/v1/presentations/deck_nada",
            &headers,
            None,
        )
        .await;
        assert_eq!(delete_missing.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn export_usa_fallback_deterministico_sem_runtime() {
        let (state, _fixture) = presentations_app_with(Some(seeded_decks())).await;
        let headers = auth();

        for (kind, expected) in [("pptx", "pptx"), ("pdf", "pdf"), ("png", "png")] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/presentations/deck_seed/export",
                &headers,
                Some(&format!(r#"{{"kind":"{kind}"}}"#)),
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{kind}: {}", response.body);
            assert_eq!(response.json["artifact"]["kind"], expected);
            assert_eq!(response.json["artifact"]["title"], "Deck Semente");
        }
        // Sem body o default é pptx; kind maiúsculo passa pelo toLowerCase.
        let defaulted = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export",
            &headers,
            None,
        )
        .await;
        assert_eq!(defaulted.status, StatusCode::OK);
        assert_eq!(defaulted.json["artifact"]["kind"], "pptx");
        let upper = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export",
            &headers,
            Some(r#"{"kind":"PDF"}"#),
        )
        .await;
        assert_eq!(upper.json["artifact"]["kind"], "pdf");

        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export",
            &headers,
            Some(r#"{"kind":" docx "}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({"detail": "Formato inválido. Escolha pptx, pdf ou png.", "code": "api_error"})
        );

        let missing = send(
            state,
            Method::POST,
            "/api/v1/presentations/deck_nada/export",
            &headers,
            Some(r#"{"kind":"pptx"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({"detail": "Apresentação não encontrada.", "code": "not_found"})
        );
    }

    const PPTX_CONTENT_TYPE: &str =
        "application/vnd.openxmlformats-officedocument.presentationml.presentation";

    #[tokio::test]
    async fn export_file_materializa_pptx_e_pdf_com_headers() {
        let (state, _fixture) = presentations_app_with(Some(seeded_decks())).await;
        let headers = auth();

        let pptx = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export/file",
            &headers,
            Some(r#"{"kind":"pptx"}"#),
        )
        .await;
        assert_eq!(pptx.status, StatusCode::OK);
        assert_eq!(pptx.headers[header::CONTENT_TYPE], PPTX_CONTENT_TYPE);
        assert_eq!(
            pptx.headers[header::CONTENT_DISPOSITION],
            "attachment; filename=\"deck-semente-pptx.pptx\""
        );
        let entries = read_zip(&pptx.body).expect("PPTX deve ser um ZIP válido");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert!(names.contains(&"ppt/slides/slide1.xml"), "{names:?}");
        assert!(names.contains(&"ppt/presentation.xml"), "{names:?}");
        let slide = entries
            .iter()
            .find(|entry| entry.name == "ppt/slides/slide1.xml")
            .unwrap();
        let slide = std::str::from_utf8(&slide.data).unwrap();
        assert!(slide.contains("S1"), "{slide}");
        assert!(slide.contains(">a</a:t>"), "{slide}");
        assert!(slide.contains(">b</a:t>"), "{slide}");

        let pdf = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export/file",
            &headers,
            Some(r#"{"kind":"pdf"}"#),
        )
        .await;
        assert_eq!(pdf.status, StatusCode::OK);
        assert_eq!(pdf.headers[header::CONTENT_TYPE], "application/pdf");
        assert_eq!(
            pdf.headers[header::CONTENT_DISPOSITION],
            "attachment; filename=\"deck-semente-pdf.pdf\""
        );
        assert!(pdf.body.starts_with(b"%PDF-1.4"));
        assert!(pdf.body.ends_with(b"%%EOF\n"));

        // Sem body o default é pptx, como no export estruturado.
        let defaulted = send_raw(
            state,
            Method::POST,
            "/api/v1/presentations/deck_seed/export/file",
            &headers,
            None,
        )
        .await;
        assert_eq!(defaulted.status, StatusCode::OK);
        assert_eq!(defaulted.headers[header::CONTENT_TYPE], PPTX_CONTENT_TYPE);
    }

    #[tokio::test]
    async fn export_file_400_404_e_501_do_png() {
        let (state, _fixture) = presentations_app_with(Some(seeded_decks())).await;
        let headers = auth();

        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export/file",
            &headers,
            Some(r#"{"kind":"docx"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({"detail": "Formato inválido. Escolha pptx ou pdf.", "code": "api_error"})
        );

        // PNG não é rasterizado aqui: 501 com o caminho do artefato SVG.
        let png = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/export/file",
            &headers,
            Some(r#"{"kind":"png"}"#),
        )
        .await;
        assert_eq!(png.status, StatusCode::NOT_IMPLEMENTED);
        let detail = png.json["detail"].as_str().expect("detail do 501");
        assert!(detail.contains("PNG"), "{detail}");
        assert!(detail.contains("/export"), "{detail}");

        // Deck ausente: 404 antes de qualquer validação de formato.
        let missing = send(
            state,
            Method::POST,
            "/api/v1/presentations/deck_nada/export/file",
            &headers,
            Some(r#"{"kind":"pptx"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({"detail": "Apresentação não encontrada.", "code": "not_found"})
        );
    }

    // ------------------------------------------------ provedor falso local

    #[derive(Clone)]
    struct FakeProvider {
        scripts: Arc<Mutex<VecDeque<String>>>,
        captured: Arc<Mutex<Vec<Value>>>,
    }

    async fn provider_handler(
        AxumState(fake): AxumState<FakeProvider>,
        body: Bytes,
    ) -> axum::response::Response {
        fake.captured
            .lock()
            .map(|mut captured| captured.push(serde_json::from_slice(&body).unwrap_or(Value::Null)))
            .ok();
        let script = fake
            .scripts
            .lock()
            .ok()
            .and_then(|mut scripts| scripts.pop_front())
            .unwrap_or_default();
        axum::response::Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap_or_default()
    }

    async fn spawn_fake(
        scripts: Vec<String>,
    ) -> (String, tokio::task::JoinHandle<()>, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: Arc::new(Mutex::new(scripts.into())),
            captured: Arc::new(Mutex::new(Vec::new())),
        };
        let captured = fake.captured.clone();
        let app = Router::new()
            .route("/v1/chat/completions", post(provider_handler))
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task, captured)
    }

    fn sse(payload: Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }

    fn text_round(text: &str) -> String {
        let mid = text
            .char_indices()
            .nth(text.chars().count() / 2)
            .map(|(index, _)| index)
            .unwrap_or(0);
        let (first, second) = text.split_at(mid);
        [
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": first } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": second } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }

    fn runtime(base_url: String) -> Arc<AssistantRuntime> {
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .expect("cliente");
        Arc::new(AssistantRuntime {
            client,
            model: "test-model".to_owned(),
            max_steps: 1,
        })
    }

    #[tokio::test]
    async fn ai_edit_com_provedor_falso_atualiza_preservando_ids() {
        let (state, fixture, _lease) = writable_app(Some(seeded_decks())).await;
        let model_json = json!({
            "slides": [
                { "id": "slide_seed", "title": "Título IA", "bullets": ["x", "y", ""] },
                { "id": "slide_inexistente", "title": "ignorado" }
            ]
        })
        .to_string();
        let (base_url, server, captured) = spawn_fake(vec![text_round(&model_json)]).await;
        let state = state.with_assistant_loop(runtime(base_url));

        let response = send(
            state,
            Method::POST,
            "/api/v1/presentations/deck_seed/ai-edit",
            &auth(),
            Some(r#"{"instruction":"Deixe mais direto","slide_id":"slide_seed"}"#),
        )
        .await;
        server.abort();

        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["updated"], 1);
        assert_eq!(response.json["model_used"], "test-model");
        let slide = &response.json["deck"]["slides"][0];
        assert_eq!(slide["id"], "slide_seed", "id preservado");
        assert_eq!(slide["title"], "Título IA");
        assert_eq!(slide["bullets"], json!(["x", "y"]));
        // Persistido no namespace.
        assert_eq!(
            stored_decks(&fixture).await[0]["slides"][0]["title"],
            "Título IA"
        );

        // O prompt levou a instrução e o slide alvo.
        let requests = captured.lock().expect("captura").clone();
        let sent = requests.first().expect("pedido ao provedor");
        let prompt = sent["messages"][1]["content"].as_str().expect("prompt");
        assert!(prompt.contains("Ajuste pedido: Deixe mais direto"));
        assert!(prompt.contains("Foque especialmente no slide slide_seed."));
        assert!(prompt.contains("Slides atuais: [{\"id\":\"slide_seed\""));
    }

    #[tokio::test]
    async fn ai_edit_sem_runtime_ou_com_json_invalido_responde_502() {
        let (state, _fixture, _lease) = writable_app(Some(seeded_decks())).await;

        let no_runtime = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/ai-edit",
            &auth(),
            Some(r#"{"instruction":"Ajuste"}"#),
        )
        .await;
        assert_eq!(no_runtime.status, StatusCode::BAD_GATEWAY);
        assert_eq!(
            no_runtime.json,
            json!({"detail": "Não foi possível ajustar a apresentação com IA.", "code": "internal_error"})
        );

        let (base_url, server, _captured) = spawn_fake(vec![text_round("sem json")]).await;
        let state = state.with_assistant_loop(runtime(base_url));
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/presentations/deck_seed/ai-edit",
            &auth(),
            Some(r#"{"instruction":"Ajuste"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_GATEWAY);
        assert_eq!(
            invalid.json,
            json!({"detail": "A IA não retornou JSON válido.", "code": "internal_error"})
        );

        // JSON válido sem ids reconhecíveis: 502 com a mensagem do Node.
        let unrecognized = json!({"slides":[{"id":"slide_nada","title":"x"}]}).to_string();
        let (base_url, server2, _captured) = spawn_fake(vec![text_round(&unrecognized)]).await;
        let state = state.with_assistant_loop(runtime(base_url));
        let none = send(
            state,
            Method::POST,
            "/api/v1/presentations/deck_seed/ai-edit",
            &auth(),
            Some(r#"{"instruction":"Ajuste"}"#),
        )
        .await;
        assert_eq!(none.status, StatusCode::BAD_GATEWAY);
        assert_eq!(
            none.json,
            json!({"detail": "A IA não retornou slides reconhecíveis.", "code": "internal_error"})
        );

        server.abort();
        server2.abort();
    }

    #[tokio::test]
    async fn export_com_provedor_falso_usa_o_motor_de_artefatos() {
        let (state, _fixture) = presentations_app_with(Some(seeded_decks())).await;
        let model_json = json!({
            "title": "Relatório IA",
            "subtitle": "Gerado",
            "sections": [
                { "heading": "A", "body": "corpo A", "highlights": ["h1"] },
                { "heading": "B", "body": "corpo B" }
            ]
        })
        .to_string();
        let (base_url, server, _captured) = spawn_fake(vec![text_round(&model_json)]).await;
        let state = state.with_assistant_loop(runtime(base_url));

        let response = send(
            state,
            Method::POST,
            "/api/v1/presentations/deck_seed/export",
            &auth(),
            Some(r#"{"kind":"pdf"}"#),
        )
        .await;
        server.abort();

        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["artifact"]["kind"], "pdf");
        assert_eq!(response.json["artifact"]["title"], "Relatório IA");
        assert_eq!(response.json["artifact"]["model_used"], "test-model");
        assert_eq!(
            response.json["artifact"]["sections"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }
}
