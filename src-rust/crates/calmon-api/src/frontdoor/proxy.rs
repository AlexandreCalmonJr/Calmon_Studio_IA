//! Proxy reverso HTTP/1.1 do frontdoor, com streaming nos dois sentidos.
//!
//! Implementação: uma conexão TCP por requisição direto ao Express interno.
//! A requisição é escrita no socket enquanto o corpo chega (frames do
//! `axum::body::Body`); a resposta é lida em cabeçalho + corpo e devolvida como
//! `Body::from_stream`, decodificando `chunked` e respeitando `content-length`
//! (ou leitura até o fechamento). Nada é bufferizado por inteiro.

use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::task::{Context, Poll};

use axum::body::{Body, Bytes, HttpBody};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, Version};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::stream::Stream;
use http_body_util::BodyExt;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;

use crate::state::AppState;

use super::FrontdoorConfig;

/// Header interno que marca respostas vindas do upstream. O middleware de
/// despacho o remove antes de entregar ao cliente (nunca vaza).
pub(crate) const UPSTREAM_MARKER: &str = "x-calmon-frontdoor-upstream";
/// Header de diagnóstico (só com `CALMON_FRONTDOOR_DEBUG_HEADERS=1`).
pub(crate) const DEBUG_HEADER: &str = "x-calmon-frontdoor";
/// Teto do cabeçalho HTTP de resposta do Express (headers reais ficam em KB).
const MAX_HEAD_BYTES: usize = 64 * 1024;
/// Teto do corpo de requisição bufferizado para permitir repetir um POST/PUT/
/// PATCH/DELETE local no Express quando o handler local responde 503 de
/// dependência ausente (ex.: sem writer Rust ou sem runtime de IA).
const FALLBACK_BODY_LIMIT: usize = 24 * 1024 * 1024;

fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

fn body_method(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD)
}

fn content_length(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
}

/// Middleware mais externo do frontdoor: decide entre a resposta local e o
/// fallback para o Express e remove o marcador interno.
///
/// Fallback para 503 de rotas locais: GET/HEAD/OPTIONS são sempre repetíveis;
/// POST/PUT/PATCH/DELETE só caem no Express quando o corpo pôde ser bufferizado
/// (Content-Length conhecido e dentro de [`FALLBACK_BODY_LIMIT`]). 503 de
/// coordenação de escrita (`writer_busy`/`writer_lease_error`) não é repetido
/// para não duplicar escrita fora do lease. O 405 global é tratado pelo
/// `method_not_allowed_fallback`, que já encaminha qualquer método ao proxy com
/// o corpo intacto. 401/403/400/404 locais nunca caem no Express.
pub(crate) async fn dispatch(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let Some(config) = state.frontdoor.clone() else {
        return next.run(req).await;
    };

    let method = req.method().clone();
    let uri = req.uri().clone();
    let version = req.version();
    let headers = req.headers().clone();
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0);
    let declared_length = content_length(req.headers());
    // DELETE/POST sem corpo declarado (fetch sem Content-Length) também podem
    // ser repetidos com corpo vazio; uploads com corpo desconhecido continuam
    // em streaming e só caem no fallback quando o handler local devolve 503
    // sem precisar do corpo (GET/HEAD/OPTIONS).
    let replayable = matches!(method, Method::GET | Method::HEAD | Method::OPTIONS)
        || (declared_length.is_none() && req.body().size_hint().exact() == Some(0));
    let mut replay_body: Option<Bytes> = None;
    let req = if !replayable
        && matches!(declared_length, Some(len) if len <= FALLBACK_BODY_LIMIT as u64)
    {
        let (parts, body) = req.into_parts();
        match axum::body::to_bytes(body, FALLBACK_BODY_LIMIT).await {
            Ok(bytes) => {
                replay_body = Some(bytes.clone());
                Request::from_parts(parts, Body::from(bytes))
            }
            Err(_) => {
                let mut response = (
                    StatusCode::BAD_REQUEST,
                    axum::Json(serde_json::json!({
                        "detail": "Corpo da requisição inválido ou acima do limite de fallback.",
                        "code": "bad_request",
                    })),
                )
                    .into_response();
                if config.debug_headers {
                    response
                        .headers_mut()
                        .insert(DEBUG_HEADER, HeaderValue::from_static("axum"));
                }
                return response;
            }
        }
    } else {
        req
    };

    let mut response = next.run(req).await;
    let proxied = response.headers_mut().remove(UPSTREAM_MARKER).is_some();

    let coordinator_503 = matches!(
        response.extensions().get::<crate::error::ApiErrorCode>(),
        Some(crate::error::ApiErrorCode(
            "writer_busy" | "writer_lease_error"
        ))
    );
    let should_fallback = !proxied
        && response.status() == StatusCode::SERVICE_UNAVAILABLE
        && !coordinator_503
        && config.upstream.is_some()
        && (replayable || replay_body.is_some());

    if should_fallback {
        let body = if replayable {
            Body::empty()
        } else {
            Body::from(replay_body.clone().unwrap_or_default())
        };
        response = forward(&config, method, uri, version, headers, body, peer).await;
        // O marcador do upstream nunca vaza para o cliente.
        response.headers_mut().remove(UPSTREAM_MARKER);
    }

    if config.debug_headers {
        let who = if proxied || should_fallback {
            "express"
        } else {
            "axum"
        };
        response
            .headers_mut()
            .insert(DEBUG_HEADER, HeaderValue::from_static(who));
    }
    response
}

