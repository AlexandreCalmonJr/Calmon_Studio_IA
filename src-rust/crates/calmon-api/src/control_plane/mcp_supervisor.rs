//! Supervisor e cliente JSON-RPC 2.0 real de servidores MCP (`stdio` / `http`).
//!
//! Porte de `server/infra/mcpSupervisor.ts` (697 linhas). Mantém a proteção
//! contra SSRF (metadados de nuvem, loopback e redes privadas RFC1918
//! bloqueados por padrão), a allowlist estrita de binários `stdio` com
//! `shell: false`, e o handshake/invocação JSON-RPC 2.0 (`initialize`,
//! `tools/list`, `tools/call`) com contagem de reinícios e backoff exponencial.
//!
//! Cadeia portada: `isPrivateOrLoopbackHost`, `validateMcpHttpEndpoint`,
//! `validateMcpStdioCommand`, `parseSseOrJsonRpcPayload`, `callHttpMcpJsonRpc`,
//! `callStdioMcpJsonRpc`, `mapRawMcpTools`, `McpRuntimeSupervisor`
//! (`discoverTools`, `invokeTool`, `probeServer`, `listSupervisedStatus`) e
//! `createMcpRuntimeSupervisor`.
//!
//! # Diferenças declaradas
//!
//! - O store (`LocalSqliteBrainStore`) entra pela trait [`McpSupervisorStore`]:
//!   o supervisor não abre banco nem lê o diretório de workspaces por conta
//!   própria, e a descoberta é devolvida ao chamador por
//!   [`McpSupervisorStore::update_mcp_server_discovery`].
//! - O relógio (`new Date().toISOString()`) é injetado via
//!   [`Clock`](crate::control_plane::clock::Clock).
//! - As variáveis de ambiente lidas pelas validações entram por parâmetro para
//!   manter as funções puras: `MCP_ALLOW_LOCAL_HTTP` vira o `allow_local` de
//!   [`validate_mcp_http_endpoint`] (use [`allow_local_http_from_env`]) e
//!   `NODE_ENV`/`calmon_ALLOWED_MCP_PACKAGES` viram [`McpStdioEnv`] (use
//!   [`McpStdioEnv::from_env`]).
//! - O cliente HTTP é HTTP/1.1 cru sobre `tokio::net::TcpStream` (este crate
//!   não depende de `reqwest`): URLs `https` passam na validação mas o
//!   transporte devolve erro, porque não há TLS disponível aqui.
//! - A `URL` do Node normaliza a URL; aqui o caminho é usado como recebido
//!   (`/` quando vazio) e IPv4 não canônico não é reinterpretado.
//! - Timeout HTTP tem mensagem própria (`Timeout (N ms) aguardando resposta
//!   HTTP do servidor MCP.`); no Node é o erro de abort do `fetch`, que varia
//!   por versão. Erros de rede/SO mantêm o prefixo do Node quando existe, mas
//!   o texto do sistema varia por plataforma.
//! - O processo `stdio` é de uso único por chamada (como no Node), com thread
//!   leitora, pendência por `id` e timeout; como não há processo persistente,
//!   não há geração nem reinício.
//! - No Windows, `SystemRoot` é repassada ao filho além do `safeEnv` do Node
//!   (PATH/HOME/NODE_ENV): sem ela o próprio node.exe aborta com exit 134.
//! - O corte de strings (`slice`) usa [`js_slice`] (unidades UTF-16), como o JS.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use calmon_storage::{is_js_whitespace, js_slice, js_string, js_trim, js_truthy};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::control_plane::clock::{Clock, SystemClock};

// ---------------------------------------------------------------------------
// Modelos (espelham `models.ts` / `mcpSupervisor.ts`)
// ---------------------------------------------------------------------------

/// Transporte do servidor MCP (`McpTransport` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpTransport {
    /// Processo filho falando JSON-RPC por stdin/stdout.
    Stdio,
    /// Endpoint HTTP/SSE.
    Http,
}

impl McpTransport {
    /// Rótulo persistido no banco (`stdio` / `http`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stdio => "stdio",
            Self::Http => "http",
        }
    }

    /// `transport.toUpperCase()` usado no resumo do `invokeTool`.
    pub fn upper(self) -> &'static str {
        match self {
            Self::Stdio => "STDIO",
            Self::Http => "HTTP",
        }
    }
}

/// Status persistido do servidor MCP (`online` / `standby` / `error`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpServerStatus {
    /// Saudável.
    Online,
    /// Aguardando.
    Standby,
    /// Com erro.
    Error,
}

impl McpServerStatus {
    /// Rótulo persistido.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Standby => "standby",
            Self::Error => "error",
        }
    }
}

fn default_server_status() -> McpServerStatus {
    McpServerStatus::Standby
}

/// Ferramenta descoberta (`McpToolDescriptor` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpToolDescriptor {
    /// Nome da ferramenta (até 120 unidades).
    #[serde(default)]
    pub name: String,
    /// Descrição (até 260 unidades).
    #[serde(default)]
    pub description: String,
    /// Sempre `false` na descoberta do Node.
    #[serde(default)]
    pub requires_approval: bool,
    /// JSON compacto do `inputSchema` (até 240 unidades) ou `{}`.
    #[serde(default)]
    pub input_hint: String,
}

/// Servidor MCP como o store entrega (`McpServerModel` do Node).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpServerModel {
    /// Id do servidor.
    pub id: String,
    /// Nome exibido.
    pub name: String,
    /// Transporte.
    pub transport: McpTransport,
    /// Endpoint (URL HTTP ou linha de comando `stdio`).
    pub endpoint: String,
    /// Descrição livre.
    #[serde(default)]
    pub description: String,
    /// Aprovação administrativa.
    #[serde(default)]
    pub is_approved: bool,
    /// Servidor nativo do sistema.
    #[serde(default)]
    pub is_builtin: bool,
    /// Status persistido.
    #[serde(default = "default_server_status")]
    pub status: McpServerStatus,
    /// Ferramentas conhecidas.
    #[serde(default)]
    pub tools: Vec<McpToolDescriptor>,
    /// Última verificação persistida.
    #[serde(default)]
    pub last_checked_at: Option<String>,
    /// Criação.
    #[serde(default)]
    pub created_at: String,
    /// Atualização.
    #[serde(default)]
    pub updated_at: String,
}

/// Estado de runtime exposto por `probeServer`/`listSupervisedStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeState {
    /// Saudável.
    Online,
    /// Sem prova de vida (ou aguardando aprovação).
    Standby,
    /// Falhou e está em backoff.
    Backoff,
    /// Bloqueado pela política.
    Blocked,
}

impl RuntimeState {
    /// Rótulo do Node.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Standby => "standby",
            Self::Backoff => "backoff",
            Self::Blocked => "blocked",
        }
    }
}

/// Entrada supervisionada (`McpSupervisedRuntimeEntry` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpSupervisedRuntimeEntry {
    /// Id do servidor.
    pub server_id: String,
    /// Nome exibido.
    pub name: String,
    /// Transporte.
    pub transport: McpTransport,
    /// Endpoint.
    pub endpoint: String,
    /// Aprovação administrativa.
    pub is_approved: bool,
    /// Estado efetivo.
    pub runtime_state: RuntimeState,
    /// Reinícios acumulados.
    pub restart_count: i64,
    /// Backoff corrente em ms.
    pub backoff_ms: i64,
    /// Quantidade de ferramentas.
    pub tools_count: usize,
    /// Último heartbeat.
    pub last_heartbeat_at: Option<String>,
    /// Último erro.
    pub last_error: Option<String>,
    /// Versão do protocolo, quando conhecida.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
}

/// Status de uma descoberta (`discoverTools`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscoveryStatus {
    /// Ferramentas listadas.
    Online,
    /// Falhou, em espera.
    Standby,
    /// Bloqueado pela política.
    Blocked,
}

impl DiscoveryStatus {
    /// Rótulo do Node.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Standby => "standby",
            Self::Blocked => "blocked",
        }
    }
}

/// Retorno de `discoverTools`.
#[derive(Debug, Clone, PartialEq)]
pub struct DiscoveryOutcome {
    /// Status.
    pub status: DiscoveryStatus,
    /// Ferramentas (as antigas quando bloqueado/em espera).
    pub tools: Vec<McpToolDescriptor>,
    /// Mensagem de detalhe.
    pub detail: String,
}

/// Retorno de `invokeTool`.
#[derive(Debug, Clone, PartialEq)]
pub struct InvokeOutcome {
    /// Resultado JSON-RPC bruto da ferramenta.
    pub output: Value,
    /// Resumo curto para o log/UI.
    pub summary: String,
}

/// Opções comuns de `discoverTools`/`invokeTool`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct McpRpcOptions {
    /// Libera endpoints locais/privados (`allowLocalHttp`).
    pub allow_local_http: Option<bool>,
    /// Timeout por chamada JSON-RPC.
    pub timeout_ms: Option<u64>,
}

// ---------------------------------------------------------------------------
// Store injetável
// ---------------------------------------------------------------------------

/// Acesso ao store/banco exigido pelo supervisor.
///
/// No Node o supervisor recebe o `LocalSqliteBrainStore` inteiro; aqui só os
/// três membros realmente usados entram na trait.
pub trait McpSupervisorStore: Send + Sync {
    /// Diretório de workspaces (`workspacesDir`, cwd dos processos `stdio`).
    fn workspaces_dir(&self) -> PathBuf;

    /// `listMcpServers()`.
    fn list_mcp_servers(&self) -> Result<Vec<McpServerModel>, String>;

    /// `updateMcpServerDiscovery(id, status, tools)`.
    ///
    /// `status` é `online`, `standby` ou `error`, como no Node.
    fn update_mcp_server_discovery(
        &self,
        server_id: &str,
        status: &str,
        tools: &[McpToolDescriptor],
    ) -> Result<(), String>;
}

// ---------------------------------------------------------------------------
// Validação do endpoint HTTP (proteção SSRF)
// ---------------------------------------------------------------------------

/// Hosts de metadados de nuvem sempre bloqueados.
const BLOCKED_METADATA_HOSTS: &[&str] = &[
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
    "metadata",
];

