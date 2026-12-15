//! Probes de readiness (`GET /readyz`) contra o backend Express local.

use std::fmt;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{sleep, timeout};

pub const READYZ_PATH: &str = "/readyz";
pub const READY_TIMEOUT_TOTAL: Duration = Duration::from_secs(30);

const ATTEMPT_TIMEOUT: Duration = Duration::from_secs(2);
const INITIAL_BACKOFF: Duration = Duration::from_millis(100);
const MAX_BACKOFF: Duration = Duration::from_secs(1);
const DETAIL_LIMIT: usize = 240;

/// Endpoint HTTP local (`http://host:porta`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
}

impl Endpoint {
    /// Aceita `http://host:porta` (com ou sem barra final). HTTPS não é usado
    /// porque o backend é sempre loopback em texto claro.
    pub fn parse(raw: &str) -> Result<Self, ReadinessError> {
        let trimmed = raw.trim().trim_end_matches('/');
        let authority = trimmed
            .strip_prefix("http://")
            .ok_or_else(|| {
                ReadinessError::Endpoint(format!(
                    "endpoint inválido (esperado http://host:porta): {trimmed}"
                ))
            })?
            .split('/')
            .next()
            .unwrap_or("");
        if authority.is_empty() {
            return Err(ReadinessError::Endpoint("endpoint sem host".to_string()));
        }
        let (host, port) = match authority.rsplit_once(':') {
            Some((host, port)) if !host.is_empty() => {
                let port = port.parse::<u16>().map_err(|_| {
                    ReadinessError::Endpoint(format!("porta inválida em {trimmed}"))
                })?;
                (host.to_string(), port)
            }
            _ => (authority.to_string(), 80),
        };
        if host.is_empty() {
            return Err(ReadinessError::Endpoint("endpoint sem host".to_string()));
        }
        Ok(Self { host, port })
    }
}

/// Resultado de um probe de readiness.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Readiness {
    Ready,
    NotReady { status: u16, detail: String },
}

/// Falhas do probe de readiness (mensagens sem segredos).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadinessError {
    Endpoint(String),
    Io(String),
    Http { status: u16, detail: String },
    Malformed(String),
    Timeout,
    Exhausted {
        endpoint: String,
        attempts: u32,
        last: String,
    },
}

impl fmt::Display for ReadinessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Endpoint(msg) => write!(f, "endpoint inválido: {msg}"),
            Self::Io(msg) => write!(f, "falha de rede no probe de readiness: {msg}"),
            Self::Http { status, detail } => {
                write!(f, "readiness respondeu HTTP {status}: {detail}")
            }
            Self::Malformed(msg) => write!(f, "resposta de readiness inválida: {msg}"),
            Self::Timeout => write!(f, "timeout no probe de readiness"),
            Self::Exhausted {
                endpoint,
                attempts,
                last,
            } => write!(
                f,
                "backend não ficou pronto em {endpoint} após {attempts} tentativa(s): {last}"
            ),
        }
    }
}

impl std::error::Error for ReadinessError {}

/// Interpreta a resposta HTTP bruta de `/readyz`.
///
/// `200` é pronto; `503` é "ainda não pronto" (com detalhe do corpo); qualquer
/// outro código é erro explícito.
pub fn parse_readyz_response(raw: &str) -> Result<Readiness, ReadinessError> {
    let (head, body) = raw
        .split_once("\r\n\r\n")
        .or_else(|| raw.split_once("\n\n"))
        .unwrap_or((raw, ""));
    let status_line = head.lines().next().unwrap_or("").trim();
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/") {
        return Err(ReadinessError::Malformed(format!(
            "linha de status inválida: {}",
            truncate(status_line)
        )));
    }
    let status = parts
        .next()
        .ok_or_else(|| ReadinessError::Malformed("resposta sem código HTTP".to_string()))?
        .parse::<u16>()
        .map_err(|_| {
            ReadinessError::Malformed(format!("código HTTP inválido: {}", truncate(status_line)))
        })?;
    let detail = summarize_body(body);
    match status {
        200 => Ok(Readiness::Ready),
        503 => Ok(Readiness::NotReady { status, detail }),
        other => Err(ReadinessError::Http {
            status: other,
            detail,
        }),
    }
}