/// Caminho interno da ponte de eventos Axum → Express: na porta pública
/// responde 404 local, nunca atravessa o proxy.
pub(crate) async fn block_internal_endpoint() -> Response {
    crate::error::not_found().await.into_response()
}

/// Handler do fallback do roteador: qualquer requisição sem rota local.
pub(crate) async fn fallback(State(state): State<AppState>, req: Request) -> Response {
    let Some(config) = state.frontdoor.clone() else {
        return crate::error::not_found().await.into_response();
    };
    if config.upstream.is_none() {
        tracing::debug!(method = %req.method(), path = %req.uri().path(), "rota não implementada no runtime Rust standalone");
        return (
            StatusCode::NOT_IMPLEMENTED,
            axum::Json(serde_json::json!({
                "detail": "Esta rota ainda não foi implementada no backend Rust.",
                "code": "route_not_implemented",
                "runtime": "rust",
            })),
        )
            .into_response();
    }
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0);
    let (parts, body) = req.into_parts();
    forward(
        &config,
        parts.method,
        parts.uri,
        parts.version,
        parts.headers,
        body,
        peer,
    )
    .await
}

/// Handler específico para método não permitido em um caminho já registrado.
/// No standalone, 405 é autoritativo: o caminho existe no Axum, mas não aceita
/// este verbo. Apenas caminhos sem rota passam pelo fallback 501 acima.
pub(crate) async fn method_not_allowed(State(state): State<AppState>, req: Request) -> Response {
    let Some(config) = state.frontdoor.clone() else {
        return crate::error::not_found().await.into_response();
    };
    if config.upstream.is_none() {
        tracing::debug!(method = %req.method(), path = %req.uri().path(), "método não permitido no runtime Rust standalone");
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            axum::Json(serde_json::json!({
                "detail": "Este método HTTP não é suportado para a rota no backend Rust.",
                "code": "method_not_allowed",
                "runtime": "rust",
            })),
        )
            .into_response();
    }
    fallback(State(state), req).await
}