/// URL HTTP/HTTPS já validada (o `url` do `{ok:true,url}` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpHttpUrl {
    scheme: String,
    host: String,
    port: u16,
    path: String,
}

impl McpHttpUrl {
    /// Esquema em minúsculas (`http` ou `https`).
    pub fn scheme(&self) -> &str {
        &self.scheme
    }

    /// Host como `URL.hostname` (IPv6 entre colchetes, minúsculo).
    pub fn host(&self) -> &str {
        &self.host
    }

    /// Porta efetiva (default 80/443).
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Caminho + query, começando com `/`.
    pub fn path(&self) -> &str {
        &self.path
    }

    fn is_default_port(&self) -> bool {
        (self.scheme == "http" && self.port == 80) || (self.scheme == "https" && self.port == 443)
    }

    /// Host sem colchetes, para `TcpStream::connect`.
    fn connect_host(&self) -> &str {
        let host = self.host.strip_prefix('[').unwrap_or(&self.host);
        host.strip_suffix(']').unwrap_or(host)
    }
}

impl std::fmt::Display for McpHttpUrl {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.is_default_port() {
            write!(formatter, "{}://{}{}", self.scheme, self.host, self.path)
        } else {
            write!(
                formatter,
                "{}://{}:{}{}",
                self.scheme, self.host, self.port, self.path
            )
        }
    }
}

/// Resultado de `validateMcpHttpEndpoint`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpEndpointValidation {
    /// Permitido, com a URL pronta para uso.
    Allowed {
        /// URL validada.
        url: McpHttpUrl,
    },
    /// Bloqueado pela política.
    Blocked {
        /// Motivo literal do Node.
        reason: String,
    },
}

impl HttpEndpointValidation {
    /// `true` quando permitido.
    pub fn ok(&self) -> bool {
        matches!(self, Self::Allowed { .. })
    }

    /// Motivo do bloqueio.
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Blocked { reason } => Some(reason),
            Self::Allowed { .. } => None,
        }
    }

    /// URL quando permitida.
    pub fn url(&self) -> Option<&McpHttpUrl> {
        match self {
            Self::Allowed { url } => Some(url),
            Self::Blocked { .. } => None,
        }
    }
}

/// `process.env.MCP_ALLOW_LOCAL_HTTP === 'true'`.
pub fn allow_local_http_from_env() -> bool {
    std::env::var("MCP_ALLOW_LOCAL_HTTP").as_deref() == Ok("true")
}

/// `isPrivateOrLoopbackHost` do Node.
fn is_private_or_loopback_host(raw_hostname: &str) -> bool {
    let lowered = raw_hostname.to_lowercase();
    let mut host = lowered.as_str();
    if let Some(stripped) = host.strip_prefix('[') {
        host = stripped;
    }
    if let Some(stripped) = host.strip_suffix(']') {
        host = stripped;
    }
    if matches!(host, "localhost" | "0.0.0.0" | "::1" | "::") {
        return true;
    }
    if host.ends_with(".local") || host.ends_with(".internal") {
        return true;
    }
    if host.starts_with("127.")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("169.254.")
    {
        return true;
    }
    // `^172\.(\d{1,3})\.` com o segundo octeto entre 16 e 31.
    if let Some(rest) = host.strip_prefix("172.") {
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        if !digits.is_empty()
            && digits.len() <= 3
            && rest[digits.len()..].starts_with('.')
            && (16..=31).contains(&digits.parse::<u32>().unwrap_or(0))
        {
            return true;
        }
    }
    // IPv6 ULA (fc00::/7) e link-local (fe80::/10).
    if host.starts_with("fc") || host.starts_with("fd") || host.starts_with("fe80:") {
        return true;
    }
    false
}

/// `validateMcpHttpEndpoint(rawEndpoint, {allowLocal})` do Node.
///
/// Função pura: o `MCP_ALLOW_LOCAL_HTTP` do ambiente entra em `allow_local`
/// (use [`allow_local_http_from_env`] para reproduzir a leitura do Node).
pub fn validate_mcp_http_endpoint(raw_endpoint: &str, allow_local: bool) -> HttpEndpointValidation {
    let Some(parsed) = parse_http_url(raw_endpoint) else {
        return HttpEndpointValidation::Blocked {
            reason: "URL do servidor MCP inválida.".to_owned(),
        };
    };
    if parsed.scheme != "http" && parsed.scheme != "https" {
        return HttpEndpointValidation::Blocked {
            reason: "Apenas protocolos HTTP/HTTPS são permitidos para servidores MCP remotos."
                .to_owned(),
        };
    }
    let host = parsed.host.to_lowercase();
    if BLOCKED_METADATA_HOSTS.contains(&host.as_str()) || host.starts_with("169.254.") {
        return HttpEndpointValidation::Blocked {
            reason: "Endereço de metadados de nuvem bloqueado por política de segurança."
                .to_owned(),
        };
    }
    if !allow_local && is_private_or_loopback_host(&host) {
        return HttpEndpointValidation::Blocked {
            reason: "Endereços locais ou de rede privada são bloqueados por padrão em servidores MCP HTTP (configure MCP_ALLOW_LOCAL_HTTP=true se necessário)."
                .to_owned(),
        };
    }
    HttpEndpointValidation::Allowed { url: parsed }
}

/// Parser mínimo no espírito de `new URL`: esquema, autoridade, caminho/query.
///
/// Devolve `None` quando o Node lançaria (`URL inválida`). Não faz a
/// normalização completa do WHATWG (declarado no cabeçalho do módulo).
fn parse_http_url(raw: &str) -> Option<McpHttpUrl> {
    // O parser do WHATWG remove espaços/controles nas pontas.
    let raw = raw.trim_matches(|character: char| character == ' ' || character.is_ascii_control());
    let (scheme, rest) = raw.split_once("://")?;
    let mut scheme_chars = scheme.chars();
    if !scheme_chars.next()?.is_ascii_alphabetic()
        || !scheme_chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return None;
    }
    let scheme = scheme.to_ascii_lowercase();

    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let mut tail = &rest[authority_end..];
    if let Some(hash) = tail.find('#') {
        tail = &tail[..hash];
    }

    // Credenciais (`user:pass@`) não vão para o Host header.
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port_text) = if let Some(without_open) = host_port.strip_prefix('[') {
        let close = without_open.find(']')?;
        let host = &host_port[..close + 2];
        let remainder = &host_port[close + 2..];
        let port_text = remainder.strip_prefix(':').unwrap_or("");
        (host.to_owned(), port_text.to_owned())
    } else {
        match host_port.rsplit_once(':') {
            Some((host, port)) => (host.to_owned(), port.to_owned()),
            None => (host_port.to_owned(), String::new()),
        }
    };
    // IPv6 só é aceito entre colchetes (como no Node).
    if !host.starts_with('[') && host.contains(':') {
        return None;
    }
    // Caracteres que o parser de URL rejeita no host.
    if host.chars().any(|character| {
        character <= ' '
            || matches!(
                character,
                '<' | '>' | '"' | '{' | '}' | '|' | '\\' | '^' | '/' | '?'
            )
    }) {
        return None;
    }

    let default_port = if scheme == "https" { 443 } else { 80 };
    let port = if port_text.is_empty() {
        default_port
    } else {
        if !port_text
            .chars()
            .all(|character| character.is_ascii_digit())
            || port_text.len() > 5
        {
            return None;
        }
        let parsed: u32 = port_text.parse().ok()?;
        if parsed > 65_535 {
            return None;
        }
        parsed as u16
    };

    let path = if tail.is_empty() {
        "/".to_owned()
    } else if tail.starts_with('/') {
        tail.to_owned()
    } else {
        format!("/{tail}")
    };

    Some(McpHttpUrl {
        scheme,
        host: host.to_ascii_lowercase(),
        port,
        path,
    })
}

// ---------------------------------------------------------------------------
// Validação do comando stdio
// ---------------------------------------------------------------------------

/// Binários `stdio` permitidos (ordem do `Set` do Node, usada na mensagem).
pub const ALLOWED_STDIO_BINARIES: &[&str] = &["node", "python3"];

/// Runners de pacote liberados só fora de produção.
pub const DEV_ONLY_PACKAGE_RUNNERS: &[&str] = &["npx", "uvx"];

/// Pacotes MCP liberados por padrão para `npx`/`uvx` em desenvolvimento.
pub const DEFAULT_MCP_DEV_PACKAGES: &[&str] = &[
    "@modelcontextprotocol/server-memory",
    "@modelcontextprotocol/server-filesystem",
    "@modelcontextprotocol/server-github",
];

/// Ambiente lido por `validateMcpStdioCommand` (injetável para manter a
/// função pura).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpStdioEnv {
    /// `NODE_ENV === 'production'`.
    pub is_production: bool,
    /// Pacotes extras de `calmon_ALLOWED_MCP_PACKAGES` (já separados).
    pub allowed_packages: Vec<String>,
}

impl McpStdioEnv {
    /// Lê `NODE_ENV` e `calmon_ALLOWED_MCP_PACKAGES` como o Node.
    pub fn from_env() -> Self {
        Self {
            is_production: std::env::var("NODE_ENV").as_deref() == Ok("production"),
            allowed_packages: std::env::var("calmon_ALLOWED_MCP_PACKAGES")
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|package| !package.is_empty())
                .map(str::to_owned)
                .collect(),
        }
    }
}

/// Resultado de `validateMcpStdioCommand`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StdioCommandValidation {
    /// Permitido, já tokenizado.
    Allowed {
        /// Binário.
        command: String,
        /// Argumentos.
        args: Vec<String>,
    },
    /// Bloqueado pela política.
    Blocked {
        /// Motivo literal do Node.
        reason: String,
    },
}

impl StdioCommandValidation {
    /// `true` quando permitido.
    pub fn ok(&self) -> bool {
        matches!(self, Self::Allowed { .. })
    }

    /// Motivo do bloqueio.
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Blocked { reason } => Some(reason),
            Self::Allowed { .. } => None,
        }
    }

    /// Binário quando permitido.
    pub fn command(&self) -> Option<&str> {
        match self {
            Self::Allowed { command, .. } => Some(command),
            Self::Blocked { .. } => None,
        }
    }

    /// Argumentos quando permitido.
    pub fn args(&self) -> &[String] {
        match self {
            Self::Allowed { args, .. } => args,
            Self::Blocked { .. } => &[],
        }
    }
}

