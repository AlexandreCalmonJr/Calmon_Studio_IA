//! Protocolo WebSocket RFC 6455 sem dependências: handshake e codec de frames.
//!
//! Origem: o `/ws` do Express (`server.ts:3691-3835`) usa o pacote `ws` 8.x
//! para aceitar clientes autenticados e trocar mensagens de texto JSON
//! (realtime, modo Live, telemetria e control-plane). No frontdoor Axum o `/ws`
//! hoje é só um túnel TCP cru (`frontdoor/ws.rs`); este módulo implementa o
//! protocolo para que o próprio Rust possa aceitar o upgrade e falar WebSocket.
//!
//! Escopo portado:
//! - handshake do upgrade: validação de `Upgrade`, `Connection`,
//!   `Sec-WebSocket-Version: 13` e `Sec-WebSocket-Key`, e cálculo do
//!   `Sec-WebSocket-Accept`;
//! - codec de frames: FIN, opcodes, máscara, tamanhos de 7/16/64 bits;
//! - regras de frames de controle (até 125 bytes, nunca fragmentados);
//! - remontagem de mensagens fragmentadas e validação UTF-8 do texto
//!   (inclusive entre fragmentos);
//! - limites configuráveis de mensagem e de fragmentos;
//! - Close com código validado.
//!
//! Diferenças declaradas:
//! - sem extensões: `RSV` diferente de zero é erro (nada de permessage-deflate);
//! - autenticação, subprotocolos e a resposta HTTP 101 ficam com o chamador,
//!   como o `verifyWebSocketUpgrade`/`handleUpgrade` do Node fazem;
//! - SHA-1 e base64 são implementações mínimas locais (o crate não tem crates de
//!   hash além do SHA-256 do `sha2`); o SHA-1 é usado só no Accept, não como
//!   primitiva de segurança;
//! - comprimentos não mínimos (7/16/64 bits) são rejeitados, como manda o RFC;
//! - a `Sec-WebSocket-Key` é validada por presença/ASCII; os 16 bytes não são
//!   decodificados (o Accept usa o valor cru, como o RFC define);
//! - o modo cliente existe para testes/ferramentas; o frontdoor usa o modo
//!   servidor;
//! - nenhum log de conteúdo: erros carregam só opcode, tamanho e código.

use std::collections::hash_map::RandomState;
use std::fmt;
use std::hash::{BuildHasher, Hasher};
use std::io;

use axum::http::{header, HeaderMap};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// GUID fixo do handshake (RFC 6455 §4.2.2).
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/// Alfabeto base64 padrão (RFC 4648).
const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/// Limite default de fragmentos por mensagem.
const DEFAULT_MAX_FRAGMENTS: usize = 256;

// ---------------------------------------------------------------------------
// Handshake
// ---------------------------------------------------------------------------

/// Valida os headers do upgrade e devolve a `Sec-WebSocket-Key` recebida.
///
/// Confere `Upgrade: websocket`, `Connection: Upgrade` (a lista de tokens é
/// aceita, ex.: `keep-alive, Upgrade`), `Sec-WebSocket-Version: 13` e a
/// presença da `Sec-WebSocket-Key`. O método HTTP (GET) e a autenticação são
/// responsabilidade do chamador.
pub fn validate_upgrade(headers: &HeaderMap) -> Result<String, WsError> {
    if !header_has_token(headers, header::UPGRADE, "websocket") {
        return Err(WsError::InvalidHandshake(
            "header Upgrade ausente ou sem o token websocket".to_owned(),
        ));
    }
    if !header_has_token(headers, header::CONNECTION, "upgrade") {
        return Err(WsError::InvalidHandshake(
            "header Connection ausente ou sem o token Upgrade".to_owned(),
        ));
    }
    let version = headers
        .get(header::SEC_WEBSOCKET_VERSION)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| {
            WsError::InvalidHandshake("header Sec-WebSocket-Version ausente".to_owned())
        })?;
    if version != "13" {
        return Err(WsError::UnsupportedVersion(version.to_owned()));
    }
    let key = headers
        .get(header::SEC_WEBSOCKET_KEY)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .ok_or_else(|| WsError::InvalidHandshake("header Sec-WebSocket-Key ausente".to_owned()))?;
    if !key.bytes().all(|byte| (0x21..=0x7e).contains(&byte)) {
        return Err(WsError::InvalidHandshake(
            "Sec-WebSocket-Key com caracteres inválidos".to_owned(),
        ));
    }
    Ok(key.to_owned())
}

/// Valor de `Sec-WebSocket-Accept` para o handshake (valida os headers antes).
pub fn handshake_response(headers: &HeaderMap) -> Result<String, WsError> {
    let key = validate_upgrade(headers)?;
    Ok(websocket_accept(&key))
}

/// `base64(SHA1(key + GUID))`, o Accept exigido pelo RFC 6455 §4.2.2.
fn websocket_accept(key: &str) -> String {
    let mut input = Vec::with_capacity(key.len() + WS_GUID.len());
    input.extend_from_slice(key.as_bytes());
    input.extend_from_slice(WS_GUID.as_bytes());
    base64_encode(&sha1(&input))
}

/// Um header pode aparecer repetido e conter uma lista separada por vírgulas.
fn header_has_token(headers: &HeaderMap, name: header::HeaderName, token: &str) -> bool {
    headers
        .get_all(name)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|part| part.trim().eq_ignore_ascii_case(token))
}

// ---------------------------------------------------------------------------
// SHA-1 e base64 mínimos (só para o handshake)
// ---------------------------------------------------------------------------