/// Executa um único `GET /readyz` com timeout por tentativa.
pub async fn fetch_readyz(
    endpoint: &Endpoint,
    attempt_timeout: Duration,
) -> Result<Readiness, ReadinessError> {
    let request = format!(
        "GET {READYZ_PATH} HTTP/1.1\r\nHost: {}:{}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        endpoint.host, endpoint.port
    );
    let attempt = async {
        let mut stream = TcpStream::connect((endpoint.host.as_str(), endpoint.port))
            .await
            .map_err(|err| {
                ReadinessError::Io(format!(
                    "não foi possível conectar em {}:{}: {err}",
                    endpoint.host, endpoint.port
                ))
            })?;
        stream.write_all(request.as_bytes()).await.map_err(|err| {
            ReadinessError::Io(format!("falha ao enviar o probe de readiness: {err}"))
        })?;
        let mut buffer = Vec::with_capacity(1024);
        stream
            .read_to_end(&mut buffer)
            .await
            .map_err(|err| ReadinessError::Io(format!("falha ao ler a resposta: {err}")))?;
        parse_readyz_response(&String::from_utf8_lossy(&buffer))
    };
    match timeout(attempt_timeout, attempt).await {
        Ok(result) => result,
        Err(_) => Err(ReadinessError::Timeout),
    }
}

/// Aguarda o backend ficar pronto com backoff curto até o timeout total.
pub async fn wait_for_readiness(
    endpoint_url: &str,
    total_timeout: Duration,
) -> Result<(), ReadinessError> {
    let endpoint = Endpoint::parse(endpoint_url)?;
    let deadline = Instant::now() + total_timeout;
    let mut backoff = INITIAL_BACKOFF;
    let mut attempts = 0u32;
    let mut last = "sem tentativas".to_string();

    loop {
        attempts += 1;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match fetch_readyz(&endpoint, remaining.min(ATTEMPT_TIMEOUT)).await {
            Ok(Readiness::Ready) => return Ok(()),
            Ok(Readiness::NotReady { status, detail }) => {
                last = format!("HTTP {status}: {detail}");
            }
            Err(err) => last = err.to_string(),
        }
        if Instant::now() >= deadline {
            break;
        }
        let pause = backoff.min(deadline.saturating_duration_since(Instant::now()));
        if pause.is_zero() {
            break;
        }
        sleep(pause).await;
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }

    Err(ReadinessError::Exhausted {
        endpoint: endpoint_url.trim_end_matches('/').to_string(),
        attempts,
        last,
    })
}

fn summarize_body(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        "sem detalhe".to_string()
    } else {
        truncate(trimmed)
    }
}

fn truncate(text: &str) -> String {
    let mut truncated: String = text.chars().take(DETAIL_LIMIT).collect();
    if text.chars().count() > DETAIL_LIMIT {
        truncated.push('…');
    }
    truncated
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ready_response() {
        let raw = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"status\":\"ready\"}";
        assert_eq!(parse_readyz_response(raw).unwrap(), Readiness::Ready);
    }

    #[test]
    fn parses_not_ready_response_with_detail() {
        let raw = "HTTP/1.1 503 Service Unavailable\r\n\r\n{\"status\":\"shutting_down\"}";
        match parse_readyz_response(raw).unwrap() {
            Readiness::NotReady { status, detail } => {
                assert_eq!(status, 503);
                assert!(detail.contains("shutting_down"));
            }
            other => panic!("esperava NotReady, veio {other:?}"),
        }
    }

    #[test]
    fn rejects_http_error_and_garbage() {
        let error =
            parse_readyz_response("HTTP/1.1 500 Internal Server Error\r\n\r\nboom").unwrap_err();
        assert!(matches!(
            error,
            ReadinessError::Http { status: 500, .. }
        ));

        let malformed = parse_readyz_response("not-http").unwrap_err();
        assert!(matches!(malformed, ReadinessError::Malformed(_)));
        assert!(malformed.to_string().contains("readiness"));
    }

    #[test]
    fn parses_and_rejects_endpoints() {
        let parsed = Endpoint::parse("http://127.0.0.1:3000/").unwrap();
        assert_eq!(parsed.host, "127.0.0.1");
        assert_eq!(parsed.port, 3000);

        assert!(Endpoint::parse("https://127.0.0.1:3000").is_err());
        assert!(Endpoint::parse("http://127.0.0.1:not-a-port").is_err());
    }

    #[tokio::test]
    async fn waits_until_fake_backend_is_ready() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("listener");
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 512];
            let _ = socket.read(&mut request).await;
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"status\":\"ready\"}",
                )
                .await
                .unwrap();
        });

        let endpoint = format!("http://127.0.0.1:{port}");
        wait_for_readiness(&endpoint, Duration::from_secs(5))
            .await
            .expect("readiness");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn reports_exhausted_when_backend_never_answers() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let endpoint = format!("http://127.0.0.1:{port}");
        let error = wait_for_readiness(&endpoint, Duration::from_millis(300))
            .await
            .unwrap_err();
        assert!(matches!(error, ReadinessError::Exhausted { .. }));
        assert!(error.to_string().contains(&endpoint));
    }
}