/// `[;&|`$><\n\r]` do Node.
fn is_forbidden_shell_meta(character: char) -> bool {
    matches!(
        character,
        ';' | '&' | '|' | '`' | '$' | '>' | '<' | '\n' | '\r'
    )
}

/// `text.split(/\s+/).filter(Boolean)` com o `\s` do JavaScript.
fn split_js_whitespace(text: &str) -> Vec<String> {
    text.split(is_js_whitespace)
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `validateMcpStdioCommand(rawEndpoint)` do Node.
///
/// Função pura: `NODE_ENV`/`calmon_ALLOWED_MCP_PACKAGES` entram em `env`
/// (use [`McpStdioEnv::from_env`] para reproduzir a leitura do Node).
pub fn validate_mcp_stdio_command(raw_endpoint: &str, env: &McpStdioEnv) -> StdioCommandValidation {
    let trimmed = js_trim(raw_endpoint);
    if trimmed.is_empty() {
        return StdioCommandValidation::Blocked {
            reason: "Comando stdio MCP vazio.".to_owned(),
        };
    }
    if trimmed.chars().any(is_forbidden_shell_meta) {
        return StdioCommandValidation::Blocked {
            reason: "Caracteres de controle de shell são bloqueados no transporte stdio."
                .to_owned(),
        };
    }
    let tokens = split_js_whitespace(trimmed);
    let Some((command, args)) = tokens.split_first() else {
        return StdioCommandValidation::Blocked {
            reason: "Comando stdio MCP inválido.".to_owned(),
        };
    };
    let command = command.clone();
    let args = args.to_vec();

    let is_dev_runner = !env.is_production && DEV_ONLY_PACKAGE_RUNNERS.contains(&command.as_str());
    if !ALLOWED_STDIO_BINARIES.contains(&command.as_str()) && !is_dev_runner {
        return StdioCommandValidation::Blocked {
            reason: format!(
                "Binário \"{command}\" não está na allowlist MCP stdio ({}).",
                ALLOWED_STDIO_BINARIES.join(", ")
            ),
        };
    }
    if is_dev_runner {
        let mut allowed: HashSet<&str> = DEFAULT_MCP_DEV_PACKAGES.iter().copied().collect();
        allowed.extend(env.allowed_packages.iter().map(String::as_str));
        let package_arg = args.iter().find(|arg| !arg.starts_with('-'));
        match package_arg {
            Some(package) if allowed.contains(package.as_str()) => {}
            other => {
                return StdioCommandValidation::Blocked {
                    reason: format!(
                        "Pacote MCP \"{}\" não está na allowlist calmon_ALLOWED_MCP_PACKAGES.",
                        other.map(String::as_str).unwrap_or("")
                    ),
                }
            }
        }
    }
    if args
        .iter()
        .any(|arg| arg.contains("..") || arg.contains('\0'))
    {
        return StdioCommandValidation::Blocked {
            reason: "Argumento stdio bloqueado por conter travessia de diretório.".to_owned(),
        };
    }
    StdioCommandValidation::Allowed { command, args }
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 (HTTP/SSE e stdio)
// ---------------------------------------------------------------------------

/// Parâmetros do `initialize` (cliente `calmon-hub-mcp-client`).
fn initialize_params() -> Value {
    json!({
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": { "name": "calmon-hub-mcp-client", "version": "1.0.0" },
    })
}

/// `parseSseOrJsonRpcPayload(rawText, contentType)` do Node.
fn parse_sse_or_json_rpc_payload(raw_text: &str, content_type: &str) -> Option<Value> {
    let trimmed = js_trim(raw_text);
    if trimmed.is_empty() {
        return None;
    }
    if content_type.contains("text/event-stream")
        || trimmed.starts_with("event:")
        || trimmed.starts_with("data:")
    {
        let mut last_parsed: Option<Value> = None;
        for line in trimmed.split('\n') {
            let line = line.strip_suffix('\r').unwrap_or(line);
            if let Some(rest) = line.strip_prefix("data:") {
                let data = js_trim(rest);
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                if let Ok(value) = serde_json::from_str::<Value>(data) {
                    last_parsed = Some(value);
                }
            }
        }
        return last_parsed;
    }
    serde_json::from_str::<Value>(trimmed).ok()
}

/// `msg.error.code ?? ''` / `${value}`.
fn interpolate_code(error: &Value) -> String {
    error.get("code").map(js_string).unwrap_or_default()
}

/// `msg.error.message || 'falha'`.
fn error_message(error: &Value, fallback: &str) -> String {
    error
        .get("message")
        .filter(|message| js_truthy(message))
        .map(js_string)
        .unwrap_or_else(|| fallback.to_owned())
}

/// `Math.floor(Math.random() * 100_000) + 1` (id só do pedido).
fn random_rpc_id() -> u64 {
    let mut bytes = [0_u8; 4];
    if getrandom::getrandom(&mut bytes).is_ok() {
        u64::from(u32::from_le_bytes(bytes)) % 100_000 + 1
    } else {
        1
    }
}

/// Resultado de uma chamada HTTP JSON-RPC.
struct HttpRpcOutcome {
    result: Value,
    session_id: Option<String>,
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(header, _)| header == name)
        .map(|(_, value)| value.as_str())
}

/// `callHttpMcpJsonRpc` do Node (cliente HTTP/1.1 cru, sem TLS).
async fn call_http_mcp_json_rpc(
    endpoint: &McpHttpUrl,
    method: &str,
    params: &Value,
    timeout_ms: u64,
    session_id: Option<&str>,
) -> Result<HttpRpcOutcome, String> {
    if endpoint.scheme == "https" {
        return Err(
            "Transporte HTTPS indisponível neste crate sem TLS; use um endpoint HTTP.".to_owned(),
        );
    }
    let body = json!({
        "jsonrpc": "2.0",
        "id": random_rpc_id(),
        "method": method,
        "params": params,
    })
    .to_string();

    let exchange = http_post_json(endpoint, &body, session_id);
    let raw = tokio::time::timeout(Duration::from_millis(timeout_ms), exchange)
        .await
        .map_err(|_| {
            format!("Timeout ({timeout_ms} ms) aguardando resposta HTTP do servidor MCP.")
        })??;

    let next_session = header_value(&raw.headers, "mcp-session-id")
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            session_id
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        });
    let raw_text = String::from_utf8_lossy(&raw.body).into_owned();
    if !(200..=299).contains(&raw.status) {
        return Err(format!(
            "Servidor MCP HTTP respondeu {}: {}",
            raw.status,
            js_slice(&raw_text, 140)
        ));
    }
    let content_type = header_value(&raw.headers, "content-type").unwrap_or_default();
    let parsed = parse_sse_or_json_rpc_payload(&raw_text, content_type)
        .ok_or_else(|| "Resposta MCP inválida (JSON-RPC 2.0 não reconhecido).".to_owned())?;
    if let Some(error) = parsed.get("error").filter(|error| js_truthy(error)) {
        return Err(format!(
            "MCP JSON-RPC erro {}: {}",
            interpolate_code(error),
            error_message(error, "falha remota")
        ));
    }
    let result = parsed
        .get("result")
        .filter(|result| js_truthy(result))
        .cloned()
        .unwrap_or_else(|| json!({}));
    Ok(HttpRpcOutcome {
        result,
        session_id: next_session,
    })
}

/// Resposta HTTP bruta.
struct HttpRawResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Envia um POST JSON e lê a resposta inteira (a conexão é fechada ao final).
async fn http_post_json(
    endpoint: &McpHttpUrl,
    body: &str,
    session_id: Option<&str>,
) -> Result<HttpRawResponse, String> {
    let stream = tokio::net::TcpStream::connect((endpoint.connect_host(), endpoint.port))
        .await
        .map_err(|error| format!("Falha ao conectar ao servidor MCP HTTP: {error}"))?;
    let mut stream = stream;

    let host_header = if endpoint.is_default_port() {
        endpoint.host.clone()
    } else {
        format!("{}:{}", endpoint.host, endpoint.port)
    };
    let mut request = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\n",
        endpoint.path, host_header
    );
    if let Some(session) = session_id.filter(|session| !session.is_empty()) {
        request.push_str(&format!("Mcp-Session-Id: {session}\r\n"));
    }
    request.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    ));
    request.push_str(body);

    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|error| format!("Falha ao enviar requisição ao servidor MCP HTTP: {error}"))?;
    stream
        .flush()
        .await
        .map_err(|error| format!("Falha ao enviar requisição ao servidor MCP HTTP: {error}"))?;
    read_http_response(&mut stream).await
}

/// Lê status, headers e corpo (content-length/chunked/até EOF).
async fn read_http_response(stream: &mut tokio::net::TcpStream) -> Result<HttpRawResponse, String> {
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 4096];
    let header_end = loop {
        if let Some(position) = find_bytes(&buffer, b"\r\n\r\n") {
            break position + 4;
        }
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|error| format!("Falha ao ler resposta do servidor MCP HTTP: {error}"))?;
        if read == 0 {
            return Err("Resposta HTTP vazia do servidor MCP.".to_owned());
        }
        buffer.extend_from_slice(&chunk[..read]);
    };

    let mut header_store = [httparse::EMPTY_HEADER; 64];
    let mut response = httparse::Response::new(&mut header_store);
    response
        .parse(&buffer[..header_end])
        .map_err(|error| format!("Resposta HTTP inválida do servidor MCP: {error}"))?;
    let status = response
        .code
        .ok_or_else(|| "Resposta HTTP sem status do servidor MCP.".to_owned())?;
    let headers: Vec<(String, String)> = response
        .headers
        .iter()
        .map(|header| {
            (
                header.name.to_ascii_lowercase(),
                String::from_utf8_lossy(header.value).into_owned(),
            )
        })
        .collect();

    let mut body = buffer[header_end..].to_vec();
    loop {
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|error| format!("Falha ao ler resposta do servidor MCP HTTP: {error}"))?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..read]);
    }
    let body = decode_http_body(&headers, body);
    Ok(HttpRawResponse {
        status,
        headers,
        body,
    })
}

