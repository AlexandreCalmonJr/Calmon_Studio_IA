//! Fase 4b: Axum como porta de entrada e Express como backend interno.
//!
//! Com `CALMON_AXUM_FRONTDOOR=1` (default desligado) o processo Axum escuta a
//! porta pública da API e o Express passa a escutar uma porta interna
//! (`CALMON_EXPRESS_INTERNAL_PORT` em `server.ts`). O roteamento é:
//!
//! 1. rotas já migradas → handlers do Axum (mesmo contrato da Fase 4);
//! 2. qualquer outra rota → proxy reverso HTTP/1.1 para o Express.
//!
//! O proxy preserva método, path+query, headers, corpo e status, com streaming
//! real nos dois sentidos (SSE, uploads multipart/base64, respostas grandes) e
//! upgrade de WebSocket como túnel TCP bidirecional. Nada é bufferizado por
//! inteiro: o corpo da requisição e o da resposta fluem frame a frame.
//!
//! Quando uma rota local responde **503** (ex.: estado do Node ausente em
//! header interno) ou **405** (caminho existe no Axum só para outro método), a
//! requisição é encaminhada ao Express exatamente como faria a topologia
//! antiga com fallback. 401/403/400/404 locais são preservados: são respostas
//! autoritativas do Axum (auth, CSRF, validação) e não podem ser mascaradas.
//!
//! A flag desligada não muda nada: sem `FrontdoorConfig`, o app mantém o
//! fallback 404 da Fase 4.

mod edge;
pub(crate) mod internal_events;
pub(crate) mod proxy;
pub(crate) mod ws;

use std::fmt;
use std::io;

use tokio::net::TcpStream;

pub(crate) use edge::edge_layer;

/// Endereço do Express interno.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpstreamTarget {
    pub host: String,
    pub port: u16,
}

impl UpstreamTarget {
    /// `CALMON_EXPRESS_INTERNAL_URL` (ex.: `http://127.0.0.1:3001`) ou
    /// `CALMON_EXPRESS_INTERNAL_PORT` (host `127.0.0.1`).
    pub fn from_env() -> Option<Self> {
        if let Ok(raw) = std::env::var("CALMON_EXPRESS_INTERNAL_URL") {
            let raw = raw.trim();
            if !raw.is_empty() {
                return Self::parse_url(raw);
            }
        }
        let port = std::env::var("CALMON_EXPRESS_INTERNAL_PORT")
            .ok()
            .and_then(|value| value.trim().parse::<u16>().ok())
            .filter(|port| *port > 0)?;
        Some(Self {
            host: "127.0.0.1".to_owned(),
            port,
        })
    }

    fn parse_url(raw: &str) -> Option<Self> {
        let rest = raw
            .strip_prefix("http://")
            .or_else(|| raw.strip_prefix("https://"))
            .unwrap_or(raw);
        let authority = rest.split('/').next().unwrap_or("").trim();
        if authority.is_empty() {
            return None;
        }
        let (host, port) = match authority.rsplit_once(':') {
            Some((host, port)) => (host, port.parse::<u16>().ok()?),
            None => (authority, 80),
        };
        if host.is_empty() || port == 0 {
            return None;
        }
        Some(Self {
            host: host.to_owned(),
            port,
        })
    }

    pub async fn connect(&self) -> io::Result<TcpStream> {
        TcpStream::connect((self.host.as_str(), self.port)).await
    }

