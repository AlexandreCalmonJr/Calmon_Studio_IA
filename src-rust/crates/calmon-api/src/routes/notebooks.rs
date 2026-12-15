//! Domínio `notebooks` (server/routes/notebooksRouter.ts) — Lote B da Fase 4.
//!
//! ## Enumeração das 11 rotas
//!
//! | Rota | Situação | Motivo |
//! |---|---|---|
//! | `GET /notebooks/folders` | **migrada** | `SELECT` read-only em `assistant_folders` |
//! | `GET /notebooks/folders/:id/sources` | **migrada** | `SELECT` read-only em `assistant_folder_sources` |
//! | `POST /notebooks/folders/:id/query` | **migrada** | só lê as fontes; ranking híbrido é puro (sem escrita) |
//! | `GET /notebooks/folders/:id/deliverables` | **migrada** | `SELECT` read-only em `assistant_folder_deliverables` |
//! | `POST /notebooks/folders` | adiada | `INSERT` em `assistant_folders` |
//! | `DELETE /notebooks/folders/:id` | adiada | `DELETE` em `assistant_folders` |
//! | `POST /notebooks/folders/:id/sources` | adiada | `INSERT` da fonte + `UPDATE` da pasta (e fetch HTTP externo) |
//! | `POST /notebooks/folders/:id/sources/upload` | adiada | extração de arquivo + `INSERT` da fonte |
//! | `PATCH /notebooks/folders/:id/sources/:sourceId` | adiada | `UPDATE` de `selected` |
//! | `DELETE /notebooks/folders/:id/sources/:sourceId` | adiada | `DELETE` da fonte |
//! | `POST /notebooks/folders/:id/deliverables` | adiada | `INSERT` da entrega |
//!
//! O Node continua sendo o **único escritor** do SQLite nesta fase: as 7 rotas
//! de escrita permanecem no Express e o Axum nem as expõe (o teste de fronteira
//! garante 404/405). As 4 leituras usam a conexão READ-ONLY de `calmon-storage`
//! com o `username` da sessão validada, exatamente como `resolveUserId` no
//! Express (`calmonUser.username`).

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_contracts::{
    AssistantFolder, AssistantFolderDeliverable, AssistantFolderSource, DetailCodeError,
    FolderCitationHit, NotebookDeliverablesResponse, NotebookFoldersResponse,
    NotebookQueryResponse, NotebookSourcesResponse,
};
use calmon_storage::{Param, ReadOnlyDb};
use sqlx::sqlite::SqliteRow;
use sqlx::Row;

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

const FOLDERS_QUERY: &str = "\
SELECT id, user_id, name, color_hex, icon, description, created_at, updated_at \
FROM assistant_folders WHERE user_id = ?1 ORDER BY updated_at DESC";

const SOURCES_QUERY: &str = "\
SELECT id, folder_id, user_id, title, source_type, content, selected, created_at \
FROM assistant_folder_sources WHERE folder_id = ?1 AND user_id = ?2 ORDER BY created_at ASC";

const DELIVERABLES_QUERY: &str = "\
SELECT id, folder_id, user_id, kind, title, content, created_at \
FROM assistant_folder_deliverables WHERE folder_id = ?1 AND user_id = ?2 ORDER BY created_at DESC";

/// `queryFolderWithCitations` pede 4 citações ao ranking híbrido.
const QUERY_LIMIT: usize = 4;
/// Constante `k` do Reciprocal Rank Fusion do `NotebookEngine`.
const RRF_K: f64 = 60.0;

