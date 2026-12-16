//! Upgrade de WebSocket (`/ws`) como túnel TCP cru bidirecional.
//!
//! O Axum não interpreta os frames: ele reenvia o handshake ao Express, devolve
//! o 101 (com `Sec-WebSocket-Accept`) e, após o upgrade do hyper, copia bytes
//! nos dois sentidos. Permissão de compressão, subprotocolos e mensagens
//! continuam negociados/tratados pelo Express (`ws`), exatamente como antes.

use std::io;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::state::AppState;

use super::proxy::UPSTREAM_MARKER;
use super::FrontdoorConfig;

/// Teto do cabeçalho do handshake devolvido pelo Express.
const MAX_HEAD_BYTES_FOR_WS: usize = 64 * 1024;

/// Atende `/ws` no modo frontdoor. Sem frontdoor a rota nem é registrada.
pub(crate) async fn proxy_ws(State(state): State<AppState>, mut req: Request<Body>) -> Response {
    let Some(config) = state.frontdoor.clone() else {
        return crate::error::not_found().await.into_response();
    };
    let on_upgrade = hyper::upgrade::on(&mut req);
    let (parts, _body) = req.into_parts();
    match tunnel(&config, parts.uri, parts.headers, on_upgrade).await {
        Ok(mut response) => {
            response.headers_mut().insert(
                HeaderName::from_static(UPSTREAM_MARKER),
                HeaderValue::from_static("express"),
            );
            response
        }
        Err(err) => {
            tracing::warn!(error = %err, "frontdoor: falha no upgrade do /ws");
            let mut response = (
                StatusCode::BAD_GATEWAY,
                axum::Json(serde_json::json!({
                    "detail": "Express interno indisponível para o WebSocket.",
                    "error": format!("express_upstream_unavailable: {err}"),
                    "code": "bad_gateway",
                })),
            )
                .into_response();
            response.headers_mut().insert(
                HeaderName::from_static(UPSTREAM_MARKER),
                HeaderValue::from_static("express"),
            );
            response
        }
    }
}

async fn tunnel(
    config: &FrontdoorConfig,
    uri: Uri,
    headers: HeaderMap,
    on_upgrade: OnUpgrade,
) -> io::Result<Response<Body>> {
    let mut upstream = tokio::time::timeout(config.connect_timeout, config.upstream.connect())
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "connect timeout"))??;

    let head = build_upgrade_head(&uri, &headers);
    upstream.write_all(&head).await?;
    upstream.flush().await?;

    let (status, headers, leftover) = read_upgrade_response(&mut upstream).await?;

    if status == StatusCode::SWITCHING_PROTOCOLS {
        tokio::spawn(async move {
            let Ok(upgraded) = on_upgrade.await else {
                return;
            };
            let mut upgraded = TokioIo::new(upgraded);
            if !leftover.is_empty() && upgraded.write_all(&leftover).await.is_err() {
                return;
            }
            let _ = tokio::io::copy_bidirectional(&mut upgraded, &mut upstream).await;
        });

        let mut builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
        for (name, value) in headers {
            let lower = name.as_str().to_ascii_lowercase();
            // O handshake já define connection/upgrade; content-length não
            // existe num 101.
            if matches!(lower.as_str(), "connection" | "upgrade" | "content-length") {
                continue;
            }
            builder = builder.header(name, value);
        }
        return Ok(builder
            .header("connection", "upgrade")
            .header("upgrade", "websocket")
            .body(Body::empty())
            .expect("101 válido"));
    }

    // Handshake recusado (401/403/400 do Express): devolve a resposta original
    // com corpo pequeno (o Express responde e fecha a conexão).
    let mut body = leftover;
    let mut tmp = [0u8; 8192];
    loop {
        let read = upstream.read(&mut tmp).await?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..read]);
        if body.len() > 1024 * 1024 {
            break;
        }
    }
    let mut builder = Response::builder().status(status);
    for (name, value) in headers {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection" | "keep-alive" | "transfer-encoding" | "trailer" | "upgrade"
        ) {
            continue;
        }
        builder = builder.header(name, value);
    }
    Ok(builder.body(Body::from(body)).expect("resposta do upgrade"))
}

fn build_upgrade_head(uri: &Uri, headers: &HeaderMap) -> Vec<u8> {
    let mut out = Vec::with_capacity(512);
    let target = uri.path_and_query().map(|value| value.as_str()).unwrap_or("/ws");
    out.extend_from_slice(format!("GET {target} HTTP/1.1\r\n").as_bytes());
    for (name, value) in headers {
        let lower = name.as_str();
        // Mantém `connection`/`upgrade` do handshake; remove só o que é por
        // conexão e não deve atravessar o hop.
        if matches!(
            lower,
            "keep-alive" | "proxy-authenticate" | "proxy-authorization" | "te" | "trailer"
                | "transfer-encoding" | "content-length" | "expect"
        ) {
            continue;
        }
        out.extend_from_slice(name.as_str().as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(value.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    out
}

async fn read_upgrade_response(
    stream: &mut TcpStream,
) -> io::Result<(StatusCode, Vec<(HeaderName, HeaderValue)>, Vec<u8>)> {
    let mut buffer = Vec::with_capacity(1024);
    let mut read_buf = [0u8; 4096];
    loop {
        let parsed = {
            let mut headers = [httparse::EMPTY_HEADER; 64];
            let mut response = httparse::Response::new(&mut headers);
            match response.parse(&buffer) {
                Ok(httparse::Status::Complete(len)) => {
                    let status = StatusCode::from_u16(response.code.unwrap_or(500))
                        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                    let owned: Vec<(HeaderName, HeaderValue)> = response
                        .headers
                        .iter()
                        .filter_map(|header| {
                            let name = HeaderName::from_bytes(header.name.as_bytes()).ok()?;
                            let value = HeaderValue::from_bytes(header.value).ok()?;
                            Some((name, value))
                        })
                        .collect();
                    Some((len, status, owned))
                }
                Ok(httparse::Status::Partial) => None,
                Err(err) => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        format!("handshake inválido do Express: {err}"),
                    ));
                }
            }
        };
        if let Some((len, status, headers)) = parsed {
            let leftover = buffer[len..].to_vec();
            return Ok((status, headers, leftover));
        }
        if buffer.len() >= MAX_HEAD_BYTES_FOR_WS {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "handshake do Express excedeu o teto",
            ));
        }
        let read = stream.read(&mut read_buf).await?;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Express fechou antes do handshake",
            ));
        }
        buffer.extend_from_slice(&read_buf[..read]);
    }
}
