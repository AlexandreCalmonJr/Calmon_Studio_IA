//! Ponte de eventos Axum → Express (clientes WebSocket).
//!
//! O servidor WebSocket vive no Express (`realtimeClients` em
//! `server/state/telemetryLogger.ts`). Quando uma rota de escrita é migrada
//! para o Axum e o efeito dela é emitir um evento, o Axum não pode duplicar
//! esse estado: ele envia `{type, payload, target?}` para o endpoint interno
//! do Express (`POST /internal/realtime/broadcast`), que executa o mesmo
//! `broadcastRealtimeEvent`/`sendRealtimeEventToTarget` do caminho Node.
//!
//! Segurança do cliente:
//!
//! - só aceita alvo loopback (`127.0.0.1`, `localhost`, `::1`) e `http://`: o
//!   token interno nunca atravessa a rede;
//! - o token (`CALMON_INTERNAL_EVENT_TOKEN`) é obrigatório e nunca aparece em
//!   `Debug`, mensagens de erro ou logs;
//! - timeout curto (default 1500 ms) cobre conexão, escrita e leitura.
//!
//! Configuração: `CALMON_EVENT_BRIDGE_URL` (ou `CALMON_EXPRESS_INTERNAL_URL`
//! no modo frontdoor), `CALMON_INTERNAL_EVENT_TOKEN` e, opcionalmente,
//! `CALMON_EVENT_BRIDGE_TIMEOUT_MS`. Sem URL/token a ponte fica desligada e a
//! rota migrada não é registrada (o Express continua atendendo).

use std::fmt;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// Caminho do endpoint interno no Express. Nunca é proxiado pela porta pública
/// do frontdoor (o Axum responde 404 na borda).
pub const INTERNAL_EVENT_PATH: &str = "/internal/realtime/broadcast";
/// Header do token interno compartilhado entre Express e Axum.
pub const INTERNAL_EVENT_TOKEN_HEADER: &str = "x-calmon-internal-token";
/// Teto do corpo aceito pelos dois lados (Express valida o mesmo número).
pub const MAX_EVENT_BODY_BYTES: usize = 16 * 1024;
/// Timeout padrão da entrega (curto: o Express está no mesmo host).
pub const DEFAULT_TIMEOUT: Duration = Duration::from_millis(1500);
/// Teto do timeout configurável.
const MAX_TIMEOUT: Duration = Duration::from_secs(10);
/// Teto do cabeçalho de resposta lido do Express.
const MAX_RESPONSE_HEAD_BYTES: usize = 8 * 1024;

/// Segredo do token interno com `Debug` redigido.
#[derive(Clone, PartialEq, Eq)]
pub struct InternalToken(String);

impl InternalToken {
    /// Aceita token não vazio, ≤ 256 bytes, ASCII visível sem espaço (é um
    /// valor de header HTTP; CR/LF seriam injeção).
    pub fn new(raw: impl Into<String>) -> Option<Self> {
        let raw = raw.into();
        let valid = !raw.is_empty()
            && raw.len() <= 256
            && raw.bytes().all(|byte| (0x21..=0x7e).contains(&byte));
        valid.then_some(Self(raw))
    }

    fn expose(&self) -> &str {
        &self.0
    }

    /// Compara o token recebido com o esperado em tempo constante (mesma
    /// regra do `crypto.timingSafeEqual` do Express, que checa o tamanho antes).
    pub fn matches(&self, provided: &str) -> bool {
        let expected = self.0.as_bytes();
        let actual = provided.as_bytes();
        if expected.len() != actual.len() {
            return false;
        }
        let mut diff = 0_u8;
        for (left, right) in expected.iter().zip(actual) {
            diff |= left ^ right;
        }
        diff == 0
    }
}

impl fmt::Debug for InternalToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("InternalToken(<redacted>)")
    }
}

/// Alvo opcional do evento (envio por sessão/usuário em vez de broadcast).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct RealtimeTarget {
    #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
}

impl RealtimeTarget {
    pub fn session(session_id: impl Into<String>) -> Self {
        Self {
            session_id: Some(session_id.into()),
            username: None,
        }
    }