/// SHA-1 (FIPS 180-1). Usado exclusivamente no cálculo do Accept do handshake.
fn sha1(data: &[u8]) -> [u8; 20] {
    let mut state: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);

    // Padding: 0x80, zeros até 56 mod 64 e o tamanho em bits big-endian.
    let mut message = Vec::with_capacity(data.len() + 72);
    message.extend_from_slice(data);
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());

    for block in message.chunks_exact(64) {
        let mut words = [0u32; 80];
        for (index, word) in words.iter_mut().take(16).enumerate() {
            let start = index * 4;
            *word = u32::from_be_bytes([
                block[start],
                block[start + 1],
                block[start + 2],
                block[start + 3],
            ]);
        }
        for index in 16..80 {
            words[index] =
                (words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16])
                    .rotate_left(1);
        }

        let [mut a, mut b, mut c, mut d, mut e] = state;
        for (index, word) in words.iter().enumerate() {
            let (f, k) = match index {
                0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
    }

    let mut digest = [0u8; 20];
    for (index, word) in state.iter().enumerate() {
        digest[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

/// Base64 padrão (RFC 4648) com padding `=`.
fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        out.push(BASE64_ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            BASE64_ALPHABET[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_ALPHABET[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

// ---------------------------------------------------------------------------
// Tipos do protocolo
// ---------------------------------------------------------------------------

/// Opcode de frame (RFC 6455 §5.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpCode {
    Continuation,
    Text,
    Binary,
    Close,
    Ping,
    Pong,
}

impl OpCode {
    /// Converte o nibble de opcode; valores reservados viram erro.
    pub fn from_u8(byte: u8) -> Result<Self, WsError> {
        match byte {
            0x0 => Ok(Self::Continuation),
            0x1 => Ok(Self::Text),
            0x2 => Ok(Self::Binary),
            0x8 => Ok(Self::Close),
            0x9 => Ok(Self::Ping),
            0xA => Ok(Self::Pong),
            other => Err(WsError::InvalidOpcode(other)),
        }
    }

    pub fn as_u8(self) -> u8 {
        match self {
            Self::Continuation => 0x0,
            Self::Text => 0x1,
            Self::Binary => 0x2,
            Self::Close => 0x8,
            Self::Ping => 0x9,
            Self::Pong => 0xA,
        }
    }

    /// Frames de controle não carregam dados de mensagem.
    pub fn is_control(self) -> bool {
        matches!(self, Self::Close | Self::Ping | Self::Pong)
    }

    pub fn is_data(self) -> bool {
        !self.is_control()
    }
}

/// Um frame WebSocket já decodificado (payload sem máscara).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsFrame {
    pub fin: bool,
    pub opcode: OpCode,
    pub payload: Vec<u8>,
}

impl WsFrame {
    pub fn new(fin: bool, opcode: OpCode, payload: impl Into<Vec<u8>>) -> Self {
        Self {
            fin,
            opcode,
            payload: payload.into(),
        }
    }

    pub fn text(text: &str) -> Self {
        Self::new(true, OpCode::Text, text.as_bytes().to_vec())
    }

    pub fn binary(data: impl Into<Vec<u8>>) -> Self {
        Self::new(true, OpCode::Binary, data)
    }

    pub fn ping(payload: impl Into<Vec<u8>>) -> Self {
        Self::new(true, OpCode::Ping, payload)
    }

    pub fn pong(payload: impl Into<Vec<u8>>) -> Self {
        Self::new(true, OpCode::Pong, payload)
    }

    /// Close com código (e razão) opcionais. Payload vazio quando `code` é
    /// `None`; a razão só acompanha um código e é limitada a 123 bytes.
    pub fn close(code: Option<CloseCode>, reason: &str) -> Self {
        let mut payload = Vec::new();
        if let Some(code) = code {
            payload.extend_from_slice(&code.as_u16().to_be_bytes());
            payload.extend_from_slice(reason.as_bytes());
        }
        Self {
            fin: true,
            opcode: OpCode::Close,
            payload,
        }
    }
}

/// Código de Close validado (RFC 6455 §7.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CloseCode(u16);

impl CloseCode {
    pub const NORMAL: Self = Self(1000);
    pub const GOING_AWAY: Self = Self(1001);
    pub const PROTOCOL_ERROR: Self = Self(1002);
    pub const UNSUPPORTED_DATA: Self = Self(1003);
    pub const INVALID_PAYLOAD: Self = Self(1007);
    pub const POLICY_VIOLATION: Self = Self(1008);
    pub const MESSAGE_TOO_BIG: Self = Self(1009);
    pub const MANDATORY_EXTENSION: Self = Self(1010);
    pub const INTERNAL_ERROR: Self = Self(1011);
    pub const RESTART: Self = Self(1012);
    pub const TRY_AGAIN_LATER: Self = Self(1013);
    pub const BAD_GATEWAY: Self = Self(1014);

    /// Valida o código: 1000-1014 exceto 1004/1005/1006, e 3000-4999
    /// (mesma faixa aceita pelo `ws` do Node).
    pub fn new(code: u16) -> Result<Self, WsError> {
        if Self::is_valid(code) {
            Ok(Self(code))
        } else {
            Err(WsError::InvalidCloseCode(code))
        }
    }

    pub fn is_valid(code: u16) -> bool {
        matches!(code, 1000..=1003 | 1007..=1014 | 3000..=4999)
    }

    pub fn as_u16(self) -> u16 {
        self.0
    }
}

/// Evento de leitura do codec: dados de mensagem ou frame de controle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsEvent {
    Text(String),
    Binary(Vec<u8>),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    /// Close recebido; `None` quando o payload veio vazio.
    Close(Option<CloseCode>),
}

/// Mensagem de dados entregue por `WsServerConnection::recv`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsMessage {
    Text(String),
    Binary(Vec<u8>),
}

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

/// Falhas do handshake, do codec ou da conexão WebSocket.
#[derive(Debug)]
pub enum WsError {
    /// Header obrigatório ausente ou com valor inválido.
    InvalidHandshake(String),
    /// `Sec-WebSocket-Version` diferente de 13.
    UnsupportedVersion(String),
    /// EOF antes do fim do header/payload.
    TruncatedFrame,
    /// Bits RSV setados sem extensão negociada.
    ReservedBitsSet(u8),
    /// Opcode reservado/desconhecido.
    InvalidOpcode(u8),
    /// Frame de controle com payload acima de 125 bytes.
    ControlFrameTooLarge(usize),
    /// Frame de controle fragmentado (FIN=0).
    FragmentedControlFrame,
    /// Máscara ausente do cliente ou presente no servidor.
    MaskMismatch,
    /// Mensagem acima do limite configurado.
    MessageTooLarge { limit: usize },
    /// Fragmentos acima do limite configurado.
    TooManyFragments { limit: usize },
    /// Texto inválido em UTF-8 (frame único ou fragmentos concatenados).
    InvalidUtf8,
    /// Close com 1 byte de payload ou razão não UTF-8.
    InvalidClosePayload,
    /// Código de Close reservado/fora das faixas permitidas.
    InvalidCloseCode(u16),
    /// Continuação sem mensagem fragmentada em andamento.
    UnexpectedContinuation,
    /// Nova mensagem de dados antes de terminar a fragmentada.
    UnexpectedDataFrame,
    /// Comprimento codificado de forma não mínima ou com o bit 63 setado.
    InvalidLengthEncoding,
    /// Operação depois do Close.
    Closed,
    /// Falha de I/O no stream.
    Io(io::Error),
}

impl fmt::Display for WsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WsError::InvalidHandshake(reason) => {
                write!(f, "handshake WebSocket inválido: {reason}")
            }
            WsError::UnsupportedVersion(version) => {
                write!(f, "versão WebSocket não suportada: {version}")
            }
            WsError::TruncatedFrame => write!(f, "frame WebSocket truncado"),
            WsError::ReservedBitsSet(bits) => {
                write!(f, "bits RSV setados sem extensão: 0x{bits:02x}")
            }
            WsError::InvalidOpcode(opcode) => {
                write!(f, "opcode WebSocket inválido: 0x{opcode:x}")
            }
            WsError::ControlFrameTooLarge(len) => {
                write!(f, "frame de controle com {len} bytes (máximo 125)")
            }
            WsError::FragmentedControlFrame => {
                write!(f, "frame de controle fragmentado (FIN=0)")
            }
            WsError::MaskMismatch => write!(f, "máscara no lado errado do protocolo"),
            WsError::MessageTooLarge { limit } => {
                write!(f, "mensagem excede o limite de {limit} bytes")
            }
            WsError::TooManyFragments { limit } => {
                write!(f, "mensagem excede o limite de {limit} fragmentos")
            }
            WsError::InvalidUtf8 => write!(f, "texto WebSocket inválido em UTF-8"),
            WsError::InvalidClosePayload => write!(f, "payload de Close inválido"),
            WsError::InvalidCloseCode(code) => {
                write!(f, "código de Close inválido: {code}")
            }
            WsError::UnexpectedContinuation => {
                write!(f, "frame de continuação sem mensagem fragmentada")
            }
            WsError::UnexpectedDataFrame => {
                write!(f, "nova mensagem de dados antes de terminar a fragmentada")
            }
            WsError::InvalidLengthEncoding => {
                write!(f, "comprimento de frame não minimal ou reservado")
            }
            WsError::Closed => write!(f, "conexão WebSocket fechada"),
            WsError::Io(err) => write!(f, "falha de I/O no WebSocket: {err}"),
        }
    }
}