/// Encaminha uma requisição ao Express interno e devolve a resposta com o
/// marcador interno. Erros de conexão viram 502 no envelope da API.
pub(crate) async fn forward(
    config: &FrontdoorConfig,
    method: Method,
    uri: Uri,
    version: Version,
    headers: HeaderMap,
    body: Body,
    peer: Option<SocketAddr>,
) -> Response {
    match proxy_http(config, method, uri, version, headers, body, peer).await {
        Ok(mut response) => {
            response.headers_mut().insert(
                HeaderName::from_static(UPSTREAM_MARKER),
                HeaderValue::from_static("express"),
            );
            response
        }
        Err(err) => {
            tracing::warn!(error = %err, "frontdoor: falha ao falar com o Express interno");
            let body = serde_json::json!({
                "detail": "Express interno indisponível.",
                "error": format!("express_upstream_unavailable: {err}"),
                "code": "bad_gateway",
            });
            let mut response = (StatusCode::BAD_GATEWAY, axum::Json(body)).into_response();
            response.headers_mut().insert(
                HeaderName::from_static(UPSTREAM_MARKER),
                HeaderValue::from_static("express"),
            );
            response
        }
    }
}

async fn proxy_http(
    config: &FrontdoorConfig,
    method: Method,
    uri: Uri,
    _version: Version,
    headers: HeaderMap,
    body: Body,
    peer: Option<SocketAddr>,
) -> io::Result<Response<Body>> {
    let upstream_target = config.upstream.as_ref().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotConnected,
            "Axum standalone não possui upstream",
        )
    })?;
    let mut upstream = tokio::time::timeout(config.connect_timeout, upstream_target.connect())
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "connect timeout"))??;

    // Corpo: content-length quando declarado; senão chunked (exceto GET/HEAD).
    let declared_length = content_length(&headers);
    let stream_body = declared_length.unwrap_or(0) > 0 || body_method(&method);
    let chunked = stream_body && declared_length.is_none();

    let head = build_request_head(&method, &uri, &headers, peer, chunked);
    upstream.write_all(&head).await?;

    if stream_body {
        let mut body = body;
        while let Some(frame) = body.frame().await {
            let frame =
                frame.map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err.to_string()))?;
            if let Ok(data) = frame.into_data() {
                if data.is_empty() {
                    continue;
                }
                if chunked {
                    upstream
                        .write_all(format!("{:x}\r\n", data.len()).as_bytes())
                        .await?;
                    upstream.write_all(&data).await?;
                    upstream.write_all(b"\r\n").await?;
                } else {
                    upstream.write_all(&data).await?;
                }
            }
        }
        if chunked {
            upstream.write_all(b"0\r\n\r\n").await?;
        }
    }
    upstream.flush().await?;
    // Sem meia-fechamento: o fim do corpo é determinado pelo content-length
    // repassado ou pelo chunk final; o socket só fecha ao fim da resposta.

    let mut buffer = BytesBuf::with_capacity(8192);
    let head = read_response_head(&mut upstream, &mut buffer).await?;

    let status = head.status;
    let no_body = method == Method::HEAD
        || status == StatusCode::NO_CONTENT
        || status == StatusCode::NOT_MODIFIED
        || status.is_informational();

    let mut builder = Response::builder().status(status);
    let mut has_length = false;
    let mut upstream_chunked = false;
    let mut declared_response_length = 0u64;
    for (name, value) in &head.headers {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "transfer-encoding" {
            if value
                .to_str()
                .map(|text| text.to_ascii_lowercase().contains("chunked"))
                .unwrap_or(false)
            {
                upstream_chunked = true;
            }
            continue;
        }
        if is_hop_by_hop(&lower) {
            continue;
        }
        if lower == "content-length" {
            has_length = true;
            declared_response_length = value
                .to_str()
                .ok()
                .and_then(|text| text.trim().parse::<u64>().ok())
                .unwrap_or(0);
        }
        builder = builder.header(name, value);
    }

    if no_body {
        return Ok(builder.body(Body::empty()).expect("resposta vazia válida"));
    }

    let framing = if upstream_chunked {
        Framing::Chunked(ChunkedState::Size)
    } else if has_length {
        Framing::Length(declared_response_length)
    } else {
        Framing::UntilClose
    };

    let stream = UpstreamBody {
        stream: upstream,
        buf: BytesBuf::from_vec(head.leftover),
        framing,
        done: false,
    };
    Ok(builder
        .body(Body::from_stream(stream))
        .expect("resposta do proxy válida"))
}

