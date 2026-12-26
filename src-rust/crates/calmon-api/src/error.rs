use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

/// Código estável do erro preservado nas extensões da resposta. O frontdoor usa
/// isso para distinguir um 503 de dependência ausente (que pode cair no Express)
/// de um 503 de coordenação de escrita (`writer_busy`), que não deve ser
/// repetido no upstream.
#[derive(Debug, Clone, Copy)]
pub struct ApiErrorCode(pub &'static str);

/// Erro de API no envelope do Express: `{ detail, error, code }`.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub detail: String,
}

impl ApiError {
    /// Construtor genérico para os erros de escrita lease/SQLite.
    pub fn new(status: StatusCode, code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status,
            code,
            detail: detail.into(),
        }
    }

    pub fn not_found(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code: "not_found",
            detail: detail.into(),
        }
    }

    pub fn bad_request(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            detail: detail.into(),
        }
    }

    pub fn unauthorized(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code: "unauthorized",
            detail: detail.into(),
        }
    }

    pub fn forbidden(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            code: "forbidden",
            detail: detail.into(),
        }
    }

    pub fn service_unavailable(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "service_unavailable",
            detail: detail.into(),
        }
    }

    pub fn internal(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "internal_error",
            detail: detail.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let detail = self.detail;
        // O `requireAuth` do Express responde 401 como `{detail, code}` (o
        // wrapper da API só acrescenta o code). Repetir `error` aqui divergiria
        // do contrato observável, então o 401 mantém exatamente essa forma.
        let body = if self.status == StatusCode::UNAUTHORIZED {
            serde_json::json!({
                "detail": &detail,
                "code": self.code,
            })
        } else {
            serde_json::json!({
                "detail": &detail,
                "error": &detail,
                "code": self.code,
            })
        };
        let mut response = (self.status, Json(body)).into_response();
        response.extensions_mut().insert(ApiErrorCode(self.code));
        response
    }
}

/// Fallback para rotas que ainda não foram migradas para o Axum.
pub async fn not_found() -> ApiError {
    ApiError::not_found("Rota não encontrada no backend Axum.")
}