pub fn router(state: AppState) -> Router<AppState> {
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let session_routes = Router::new()
        .route("/api/v1/notebooks/folders", get(list_folders))
        .route(
            "/api/v1/notebooks/folders/{id}/sources",
            get(list_sources),
        )
        .route(
            "/api/v1/notebooks/folders/{id}/deliverables",
            get(list_deliverables),
        )
        .route("/api/v1/notebooks/folders/{id}/query", post(query_folder))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erro local: as rotas `notebooks` do Express respondem `{detail, code}` sem
/// `error`, forma que o envelope padrão [`ApiError`] não reproduz.
enum NotebookError {
    Api(ApiError),
    Custom {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl NotebookError {
    fn custom(status: StatusCode, detail: impl Into<String>, code: &'static str) -> Self {
        Self::Custom {
            status,
            detail: detail.into(),
            code,
        }
    }
}

impl From<ApiError> for NotebookError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for NotebookError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Custom {
                status,
                detail,
                code,
            } => (
                status,
                Json(DetailCodeError {
                    detail,
                    code: code.to_owned(),
                }),
            )
                .into_response(),
        }
    }
}

fn storage(state: &AppState) -> Result<&ReadOnlyDb, NotebookError> {
    state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para notebooks.").into()
    })
}

fn row_error(err: sqlx::Error) -> NotebookError {
    tracing::warn!(error = %err, "falha ao ler linha de notebook no SQLite");
    ApiError::internal("Falha ao ler os dados do notebook.").into()
}

fn storage_error(err: calmon_storage::StorageError) -> NotebookError {
    tracing::warn!(error = %err, "falha ao consultar notebooks no SQLite");
    ApiError::internal("Falha ao consultar os dados do notebook.").into()
}

fn folder_from_row(row: &SqliteRow) -> Result<AssistantFolder, NotebookError> {
    Ok(AssistantFolder {
        id: row.try_get("id").map_err(row_error)?,
        user_id: row.try_get("user_id").map_err(row_error)?,
        name: row.try_get("name").map_err(row_error)?,
        color_hex: row.try_get("color_hex").map_err(row_error)?,
        icon: row.try_get("icon").map_err(row_error)?,
        description: row.try_get("description").map_err(row_error)?,
        created_at: row.try_get("created_at").map_err(row_error)?,
        updated_at: row.try_get("updated_at").map_err(row_error)?,
    })
}

fn source_from_row(row: &SqliteRow) -> Result<AssistantFolderSource, NotebookError> {
    let selected: i64 = row.try_get("selected").map_err(row_error)?;
    Ok(AssistantFolderSource {
        id: row.try_get("id").map_err(row_error)?,
        folder_id: row.try_get("folder_id").map_err(row_error)?,
        user_id: row.try_get("user_id").map_err(row_error)?,
        title: row.try_get("title").map_err(row_error)?,
        source_type: row.try_get("source_type").map_err(row_error)?,
        content: row.try_get("content").map_err(row_error)?,
        selected: selected == 1,
        created_at: row.try_get("created_at").map_err(row_error)?,
    })
}

fn deliverable_from_row(row: &SqliteRow) -> Result<AssistantFolderDeliverable, NotebookError> {
    Ok(AssistantFolderDeliverable {
        id: row.try_get("id").map_err(row_error)?,
        folder_id: row.try_get("folder_id").map_err(row_error)?,
        user_id: row.try_get("user_id").map_err(row_error)?,
        kind: row.try_get("kind").map_err(row_error)?,
        title: row.try_get("title").map_err(row_error)?,
        content: row.try_get("content").map_err(row_error)?,
        created_at: row.try_get("created_at").map_err(row_error)?,
    })
}