impl std::error::Error for WsError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            WsError::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<io::Error> for WsError {
    fn from(err: io::Error) -> Self {
        WsError::Io(err)
    }
}

// ---------------------------------------------------------------------------
// Codec de frames
// ---------------------------------------------------------------------------

/// Lado do protocolo: define a máscara exigida na leitura e aplicada na
/// escrita (cliente mascara, servidor nunca).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    Server,
    Client,
}

/// Mensagem fragmentada em andamento.
#[derive(Debug)]
struct FragmentedMessage {
    /// Opcode da mensagem original (Text ou Binary).
    opcode: OpCode,
    /// Total de frames já vistos (inicial + continuações).
    frames: usize,
    data: Vec<u8>,
}

/// Codec de frames WebSocket sobre um stream assíncrono.
///
/// `WsCodec::new(max)` é o lado servidor: frames recebidos precisam estar
/// mascarados e os enviados saem sem máscara. `WsCodec::client(max)` é o lado
/// cliente (testes/ferramentas). O codec guarda só o estado da mensagem
/// fragmentada em andamento; não há estado global.
pub struct WsCodec {
    role: Role,
    max_message_bytes: usize,
    max_fragments: usize,
    fragmented: Option<FragmentedMessage>,
    mask_seed: RandomState,
    mask_counter: u32,
}

impl WsCodec {
    /// Codec do lado servidor com limite de mensagem em bytes.
    pub fn new(max_message_bytes: usize) -> Self {
        Self::with_role(Role::Server, max_message_bytes)
    }

    /// Codec do lado cliente (frames enviados mascarados, recebidos sem
    /// máscara). Usado em testes e ferramentas.
    pub fn client(max_message_bytes: usize) -> Self {
        Self::with_role(Role::Client, max_message_bytes)
    }

    fn with_role(role: Role, max_message_bytes: usize) -> Self {
        Self {
            role,
            max_message_bytes,
            max_fragments: DEFAULT_MAX_FRAGMENTS,
            fragmented: None,
            mask_seed: RandomState::new(),
            mask_counter: 0,
        }
    }

    /// Ajusta o limite de fragmentos por mensagem (default 256).
    pub fn with_max_fragments(mut self, max_fragments: usize) -> Self {
        self.max_fragments = max_fragments.max(1);
        self
    }

    /// Lê e valida um frame (sem remontar mensagens).
    pub async fn read_frame<S>(&mut self, stream: &mut S) -> Result<WsFrame, WsError>
    where
        S: AsyncRead + Unpin,
    {
        let mut header = [0u8; 2];
        read_exact(stream, &mut header).await?;

        let fin = header[0] & 0x80 != 0;
        let rsv = header[0] & 0x70;
        let opcode = OpCode::from_u8(header[0] & 0x0f)?;
        if rsv != 0 {
            return Err(WsError::ReservedBitsSet(rsv));
        }

        let masked = header[1] & 0x80 != 0;
        let len7 = header[1] & 0x7f;
        let payload_len: u64 = match len7 {
            126 => {
                let mut ext = [0u8; 2];
                read_exact(stream, &mut ext).await?;
                let len = u16::from_be_bytes(ext) as u64;
                if len < 126 {
                    return Err(WsError::InvalidLengthEncoding);
                }
                len
            }
            127 => {
                let mut ext = [0u8; 8];
                read_exact(stream, &mut ext).await?;
                let len = u64::from_be_bytes(ext);
                if len <= u16::MAX as u64 || len & (1 << 63) != 0 {
                    return Err(WsError::InvalidLengthEncoding);
                }
                len
            }
            len => len as u64,
        };

        if opcode.is_control() {
            if !fin {
                return Err(WsError::FragmentedControlFrame);
            }
            if payload_len > 125 {
                return Err(WsError::ControlFrameTooLarge(payload_len as usize));
            }
        }

        match self.role {
            Role::Server if !masked => return Err(WsError::MaskMismatch),
            Role::Client if masked => return Err(WsError::MaskMismatch),
            _ => {}
        }

        let payload_len = usize::try_from(payload_len).map_err(|_| WsError::MessageTooLarge {
            limit: self.max_message_bytes,
        })?;
        if opcode.is_data() && payload_len > self.max_message_bytes {
            return Err(WsError::MessageTooLarge {
                limit: self.max_message_bytes,
            });
        }

        let mask_key = if masked {
            let mut key = [0u8; 4];
            read_exact(stream, &mut key).await?;
            Some(key)
        } else {
            None
        };

        let mut payload = Vec::new();
        payload
            .try_reserve_exact(payload_len)
            .map_err(|_| WsError::MessageTooLarge {
                limit: self.max_message_bytes,
            })?;
        payload.resize(payload_len, 0);
        read_exact(stream, &mut payload).await?;
        if let Some(key) = mask_key {
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= key[index & 3];
            }
        }