/// Aplica `transfer-encoding: chunked` ou `content-length` ao corpo.
fn decode_http_body(headers: &[(String, String)], body: Vec<u8>) -> Vec<u8> {
    let transfer = header_value(headers, "transfer-encoding")
        .unwrap_or_default()
        .to_lowercase();
    if transfer.contains("chunked") {
        return decode_chunked(&body).unwrap_or(body);
    }
    if let Some(length) =
        header_value(headers, "content-length").and_then(|value| value.trim().parse::<usize>().ok())
    {
        return body[..body.len().min(length)].to_vec();
    }
    body
}

fn decode_chunked(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut position = 0_usize;
    loop {
        let line_end = find_bytes(&data[position..], b"\r\n")? + position;
        let size_line = std::str::from_utf8(&data[position..line_end]).ok()?;
        let size = usize::from_str_radix(size_line.split(';').next()?.trim(), 16).ok()?;
        position = line_end + 2;
        if size == 0 {
            return Some(out);
        }
        if position + size > data.len() {
            return None;
        }
        out.extend_from_slice(&data[position..position + size]);
        position += size + 2;
    }
}

/// Evento entregue pela thread leitora do processo `stdio`.
enum StdioEvent {
    Response(Result<Value, String>),
    Eof,
}

/// `callStdioMcpJsonRpc` do Node.
///
/// Processo de uso único: sobe, envia `initialize` + `notifications/initialized`
/// + método alvo (id 2), espera a resposta do id 2 numa thread leitora com
/// timeout, e sempre encerra o filho.
async fn call_stdio_mcp_json_rpc(
    command: &str,
    args: &[String],
    method: &str,
    params: &Value,
    cwd: &Path,
    timeout_ms: u64,
) -> Result<Value, String> {
    let path = std::env::var("PATH")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/usr/local/bin:/usr/bin:/bin".to_owned());
    let home = std::env::var("HOME")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| cwd.display().to_string());
    let node_env = std::env::var("NODE_ENV")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "production".to_owned());

    let mut process = Command::new(command);
    process
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .env("PATH", path)
        .env("HOME", home)
        .env("NODE_ENV", node_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // O `safeEnv` do Node não inclui `SystemRoot`, mas no Windows o próprio
    // node.exe aborta (exit 134) sem ela; repassamos só ela.
    #[cfg(windows)]
    if let Ok(system_root) = std::env::var("SystemRoot") {
        process.env("SystemRoot", system_root);
    }
    let mut child = process
        .spawn()
        .map_err(|error| format!("Falha ao iniciar processo MCP stdio: {error}"))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Processo MCP stdio sem stdin.".to_owned())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Processo MCP stdio sem stdout.".to_owned())?;

    // stderr acumulado até 400 unidades (como o Node).
    let stderr_excerpt = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let excerpt = stderr_excerpt.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let mut guard = excerpt.lock().unwrap_or_else(|poison| poison.into_inner());
                if calmon_storage::js_len(&guard) < 400 {
                    guard.push_str(&line);
                }
                line.clear();
            }
        });
    }

    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            // `msg.id === 2` (o id do método alvo).
            if message.get("id").and_then(Value::as_f64) == Some(2.0) {
                let outcome = match message.get("error").filter(|error| js_truthy(error)) {
                    Some(error) => Err(format!(
                        "MCP stdio erro {}: {}",
                        interpolate_code(error),
                        error_message(error, "falha")
                    )),
                    None => Ok(message
                        .get("result")
                        .filter(|result| js_truthy(result))
                        .cloned()
                        .unwrap_or_else(|| json!({}))),
                };
                let _ = sender.send(StdioEvent::Response(outcome));
                return;
            }
        }
        let _ = sender.send(StdioEvent::Eof);
    });

    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": initialize_params(),
    });
    let initialized = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized",
        "params": {},
    });
    let target = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params,
    });
    let payload = format!("{init}\n{initialized}\n{target}\n");
    // O Node não trata erro de escrita no stdin; aqui também seguimos para o
    // caminho de saída/timeout quando o filho já morreu.
    let _ = stdin.write_all(payload.as_bytes());
    let _ = stdin.flush();

    let outcome = tokio::time::timeout(Duration::from_millis(timeout_ms), receiver.recv()).await;
    let result = match outcome {
        Err(_) => Err(format!(
            "Timeout ({timeout_ms} ms) aguardando resposta JSON-RPC do processo MCP stdio."
        )),
        Ok(Some(StdioEvent::Response(response))) => response,
        Ok(Some(StdioEvent::Eof)) | Ok(None) => {
            let code = child.wait().ok().and_then(|status| status.code());
            let excerpt = stderr_excerpt
                .lock()
                .unwrap_or_else(|poison| poison.into_inner())
                .clone();
            let excerpt = js_trim(&excerpt);
            let suffix = if excerpt.is_empty() {
                String::new()
            } else {
                format!(": {}", js_slice(excerpt, 140))
            };
            Err(format!(
                "Processo MCP stdio encerrou (código {}) antes de responder{}.",
                code.map(|code| code.to_string())
                    .unwrap_or_else(|| "nulo".to_owned()),
                suffix
            ))
        }
    };

    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    result
}