    pub fn user(username: impl Into<String>) -> Self {
        Self {
            session_id: None,
            username: Some(username.into()),
        }
    }
}

/// Evento entregue ao Express no formato do frame WS
/// (`{type, payload, timestamp}` é montado do outro lado).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RealtimeEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub payload: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<RealtimeTarget>,
}

impl RealtimeEvent {
    pub fn broadcast(event_type: impl Into<String>, payload: Value) -> Self {
        Self {
            event_type: event_type.into(),
            payload,
            target: None,
        }
    }

    pub fn targeted(event_type: impl Into<String>, payload: Value, target: RealtimeTarget) -> Self {
        Self {
            event_type: event_type.into(),
            payload,
            target: Some(target),
        }
    }
}

/// Falhas da ponte (nunca carregam o token).
#[derive(Debug, thiserror::Error)]
pub enum EventBridgeError {
    #[error("token interno inválido")]
    InvalidToken,
    #[error("URL da ponte inválida (exige http:// e alvo loopback)")]
    InvalidUrl,
    #[error("tipo de evento inválido (1-64 caracteres [A-Za-z0-9_.:-])")]
    InvalidEventType,
    #[error("evento excede o limite de {MAX_EVENT_BODY_BYTES} bytes")]
    TooLarge,
    #[error("falha de rede na ponte de eventos: {0}")]
    Io(#[from] std::io::Error),
    #[error("ponte de eventos respondeu {0}")]
    Status(u16),
    #[error("resposta inválida da ponte de eventos")]
    InvalidResponse,
}

/// Cliente HTTP mínimo (HTTP/1.1 sobre TCP) para o endpoint interno.
#[derive(Clone)]
pub struct EventBridge {
    host: String,
    port: u16,
    token: InternalToken,
    timeout: Duration,
}

impl fmt::Debug for EventBridge {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EventBridge")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("token", &self.token)
            .field("timeout", &self.timeout)
            .finish()
    }
}

impl EventBridge {
    pub fn new(
        host: impl Into<String>,
        port: u16,
        token: InternalToken,
        timeout: Duration,
    ) -> Self {
        Self {
            host: host.into(),
            port,
            token,
            timeout: timeout.min(MAX_TIMEOUT),
        }
    }