        let frame = WsFrame {
            fin,
            opcode,
            payload,
        };
        if frame.opcode == OpCode::Close {
            parse_close_payload(&frame.payload)?;
        }
        Ok(frame)
    }

    /// Escreve um frame já validado (controle pequeno e não fragmentado,
    /// close com payload válido).
    pub async fn write_frame<S>(&mut self, stream: &mut S, frame: &WsFrame) -> Result<(), WsError>
    where
        S: AsyncWrite + Unpin,
    {
        if frame.opcode.is_control() {
            if !frame.fin {
                return Err(WsError::FragmentedControlFrame);
            }
            if frame.payload.len() > 125 {
                return Err(WsError::ControlFrameTooLarge(frame.payload.len()));
            }
        }
        if frame.opcode == OpCode::Text && frame.fin {
            std::str::from_utf8(&frame.payload).map_err(|_| WsError::InvalidUtf8)?;
        }
        if frame.opcode == OpCode::Close {
            parse_close_payload(&frame.payload)?;
        }

        let masked = self.role == Role::Client;
        let len = frame.payload.len();
        let mut head = Vec::with_capacity(14);
        head.push((if frame.fin { 0x80 } else { 0 }) | frame.opcode.as_u8());
        let mask_bit = if masked { 0x80 } else { 0 };
        if len <= 125 {
            head.push(mask_bit | len as u8);
        } else if len <= u16::MAX as usize {
            head.push(mask_bit | 126);
            head.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            head.push(mask_bit | 127);
            head.extend_from_slice(&(len as u64).to_be_bytes());
        }

        if masked {
            let key = self.next_mask();
            head.extend_from_slice(&key);
            stream.write_all(&head).await?;
            let masked_payload: Vec<u8> = frame
                .payload
                .iter()
                .enumerate()
                .map(|(index, byte)| byte ^ key[index & 3])
                .collect();
            stream.write_all(&masked_payload).await?;
        } else {
            stream.write_all(&head).await?;
            stream.write_all(&frame.payload).await?;
        }
        stream.flush().await?;
        Ok(())
    }

    /// Atalho para um frame de texto completo.
    pub async fn write_text<S>(&mut self, stream: &mut S, text: &str) -> Result<(), WsError>
    where
        S: AsyncWrite + Unpin,
    {
        self.write_frame(stream, &WsFrame::text(text)).await
    }

    /// Atalho para um frame de Close com código (sem razão).
    pub async fn write_close<S>(
        &mut self,
        stream: &mut S,
        code: CloseCode,
    ) -> Result<(), WsError>
    where
        S: AsyncWrite + Unpin,
    {
        self.write_frame(stream, &WsFrame::close(Some(code), "")).await
    }

    /// Lê o próximo evento, remontando fragmentos e validando o UTF-8 do texto
    /// no fim da mensagem (inclusive quando um caractere é cortado entre
    /// fragmentos). Frames de controle podem aparecer no meio da mensagem.
    pub async fn read_event<S>(&mut self, stream: &mut S) -> Result<WsEvent, WsError>
    where
        S: AsyncRead + Unpin,
    {
        loop {
            let frame = self.read_frame(stream).await?;
            match frame.opcode {
                OpCode::Ping => return Ok(WsEvent::Ping(frame.payload)),
                OpCode::Pong => return Ok(WsEvent::Pong(frame.payload)),
                OpCode::Close => {
                    let code = parse_close_payload(&frame.payload)?;
                    self.fragmented = None;
                    return Ok(WsEvent::Close(code));
                }
                OpCode::Text | OpCode::Binary => {
                    if self.fragmented.is_some() {
                        return Err(WsError::UnexpectedDataFrame);
                    }
                    if frame.fin {
                        return complete_message(frame.opcode, frame.payload);
                    }
                    self.fragmented = Some(FragmentedMessage {
                        opcode: frame.opcode,
                        frames: 1,
                        data: frame.payload,
                    });
                }
                OpCode::Continuation => {
                    let Some(state) = self.fragmented.as_mut() else {
                        return Err(WsError::UnexpectedContinuation);
                    };
                    state.frames += 1;
                    if state.frames > self.max_fragments {
                        return Err(WsError::TooManyFragments {
                            limit: self.max_fragments,
                        });
                    }
                    let total = state.data.len().saturating_add(frame.payload.len());
                    if total > self.max_message_bytes {
                        return Err(WsError::MessageTooLarge {
                            limit: self.max_message_bytes,
                        });
                    }
                    state.data.extend_from_slice(&frame.payload);
                    if frame.fin {
                        let state = self
                            .fragmented
                            .take()
                            .expect("fragmentação em andamento foi verificada");
                        return complete_message(state.opcode, state.data);
                    }
                }
            }
        }
    }

    /// Próxima chave de máscara do lado cliente (derivada de `RandomState`).
    fn next_mask(&mut self) -> [u8; 4] {
        self.mask_counter = self.mask_counter.wrapping_add(1);
        let mut hasher = self.mask_seed.build_hasher();
        hasher.write_u32(self.mask_counter);
        (hasher.finish() as u32).to_be_bytes()
    }
}