    pub fn authority(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

/// Configuração do modo frontdoor (`CALMON_AXUM_FRONTDOOR=1`).
#[derive(Clone)]
pub struct FrontdoorConfig {
    /// `Some` no modo de compatibilidade com upstream; `None` no runtime
    /// nativo, onde rotas ausentes não podem ser encaminhadas.
    pub upstream: Option<UpstreamTarget>,
    /// `CALMON_FRONTDOOR_DEBUG_HEADERS=1`: acrescenta `x-calmon-frontdoor:
    /// axum|express` para os contratos provarem quem atendeu cada resposta.
    pub debug_headers: bool,
    /// Timeout de conexão com o Express interno (o restante da requisição não
    /// tem timeout: SSE e streams longos precisam ficar abertos).
    pub connect_timeout: std::time::Duration,
}

impl fmt::Debug for FrontdoorConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FrontdoorConfig")
            .field("upstream", &self.upstream)
            .field("debug_headers", &self.debug_headers)
            .field("connect_timeout", &self.connect_timeout)
            .finish()
    }
}

impl FrontdoorConfig {
    /// O modo standalone não exige upstream: rotas ausentes recebem 501.
    /// O modo frontdoor legado só é ativado com upstream válido.
    pub fn from_env() -> Option<Self> {
        let standalone = std::env::var("CALMON_AXUM_STANDALONE")
            .ok()
            .as_deref()
            == Some("1");
        let frontdoor = std::env::var("CALMON_AXUM_FRONTDOOR")
            .ok()
            .as_deref()
            == Some("1");
        if !standalone && !frontdoor {
            return None;
        }
        let upstream = if standalone {
            None
        } else {
            let Some(upstream) = UpstreamTarget::from_env() else {
                tracing::warn!(
                    "CALMON_AXUM_FRONTDOOR=1 sem CALMON_EXPRESS_INTERNAL_URL/PORT válidos; frontdoor desligado"
                );
                return None;
            };
            Some(upstream)
        };
        let debug_headers = std::env::var("CALMON_FRONTDOOR_DEBUG_HEADERS")
            .ok()
            .as_deref()
            == Some("1");
        if let Some(upstream) = upstream.as_ref() {
            tracing::info!(
                upstream = %upstream.authority(),
                debug_headers,
                "frontdoor Axum habilitado com upstream de compatibilidade"
            );
        } else {
            tracing::info!(
                debug_headers,
                "Axum standalone habilitado: sem proxy ou upstream externo"
            );
        }
        Some(Self {
            upstream,
            debug_headers,
            connect_timeout: std::time::Duration::from_secs(5),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::Router;
    use http_body_util::BodyExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use crate::state::AppState;

    use super::*;

    /// Sobe um "Express" falso em porta efêmera e devolve a porta + o que ele
    /// recebeu (requisição crua) para as asserções.
    async fn fake_upstream(
        respond: impl FnOnce() -> Vec<u8> + Send + 'static,
    ) -> (u16, Arc<Mutex<Vec<u8>>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let sink = captured.clone();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            // Cabeçalho até \r\n\r\n.
            let head_len = loop {
                let read = socket.read(&mut buf).await.unwrap();
                if read == 0 {
                    break None;
                }
                raw.extend_from_slice(&buf[..read]);
                if let Some(pos) = raw.windows(4).position(|window| window == b"\r\n\r\n") {
                    break Some(pos + 4);
                }
            };
            // Corpo pelo content-length declarado (sem meia-fechamento).
            if let Some(head_len) = head_len {
                let head = String::from_utf8_lossy(&raw[..head_len]).to_ascii_lowercase();
                let declared = head
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length:"))
                    .and_then(|value| value.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                while raw.len() - head_len < declared {
                    let read = socket.read(&mut buf).await.unwrap();
                    if read == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..read]);
                }
            }
            *sink.lock().unwrap() = raw;
            socket.write_all(&respond()).await.unwrap();
            socket.flush().await.unwrap();
        });
        (port, captured)
    }

    fn frontdoor_state(port: u16) -> AppState {
        let mut state = AppState::new("4b-test");
        state.frontdoor = Some(Arc::new(FrontdoorConfig {
            upstream: Some(UpstreamTarget {
                host: "127.0.0.1".to_owned(),
                port,
            }),
            debug_headers: true,
            connect_timeout: Duration::from_secs(5),
        }));
        state
    }