/// Espelha `GET /notebooks/folders`.
async fn list_folders(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<NotebookFoldersResponse>, NotebookError> {
    let storage = storage(&state)?;
    let rows = storage
        .fetch_all(FOLDERS_QUERY, &[Param::Text(session.username)])
        .await
        .map_err(storage_error)?;
    let folders = rows
        .iter()
        .map(folder_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(NotebookFoldersResponse { folders }))
}

async fn load_sources(
    storage: &ReadOnlyDb,
    user_id: &str,
    folder_id: &str,
) -> Result<Vec<AssistantFolderSource>, NotebookError> {
    let rows = storage
        .fetch_all(
            SOURCES_QUERY,
            &[Param::Text(folder_id.to_owned()), Param::Text(user_id.to_owned())],
        )
        .await
        .map_err(storage_error)?;
    rows.iter()
        .map(source_from_row)
        .collect::<Result<Vec<_>, _>>()
}

/// Espelha `GET /notebooks/folders/:id/sources`.
async fn list_sources(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
) -> Result<Json<NotebookSourcesResponse>, NotebookError> {
    let storage = storage(&state)?;
    let sources = load_sources(storage, &session.username, &folder_id).await?;
    Ok(Json(NotebookSourcesResponse { sources }))
}

/// Espelha `GET /notebooks/folders/:id/deliverables`.
async fn list_deliverables(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
) -> Result<Json<NotebookDeliverablesResponse>, NotebookError> {
    let storage = storage(&state)?;
    let rows = storage
        .fetch_all(
            DELIVERABLES_QUERY,
            &[Param::Text(folder_id), Param::Text(session.username)],
        )
        .await
        .map_err(storage_error)?;
    let deliverables = rows
        .iter()
        .map(deliverable_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(NotebookDeliverablesResponse { deliverables }))
}

/// Espelha `POST /notebooks/folders/:id/query`: lê as fontes e ranqueia em
/// memória, sem tocar em estado mutável do Node nem escrever no SQLite.
async fn query_folder(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
    body: Option<Json<serde_json::Value>>,
) -> Result<Json<NotebookQueryResponse>, NotebookError> {
    let storage = storage(&state)?;
    let question = question_from_body(body.map(|Json(value)| value));
    if question.is_empty() {
        return Err(NotebookError::custom(
            StatusCode::BAD_REQUEST,
            "Pergunta obrigatória.",
            "NOTEBOOK_EMPTY_QUERY",
        ));
    }
    let sources = load_sources(storage, &session.username, &folder_id).await?;
    Ok(Json(query_folder_response(&sources, &question)))
}

// ---------------------------------------------------------------------------
// Porte fiel do NotebookEngine (busca híbrida BM25 + trigramas + RRF).
// ---------------------------------------------------------------------------

fn query_folder_response(
    sources: &[AssistantFolderSource],
    question: &str,
) -> NotebookQueryResponse {
    let citations = search_sources_hybrid(sources, question, QUERY_LIMIT);
    if citations.is_empty() {
        return NotebookQueryResponse {
            answer: "Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda.".to_owned(),
            citations,
        };
    }

    let bullets = citations
        .iter()
        .map(|citation| {
            format!(
                "- {} [{}]",
                js_slice(&citation.excerpt, 180).trim(),
                citation.citation_index
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    NotebookQueryResponse {
        answer: format!(
            "Com base nas fontes selecionadas desta pasta sobre \"{question}\":\n\n{bullets}"
        ),
        citations,
    }
}

fn search_sources_hybrid(
    sources: &[AssistantFolderSource],
    query: &str,
    limit: usize,
) -> Vec<FolderCitationHit> {
    let selected: Vec<&AssistantFolderSource> =
        sources.iter().filter(|source| source.selected).collect();
    if selected.is_empty() {
        return Vec::new();
    }

    let query_tokens = tokenize(query);
    let query_vector = compute_trigram_vector(query);

    struct Chunk<'a> {
        source: &'a AssistantFolderSource,
        excerpt: String,
        bm25: f64,
        dense: f64,
    }

    let mut candidates: Vec<Chunk<'_>> = Vec::new();
    for source in &selected {
        let paragraphs: Vec<&str> = split_paragraphs(&source.content)
            .into_iter()
            .map(str::trim)
            .filter(|paragraph| !paragraph.is_empty())
            .collect();
        let chunks: Vec<String> = if paragraphs.is_empty() {
            vec![js_slice(&source.content, 600)]
        } else {
            paragraphs.into_iter().map(str::to_owned).collect()
        };

        for chunk in chunks {
            let excerpt = js_slice(&chunk, 480);
            let haystack = format!("{} {}", source.title, excerpt);
            let bm25 = compute_sparse_score(&query_tokens, &tokenize(&haystack));
            let dense = cosine_similarity(&query_vector, &compute_trigram_vector(&haystack));
            candidates.push(Chunk {
                source,
                excerpt,
                bm25,
                dense,
            });
        }
    }

    let mut by_bm25: Vec<usize> = (0..candidates.len()).collect();
    by_bm25.sort_by(|&left, &right| {
        candidates[right]
            .bm25
            .partial_cmp(&candidates[left].bm25)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut by_dense: Vec<usize> = (0..candidates.len()).collect();
    by_dense.sort_by(|&left, &right| {
        candidates[right]
            .dense
            .partial_cmp(&candidates[left].dense)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut rank_bm25 = vec![0usize; candidates.len()];
    for (position, &index) in by_bm25.iter().enumerate() {
        rank_bm25[index] = position + 1;
    }
    let mut rank_dense = vec![0usize; candidates.len()];
    for (position, &index) in by_dense.iter().enumerate() {
        rank_dense[index] = position + 1;
    }

    let mut scored: Vec<(usize, f64)> = (0..candidates.len())
        .map(|index| {
            let score = 1.0 / (RRF_K + rank_bm25[index] as f64)
                + 1.0 / (RRF_K + rank_dense[index] as f64);
            (index, score)
        })
        .collect();
    scored.sort_by(|left, right| {
        right
            .1
            .partial_cmp(&left.1)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(limit);

    scored
        .into_iter()
        .enumerate()
        .map(|(position, (index, score))| FolderCitationHit {
            citation_index: (position + 1) as u32,
            source_id: candidates[index].source.id.clone(),
            source_title: candidates[index].source.title.clone(),
            source_type: candidates[index].source.source_type.clone(),
            excerpt: candidates[index].excerpt.clone(),
            rrf_score: round_to_5(score),
        })
        .collect()
}

/// `text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')`.
///
/// A remoção de marcas combinantes é aproximada por uma tabela de letras
/// latinas decomponíveis (o crate `unicode-normalization` não faz parte do
/// workspace offline); scripts fora do latino caem no mesmo `[^a-z0-9]` do JS.
fn tokenize(text: &str) -> Vec<String> {
    fold_diacritics(&text.to_lowercase())
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|token| token.len() >= 2)
        .map(str::to_owned)
        .collect()
}

fn fold_diacritics(text: &str) -> String {
    text.chars()
        .map(|character| match character {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' => 'd',
            'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' => 'h',
            'í' | 'ì' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' => 's',
            'ţ' | 'ť' => 't',
            'ú' | 'ù' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            other => other,
        })
        .collect()
}

fn compute_sparse_score(query_tokens: &[String], doc_tokens: &[String]) -> f64 {
    if query_tokens.is_empty() || doc_tokens.is_empty() {
        return 0.0;
    }

    // Map do JS preserva a ordem de inserção; o Vec ordenado replica isso e
    // mantém a mesma ordem de somas de ponto flutuante.
    let mut frequencies: Vec<(String, f64)> = Vec::new();
    for token in doc_tokens {
        match frequencies.iter_mut().find(|(key, _)| key == token) {
            Some((_, count)) => *count += 1.0,
            None => frequencies.push((token.clone(), 1.0)),
        }
    }

    let k1 = 1.5;
    let b = 0.75;
    let average_length = 120.0;
    let doc_length = doc_tokens.len() as f64;
    let mut score = 0.0;
    for query_token in query_tokens {
        let term_frequency = frequencies
            .iter()
            .find(|(key, _)| key == query_token)
            .map(|(_, count)| *count)
            .unwrap_or(0.0);
        if term_frequency > 0.0 {
            score += (term_frequency * (k1 + 1.0))
                / (term_frequency + k1 * (1.0 - b + (b * doc_length) / average_length));
        }
    }
    score
}

fn compute_trigram_vector(text: &str) -> Vec<(String, f64)> {
    let clean = format!(" {} ", collapse_whitespace(&text.to_lowercase()));
    let characters: Vec<char> = clean.chars().collect();
    let mut vector: Vec<(String, f64)> = Vec::new();
    if characters.len() < 3 {
        return vector;
    }
    for window in characters.windows(3) {
        let trigram: String = window.iter().collect();
        match vector.iter_mut().find(|(key, _)| key == &trigram) {
            Some((_, count)) => *count += 1.0,
            None => vector.push((trigram, 1.0)),
        }
    }
    vector
}

fn cosine_similarity(left: &[(String, f64)], right: &[(String, f64)]) -> f64 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut norm_left = 0.0;
    let mut norm_right = 0.0;
    for (_, value) in left {
        norm_left += value * value;
    }
    for (_, value) in right {
        norm_right += value * value;
    }
    for (key, value) in left {
        if let Some((_, other)) = right.iter().find(|(other_key, _)| other_key == key) {
            dot += value * other;
        }
    }
    let denominator = norm_left.sqrt() * norm_right.sqrt();
    if denominator == 0.0 {
        0.0
    } else {
        dot / denominator
    }
}

/// `text.replace(/\s+/g, ' ').trim()`.
fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `content.split(/\n{2,}/)` sem cortar em `\r` isolado, como o regex do JS.
fn split_paragraphs(content: &str) -> Vec<&str> {
    let bytes = content.as_bytes();
    let mut paragraphs = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'\n' {
            let mut end = index;
            while end < bytes.len() && bytes[end] == b'\n' {
                end += 1;
            }
            if end - index >= 2 {
                paragraphs.push(&content[start..index]);
                start = end;
            }
            index = end;
        } else {
            index += 1;
        }
    }
    paragraphs.push(&content[start..]);
    paragraphs
}

/// `String.prototype.slice` por unidades UTF-16. Um par substituto cortado ao
/// meio é descartado inteiro (o JS manteria o high surrogate isolado, que não
/// existe como `String` válida no Rust).
fn js_slice(text: &str, max_units: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for character in text.chars() {
        let length = character.len_utf16();
        if units + length > max_units {
            break;
        }
        units += length;
        out.push(character);
    }
    out
}

/// `Number(value.toFixed(5))`.
fn round_to_5(value: f64) -> f64 {
    format!("{value:.5}").parse::<f64>().unwrap_or(value)
}

fn question_from_body(body: Option<serde_json::Value>) -> String {
    let value = body
        .and_then(|body| body.get("question").cloned())
        .unwrap_or(serde_json::Value::Null);
    if !js_truthy(&value) {
        return String::new();
    }
    js_string(&value).trim().to_owned()
}

fn js_truthy(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Null => false,
        serde_json::Value::Bool(boolean) => *boolean,
        serde_json::Value::Number(number) => number.as_f64().map(|v| v != 0.0).unwrap_or(true),
        serde_json::Value::String(string) => !string.is_empty(),
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => true,
    }
}

/// `String(value)` para os tipos que chegam em JSON.
fn js_string(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => String::new(),
        serde_json::Value::Bool(boolean) => boolean.to_string(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::String(string) => string.clone(),
        serde_json::Value::Array(items) => items
            .iter()
            .map(js_string)
            .collect::<Vec<_>>()
            .join(","),
        serde_json::Value::Object(_) => "[object Object]".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::{js_slice, round_to_5, split_paragraphs, tokenize};
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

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
        body: Option<&str>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(body) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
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

    /// Banco com auth + schema de notebooks e conteúdo de dois usuários.
    async fn notebook_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();

        for statement in [
            "CREATE TABLE assistant_folders (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                color_hex TEXT NOT NULL DEFAULT '#38bdf8',
                icon TEXT NOT NULL DEFAULT 'folder',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE assistant_folder_sources (
                id TEXT PRIMARY KEY,
                folder_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'texto',
                content TEXT NOT NULL,
                selected INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )",
            "CREATE TABLE assistant_folder_deliverables (
                id TEXT PRIMARY KEY,
                folder_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }

        for (id, user, name, updated) in [
            ("fld_ana_1", "ana", "Aula de História", "2026-01-03T00:00:00.000Z"),
            ("fld_ana_2", "ana", "Projeto", "2026-01-02T00:00:00.000Z"),
            ("fld_carla_1", "carla", "Pasta da Carla", "2026-01-04T00:00:00.000Z"),
        ] {
            sqlx::query(
                "INSERT INTO assistant_folders
                    (id, user_id, name, color_hex, icon, description, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '#38bdf8', 'folder', '', '2026-01-01T00:00:00.000Z', ?4)",
            )
            .bind(id)
            .bind(user)
            .bind(name)
            .bind(updated)
            .execute(pool)
            .await
            .unwrap();
        }

        for (id, folder, user, title, content, selected, created) in [
            (
                "src_ana_1",
                "fld_ana_1",
                "ana",
                "Capítulo 1",
                "O descobrimento do Brasil aconteceu em 1500. A carta de Pero Vaz de Caminha registrou o fato.",
                1,
                "2026-01-01T00:00:01.000Z",
            ),
            (
                "src_ana_2",
                "fld_ana_1",
                "ana",
                "Rascunho",
                "Fonte não marcada não entra na consulta.",
                0,
                "2026-01-01T00:00:02.000Z",
            ),
            (
                "src_carla_1",
                "fld_ana_1",
                "carla",
                "Fonte da Carla",
                "Conteúdo de outro usuário.",
                1,
                "2026-01-01T00:00:03.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO assistant_folder_sources
                    (id, folder_id, user_id, title, source_type, content, selected, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'texto', ?5, ?6, ?7)",
            )
            .bind(id)
            .bind(folder)
            .bind(user)
            .bind(title)
            .bind(content)
            .bind(selected)
            .bind(created)
            .execute(pool)
            .await
            .unwrap();
        }

        for (id, folder, user, created) in [
            (
                "del_ana_1",
                "fld_ana_1",
                "ana",
                "2026-01-05T00:00:00.000Z",
            ),
            (
                "del_carla_1",
                "fld_carla_1",
                "carla",
                "2026-01-06T00:00:00.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO assistant_folder_deliverables
                    (id, folder_id, user_id, kind, title, content, created_at)
                 VALUES (?1, ?2, ?3, 'plano_aula', 'Plano', 'Conteúdo', ?4)",
            )
            .bind(id)
            .bind(folder)
            .bind(user)
            .bind(created)
            .execute(pool)
            .await
            .unwrap();
        }

        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    #[tokio::test]
    async fn notebooks_sem_sessao_responde_401_nas_quatro_rotas() {
        let (state, _fixture) = notebook_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/notebooks/folders"),
            (Method::GET, "/api/v1/notebooks/folders/fld_ana_1/sources"),
            (Method::GET, "/api/v1/notebooks/folders/fld_ana_1/deliverables"),
            (Method::POST, "/api/v1/notebooks/folders/fld_ana_1/query"),
        ] {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[],
                Some(r#"{"question":"Brasil"}"#).filter(|_| method == Method::POST),
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn folders_lista_apenas_o_usuario_da_sessao_em_updated_at_desc() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/notebooks/folders",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(
            response.body,
            r##"{"folders":[{"id":"fld_ana_1","user_id":"ana","name":"Aula de História","color_hex":"#38bdf8","icon":"folder","description":"","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-03T00:00:00.000Z"},{"id":"fld_ana_2","user_id":"ana","name":"Projeto","color_hex":"#38bdf8","icon":"folder","description":"","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-02T00:00:00.000Z"}]}"##
        );
    }

    #[tokio::test]
    async fn sources_converte_selected_e_isola_outro_usuario() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/notebooks/folders/fld_ana_1/sources",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        let sources = response.json["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0]["id"], "src_ana_1");
        assert_eq!(sources[0]["selected"], true);
        assert_eq!(sources[1]["id"], "src_ana_2");
        assert_eq!(sources[1]["selected"], false);
        assert!(sources.iter().all(|source| source["user_id"] == "ana"));
    }

    #[tokio::test]
    async fn deliverables_lista_apenas_o_usuario_da_sessao() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/notebooks/folders/fld_ana_1/deliverables",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.body,
            r#"{"deliverables":[{"id":"del_ana_1","folder_id":"fld_ana_1","user_id":"ana","kind":"plano_aula","title":"Plano","content":"Conteúdo","created_at":"2026-01-05T00:00:00.000Z"}]}"#
        );
    }

    #[tokio::test]
    async fn query_sem_pergunta_responde_400_no_formato_do_express() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"   "}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.body,
            r#"{"detail":"Pergunta obrigatória.","code":"NOTEBOOK_EMPTY_QUERY"}"#
        );
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn query_rankeia_apenas_fontes_selecionadas_com_rrf_arredondado() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"descobrimento do Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        let citations = response.json["citations"].as_array().unwrap();
        assert_eq!(citations.len(), 1);
        assert_eq!(citations[0]["citationIndex"], 1);
        assert_eq!(citations[0]["sourceId"], "src_ana_1");
        assert_eq!(citations[0]["sourceTitle"], "Capítulo 1");
        assert_eq!(citations[0]["sourceType"], "texto");
        // Único candidato: rank 1 em BM25 e em denso → 2/(60+1) = 0.03279.
        assert_eq!(citations[0]["rrfScore"], 0.03279);
        assert!(response.json["answer"]
            .as_str()
            .unwrap()
            .starts_with(
                "Com base nas fontes selecionadas desta pasta sobre \"descobrimento do Brasil\":"
            ));
        assert!(response.json["answer"].as_str().unwrap().contains("[1]"));
    }

    #[tokio::test]
    async fn query_sem_fonte_selecionada_devolve_resposta_fixa() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_2/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"qualquer coisa"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["citations"], serde_json::json!([]));
        assert_eq!(
            response.json["answer"],
            "Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda."
        );
    }

    #[tokio::test]
    async fn query_com_cookie_sem_csrf_responde_403_como_o_express() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[("cookie", "calmon_session=sess-ana; calmon_csrf=token")],
            Some(r#"{"question":"Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.body,
            r#"{"detail":"Requisição bloqueada pela verificação de origem da sessão.","code":"forbidden"}"#
        );
    }

    #[tokio::test]
    async fn query_com_cookie_e_csrf_valido_responde_200() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=token"),
                ("x-csrf-token", "token"),
            ],
            Some(r#"{"question":"Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
    }

    #[tokio::test]
    async fn query_isola_usuario_da_sessao() {
        let (state, _fixture) = notebook_app().await;
        // Ana consulta uma pasta da Carla: nenhuma fonte é visível.
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_carla_1/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["citations"], serde_json::json!([]));
        assert_eq!(
            response.json["answer"],
            "Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda."
        );
    }

    /// As 7 rotas de escrita continuam no Express: o Axum não pode expô-las.
    /// Caminhos que já existem para leitura respondem 405; os demais caem no
    /// fallback 404 do envelope.
    #[tokio::test]
    async fn dominio_notebooks_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = notebook_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (Method::POST, "/api/v1/notebooks/folders", StatusCode::METHOD_NOT_ALLOWED),
            (
                Method::DELETE,
                "/api/v1/notebooks/folders/fld_ana_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources/upload",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::PATCH,
                "/api/v1/notebooks/folders/fld_ana_1/sources/src_ana_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/notebooks/folders/fld_ana_1/sources/src_ana_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/deliverables",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
        ];

        for (method, uri, expected) in deferred {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, *expected, "{method} {uri}");
            if *expected == StatusCode::NOT_FOUND {
                assert_eq!(response.json["code"], "not_found", "{method} {uri}");
                assert_eq!(response.json["detail"], response.json["error"], "{method} {uri}");
            }
        }
    }

    #[test]
    fn utilidades_do_engine_replicam_o_js() {
        assert_eq!(tokenize("Descobrimento do Brasil!"), vec!["descobrimento", "do", "brasil"]);
        assert_eq!(tokenize("Ação à vista"), vec!["acao", "vista"]);
        assert_eq!(js_slice("áéíóú", 2), "áé");
        assert_eq!(split_paragraphs("um\n\ndois\n\n\ntres"), vec!["um", "dois", "tres"]);
        assert_eq!(split_paragraphs("um\r\ndois"), vec!["um\r\ndois"]);
        assert_eq!(round_to_5(2.0 / 61.0), 0.03279);
    }
}