/// Fecha a mensagem remontada validando o UTF-8 quando é texto.
fn complete_message(opcode: OpCode, payload: Vec<u8>) -> Result<WsEvent, WsError> {
    match opcode {
        OpCode::Text => {
            let text = String::from_utf8(payload).map_err(|_| WsError::InvalidUtf8)?;
            Ok(WsEvent::Text(text))
        }
        OpCode::Binary => Ok(WsEvent::Binary(payload)),
        _ => Err(WsError::UnexpectedDataFrame),
    }
}

/// Valida o payload de Close: vazio, ou código válido + razão UTF-8.
fn parse_close_payload(payload: &[u8]) -> Result<Option<CloseCode>, WsError> {
    match payload.len() {
        0 => Ok(None),
        1 => Err(WsError::InvalidClosePayload),
        _ => {
            let code = u16::from_be_bytes([payload[0], payload[1]]);
            let code = CloseCode::new(code)?;
            std::str::from_utf8(&payload[2..]).map_err(|_| WsError::InvalidClosePayload)?;
            Ok(Some(code))
        }
    }
}

/// `read_exact` do tokio com EOF mapeado para `TruncatedFrame`.
async fn read_exact<S>(stream: &mut S, buffer: &mut [u8]) -> Result<(), WsError>
where
    S: AsyncRead + Unpin,
{
    match stream.read_exact(buffer).await {
        Ok(_) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => Err(WsError::TruncatedFrame),
        Err(err) => Err(WsError::Io(err)),
    }
}

// ---------------------------------------------------------------------------
// Conexão de servidor
// ---------------------------------------------------------------------------

/// Conexão WebSocket do lado servidor sobre um stream já "upgraded".
///
/// `recv` trata Ping/Pong/Close automaticamente (responde Pong e ecoa Close);
/// só mensagens de dados chegam ao chamador. `send_text`/`send_binary`/`close`
/// escrevem sempre sem máscara.
pub struct WsServerConnection<S> {
    stream: S,
    codec: WsCodec,
    close_sent: bool,
    closed: bool,
}