    /// Lê a configuração do ambiente. Sem token ou sem URL loopback válida a
    /// ponte fica desligada (`None`) com aviso sem segredo.
    pub fn from_env() -> Option<Self> {
        let raw_token = std::env::var("CALMON_INTERNAL_EVENT_TOKEN").ok()?;
        let token = match InternalToken::new(raw_token.trim()) {
            Some(token) => token,
            None => {
                tracing::warn!(
                    "CALMON_INTERNAL_EVENT_TOKEN inválido (vazio, >256 bytes ou com caractere não imprimível); ponte de eventos desligada"
                );
                return None;
            }
        };
        let raw_url = std::env::var("CALMON_EVENT_BRIDGE_URL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                std::env::var("CALMON_EXPRESS_INTERNAL_URL")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
            })?;
        let (host, port) = match parse_loopback_url(&raw_url) {
            Some(target) => target,
            None => {
                tracing::warn!(
                    url = %raw_url,
                    "URL da ponte de eventos inválida (exige http:// e host loopback); ponte desligada"
                );
                return None;
            }
        };
        let timeout = std::env::var("CALMON_EVENT_BRIDGE_TIMEOUT_MS")
            .ok()
            .and_then(|value| value.trim().parse::<u64>().ok())
            .filter(|millis| *millis > 0)
            .map(Duration::from_millis)
            .unwrap_or(DEFAULT_TIMEOUT)
            .min(MAX_TIMEOUT);
        tracing::info!(
            host = %host,
            port,
            timeout_ms = timeout.as_millis() as u64,
            "ponte de eventos Axum → Express configurada"
        );
        Some(Self {
            host,
            port,
            token,
            timeout,
        })
    }

    /// Entrega o evento ao Express. Sucesso só com resposta 2xx.
    pub async fn send(&self, event: &RealtimeEvent) -> Result<(), EventBridgeError> {
        let valid_type = !event.event_type.is_empty()
            && event.event_type.len() <= 64
            && event.event_type.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b':' | b'-')
            });
        if !valid_type {
            return Err(EventBridgeError::InvalidEventType);
        }
        let body = serde_json::to_vec(event).map_err(|_| EventBridgeError::InvalidResponse)?;
        if body.len() > MAX_EVENT_BODY_BYTES {
            return Err(EventBridgeError::TooLarge);
        }
        let request = self.request_head(body.len());
        tokio::time::timeout(self.timeout, self.roundtrip(request, body))
            .await
            .map_err(|_| {
                EventBridgeError::Io(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "timeout da ponte de eventos",
                ))
            })?
    }

    fn request_head(&self, content_length: usize) -> Vec<u8> {
        let authority = if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        };
        format!(
            "POST {INTERNAL_EVENT_PATH} HTTP/1.1\r\n\
             Host: {authority}\r\n\
             Content-Type: application/json\r\n\
             Content-Length: {content_length}\r\n\
             {INTERNAL_EVENT_TOKEN_HEADER}: {token}\r\n\
             Connection: close\r\n\
             \r\n",
            token = self.token.expose()
        )
        .into_bytes()
    }

    async fn roundtrip(&self, request: Vec<u8>, body: Vec<u8>) -> Result<(), EventBridgeError> {
        let mut stream = TcpStream::connect((self.host.as_str(), self.port)).await?;
        stream.write_all(&request).await?;
        stream.write_all(&body).await?;
        stream.flush().await?;

        let mut head = Vec::with_capacity(512);
        let mut chunk = [0_u8; 512];
        while !head.windows(4).any(|window| window == b"\r\n\r\n") {
            let read = stream.read(&mut chunk).await?;
            if read == 0 {
                break;
            }
            head.extend_from_slice(&chunk[..read]);
            if head.len() > MAX_RESPONSE_HEAD_BYTES {
                return Err(EventBridgeError::InvalidResponse);
            }
        }
        let head = String::from_utf8_lossy(&head);
        let status = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .ok_or(EventBridgeError::InvalidResponse)?;
        if !(200..300).contains(&status) {
            return Err(EventBridgeError::Status(status));
        }
        Ok(())
    }
}