fn build_request_head(
    method: &Method,
    uri: &Uri,
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    chunked: bool,
) -> Vec<u8> {
    let mut out = Vec::with_capacity(1024);
    let target = uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/");
    out.extend_from_slice(format!("{method} {target} HTTP/1.1\r\n").as_bytes());

    let mut has_xf_proto = false;
    let mut has_xf_host = false;
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();

    for (name, value) in headers {
        let lower = name.as_str();
        // `expect: 100-continue` geraria uma resposta interina (100) que o
        // parser do proxy confundiria com a resposta final.
        if is_hop_by_hop(lower) || lower == "expect" {
            continue;
        }
        if lower == "x-forwarded-proto" {
            has_xf_proto = true;
        } else if lower == "x-forwarded-host" {
            has_xf_host = true;
        }
        out.extend_from_slice(name.as_str().as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(value.as_bytes());
        out.extend_from_slice(b"\r\n");
    }

    // O Node junta headers repetidos com ", ": anexar um segundo XFF preserva
    // a cadeia original e acrescenta o par do socket.
    if let Some(peer) = peer {
        out.extend_from_slice(b"x-forwarded-for: ");
        out.extend_from_slice(peer.ip().to_string().as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    if !has_xf_proto {
        out.extend_from_slice(b"x-forwarded-proto: http\r\n");
    }
    if !has_xf_host && !host.is_empty() {
        out.extend_from_slice(b"x-forwarded-host: ");
        out.extend_from_slice(host.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    if chunked {
        out.extend_from_slice(b"transfer-encoding: chunked\r\n");
    }
    out.extend_from_slice(b"\r\n");
    out
}

struct ResponseHead {
    status: StatusCode,
    headers: Vec<(HeaderName, HeaderValue)>,
    leftover: Vec<u8>,
}

async fn read_response_head(
    stream: &mut TcpStream,
    buffer: &mut BytesBuf,
) -> io::Result<ResponseHead> {
    let mut read_buf = [0u8; 8192];
    loop {
        let parsed = {
            let mut headers = [httparse::EMPTY_HEADER; 128];
            let mut response = httparse::Response::new(&mut headers);
            match response.parse(buffer.as_slice()) {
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
                    Some(Ok((len, status, owned)))
                }
                Ok(httparse::Status::Partial) => None,
                Err(err) => Some(Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("resposta HTTP inválida do Express: {err}"),
                ))),
            }
        };
        match parsed {
            Some(Ok((len, status, headers))) => {
                let leftover = buffer.split_off(len);
                return Ok(ResponseHead {
                    status,
                    headers,
                    leftover,
                });
            }
            Some(Err(err)) => return Err(err),
            None => {}
        }
        if buffer.len() >= MAX_HEAD_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "cabeçalho de resposta do Express excedeu o teto",
            ));
        }
        let read = stream.read(&mut read_buf).await?;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Express fechou antes de enviar o cabeçalho da resposta",
            ));
        }
        buffer.extend_from_slice(&read_buf[..read]);
    }
}

enum Framing {
    Length(u64),
    Chunked(ChunkedState),
    UntilClose,
}

enum ChunkedState {
    Size,
    Data(u64),
    DataCrlf,
    Trailers,
    Done,
}