impl<S> WsServerConnection<S>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    pub fn new(stream: S, max_message_bytes: usize) -> Self {
        Self::with_codec(stream, WsCodec::new(max_message_bytes))
    }

    pub fn with_codec(stream: S, codec: WsCodec) -> Self {
        Self {
            stream,
            codec,
            close_sent: false,
            closed: false,
        }
    }

    /// `true` depois de Close recebido (ou enviado e recebido).
    pub fn is_closed(&self) -> bool {
        self.closed
    }

    /// Próxima mensagem de dados. `Ok(None)` quando o par enviou Close: o eco
    /// já foi escrito e a conexão não deve mais ser usada.
    pub async fn recv(&mut self) -> Result<Option<WsMessage>, WsError> {
        if self.closed {
            return Ok(None);
        }
        loop {
            match self.codec.read_event(&mut self.stream).await? {
                WsEvent::Ping(payload) => {
                    self.codec
                        .write_frame(&mut self.stream, &WsFrame::pong(payload))
                        .await?;
                }
                WsEvent::Pong(_) => {}
                WsEvent::Close(code) => {
                    if !self.close_sent {
                        // Eco do Close com o mesmo código; falha de escrita
                        // significa que o par já encerrou o TCP.
                        let echo = WsFrame::close(code, "");
                        let _ = self.codec.write_frame(&mut self.stream, &echo).await;
                        self.close_sent = true;
                    }
                    self.closed = true;
                    return Ok(None);
                }
                WsEvent::Text(text) => return Ok(Some(WsMessage::Text(text))),
                WsEvent::Binary(data) => return Ok(Some(WsMessage::Binary(data))),
            }
        }
    }

    pub async fn send_text(&mut self, text: &str) -> Result<(), WsError> {
        self.ensure_open()?;
        self.codec.write_text(&mut self.stream, text).await
    }

    pub async fn send_binary(&mut self, data: &[u8]) -> Result<(), WsError> {
        self.ensure_open()?;
        self.codec
            .write_frame(&mut self.stream, &WsFrame::binary(data.to_vec()))
            .await
    }

    pub async fn ping(&mut self, payload: &[u8]) -> Result<(), WsError> {
        self.ensure_open()?;
        self.codec
            .write_frame(&mut self.stream, &WsFrame::ping(payload.to_vec()))
            .await
    }

    /// Envia Close (uma vez). Não espera o Close do par; `recv` continua
    /// disponível para ler a resposta.
    pub async fn close(&mut self, code: CloseCode) -> Result<(), WsError> {
        if self.close_sent {
            return Ok(());
        }
        self.codec.write_close(&mut self.stream, code).await?;
        self.close_sent = true;
        Ok(())
    }

    fn ensure_open(&self) -> Result<(), WsError> {
        if self.closed || self.close_sent {
            Err(WsError::Closed)
        } else {
            Ok(())
        }
    }
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    use axum::http::{HeaderName, HeaderValue};
    use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};
    use tokio::net::{TcpListener, TcpStream};

    /// Máscara fixa dos testes (o valor não importa para o protocolo).
    const TEST_MASK: [u8; 4] = [0x37, 0xfa, 0x21, 0x3d];

    fn hex(bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            out.push_str(&format!("{byte:02x}"));
        }
        out
    }

    fn upgrade_headers(key: &str, version: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
        headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
        headers.insert(
            header::SEC_WEBSOCKET_VERSION,
            HeaderValue::from_str(version).unwrap(),
        );
        headers.insert(
            header::SEC_WEBSOCKET_KEY,
            HeaderValue::from_str(key).unwrap(),
        );
        headers
    }

    /// Par conectado de streams em memória (limite grande para não bloquear).
    fn duplex_pair() -> (DuplexStream, DuplexStream) {
        duplex(1 << 20)
    }

    /// Codificadores cliente/servidor ligados por um par de streams.
    fn codec_pair(max: usize) -> (WsCodec, DuplexStream, WsCodec, DuplexStream) {
        let (client_io, server_io) = duplex_pair();
        (WsCodec::client(max), client_io, WsCodec::new(max), server_io)
    }

    /// Frame cru, com RSV/opcode/máscara arbitrários, para casos inválidos.
    fn raw_frame(
        fin: bool,
        rsv: u8,
        opcode: u8,
        payload: &[u8],
        mask: Option<[u8; 4]>,
    ) -> Vec<u8> {
        let mut out = Vec::new();
        out.push((if fin { 0x80 } else { 0 }) | rsv | opcode);
        let len = payload.len();
        let mask_bit = if mask.is_some() { 0x80 } else { 0 };
        if len <= 125 {
            out.push(mask_bit | len as u8);
        } else if len <= u16::MAX as usize {
            out.push(mask_bit | 126);
            out.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            out.push(mask_bit | 127);
            out.extend_from_slice(&(len as u64).to_be_bytes());
        }
        match mask {
            Some(key) => {
                out.extend_from_slice(&key);
                out.extend(
                    payload
                        .iter()
                        .enumerate()
                        .map(|(index, byte)| byte ^ key[index & 3]),
                );
            }
            None => out.extend_from_slice(payload),
        }
        out
    }

    /// Alimenta um codec servidor com um frame cru e devolve o resultado.
    async fn read_raw(raw: Vec<u8>) -> Result<WsFrame, WsError> {
        let (mut wire, mut peer) = duplex_pair();
        let mut codec = WsCodec::new(1024);
        wire.write_all(&raw).await.unwrap();
        codec.read_frame(&mut peer).await
    }

    // -- SHA-1/base64/handshake ------------------------------------------------

    #[test]
    fn sha1_known_vectors() {
        assert_eq!(hex(&sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(
            hex(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        // Exatamente 56 bytes: fronteira do padding (0x80 + tamanho num bloco).
        assert_eq!(
            hex(&sha1(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            )),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        assert_eq!(
            hex(&sha1(b"The quick brown fox jumps over the lazy dog")),
            "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12"
        );
    }

    #[test]
    fn base64_known_vectors() {
        // Vetores do RFC 4648 §10.
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn handshake_rfc6455_example() {
        // Exemplo do RFC 6455 §1.3.
        let headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "13");
        assert_eq!(
            validate_upgrade(&headers).unwrap(),
            "dGhlIHNhbXBsZSBub25jZQ=="
        );
        assert_eq!(
            handshake_response(&headers).unwrap(),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn handshake_accepts_token_lists_and_case_insensitive_values() {
        let mut headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "13");
        headers.insert(
            header::CONNECTION,
            HeaderValue::from_static("keep-alive, Upgrade"),
        );
        headers.insert(header::UPGRADE, HeaderValue::from_static("WebSocket"));
        assert_eq!(
            handshake_response(&headers).unwrap(),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn handshake_rejects_invalid_headers() {
        let mut headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "13");
        headers.remove(header::UPGRADE);
        assert!(matches!(
            validate_upgrade(&headers),
            Err(WsError::InvalidHandshake(_))
        ));

        let mut headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "13");
        headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
        assert!(matches!(
            validate_upgrade(&headers),
            Err(WsError::InvalidHandshake(_))
        ));

        let headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "8");
        assert!(matches!(
            validate_upgrade(&headers),
            Err(WsError::UnsupportedVersion(version)) if version == "8"
        ));

        let mut headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "13");
        headers.remove(header::SEC_WEBSOCKET_VERSION);
        assert!(matches!(
            validate_upgrade(&headers),
            Err(WsError::InvalidHandshake(_))
        ));

        let mut headers = upgrade_headers("dGhlIHNhbXBsZSBub25jZQ==", "13");
        headers.remove(header::SEC_WEBSOCKET_KEY);
        assert!(matches!(
            validate_upgrade(&headers),
            Err(WsError::InvalidHandshake(_))
        ));
    }

    // -- Frames: ida e volta ---------------------------------------------------

    #[tokio::test]
    async fn frames_roundtrip_between_client_and_server() {
        let (mut client, mut client_io, mut server, mut server_io) = codec_pair(1024);

        client.write_text(&mut client_io, "olá").await.unwrap();
        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Text("olá".into())
        );

        client
            .write_frame(&mut client_io, &WsFrame::binary(vec![0, 1, 2, 255]))
            .await
            .unwrap();
        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Binary(vec![0, 1, 2, 255])
        );

        client
            .write_frame(&mut client_io, &WsFrame::ping(b"hb".to_vec()))
            .await
            .unwrap();
        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Ping(b"hb".to_vec())
        );

        server
            .write_frame(&mut server_io, &WsFrame::pong(b"hb".to_vec()))
            .await
            .unwrap();
        assert_eq!(
            client.read_event(&mut client_io).await.unwrap(),
            WsEvent::Pong(b"hb".to_vec())
        );

        client
            .write_frame(
                &mut client_io,
                &WsFrame::close(Some(CloseCode::NORMAL), "tchau"),
            )
            .await
            .unwrap();
        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Close(Some(CloseCode::NORMAL))
        );

        server
            .write_close(&mut server_io, CloseCode::GOING_AWAY)
            .await
            .unwrap();
        assert_eq!(
            client.read_event(&mut client_io).await.unwrap(),
            WsEvent::Close(Some(CloseCode::GOING_AWAY))
        );
    }

    #[tokio::test]
    async fn server_rejects_unmasked_client_frame() {
        let (mut wire, mut peer) = duplex_pair();
        let mut server = WsCodec::new(1024);
        wire.write_all(&raw_frame(true, 0, 0x1, b"hi", None))
            .await
            .unwrap();
        assert!(matches!(
            server.read_frame(&mut peer).await,
            Err(WsError::MaskMismatch)
        ));
    }

    #[tokio::test]
    async fn client_rejects_masked_server_frame() {
        let (mut wire, mut peer) = duplex_pair();
        let mut client = WsCodec::client(1024);
        wire.write_all(&raw_frame(true, 0, 0x1, b"hi", Some(TEST_MASK)))
            .await
            .unwrap();
        assert!(matches!(
            client.read_frame(&mut peer).await,
            Err(WsError::MaskMismatch)
        ));
    }

    #[tokio::test]
    async fn client_frames_are_masked_on_the_wire() {
        let (mut client, mut client_io, mut server, mut server_io) = codec_pair(1024);

        // Primeiro frame inspecionado no fio cru.
        client.write_text(&mut client_io, "oi").await.unwrap();
        let mut raw = [0u8; 2];
        server_io.read_exact(&mut raw).await.unwrap();
        assert_eq!(raw[0], 0x81);
        assert_eq!(raw[1] & 0x80, 0x80, "frame do cliente precisa da máscara");
        let mut rest = [0u8; 6]; // máscara (4) + payload (2)
        server_io.read_exact(&mut rest).await.unwrap();
        let key = [rest[0], rest[1], rest[2], rest[3]];
        let decoded: Vec<u8> = rest[4..]
            .iter()
            .enumerate()
            .map(|(index, byte)| byte ^ key[index & 3])
            .collect();
        assert_eq!(&decoded, b"oi");

        // Segundo frame igual, agora lido pelo codec servidor.
        client.write_text(&mut client_io, "oi").await.unwrap();
        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Text("oi".into())
        );
    }

    #[tokio::test]
    async fn server_frames_are_never_masked() {
        let (mut server_io, mut client_io) = duplex_pair();
        let mut server = WsCodec::new(1024);
        server.write_text(&mut server_io, "oi").await.unwrap();

        let mut raw = [0u8; 4];
        client_io.read_exact(&mut raw).await.unwrap();
        assert_eq!(raw, [0x81, 0x02, b'o', b'i']);
        assert_eq!(raw[1] & 0x80, 0, "frame do servidor nunca leva máscara");
    }

    // -- Fragmentação ----------------------------------------------------------

    #[tokio::test]
    async fn fragmented_text_is_reassembled_with_interleaved_ping() {
        let (mut client, mut client_io, mut server, mut server_io) = codec_pair(1024);

        // "café ok" com o é (0xC3 0xA9) cortado entre fragmentos.
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(false, OpCode::Text, b"caf\xc3".to_vec()),
            )
            .await
            .unwrap();
        client
            .write_frame(&mut client_io, &WsFrame::ping(b"hb".to_vec()))
            .await
            .unwrap();
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(false, OpCode::Continuation, b"\xa9 ".to_vec()),
            )
            .await
            .unwrap();
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(true, OpCode::Continuation, b"ok".to_vec()),
            )
            .await
            .unwrap();

        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Ping(b"hb".to_vec())
        );
        assert_eq!(
            server.read_event(&mut server_io).await.unwrap(),
            WsEvent::Text("café ok".into())
        );
    }

    #[tokio::test]
    async fn fragmented_text_with_invalid_utf8_is_rejected() {
        let (mut client, mut client_io, mut server, mut server_io) = codec_pair(1024);
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(false, OpCode::Text, vec![0xc3]),
            )
            .await
            .unwrap();
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(true, OpCode::Continuation, vec![0x28]),
            )
            .await
            .unwrap();
        assert!(matches!(
            server.read_event(&mut server_io).await,
            Err(WsError::InvalidUtf8)
        ));
    }

    #[tokio::test]
    async fn continuation_without_start_is_rejected() {
        let (mut client, mut client_io, mut server, mut server_io) = codec_pair(1024);
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(true, OpCode::Continuation, b"x".to_vec()),
            )
            .await
            .unwrap();
        assert!(matches!(
            server.read_event(&mut server_io).await,
            Err(WsError::UnexpectedContinuation)
        ));
    }

    #[tokio::test]
    async fn new_data_frame_during_fragmentation_is_rejected() {
        let (mut client, mut client_io, mut server, mut server_io) = codec_pair(1024);
        client
            .write_frame(
                &mut client_io,
                &WsFrame::new(false, OpCode::Text, b"a".to_vec()),
            )
            .await
            .unwrap();
        client
            .write_frame(&mut client_io, &WsFrame::text("b"))
            .await
            .unwrap();
        assert!(matches!(
            server.read_event(&mut server_io).await,
            Err(WsError::UnexpectedDataFrame)
        ));
    }

    #[tokio::test]
    async fn too_many_fragments_is_rejected() {
        let (mut wire, mut peer) = duplex_pair();
        let mut server = WsCodec::new(1024).with_max_fragments(2);
        wire.write_all(&raw_frame(false, 0, 0x1, b"a", Some(TEST_MASK)))
            .await
            .unwrap();
        wire.write_all(&raw_frame(false, 0, 0x0, b"b", Some(TEST_MASK)))
            .await
            .unwrap();
        wire.write_all(&raw_frame(true, 0, 0x0, b"c", Some(TEST_MASK)))
            .await
            .unwrap();
        assert!(matches!(
            server.read_event(&mut peer).await,
            Err(WsError::TooManyFragments { limit: 2 })
        ));
    }

    // -- Violações de protocolo ------------------------------------------------

    #[tokio::test]
    async fn oversized_control_frame_is_rejected() {
        let payload = vec![0u8; 126];
        let result = read_raw(raw_frame(true, 0, 0x9, &payload, Some(TEST_MASK))).await;
        assert!(matches!(
            result,
            Err(WsError::ControlFrameTooLarge(126))
        ));
    }

    #[tokio::test]
    async fn fragmented_control_frame_is_rejected() {
        let result = read_raw(raw_frame(false, 0, 0x9, b"x", Some(TEST_MASK))).await;
        assert!(matches!(
            result,
            Err(WsError::FragmentedControlFrame)
        ));
    }

    #[tokio::test]
    async fn message_above_limit_is_rejected() {
        let (mut wire, mut peer) = duplex_pair();
        let mut server = WsCodec::new(4);
        wire.write_all(&raw_frame(true, 0, 0x1, b"12345", Some(TEST_MASK)))
            .await
            .unwrap();
        assert!(matches!(
            server.read_frame(&mut peer).await,
            Err(WsError::MessageTooLarge { limit: 4 })
        ));
    }

    #[tokio::test]
    async fn fragmented_message_above_limit_is_rejected() {
        let (mut wire, mut peer) = duplex_pair();
        let mut server = WsCodec::new(8);
        wire.write_all(&raw_frame(false, 0, 0x1, b"12345", Some(TEST_MASK)))
            .await
            .unwrap();
        wire.write_all(&raw_frame(true, 0, 0x0, b"6789", Some(TEST_MASK)))
            .await
            .unwrap();
        assert!(matches!(
            server.read_event(&mut peer).await,
            Err(WsError::MessageTooLarge { limit: 8 })
        ));
    }

    #[tokio::test]
    async fn invalid_utf8_single_frame_is_rejected() {
        let (mut wire, mut peer) = duplex_pair();
        let mut server = WsCodec::new(1024);
        wire.write_all(&raw_frame(true, 0, 0x1, &[0xff], Some(TEST_MASK)))
            .await
            .unwrap();
        assert!(matches!(
            server.read_event(&mut peer).await,
            Err(WsError::InvalidUtf8)
        ));
    }

    #[tokio::test]
    async fn invalid_close_payloads_are_rejected() {
        // 1 byte de payload.
        let result = read_raw(raw_frame(true, 0, 0x8, &[0x03], Some(TEST_MASK))).await;
        assert!(matches!(result, Err(WsError::InvalidClosePayload)));

        // 1005 é reservado e nunca pode ir no fio.
        let result = read_raw(raw_frame(true, 0, 0x8, &[0x03, 0xed], Some(TEST_MASK))).await;
        assert!(matches!(result, Err(WsError::InvalidCloseCode(1005))));

        // Código válido com razão inválida em UTF-8.
        let result = read_raw(raw_frame(
            true,
            0,
            0x8,
            &[0x03, 0xe8, 0xff],
            Some(TEST_MASK),
        ))
        .await;
        assert!(matches!(result, Err(WsError::InvalidClosePayload)));

        // Close válido com razão.
        let frame = read_raw(raw_frame(
            true,
            0,
            0x8,
            b"\x03\xe8tchau",
            Some(TEST_MASK),
        ))
        .await
        .unwrap();
        assert_eq!(frame.opcode, OpCode::Close);
    }

    #[test]
    fn close_code_ranges() {
        for code in [1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014, 3000, 4999] {
            assert!(CloseCode::is_valid(code), "{code} deveria ser válido");
        }
        for code in [0, 999, 1004, 1005, 1006, 1015, 2999, 5000, 65535] {
            assert!(!CloseCode::is_valid(code), "{code} deveria ser inválido");
        }
    }

    #[tokio::test]
    async fn rsv_bits_are_rejected() {
        let result = read_raw(raw_frame(true, 0x40, 0x1, b"x", Some(TEST_MASK))).await;
        assert!(matches!(result, Err(WsError::ReservedBitsSet(0x40))));
    }

    #[tokio::test]
    async fn invalid_opcode_is_rejected() {
        let result = read_raw(raw_frame(true, 0, 0x3, b"", Some(TEST_MASK))).await;
        assert!(matches!(result, Err(WsError::InvalidOpcode(3))));
    }

    #[tokio::test]
    async fn non_minimal_length_encoding_is_rejected() {
        // 5 bytes codificados como 126 (16 bits) em vez de 7 bits.
        let mut raw = vec![0x81, 0x80 | 126, 0x00, 0x05];
        raw.extend_from_slice(&TEST_MASK);
        raw.extend((0..5).map(|index| b'a' ^ TEST_MASK[index & 3]));
        let result = read_raw(raw).await;
        assert!(matches!(result, Err(WsError::InvalidLengthEncoding)));
    }

    #[tokio::test]
    async fn truncated_frame_is_rejected() {
        let (mut wire, mut peer) = duplex_pair();
        let mut server = WsCodec::new(1024);
        // Header pede 5 bytes mascarados, mas só 2 chegam e o stream fecha.
        wire.write_all(&[0x81, 0x85, 1, 2, 3, 4, b'a', b'b'])
            .await
            .unwrap();
        drop(wire);
        assert!(matches!(
            server.read_frame(&mut peer).await,
            Err(WsError::TruncatedFrame)
        ));
    }

    // -- Integração TCP --------------------------------------------------------

    async fn read_http_head<S>(stream: &mut S) -> Vec<u8>
    where
        S: AsyncRead + Unpin,
    {
        let mut out = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            stream.read_exact(&mut byte).await.unwrap();
            out.push(byte[0]);
            if out.ends_with(b"\r\n\r\n") {
                return out;
            }
        }
    }

    fn parse_headers(raw: &[u8]) -> HeaderMap {
        let text = String::from_utf8_lossy(raw);
        let mut headers = HeaderMap::new();
        for line in text.lines().skip(1) {
            let Some((name, value)) = line.split_once(':') else {
                continue;
            };
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            headers.append(
                name.parse::<HeaderName>().unwrap(),
                value.trim().parse::<HeaderValue>().unwrap(),
            );
        }
        headers
    }

    #[tokio::test]
    async fn tcp_handshake_then_text_and_close() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let head = read_http_head(&mut socket).await;
            let accept = handshake_response(&parse_headers(&head)).unwrap();
            let response = format!(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
            );
            socket.write_all(response.as_bytes()).await.unwrap();

            let mut conn = WsServerConnection::new(socket, 64 * 1024);
            assert_eq!(
                conn.recv().await.unwrap(),
                Some(WsMessage::Text("olá".into()))
            );
            conn.send_text("eco: olá").await.unwrap();
            // Close do cliente: ecoado e reportado como fim de stream.
            assert_eq!(conn.recv().await.unwrap(), None);
            assert!(conn.is_closed());
        });

        let mut socket = TcpStream::connect(addr).await.unwrap();
        let key = "dGhlIHNhbXBsZSBub25jZQ==";
        let request = format!(
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n"
        );
        socket.write_all(request.as_bytes()).await.unwrap();

        let head =
            String::from_utf8_lossy(&read_http_head(&mut socket).await).to_ascii_lowercase();
        assert!(head.starts_with("http/1.1 101"), "{head}");
        assert!(
            head.contains("sec-websocket-accept: s3pplmbitxaq9kygzzhzrbk+xoo="),
            "{head}"
        );

        let mut client = WsCodec::client(64 * 1024);
        client.write_text(&mut socket, "olá").await.unwrap();
        assert_eq!(
            client.read_event(&mut socket).await.unwrap(),
            WsEvent::Text("eco: olá".into())
        );

        client
            .write_close(&mut socket, CloseCode::NORMAL)
            .await
            .unwrap();
        assert_eq!(
            client.read_event(&mut socket).await.unwrap(),
            WsEvent::Close(Some(CloseCode::NORMAL))
        );

        server_task.await.unwrap();
    }
}