/// `mapRawMcpTools(rawTools)` do Node.
fn map_raw_mcp_tools(raw_tools: Option<&Value>) -> Vec<McpToolDescriptor> {
    let Some(Value::Array(items)) = raw_tools else {
        return Vec::new();
    };
    items
        .iter()
        .filter(|item| item.is_object() && item.get("name").map(Value::is_string).unwrap_or(false))
        .take(100)
        .map(|tool| {
            let name = js_slice(tool.get("name").and_then(Value::as_str).unwrap_or(""), 120);
            let raw_description = tool.get("description");
            let description = if raw_description.map(js_truthy).unwrap_or(false) {
                js_string(raw_description.expect("descrição presente"))
            } else {
                "Ferramenta descoberta via protocolo MCP JSON-RPC 2.0".to_owned()
            };
            let input_hint = match tool.get("inputSchema") {
                Some(schema @ (Value::Object(_) | Value::Array(_))) => {
                    js_slice(&schema.to_string(), 240)
                }
                _ => "{}".to_owned(),
            };
            McpToolDescriptor {
                name,
                description: js_slice(&description, 260),
                requires_approval: false,
                input_hint,
            }
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Supervisor
// ---------------------------------------------------------------------------

/// Estado de runtime por servidor (o `runtimeState` do Node).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct RuntimeSnapshot {
    restart_count: i64,
    backoff_ms: i64,
    last_heartbeat_at: Option<String>,
    last_error: Option<String>,
}

/// `Math.min(30_000, (prev.backoff_ms || 1000) * 2)`.
fn next_backoff(previous: i64) -> i64 {
    let base = if previous == 0 { 1_000 } else { previous };
    30_000.min(base.saturating_mul(2))
}

/// Supervisor de runtime MCP (`McpRuntimeSupervisor` do Node).
///
/// Sem estado global: o store entra pela trait [`McpSupervisorStore`], o
/// relógio por [`Clock`] e o estado de runtime vive na instância.
pub struct McpRuntimeSupervisor<S: McpSupervisorStore> {
    store: S,
    clock: Arc<dyn Clock>,
    runtime_state: Mutex<HashMap<String, RuntimeSnapshot>>,
}

impl<S: McpSupervisorStore> McpRuntimeSupervisor<S> {
    /// Cria o supervisor com o relógio do sistema (`createMcpRuntimeSupervisor`).
    pub fn new(store: S) -> Self {
        Self::with_clock(store, Arc::new(SystemClock))
    }

    /// Cria o supervisor com um relógio injetado.
    pub fn with_clock(store: S, clock: Arc<dyn Clock>) -> Self {
        Self {
            store,
            clock,
            runtime_state: Mutex::new(HashMap::new()),
        }
    }

    /// Store usado (para o chamador persistir/consultar).
    pub fn store(&self) -> &S {
        &self.store
    }

    fn previous_state(&self, server: &McpServerModel) -> RuntimeSnapshot {
        self.runtime_state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .get(&server.id)
            .cloned()
            .unwrap_or(RuntimeSnapshot {
                restart_count: 0,
                backoff_ms: 0,
                last_heartbeat_at: server.last_checked_at.clone(),
                last_error: None,
            })
    }

    fn current_state(
        &self,
        server: &McpServerModel,
        fallback: &RuntimeSnapshot,
    ) -> RuntimeSnapshot {
        self.runtime_state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .get(&server.id)
            .cloned()
            .unwrap_or_else(|| fallback.clone())
    }

    fn set_state(&self, server_id: &str, snapshot: RuntimeSnapshot) {
        self.runtime_state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .insert(server_id.to_owned(), snapshot);
    }

    fn mark_success(&self, server: &McpServerModel, previous: &RuntimeSnapshot, now: &str) {
        self.set_state(
            &server.id,
            RuntimeSnapshot {
                restart_count: previous.restart_count,
                backoff_ms: 0,
                last_heartbeat_at: Some(now.to_owned()),
                last_error: None,
            },
        );
    }

    fn mark_failure(&self, server_id: &str, previous: &RuntimeSnapshot, now: &str, error: String) {
        self.set_state(
            server_id,
            RuntimeSnapshot {
                restart_count: previous.restart_count + 1,
                backoff_ms: next_backoff(previous.backoff_ms),
                last_heartbeat_at: Some(now.to_owned()),
                last_error: Some(error),
            },
        );
    }

    /// `discoverTools(server, options)` do Node.
    pub async fn discover_tools(
        &self,
        server: &McpServerModel,
        options: Option<McpRpcOptions>,
    ) -> DiscoveryOutcome {
        let options = options.unwrap_or_default();
        let now = self.clock.now_iso();
        let previous = self.previous_state(server);

        if server.is_builtin {
            self.set_state(
                &server.id,
                RuntimeSnapshot {
                    restart_count: previous.restart_count,
                    backoff_ms: 0,
                    last_heartbeat_at: Some(now),
                    last_error: None,
                },
            );
            return DiscoveryOutcome {
                status: DiscoveryStatus::Online,
                tools: server.tools.clone(),
                detail: format!(
                    "{} ferramenta(s) nativas prontas para execução.",
                    server.tools.len()
                ),
            };
        }

        if server.transport == McpTransport::Http {
            let allow_local = options.allow_local_http == Some(true) || allow_local_http_from_env();
            let url = match validate_mcp_http_endpoint(&server.endpoint, allow_local) {
                HttpEndpointValidation::Allowed { url } => url,
                HttpEndpointValidation::Blocked { reason } => {
                    self.set_state(
                        &server.id,
                        RuntimeSnapshot {
                            restart_count: previous.restart_count,
                            backoff_ms: 0,
                            last_heartbeat_at: Some(now),
                            last_error: Some(reason.clone()),
                        },
                    );
                    return DiscoveryOutcome {
                        status: DiscoveryStatus::Blocked,
                        tools: server.tools.clone(),
                        detail: reason,
                    };
                }
            };

            let timeout = options.timeout_ms.unwrap_or(5_000);
            let mut session_id: Option<String> = None;
            // Alguns endpoints HTTP stateless aceitam tools/list direto sem
            // initialize prévio.
            if let Ok(init) =
                call_http_mcp_json_rpc(&url, "initialize", &initialize_params(), timeout, None)
                    .await
            {
                session_id = init.session_id;
            }
            match call_http_mcp_json_rpc(
                &url,
                "tools/list",
                &json!({}),
                timeout,
                session_id.as_deref(),
            )
            .await
            {
                Ok(list) => {
                    let tools = map_raw_mcp_tools(list.result.get("tools"));
                    let _ = self.store.update_mcp_server_discovery(
                        &server.id,
                        McpServerStatus::Online.as_str(),
                        &tools,
                    );
                    self.mark_success(server, &previous, &now);
                    DiscoveryOutcome {
                        status: DiscoveryStatus::Online,
                        detail: format!(
                            "{} ferramenta(s) descobertas via MCP JSON-RPC 2.0 (HTTP).",
                            tools.len()
                        ),
                        tools,
                    }
                }
                Err(message) => {
                    self.mark_failure(&server.id, &previous, &now, message.clone());
                    DiscoveryOutcome {
                        status: DiscoveryStatus::Standby,
                        tools: server.tools.clone(),
                        detail: message,
                    }
                }
            }
        } else {
            let (command, command_args) =
                match validate_mcp_stdio_command(&server.endpoint, &McpStdioEnv::from_env()) {
                    StdioCommandValidation::Allowed { command, args } => (command, args),
                    StdioCommandValidation::Blocked { reason } => {
                        self.set_state(
                            &server.id,
                            RuntimeSnapshot {
                                restart_count: previous.restart_count,
                                backoff_ms: 0,
                                last_heartbeat_at: Some(now),
                                last_error: Some(reason.clone()),
                            },
                        );
                        return DiscoveryOutcome {
                            status: DiscoveryStatus::Blocked,
                            tools: server.tools.clone(),
                            detail: reason,
                        };
                    }
                };

            match call_stdio_mcp_json_rpc(
                &command,
                &command_args,
                "tools/list",
                &json!({}),
                &self.store.workspaces_dir(),
                options.timeout_ms.unwrap_or(7_000),
            )
            .await
            {
                Ok(result) => {
                    let tools = map_raw_mcp_tools(result.get("tools"));
                    let _ = self.store.update_mcp_server_discovery(
                        &server.id,
                        McpServerStatus::Online.as_str(),
                        &tools,
                    );
                    self.mark_success(server, &previous, &now);
                    DiscoveryOutcome {
                        status: DiscoveryStatus::Online,
                        detail: format!(
                            "{} ferramenta(s) descobertas via MCP JSON-RPC 2.0 (stdio).",
                            tools.len()
                        ),
                        tools,
                    }
                }
                Err(message) => {
                    self.mark_failure(&server.id, &previous, &now, message.clone());
                    DiscoveryOutcome {
                        status: DiscoveryStatus::Standby,
                        tools: server.tools.clone(),
                        detail: message,
                    }
                }
            }
        }
    }

    /// `invokeTool(server, toolName, args, options)` do Node.
    pub async fn invoke_tool(
        &self,
        server: &McpServerModel,
        tool_name: &str,
        args: Value,
        options: Option<McpRpcOptions>,
    ) -> Result<InvokeOutcome, String> {
        let options = options.unwrap_or_default();
        if !server.is_approved {
            return Err("Servidor MCP não aprovado para invocação de ferramentas.".to_owned());
        }
        let clean_tool = js_trim(tool_name).to_owned();
        if clean_tool.is_empty() {
            return Err("Informe o nome da ferramenta MCP a ser invocada.".to_owned());
        }

        let now = self.clock.now_iso();
        let previous = self.previous_state(server);
        let arguments = if js_truthy(&args) { args } else { json!({}) };
        let call_params = json!({ "name": &clean_tool, "arguments": arguments });

        let result = if server.transport == McpTransport::Http {
            let allow_local = options.allow_local_http == Some(true) || allow_local_http_from_env();
            match validate_mcp_http_endpoint(&server.endpoint, allow_local) {
                HttpEndpointValidation::Blocked { reason } => return Err(reason),
                HttpEndpointValidation::Allowed { url } => {
                    call_http_mcp_json_rpc(
                        &url,
                        "tools/call",
                        &call_params,
                        options.timeout_ms.unwrap_or(8_000),
                        None,
                    )
                    .await?
                    .result
                }
            }
        } else {
            match validate_mcp_stdio_command(&server.endpoint, &McpStdioEnv::from_env()) {
                StdioCommandValidation::Blocked { reason } => return Err(reason),
                StdioCommandValidation::Allowed { command, args } => {
                    call_stdio_mcp_json_rpc(
                        &command,
                        &args,
                        "tools/call",
                        &call_params,
                        &self.store.workspaces_dir(),
                        options.timeout_ms.unwrap_or(8_000),
                    )
                    .await?
                }
            }
        };

        self.mark_success(server, &previous, &now);

        let content_array: &[Value] = match result.get("content") {
            Some(Value::Array(items)) => items,
            _ => &[],
        };
        let text_snippet = content_array
            .iter()
            .filter(|item| item.is_object())
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        let text_snippet = js_trim(&text_snippet).to_owned();

        let summary = if text_snippet.is_empty() {
            format!(
                "Ferramenta \"{}\" executada via MCP JSON-RPC 2.0 ({}).",
                clean_tool,
                server.transport.upper()
            )
        } else {
            format!("{}: {}", clean_tool, js_slice(&text_snippet, 220))
        };

        Ok(InvokeOutcome {
            output: result,
            summary,
        })
    }

    /// `probeServer(server)` do Node.
    pub async fn probe_server(&self, server: &McpServerModel) -> McpSupervisedRuntimeEntry {
        let previous = self.previous_state(server);

        if !server.is_approved {
            return McpSupervisedRuntimeEntry {
                server_id: server.id.clone(),
                name: server.name.clone(),
                transport: server.transport,
                endpoint: server.endpoint.clone(),
                is_approved: false,
                runtime_state: RuntimeState::Standby,
                restart_count: previous.restart_count,
                backoff_ms: 0,
                tools_count: server.tools.len(),
                last_heartbeat_at: previous.last_heartbeat_at,
                last_error: Some("Aguardando aprovação administrativa.".to_owned()),
                protocol_version: Some("JSON-RPC 2.0".to_owned()),
            };
        }

        let now = self.clock.now_iso();

        if server.transport == McpTransport::Stdio {
            if server.is_builtin {
                let workspace_ok = self.store.workspaces_dir().exists();
                let next = RuntimeSnapshot {
                    restart_count: if workspace_ok {
                        previous.restart_count
                    } else {
                        previous.restart_count + 1
                    },
                    backoff_ms: if workspace_ok {
                        0
                    } else {
                        next_backoff(previous.backoff_ms)
                    },
                    last_heartbeat_at: Some(now),
                    last_error: if workspace_ok {
                        None
                    } else {
                        Some("Diretório de workspace MCP indisponível.".to_owned())
                    },
                };
                self.set_state(&server.id, next.clone());
                return McpSupervisedRuntimeEntry {
                    server_id: server.id.clone(),
                    name: server.name.clone(),
                    transport: McpTransport::Stdio,
                    endpoint: server.endpoint.clone(),
                    is_approved: true,
                    runtime_state: if workspace_ok {
                        RuntimeState::Online
                    } else {
                        RuntimeState::Backoff
                    },
                    restart_count: next.restart_count,
                    backoff_ms: next.backoff_ms,
                    tools_count: server.tools.len(),
                    last_heartbeat_at: next.last_heartbeat_at,
                    last_error: next.last_error,
                    protocol_version: Some("JSON-RPC 2.0".to_owned()),
                };
            }

            if let StdioCommandValidation::Blocked { reason } =
                validate_mcp_stdio_command(&server.endpoint, &McpStdioEnv::from_env())
            {
                self.set_state(
                    &server.id,
                    RuntimeSnapshot {
                        restart_count: previous.restart_count,
                        backoff_ms: 0,
                        last_heartbeat_at: Some(now.clone()),
                        last_error: Some(reason.clone()),
                    },
                );
                return McpSupervisedRuntimeEntry {
                    server_id: server.id.clone(),
                    name: server.name.clone(),
                    transport: McpTransport::Stdio,
                    endpoint: server.endpoint.clone(),
                    is_approved: true,
                    runtime_state: RuntimeState::Blocked,
                    restart_count: previous.restart_count,
                    backoff_ms: 0,
                    tools_count: server.tools.len(),
                    last_heartbeat_at: Some(now),
                    last_error: Some(reason),
                    protocol_version: Some("JSON-RPC 2.0".to_owned()),
                };
            }

            let discovery = self
                .discover_tools(
                    server,
                    Some(McpRpcOptions {
                        allow_local_http: None,
                        timeout_ms: Some(2_500),
                    }),
                )
                .await;
            let latest = self.current_state(server, &previous);
            return McpSupervisedRuntimeEntry {
                server_id: server.id.clone(),
                name: server.name.clone(),
                transport: McpTransport::Stdio,
                endpoint: server.endpoint.clone(),
                is_approved: true,
                runtime_state: match discovery.status {
                    DiscoveryStatus::Online => RuntimeState::Online,
                    DiscoveryStatus::Blocked => RuntimeState::Blocked,
                    DiscoveryStatus::Standby => RuntimeState::Backoff,
                },
                restart_count: latest.restart_count,
                backoff_ms: latest.backoff_ms,
                tools_count: discovery.tools.len(),
                last_heartbeat_at: latest.last_heartbeat_at,
                last_error: latest.last_error,
                protocol_version: Some("JSON-RPC 2.0".to_owned()),
            };
        }

        // HTTP / SSE MCP Server
        let allow_local = allow_local_http_from_env();
        if let HttpEndpointValidation::Blocked { reason } =
            validate_mcp_http_endpoint(&server.endpoint, allow_local)
        {
            self.set_state(
                &server.id,
                RuntimeSnapshot {
                    restart_count: previous.restart_count,
                    backoff_ms: 0,
                    last_heartbeat_at: Some(now.clone()),
                    last_error: Some(reason.clone()),
                },
            );
            return McpSupervisedRuntimeEntry {
                server_id: server.id.clone(),
                name: server.name.clone(),
                transport: McpTransport::Http,
                endpoint: server.endpoint.clone(),
                is_approved: true,
                runtime_state: RuntimeState::Blocked,
                restart_count: previous.restart_count,
                backoff_ms: 0,
                tools_count: server.tools.len(),
                last_heartbeat_at: Some(now),
                last_error: Some(reason),
                protocol_version: Some("JSON-RPC 2.0".to_owned()),
            };
        }

        let discovery = self
            .discover_tools(
                server,
                Some(McpRpcOptions {
                    allow_local_http: None,
                    timeout_ms: Some(2_000),
                }),
            )
            .await;
        let latest = self.current_state(server, &previous);
        McpSupervisedRuntimeEntry {
            server_id: server.id.clone(),
            name: server.name.clone(),
            transport: McpTransport::Http,
            endpoint: server.endpoint.clone(),
            is_approved: true,
            runtime_state: match discovery.status {
                DiscoveryStatus::Online => RuntimeState::Online,
                DiscoveryStatus::Blocked => RuntimeState::Blocked,
                DiscoveryStatus::Standby => RuntimeState::Backoff,
            },
            restart_count: latest.restart_count,
            backoff_ms: latest.backoff_ms,
            tools_count: discovery.tools.len(),
            last_heartbeat_at: latest.last_heartbeat_at,
            last_error: latest.last_error,
            protocol_version: Some("JSON-RPC 2.0".to_owned()),
        }
    }

    /// `listSupervisedStatus(runProbes)` do Node.
    pub async fn list_supervised_status(
        &self,
        run_probes: bool,
    ) -> Result<Vec<McpSupervisedRuntimeEntry>, String> {
        let servers = self.store.list_mcp_servers()?;
        if run_probes {
            let probes = servers.iter().map(|server| self.probe_server(server));
            return Ok(futures_util::future::join_all(probes).await);
        }
        Ok(servers
            .iter()
            .map(|server| {
                let previous = self
                    .runtime_state
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner())
                    .get(&server.id)
                    .cloned();
                let is_online = server.is_approved
                    && (server.status == McpServerStatus::Online || server.is_builtin);
                McpSupervisedRuntimeEntry {
                    server_id: server.id.clone(),
                    name: server.name.clone(),
                    transport: server.transport,
                    endpoint: server.endpoint.clone(),
                    is_approved: server.is_approved,
                    runtime_state: if !server.is_approved {
                        RuntimeState::Standby
                    } else if is_online {
                        RuntimeState::Online
                    } else {
                        RuntimeState::Standby
                    },
                    restart_count: previous
                        .as_ref()
                        .map(|state| state.restart_count)
                        .unwrap_or(0),
                    backoff_ms: previous.as_ref().map(|state| state.backoff_ms).unwrap_or(0),
                    tools_count: server.tools.len(),
                    last_heartbeat_at: previous
                        .as_ref()
                        .and_then(|state| state.last_heartbeat_at.clone())
                        .filter(|value| !value.is_empty())
                        .or_else(|| server.last_checked_at.clone()),
                    last_error: previous
                        .and_then(|state| state.last_error)
                        .filter(|value| !value.is_empty()),
                    protocol_version: Some("JSON-RPC 2.0".to_owned()),
                }
            })
            .collect())
    }
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::FixedClock;
    use axum::http::{HeaderMap, HeaderValue, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::post;
    use serde_json::json;

    const T0: i64 = 1_700_000_000_000;
    const T0_ISO: &str = "2023-11-14T22:13:20.000Z";

    fn tool(name: &str) -> McpToolDescriptor {
        McpToolDescriptor {
            name: name.to_owned(),
            description: format!("Ferramenta {name}"),
            requires_approval: false,
            input_hint: "{}".to_owned(),
        }
    }

    fn server(id: &str, transport: McpTransport, endpoint: &str) -> McpServerModel {
        McpServerModel {
            id: id.to_owned(),
            name: format!("Servidor {id}"),
            transport,
            endpoint: endpoint.to_owned(),
            description: String::new(),
            is_approved: true,
            is_builtin: false,
            status: McpServerStatus::Standby,
            tools: Vec::new(),
            last_checked_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    // ----------------------------------------------------------- validações

    #[test]
    fn endpoint_http_bloqueia_ssrf_e_respeita_allow_local() {
        let blocked = |reason: &str| {
            assert_eq!(
                validate_mcp_http_endpoint("http://169.254.169.254/latest/meta-data", false),
                HttpEndpointValidation::Blocked {
                    reason: "Endereço de metadados de nuvem bloqueado por política de segurança."
                        .to_owned()
                }
            );
            assert_eq!(
                validate_mcp_http_endpoint(
                    "http://metadata.google.internal/computeMetadata",
                    false
                )
                .reason(),
                Some(reason)
            );
        };
        blocked("Endereço de metadados de nuvem bloqueado por política de segurança.");
        assert!(!validate_mcp_http_endpoint("http://metadata/x", false).ok());
        assert!(!validate_mcp_http_endpoint("http://169.254.1.1/x", false).ok());

        let local_reason = "Endereços locais ou de rede privada são bloqueados por padrão em servidores MCP HTTP (configure MCP_ALLOW_LOCAL_HTTP=true se necessário).";
        for endpoint in [
            "http://127.0.0.1:8080/mcp",
            "http://10.0.0.15:9000/mcp",
            "http://192.168.1.50/mcp",
            "http://172.16.5.2/mcp",
            "http://localhost/mcp",
            "http://[::1]:8080/mcp",
            "http://[fc00::1]/mcp",
            "http://servidor.internal/mcp",
            "http://0.0.0.0/mcp",
        ] {
            assert_eq!(
                validate_mcp_http_endpoint(endpoint, false).reason(),
                Some(local_reason),
                "{endpoint}"
            );
        }
        // 172.32 não é RFC1918.
        assert!(validate_mcp_http_endpoint("http://172.32.0.1/mcp", false).ok());
        // allowLocal libera loopback.
        assert!(validate_mcp_http_endpoint("http://127.0.0.1:4123/mcp", true).ok());
        let ipv6 = validate_mcp_http_endpoint("http://[::1]:8080/mcp", true)
            .url()
            .cloned()
            .expect("ipv6");
        assert_eq!(ipv6.host(), "[::1]");
        assert_eq!(ipv6.port(), 8080);
        assert_eq!(ipv6.path(), "/mcp");
        assert!(validate_mcp_http_endpoint("https://mcp.example.com/sse", false).ok());

        assert_eq!(
            validate_mcp_http_endpoint("file:///etc/passwd", false),
            HttpEndpointValidation::Blocked {
                reason: "Apenas protocolos HTTP/HTTPS são permitidos para servidores MCP remotos."
                    .to_owned()
            }
        );
        assert_eq!(
            validate_mcp_http_endpoint("não é uma url", false),
            HttpEndpointValidation::Blocked {
                reason: "URL do servidor MCP inválida.".to_owned()
            }
        );
        // URL normalizada: caminho vazio vira `/`.
        let allowed = validate_mcp_http_endpoint("HTTP://Example.COM", false);
        assert_eq!(allowed.url().unwrap().to_string(), "http://example.com/");
        assert_eq!(allowed.url().unwrap().scheme(), "http");
    }

    #[test]
    fn comando_stdio_respeita_allowlist_e_ambiente() {
        let dev = McpStdioEnv::default();
        let prod = McpStdioEnv {
            is_production: true,
            allowed_packages: Vec::new(),
        };

        assert_eq!(
            validate_mcp_stdio_command("   ", &dev),
            StdioCommandValidation::Blocked {
                reason: "Comando stdio MCP vazio.".to_owned()
            }
        );
        assert_eq!(
            validate_mcp_stdio_command("node server.js; rm -rf /", &dev).reason(),
            Some("Caracteres de controle de shell são bloqueados no transporte stdio.")
        );
        assert_eq!(
            validate_mcp_stdio_command("bash -c id", &dev).reason(),
            Some("Binário \"bash\" não está na allowlist MCP stdio (node, python3).")
        );
        assert_eq!(
            validate_mcp_stdio_command("node ../../outside.js", &dev).reason(),
            Some("Argumento stdio bloqueado por conter travessia de diretório.")
        );
        assert_eq!(
            validate_mcp_stdio_command("node a\0b", &dev).reason(),
            Some("Argumento stdio bloqueado por conter travessia de diretório.")
        );

        let allowed = validate_mcp_stdio_command("node mcp-server.mjs", &dev);
        assert_eq!(allowed.command(), Some("node"));
        assert_eq!(allowed.args(), ["mcp-server.mjs"]);

        // npx só em desenvolvimento e com pacote da allowlist.
        let allowed =
            validate_mcp_stdio_command("npx -y @modelcontextprotocol/server-memory", &dev);
        assert_eq!(allowed.command(), Some("npx"));
        assert_eq!(
            validate_mcp_stdio_command("npx -y @modelcontextprotocol/server-memory", &prod)
                .reason(),
            Some("Binário \"npx\" não está na allowlist MCP stdio (node, python3).")
        );
        assert_eq!(
            validate_mcp_stdio_command("npx -y pacote.desconhecido", &dev).reason(),
            Some("Pacote MCP \"pacote.desconhecido\" não está na allowlist calmon_ALLOWED_MCP_PACKAGES.")
        );
        let with_extra = McpStdioEnv {
            is_production: false,
            allowed_packages: vec!["meu.pacote".to_owned()],
        };
        assert!(validate_mcp_stdio_command("uvx meu.pacote", &with_extra).ok());
    }

    // --------------------------------------------------------- servidor HTTP

    async fn mcp_handler(headers: HeaderMap, body: String) -> Response {
        let rpc: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
        let method = rpc.get("method").and_then(Value::as_str).unwrap_or("");
        let id = rpc.get("id").cloned().unwrap_or(Value::Null);
        match method {
            "initialize" => {
                let mut response = axum::Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "protocolVersion": "2024-11-05" },
                }))
                .into_response();
                response
                    .headers_mut()
                    .insert("mcp-session-id", HeaderValue::from_static("sess-1"));
                response
            }
            "tools/list" => {
                if headers
                    .get("mcp-session-id")
                    .and_then(|value| value.to_str().ok())
                    != Some("sess-1")
                {
                    return (StatusCode::UNAUTHORIZED, "sessão ausente").into_response();
                }
                axum::Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "tools": [{
                        "name": "weather.lookup",
                        "description": "Consulta clima remoto via HTTP MCP",
                        "inputSchema": { "type": "object", "properties": { "city": { "type": "string" } } },
                    }] },
                }))
                .into_response()
            }
            "tools/call" => {
                let city = rpc
                    .get("params")
                    .and_then(|params| params.get("arguments"))
                    .and_then(|arguments| arguments.get("city"))
                    .and_then(Value::as_str)
                    .unwrap_or("SP");
                axum::Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "content": [{ "type": "text", "text": format!("Clima em {city}: 24C") }] },
                }))
                .into_response()
            }
            _ => axum::Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "Method not found" },
            }))
            .into_response(),
        }
    }

    async fn sse_handler(body: String) -> Response {
        let rpc: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
        let id = rpc.get("id").cloned().unwrap_or(Value::Null);
        let method = rpc.get("method").and_then(Value::as_str).unwrap_or("");
        let payload = if method == "tools/list" {
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": [{ "name": "sse.tool", "description": "Via SSE" }] },
            })
        } else {
            json!({ "jsonrpc": "2.0", "id": id, "result": {} })
        };
        let body = format!("event: message\ndata: {payload}\n\n");
        (
            [(
                axum::http::header::CONTENT_TYPE,
                "text/event-stream; charset=utf-8",
            )],
            body,
        )
            .into_response()
    }

    async fn fail_handler() -> (StatusCode, &'static str) {
        (StatusCode::INTERNAL_SERVER_ERROR, "falha remota de teste")
    }

    async fn slow_handler() -> &'static str {
        tokio::time::sleep(Duration::from_millis(500)).await;
        "{}"
    }

    async fn chunked_handler() -> Response {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": { "tools": [{ "name": "chunked.tool", "description": "Em chunks" }] },
        })
        .to_string();
        let middle = payload.len() / 2;
        let chunks = vec![
            Ok::<_, std::io::Error>(axum::body::Bytes::from(payload[..middle].to_owned())),
            Ok(axum::body::Bytes::from(payload[middle..].to_owned())),
        ];
        Response::builder()
            .header("content-type", "application/json")
            .body(axum::body::Body::from_stream(futures_util::stream::iter(
                chunks,
            )))
            .expect("resposta chunked")
    }

    async fn fake_http_server() -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("porta efêmera");
        let address = listener.local_addr().expect("endereço");
        let app = axum::Router::new()
            .route("/mcp", post(mcp_handler))
            .route("/sse", post(sse_handler))
            .route("/fail", post(fail_handler))
            .route("/slow", post(slow_handler))
            .route("/chunked", post(chunked_handler));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }

    // ------------------------------------------------------------- store fake

    #[derive(Default)]
    struct FakeStore {
        workspaces: PathBuf,
        servers: Mutex<Vec<McpServerModel>>,
        updates: Mutex<Vec<(String, String, Vec<McpToolDescriptor>)>>,
    }

    impl FakeStore {
        fn new(workspaces: PathBuf, servers: Vec<McpServerModel>) -> Self {
            Self {
                workspaces,
                servers: Mutex::new(servers),
                updates: Mutex::new(Vec::new()),
            }
        }

        fn updates(&self) -> Vec<(String, String, Vec<McpToolDescriptor>)> {
            self.updates
                .lock()
                .unwrap_or_else(|poison| poison.into_inner())
                .clone()
        }
    }

    impl McpSupervisorStore for FakeStore {
        fn workspaces_dir(&self) -> PathBuf {
            self.workspaces.clone()
        }

        fn list_mcp_servers(&self) -> Result<Vec<McpServerModel>, String> {
            Ok(self
                .servers
                .lock()
                .unwrap_or_else(|poison| poison.into_inner())
                .clone())
        }

        fn update_mcp_server_discovery(
            &self,
            server_id: &str,
            status: &str,
            tools: &[McpToolDescriptor],
        ) -> Result<(), String> {
            self.updates
                .lock()
                .unwrap_or_else(|poison| poison.into_inner())
                .push((server_id.to_owned(), status.to_owned(), tools.to_vec()));
            Ok(())
        }
    }

    fn make_supervisor(store: FakeStore) -> McpRuntimeSupervisor<FakeStore> {
        McpRuntimeSupervisor::with_clock(store, Arc::new(FixedClock::new(T0)))
    }

    fn workspace_dir() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let workspaces = dir.path().join("workspaces");
        std::fs::create_dir_all(&workspaces).expect("workspaces");
        (dir, workspaces)
    }

    // --------------------------------------------------- discover/invoke HTTP

    #[tokio::test]
    async fn descobre_e_invoca_via_http_com_servidor_falso() {
        let (base, http_server) = fake_http_server().await;
        let (_dir, workspaces) = workspace_dir();
        let http_server_model = server("m1", McpTransport::Http, &format!("{base}/mcp"));
        let failing = server("m2", McpTransport::Http, &format!("{base}/fail"));
        let store = FakeStore::new(workspaces, vec![http_server_model.clone(), failing.clone()]);
        let supervisor = make_supervisor(store);

        let discovery = supervisor
            .discover_tools(
                &http_server_model,
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(2_000),
                }),
            )
            .await;
        assert_eq!(discovery.status, DiscoveryStatus::Online);
        assert_eq!(
            discovery.detail,
            "1 ferramenta(s) descobertas via MCP JSON-RPC 2.0 (HTTP)."
        );
        assert_eq!(discovery.tools.len(), 1);
        assert_eq!(discovery.tools[0].name, "weather.lookup");
        assert_eq!(
            discovery.tools[0].description,
            "Consulta clima remoto via HTTP MCP"
        );
        assert!(discovery.tools[0]
            .input_hint
            .contains("\"type\":\"object\""));

        let updates = supervisor.store().updates();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].0, "m1");
        assert_eq!(updates[0].1, "online");
        assert_eq!(updates[0].2[0].name, "weather.lookup");

        let invoked = supervisor
            .invoke_tool(
                &http_server_model,
                "weather.lookup",
                json!({ "city": "Curitiba" }),
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(2_000),
                }),
            )
            .await
            .expect("invoke http");
        assert_eq!(invoked.summary, "weather.lookup: Clima em Curitiba: 24C");
        assert_eq!(invoked.output["content"][0]["type"], "text");

        // Backoff exponencial quando o servidor responde 500.
        let first = supervisor
            .discover_tools(
                &failing,
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(2_000),
                }),
            )
            .await;
        assert_eq!(first.status, DiscoveryStatus::Standby);
        assert!(first.detail.starts_with("Servidor MCP HTTP respondeu 500:"));
        let second = supervisor
            .discover_tools(
                &failing,
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(2_000),
                }),
            )
            .await;
        assert_eq!(second.status, DiscoveryStatus::Standby);
        let statuses = supervisor
            .list_supervised_status(false)
            .await
            .expect("status");
        let m2 = statuses
            .iter()
            .find(|entry| entry.server_id == "m2")
            .expect("m2");
        assert_eq!(m2.restart_count, 2);
        assert_eq!(m2.backoff_ms, 4_000);
        assert!(m2
            .last_error
            .as_deref()
            .unwrap()
            .starts_with("Servidor MCP HTTP respondeu 500:"));

        // Resposta SSE também é aceita.
        let sse = server("m3", McpTransport::Http, &format!("{base}/sse"));
        let discovery = supervisor
            .discover_tools(
                &sse,
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(2_000),
                }),
            )
            .await;
        assert_eq!(discovery.status, DiscoveryStatus::Online);
        assert_eq!(discovery.tools[0].name, "sse.tool");

        // Timeout HTTP tem mensagem própria.
        let slow = server("m4", McpTransport::Http, &format!("{base}/slow"));
        let discovery = supervisor
            .discover_tools(
                &slow,
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(100),
                }),
            )
            .await;
        assert_eq!(discovery.status, DiscoveryStatus::Standby);
        assert!(discovery
            .detail
            .contains("Timeout (100 ms) aguardando resposta HTTP do servidor MCP."));

        // Corpo com `Transfer-Encoding: chunked` é decodificado.
        let chunked = server("m7", McpTransport::Http, &format!("{base}/chunked"));
        let discovery = supervisor
            .discover_tools(
                &chunked,
                Some(McpRpcOptions {
                    allow_local_http: Some(true),
                    timeout_ms: Some(2_000),
                }),
            )
            .await;
        assert_eq!(discovery.status, DiscoveryStatus::Online);
        assert_eq!(discovery.tools[0].name, "chunked.tool");

        // SSRF bloqueado sem tocar na rede.
        let metadata = server("m5", McpTransport::Http, "http://169.254.169.254/x");
        let discovery = supervisor.discover_tools(&metadata, None).await;
        assert_eq!(discovery.status, DiscoveryStatus::Blocked);
        assert_eq!(
            discovery.detail,
            "Endereço de metadados de nuvem bloqueado por política de segurança."
        );

        // Loopback sem allowLocal.
        let loopback = server("m6", McpTransport::Http, &format!("{base}/mcp"));
        let discovery = supervisor.discover_tools(&loopback, None).await;
        assert_eq!(discovery.status, DiscoveryStatus::Blocked);
        assert!(discovery
            .detail
            .starts_with("Endereços locais ou de rede privada são bloqueados"));

        http_server.abort();
    }

    // -------------------------------------------------- discover/invoke stdio

    const MCP_STDIO_SCRIPT: &str = r#"
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05' } }) + '\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'math.double', description: 'Dobra numero', inputSchema: { type: 'object' } }] } }) + '\n');
  } else if (msg.method === 'tools/call') {
    const n = Number(msg.params?.arguments?.n || 0);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(n * 2) }] } }) + '\n');
  }
});
"#;

    const MCP_STDIO_ERROR_SCRIPT: &str = r#"
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id === 2) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'quebrou' } }) + '\n');
  }
});
"#;

    #[tokio::test]
    async fn descobre_e_invoca_via_stdio_com_processo_falso() {
        let (_dir, workspaces) = workspace_dir();
        std::fs::write(workspaces.join("mcp_ok.cjs"), MCP_STDIO_SCRIPT).expect("script");
        std::fs::write(workspaces.join("mcp_error.cjs"), MCP_STDIO_ERROR_SCRIPT).expect("script");

        let store = FakeStore::new(workspaces, Vec::new());
        let supervisor = make_supervisor(store);

        let stdio = server("s1", McpTransport::Stdio, "node mcp_ok.cjs");
        let discovery = supervisor.discover_tools(&stdio, None).await;
        assert_eq!(
            discovery.status,
            DiscoveryStatus::Online,
            "{}",
            discovery.detail
        );
        assert_eq!(
            discovery.detail,
            "1 ferramenta(s) descobertas via MCP JSON-RPC 2.0 (stdio)."
        );
        assert_eq!(discovery.tools[0].name, "math.double");

        let invoked = supervisor
            .invoke_tool(&stdio, "math.double", json!({ "n": 21 }), None)
            .await
            .expect("invoke stdio");
        assert_eq!(invoked.summary, "math.double: 42");

        // Erro JSON-RPC do servidor stdio.
        let failing = server("s2", McpTransport::Stdio, "node mcp_error.cjs");
        let discovery = supervisor.discover_tools(&failing, None).await;
        assert_eq!(discovery.status, DiscoveryStatus::Standby);
        assert_eq!(discovery.detail, "MCP stdio erro -32000: quebrou");

        // Processo que encerra antes de responder.
        let exiting = server("s3", McpTransport::Stdio, "node -e process.exit(3)");
        let discovery = supervisor.discover_tools(&exiting, None).await;
        assert_eq!(discovery.status, DiscoveryStatus::Standby);
        assert!(
            discovery
                .detail
                .starts_with("Processo MCP stdio encerrou (código 3) antes de responder"),
            "{}",
            discovery.detail
        );

        // Timeout.
        let silent = server(
            "s4",
            McpTransport::Stdio,
            "node -e setInterval(function(){},1000)",
        );
        let discovery = supervisor
            .discover_tools(
                &silent,
                Some(McpRpcOptions {
                    allow_local_http: None,
                    timeout_ms: Some(200),
                }),
            )
            .await;
        assert_eq!(discovery.status, DiscoveryStatus::Standby);
        assert_eq!(
            discovery.detail,
            "Timeout (200 ms) aguardando resposta JSON-RPC do processo MCP stdio."
        );

        // Binário fora da allowlist.
        let blocked = server("s5", McpTransport::Stdio, "bash -c id");
        let discovery = supervisor.discover_tools(&blocked, None).await;
        assert_eq!(discovery.status, DiscoveryStatus::Blocked);
        assert_eq!(
            discovery.detail,
            "Binário \"bash\" não está na allowlist MCP stdio (node, python3)."
        );

        // Servidor não aprovado não invoca.
        let mut pending = stdio.clone();
        pending.is_approved = false;
        assert_eq!(
            supervisor
                .invoke_tool(&pending, "math.double", json!({}), None)
                .await,
            Err("Servidor MCP não aprovado para invocação de ferramentas.".to_owned())
        );
        assert_eq!(
            supervisor.invoke_tool(&stdio, "  ", json!({}), None).await,
            Err("Informe o nome da ferramenta MCP a ser invocada.".to_owned())
        );
    }

    // -------------------------------------------------------- probe e status

    #[tokio::test]
    async fn probe_e_status_supervisionado() {
        let (_dir, workspaces) = workspace_dir();

        let mut builtin = server("builtin", McpTransport::Stdio, "nativo");
        builtin.is_builtin = true;
        builtin.status = McpServerStatus::Online;
        builtin.tools = vec![tool("nativa")];
        builtin.last_checked_at = Some("2026-01-02T03:04:05.000Z".to_owned());

        let mut approved_online = server("ok", McpTransport::Http, "https://mcp.example.com/sse");
        approved_online.status = McpServerStatus::Online;

        let mut pending = server("pendente", McpTransport::Stdio, "node x.js");
        pending.is_approved = false;

        let blocked = server("bloqueado", McpTransport::Stdio, "bash -c id");

        let store = FakeStore::new(
            workspaces.clone(),
            vec![
                builtin.clone(),
                approved_online.clone(),
                pending.clone(),
                blocked.clone(),
            ],
        );
        let supervisor = make_supervisor(store);

        let entry = supervisor.probe_server(&builtin).await;
        assert_eq!(entry.runtime_state, RuntimeState::Online);
        assert_eq!(entry.restart_count, 0);
        assert_eq!(entry.backoff_ms, 0);
        assert_eq!(entry.tools_count, 1);
        assert_eq!(entry.last_heartbeat_at.as_deref(), Some(T0_ISO));
        assert_eq!(entry.last_error, None);
        assert_eq!(entry.protocol_version.as_deref(), Some("JSON-RPC 2.0"));

        let entry = supervisor.probe_server(&pending).await;
        assert_eq!(entry.runtime_state, RuntimeState::Standby);
        assert!(!entry.is_approved);
        assert_eq!(
            entry.last_error.as_deref(),
            Some("Aguardando aprovação administrativa.")
        );

        let entry = supervisor.probe_server(&blocked).await;
        assert_eq!(entry.runtime_state, RuntimeState::Blocked);
        assert_eq!(entry.backoff_ms, 0);
        assert_eq!(
            entry.last_error.as_deref(),
            Some("Binário \"bash\" não está na allowlist MCP stdio (node, python3).")
        );

        // HTTP de metadados é bloqueado sem tocar na rede.
        let metadata = server("meta", McpTransport::Http, "http://169.254.169.254/x");
        let entry = supervisor.probe_server(&metadata).await;
        assert_eq!(entry.runtime_state, RuntimeState::Blocked);
        assert_eq!(
            entry.last_error.as_deref(),
            Some("Endereço de metadados de nuvem bloqueado por política de segurança.")
        );

        // Workspace ausente deixa o servidor nativo em backoff.
        let missing = FakeStore::new(workspaces.join("nao_existe"), vec![builtin.clone()]);
        let supervisor = make_supervisor(missing);
        let entry = supervisor.probe_server(&builtin).await;
        assert_eq!(entry.runtime_state, RuntimeState::Backoff);
        assert_eq!(entry.restart_count, 1);
        assert_eq!(entry.backoff_ms, 2_000);
        assert_eq!(
            entry.last_error.as_deref(),
            Some("Diretório de workspace MCP indisponível.")
        );

        // Status sem probes: nativo aprovado aparece online mesmo em backoff
        // (o Node só olha `status === 'online' || is_builtin`), mas o erro do
        // runtime continua exposto.
        let statuses = supervisor
            .list_supervised_status(false)
            .await
            .expect("status");
        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].runtime_state, RuntimeState::Online);
        assert_eq!(
            statuses[0].last_error.as_deref(),
            Some("Diretório de workspace MCP indisponível.")
        );
    }

    #[tokio::test]
    async fn status_geral_sem_probes_reflete_estado_persistido() {
        let (_dir, workspaces) = workspace_dir();
        let mut builtin = server("builtin", McpTransport::Stdio, "nativo");
        builtin.is_builtin = true;
        let mut online = server("ok", McpTransport::Http, "https://mcp.example.com/sse");
        online.status = McpServerStatus::Online;
        let mut pending = server("pendente", McpTransport::Stdio, "node x.js");
        pending.is_approved = false;
        let standby = server("espera", McpTransport::Http, "https://mcp.example.com/2");

        let store = FakeStore::new(workspaces.clone(), vec![builtin, online, pending, standby]);
        let supervisor = make_supervisor(store);
        let statuses = supervisor
            .list_supervised_status(false)
            .await
            .expect("status");
        let by_id = |id: &str| {
            statuses
                .iter()
                .find(|entry| entry.server_id == id)
                .cloned()
                .expect(id)
        };
        assert_eq!(by_id("builtin").runtime_state, RuntimeState::Online);
        assert_eq!(by_id("ok").runtime_state, RuntimeState::Online);
        assert_eq!(by_id("pendente").runtime_state, RuntimeState::Standby);
        assert_eq!(by_id("espera").runtime_state, RuntimeState::Standby);
        assert_eq!(by_id("espera").last_heartbeat_at, None);
        assert_eq!(
            by_id("espera").protocol_version.as_deref(),
            Some("JSON-RPC 2.0")
        );

        // Probes reais sem rede: nativo online e bloqueado por allowlist.
        let mut probe_store_servers = vec![
            {
                let mut native = server("n1", McpTransport::Stdio, "nativo");
                native.is_builtin = true;
                native
            },
            server("b1", McpTransport::Stdio, "bash -c id"),
        ];
        let probe_store = FakeStore::new(workspaces, probe_store_servers.clone());
        let probe_supervisor = make_supervisor(probe_store);
        let probed = probe_supervisor
            .list_supervised_status(true)
            .await
            .expect("probes");
        assert_eq!(probed.len(), 2);
        assert_eq!(probed[0].runtime_state, RuntimeState::Online);
        assert_eq!(probed[1].runtime_state, RuntimeState::Blocked);
        probe_store_servers.clear();
    }
}