/// Extrai o máximo que o buffer atual permite do corpo, sem esperar mais rede.
/// Devolve `(pedaço disponível, terminou)`.
fn decode_available(
    framing: &mut Framing,
    buf: &mut BytesBuf,
) -> io::Result<(Option<Bytes>, bool)> {
    loop {
        match framing {
            Framing::Length(remaining) => {
                if *remaining == 0 {
                    return Ok((None, true));
                }
                if buf.is_empty() {
                    return Ok((None, false));
                }
                let take = std::cmp::min(*remaining as usize, buf.len());
                *remaining -= take as u64;
                let chunk = buf.split_to(take);
                return Ok((Some(chunk), *remaining == 0));
            }
            Framing::UntilClose => {
                if buf.is_empty() {
                    return Ok((None, false));
                }
                return Ok((Some(buf.split()), false));
            }
            Framing::Chunked(state) => match state {
                ChunkedState::Size => {
                    let Some(pos) = find_crlf(buf.as_slice()) else {
                        return Ok((None, false));
                    };
                    let line = buf.split_to(pos + 2);
                    let text = String::from_utf8_lossy(&line[..pos]);
                    let size_text = text.split(';').next().unwrap_or("").trim();
                    let size = u64::from_str_radix(size_text, 16).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "chunk inválido do Express")
                    })?;
                    *state = if size == 0 {
                        ChunkedState::Trailers
                    } else {
                        ChunkedState::Data(size)
                    };
                }
                ChunkedState::Data(remaining) => {
                    if buf.is_empty() {
                        return Ok((None, false));
                    }
                    let take = std::cmp::min(*remaining as usize, buf.len());
                    *remaining -= take as u64;
                    let chunk = buf.split_to(take);
                    if *remaining == 0 {
                        *state = ChunkedState::DataCrlf;
                    }
                    return Ok((Some(chunk), false));
                }
                ChunkedState::DataCrlf => {
                    if buf.len() < 2 {
                        return Ok((None, false));
                    }
                    let _ = buf.split_to(2);
                    *state = ChunkedState::Size;
                }
                ChunkedState::Trailers => {
                    let Some(pos) = find_crlf(buf.as_slice()) else {
                        return Ok((None, false));
                    };
                    let line = buf.split_to(pos + 2);
                    if line.len() == 2 {
                        *state = ChunkedState::Done;
                        return Ok((None, true));
                    }
                }
                ChunkedState::Done => return Ok((None, true)),
            },
        }
    }
}

/// Corpo da resposta do Express como stream, sem bufferizar o corpo inteiro.
struct UpstreamBody {
    stream: TcpStream,
    buf: BytesBuf,
    framing: Framing,
    done: bool,
}

impl UpstreamBody {
    fn take_available(&mut self) -> io::Result<Option<Bytes>> {
        let (chunk, done) = decode_available(&mut self.framing, &mut self.buf)?;
        if done {
            self.done = true;
        }
        Ok(chunk)
    }
}