/// `http://host[:porta][/...]` com host loopback. `https` não é aceito: o
/// endpoint interno é HTTP no mesmo host e o token não pode sair da máquina.
fn parse_loopback_url(raw: &str) -> Option<(String, u16)> {
    let raw = raw.trim();
    let rest = raw.strip_prefix("http://")?;
    let authority = rest.split('/').next()?.trim();
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() => (host, port.parse::<u16>().ok()?),
        Some(_) => return None,
        None => (authority, 80),
    };
    let host = host
        .trim_matches(|ch| ch == '[' || ch == ']')
        .to_ascii_lowercase();
    let is_loopback = host == "127.0.0.1" || host == "localhost" || host == "::1";
    if !is_loopback || port == 0 {
        return None;
    }
    Some((host, port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::net::TcpListener;

    #[test]
    fn event_serializes_like_the_express_contract() {
        let broadcast = RealtimeEvent::broadcast("mobile_notification", json!({"title": "t"}));
        assert_eq!(
            serde_json::to_value(&broadcast).unwrap(),
            json!({"type": "mobile_notification", "payload": {"title": "t"}})
        );
        let targeted =
            RealtimeEvent::targeted("private_note", json!({"n": 1}), RealtimeTarget::user("ana"));
        assert_eq!(
            serde_json::to_value(&targeted).unwrap(),
            json!({"type": "private_note", "payload": {"n": 1}, "target": {"username": "ana"}})
        );
        let by_session = RealtimeTarget::session("sess-1");
        assert_eq!(
            serde_json::to_value(by_session).unwrap(),
            json!({"sessionId": "sess-1"})
        );
    }

    #[test]
    fn debug_never_leaks_the_token() {
        let token = InternalToken::new("super-secret-token").unwrap();
        let bridge = EventBridge::new("127.0.0.1", 4321, token, DEFAULT_TIMEOUT);
        let debug = format!("{bridge:?}");
        assert!(!debug.contains("super-secret-token"), "{debug}");
        assert!(debug.contains("<redacted>"), "{debug}");
    }

    #[test]
    fn token_matches_only_the_exact_value() {
        let token = InternalToken::new("segredo-interno").unwrap();
        assert!(token.matches("segredo-interno"));
        assert!(!token.matches("segredo-internO"));
        assert!(!token.matches("segredo"));
        assert!(!token.matches(""));
        assert!(!token.matches("segredo-interno "));
    }

    #[test]
    fn token_rejects_empty_whitespace_and_header_injection() {
        assert!(InternalToken::new("").is_none());
        assert!(InternalToken::new("with space").is_none());
        assert!(InternalToken::new("line\r\nbreak").is_none());
        assert!(InternalToken::new("a".repeat(257)).is_none());
        assert!(InternalToken::new("ok-token_123.abc").is_some());
    }

    #[test]
    fn url_must_be_http_and_loopback() {
        assert_eq!(
            parse_loopback_url("http://127.0.0.1:3001"),
            Some(("127.0.0.1".to_owned(), 3001))
        );
        assert_eq!(
            parse_loopback_url("http://localhost/"),
            Some(("localhost".to_owned(), 80))
        );
        assert_eq!(
            parse_loopback_url("http://[::1]:4310/base"),
            Some(("::1".to_owned(), 4310))
        );
        assert_eq!(parse_loopback_url("https://127.0.0.1:3001"), None);
        assert_eq!(parse_loopback_url("http://10.0.0.5:3001"), None);
        assert_eq!(parse_loopback_url("http://user:pw@127.0.0.1:3001"), None);
        assert_eq!(parse_loopback_url("http://127.0.0.1:0"), None);
    }

    /// Sobe um listener que captura a requisição crua e responde `status`.
    async fn fake_express(status: u16) -> (u16, tokio::task::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut buf = [0_u8; 1024];
            let head_len = loop {
                let read = socket.read(&mut buf).await.unwrap();
                if read == 0 {
                    break raw.len();
                }
                raw.extend_from_slice(&buf[..read]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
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
            let reason = if status == 200 { "OK" } else { "Error" };
            socket
                .write_all(format!("HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes())
                .await
                .unwrap();
            socket.flush().await.unwrap();
            raw
        });
        (port, handle)
    }

    #[tokio::test]
    async fn send_posts_the_event_with_the_token_header() {
        let (port, captured) = fake_express(200).await;
        let bridge = EventBridge::new(
            "127.0.0.1",
            port,
            InternalToken::new("test-token").unwrap(),
            Duration::from_millis(500),
        );
        bridge
            .send(&RealtimeEvent::broadcast("probe", json!({"ok": true})))
            .await
            .unwrap();
        let raw = String::from_utf8_lossy(&captured.await.unwrap()).to_string();
        assert!(
            raw.starts_with("POST /internal/realtime/broadcast HTTP/1.1\r\n"),
            "{raw}"
        );
        assert!(
            raw.to_ascii_lowercase()
                .contains("x-calmon-internal-token: test-token"),
            "{raw}"
        );
        assert!(
            raw.contains(r#"{"type":"probe","payload":{"ok":true}}"#),
            "corpo divergente: {raw}"
        );
    }

    #[tokio::test]
    async fn http_error_status_is_reported() {
        let (port, captured) = fake_express(503).await;
        let bridge = EventBridge::new(
            "127.0.0.1",
            port,
            InternalToken::new("test-token").unwrap(),
            Duration::from_millis(500),
        );
        let error = bridge
            .send(&RealtimeEvent::broadcast("probe", json!({})))
            .await
            .unwrap_err();
        assert!(matches!(error, EventBridgeError::Status(503)), "{error:?}");
        assert!(!error.to_string().contains("test-token"));
        let _ = captured.await;
    }

    #[tokio::test]
    async fn closed_port_is_an_io_error() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let bridge = EventBridge::new(
            "127.0.0.1",
            port,
            InternalToken::new("test-token").unwrap(),
            Duration::from_millis(300),
        );
        let error = bridge
            .send(&RealtimeEvent::broadcast("probe", json!({})))
            .await
            .unwrap_err();
        assert!(matches!(error, EventBridgeError::Io(_)), "{error:?}");
    }
}