    #[tokio::test]
    async fn unmigrated_route_is_proxied_with_method_path_query_headers_and_status() {
        let (port, captured) = fake_upstream(|| {
            b"HTTP/1.1 201 Created\r\ncontent-type: text/plain\r\nset-cookie: a=1; Path=/\r\ncontent-length: 7\r\n\r\ncreated"
                .to_vec()
        })
        .await;
        let app = crate::build_app(frontdoor_state(port));

        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/nao-migrada?x=1&y=2")
                    .header("x-custom", "valor")
                    .header("cookie", "calmon_session=abc")
                    .header("content-length", "5")
                    .body(Body::from("hello"))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(response.headers()["x-calmon-frontdoor"], "express");
        assert!(
            !response
                .headers()
                .contains_key("x-calmon-frontdoor-upstream"),
            "marcador interno vazou para o cliente"
        );
        assert_eq!(response.headers().get_all("set-cookie").iter().count(), 1);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"created");

        // O Express recebeu a requisição com path+query, headers e corpo.
        let raw = String::from_utf8_lossy(&captured.lock().unwrap()).to_string();
        assert!(
            raw.starts_with("POST /api/v1/nao-migrada?x=1&y=2 HTTP/1.1\r\n"),
            "{raw}"
        );
        assert!(raw.to_ascii_lowercase().contains("x-custom: valor"));
        assert!(raw
            .to_ascii_lowercase()
            .contains("cookie: calmon_session=abc"));
        assert!(
            raw.contains("hello"),
            "corpo não chegou ao upstream: {raw:?}"
        );
    }

    #[tokio::test]
    async fn local_route_is_served_by_axum_without_upstream() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = crate::build_app(frontdoor_state(port));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/system/update-check")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-calmon-frontdoor"], "axum");
        // Nenhuma conexão ao upstream: o listener não foi aceito.
        assert!(
            tokio::time::timeout(Duration::from_millis(50), listener.accept())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn standalone_unknown_route_returns_501_without_upstream() {
        let mut state = AppState::new("standalone-test");
        state.frontdoor = Some(Arc::new(FrontdoorConfig {
            upstream: None,
            debug_headers: true,
            connect_timeout: Duration::from_secs(5),
        }));
        let app = crate::build_app(state);
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/nao-migrada")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_IMPLEMENTED);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["code"], "route_not_implemented");
        assert_eq!(payload["runtime"], "rust");
    }
    #[tokio::test]
    async fn local_503_falls_back_to_express() {
        // Sem storage e COM credencial, require_session responde 503; o
        // frontdoor então tenta o Express (que tem o estado).
        let (port, captured) = fake_upstream(|| {
            b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 17\r\n\r\n{\"fallback\":true}"
                .to_vec()
        })
        .await;
        let app = crate::build_app(frontdoor_state(port));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/skills")
                    .header("x-calmon-session", "sessao-de-contrato")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-calmon-frontdoor"], "express");
        assert!(!response
            .headers()
            .contains_key("x-calmon-frontdoor-upstream"));
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"{\"fallback\":true}");
        let raw = String::from_utf8_lossy(&captured.lock().unwrap()).to_string();
        assert!(raw.starts_with("GET /api/v1/skills HTTP/1.1\r\n"), "{raw}");
    }

    #[tokio::test]
    async fn local_503_post_replays_body_to_express() {
        // Handler local sem writer devolve 503 de dependência; o corpo do POST
        // precisa ser reenviado ao Express (não pode chegar vazio).
        let (port, captured) = fake_upstream(|| {
            b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 17\r\n\r\n{\"fallback\":true}"
                .to_vec()
        })
        .await;
        let state = frontdoor_state(port);
        let app = Router::new()
            .route(
                "/api/v1/test-write",
                axum::routing::post(|| async {
                    crate::error::ApiError::service_unavailable("Escritor Rust ausente")
                }),
            )
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                proxy::dispatch,
            ))
            .with_state(state);

        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/test-write")
                    .header("content-type", "application/json")
                    .header("content-length", "12")
                    .body(Body::from("{\"name\":\"x\"}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-calmon-frontdoor"], "express");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"{\"fallback\":true}");
        let raw = String::from_utf8_lossy(&captured.lock().unwrap()).to_string();
        assert!(
            raw.starts_with("POST /api/v1/test-write HTTP/1.1\r\n"),
            "{raw}"
        );
        assert!(
            raw.contains("{\"name\":\"x\"}"),
            "corpo não chegou ao Express: {raw:?}"
        );
    }

    #[tokio::test]
    async fn writer_busy_503_is_not_replayed_to_express() {
        let (port, captured) =
            fake_upstream(|| b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n".to_vec()).await;
        let state = frontdoor_state(port);
        let app = Router::new()
            .route(
                "/api/v1/test-write",
                axum::routing::post(|| async {
                    crate::error::ApiError::new(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "writer_busy",
                        "Escritor ocupado",
                    )
                }),
            )
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                proxy::dispatch,
            ))
            .with_state(state);

        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/test-write")
                    .header("content-length", "2")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()["x-calmon-frontdoor"], "axum");
        assert!(captured.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn local_401_is_never_masked_by_the_fallback() {
        // Sem credencial o Axum responde 401 antes de qualquer dependência:
        // o fallback não pode transformar isso num 200 do Express.
        let (port, captured) =
            fake_upstream(|| b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n".to_vec()).await;
        let app = crate::build_app(frontdoor_state(port));
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/skills")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()["x-calmon-frontdoor"], "axum");
        assert!(captured.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn response_streams_before_the_upstream_finishes() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (release_tx, release_rx) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await.unwrap();
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n",
                )
                .await
                .unwrap();
            socket.write_all(b"9\r\ndata: 1\n\n\r\n").await.unwrap();
            socket.flush().await.unwrap();
            let _ = release_rx.await;
            socket
                .write_all(b"9\r\ndata: 2\n\n\r\n0\r\n\r\n")
                .await
                .unwrap();
            socket.flush().await.unwrap();
        });
        let app = crate::build_app(frontdoor_state(port));
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/nao-migrada/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body();
        // O primeiro evento chega ANTES de o upstream terminar (sem buffer).
        let first = tokio::time::timeout(Duration::from_secs(2), body.frame())
            .await
            .expect("primeiro chunk não chegou (proxy bufferizou?)")
            .unwrap()
            .unwrap()
            .into_data()
            .unwrap();
        assert_eq!(&first[..], b"data: 1\n\n");
        release_tx.send(()).unwrap();
        let second = tokio::time::timeout(Duration::from_secs(2), body.frame())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .into_data()
            .unwrap();
        assert_eq!(&second[..], b"data: 2\n\n");
    }

    #[tokio::test]
    async fn local_cors_headers_are_added_and_upstream_ones_are_not_duplicated() {
        // Local: o Axum responde com a allowlist do Express.
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = crate::build_app(frontdoor_state(port));
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/system/update-check")
                    .header("origin", "http://tauri.localhost")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.headers()["access-control-allow-origin"],
            "http://tauri.localhost"
        );
        assert_eq!(response.headers().get_all("vary").iter().count(), 1);

        // Proxied: o header do Express é preservado exatamente uma vez.
        let (port, _captured) = fake_upstream(|| {
            b"HTTP/1.1 200 OK\r\naccess-control-allow-origin: http://tauri.localhost\r\nvary: Origin\r\ncontent-length: 0\r\n\r\n"
                .to_vec()
        })
        .await;
        let app = crate::build_app(frontdoor_state(port));
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/nao-migrada")
                    .header("origin", "http://tauri.localhost")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let acao: Vec<_> = response
            .headers()
            .get_all("access-control-allow-origin")
            .iter()
            .collect();
        assert_eq!(acao.len(), 1);
        assert_eq!(acao[0], "http://tauri.localhost");
    }
}
pub mod ws_protocol;