impl Stream for UpstreamBody {
    type Item = io::Result<Bytes>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        loop {
            match this.take_available() {
                Ok(Some(chunk)) => return Poll::Ready(Some(Ok(chunk))),
                Ok(None) if this.done => return Poll::Ready(None),
                Ok(None) => {}
                Err(err) => return Poll::Ready(Some(Err(err))),
            }

            let mut tmp = [0u8; 16 * 1024];
            let mut read_buf = ReadBuf::new(&mut tmp);
            match Pin::new(&mut this.stream).poll_read(cx, &mut read_buf) {
                Poll::Ready(Ok(())) => {
                    if read_buf.filled().is_empty() {
                        // EOF: encerra o que sobrou (content-length curto ou
                        // conexão fechada após o último chunk).
                        this.done = true;
                        continue;
                    }
                    this.buf.extend_from_slice(read_buf.filled());
                }
                Poll::Ready(Err(err)) => return Poll::Ready(Some(Err(err))),
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

fn find_crlf(bytes: &[u8]) -> Option<usize> {
    bytes.windows(2).position(|pair| pair == b"\r\n")
}

/// Buffer de bytes mínimo (evita depender de `bytes::BytesMut` diretamente).
struct BytesBuf {
    data: Vec<u8>,
    start: usize,
}

impl BytesBuf {
    fn with_capacity(capacity: usize) -> Self {
        Self {
            data: Vec::with_capacity(capacity),
            start: 0,
        }
    }

    fn from_vec(data: Vec<u8>) -> Self {
        Self { data, start: 0 }
    }

    fn as_slice(&self) -> &[u8] {
        &self.data[self.start..]
    }

    fn len(&self) -> usize {
        self.data.len() - self.start
    }

    fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn extend_from_slice(&mut self, bytes: &[u8]) {
        if self.start > 0 && self.start >= self.data.len() / 2 {
            self.data.drain(..self.start);
            self.start = 0;
        }
        self.data.extend_from_slice(bytes);
    }

    fn split_to(&mut self, len: usize) -> Bytes {
        let end = self.start + len;
        let chunk = Bytes::copy_from_slice(&self.data[self.start..end]);
        self.start = end;
        chunk
    }

    fn split(&mut self) -> Bytes {
        let len = self.len();
        self.split_to(len)
    }

    fn split_off(&mut self, len: usize) -> Vec<u8> {
        let tail = self.data[self.start + len..].to_vec();
        self.data.truncate(self.start + len);
        tail
    }
}

#[cfg(test)]
mod tests {
    use super::super::UpstreamTarget;
    use super::*;

    #[test]
    fn hop_by_hop_is_filtered() {
        assert!(is_hop_by_hop("connection"));
        assert!(is_hop_by_hop("transfer-encoding"));
        assert!(!is_hop_by_hop("content-type"));
        assert!(!is_hop_by_hop("set-cookie"));
    }

    #[test]
    fn target_parses_url_and_port() {
        let target = UpstreamTarget::parse_url("http://127.0.0.1:3001").unwrap();
        assert_eq!(target.authority(), "127.0.0.1:3001");
        let target = UpstreamTarget::parse_url("http://localhost").unwrap();
        assert_eq!(target.authority(), "localhost:80");
        assert!(UpstreamTarget::parse_url("http://").is_none());
    }

    #[test]
    fn bytes_buf_splits_without_copying_the_tail() {
        let mut buf = BytesBuf::from_vec(b"headerbody".to_vec());
        assert_eq!(&buf.split_to(6)[..], b"header");
        assert_eq!(buf.len(), 4);
        assert_eq!(&buf.split()[..], b"body");
        assert!(buf.is_empty());
    }

    #[test]
    fn chunked_framing_yields_partial_data() {
        let mut buf = BytesBuf::from_vec(b"5\r\nhello\r\n0\r\n\r\n".to_vec());
        let mut framing = Framing::Chunked(ChunkedState::Size);
        let (chunk, done) = decode_available(&mut framing, &mut buf).unwrap();
        assert_eq!(chunk.unwrap(), Bytes::from_static(b"hello"));
        assert!(!done);
        let (chunk, done) = decode_available(&mut framing, &mut buf).unwrap();
        assert!(chunk.is_none());
        assert!(done);
    }

    #[test]
    fn chunked_framing_waits_for_the_rest_of_the_chunk() {
        let mut buf = BytesBuf::from_vec(b"a\r\nhel".to_vec());
        let mut framing = Framing::Chunked(ChunkedState::Size);
        let (chunk, done) = decode_available(&mut framing, &mut buf).unwrap();
        assert_eq!(chunk.unwrap(), Bytes::from_static(b"hel"));
        assert!(!done);
        let (chunk, done) = decode_available(&mut framing, &mut buf).unwrap();
        assert!(chunk.is_none());
        assert!(!done);
    }

    #[test]
    fn length_framing_stops_at_content_length() {
        let mut buf = BytesBuf::from_vec(b"abcdefEXTRA".to_vec());
        let mut framing = Framing::Length(6);
        let (chunk, done) = decode_available(&mut framing, &mut buf).unwrap();
        assert_eq!(chunk.unwrap(), Bytes::from_static(b"abcdef"));
        assert!(done);
        assert_eq!(buf.len(), 5);
    }
}
