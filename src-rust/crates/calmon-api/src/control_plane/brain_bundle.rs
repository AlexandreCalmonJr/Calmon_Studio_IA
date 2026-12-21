//! Bundle duplo do Cérebro: artefatos do servidor e pacote ZIP.
//!
//! Porte fiel de `buildDualModeServerArtifacts`/`sanitizeDbName`
//! (`src/services/brain/brainArchitectureEngine.ts`) e de
//! `resolveDeploymentOptions`/`buildDualModeBundleZip`
//! (`server/brain/brainServer.ts`): mesmas normalizações, mesmos 14 artefatos
//! (condicionais por `enableGoGateway`/`enablePythonWorker`) e as mesmas
//! templates transcritas verbatim. O golden
//! `tests/golden/bundle_artifacts.golden.json` compara opções e arquivos
//! contra o Node real.
//!
//! A seleção do "bundle duplo" (`opts.mode`) não filtra os artefatos no Node:
//! os 8 arquivos-base saem sempre, com o modo só aparecendo no `.env.example`.
//!
//! # Diferenças declaradas
//!
//! - O ZIP usa entradas armazenadas (método 0) do [`ZipWriter`], enquanto o
//!   Node usa DEFLATE nível 6 do JSZip; o conteúdo descomprimido é o mesmo.
//! - `port` é `u16`: o JS mantém frações (`8080.5`), aqui o valor é truncado
//!   (o golden só cobre inteiros).
//! - Cortes de string seguem unidades UTF-16 ([`js_slice`]), que descartam um
//!   par substituto partido ao meio (o JS manteria o surrogate solto).
//! - O JSZip datava as entradas com a hora local da máquina; aqui o timestamp
//!   entra por parâmetro (`modified_ms`) e vira data DOS em UTC.

use std::collections::HashSet;

use calmon_storage::{js_slice, js_string, js_trim, js_truthy};
use serde::Serialize;
use serde_json::Value;

use crate::control_plane::zip::{ZipError, ZipWriter};

/// Nome padrão do Cérebro.
const DEFAULT_BRAIN_NAME: &str = "Cérebro Calmon Studio Principal";
/// Pasta padrão de dados do modo local.
const DEFAULT_DATA_DIR: &str = "~/Calmon-Brain";
/// Nome padrão do banco PostgreSQL.
const DEFAULT_POSTGRES_DB: &str = "calmon_brain";
/// Nome padrão do assistente.
const DEFAULT_ASSISTANT_NAME: &str = "Calmon IA";
/// Porta padrão do servidor.
const DEFAULT_PORT: u16 = 3000;
/// Raiz das entradas do ZIP do servidor.
const BUNDLE_ROOT: &str = "calmon-brain-server";

/// Modo do banco do Cérebro empacotado (o `BrainMode` do Node sem `cloud`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub enum DeploymentMode {
    /// SQLite WAL local, sem Docker.
    #[default]
    #[serde(rename = "local_sqlite")]
    LocalSqlite,
    /// Docker Compose com PostgreSQL + pgvector + Redis.
    #[serde(rename = "docker_postgres")]
    DockerPostgres,
}

impl DeploymentMode {
    /// Valor textual usado nas templates e no JSON, igual ao Node.
    pub fn as_str(self) -> &'static str {
        match self {
            DeploymentMode::LocalSqlite => "local_sqlite",
            DeploymentMode::DockerPostgres => "docker_postgres",
        }
    }
}

/// Opções resolvidas de implantação (o `BrainDeploymentOptions` do Node).
///
/// Serializa com os mesmos nomes camelCase e na mesma ordem do Node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentOptions {
    /// Nome do Cérebro (até 64 unidades UTF-16).
    pub brain_name: String,
    /// Modo do banco.
    pub mode: DeploymentMode,
    /// Porta entre 1024 e 65535.
    pub port: u16,
    /// Inclui o serviço Ollama no Compose.
    pub enable_ollama: bool,
    /// Inclui o proxy Caddy no Compose.
    pub enable_remote_gateway: bool,
    /// Inclui o worker Python no Compose.
    pub enable_python_worker: bool,
    /// Inclui o gateway Go no Compose.
    pub enable_go_gateway: bool,
    /// Pasta de dados local (até 120 unidades UTF-16).
    pub data_dir: String,
    /// Nome do banco PostgreSQL (bruto; o bundle sanitiza).
    pub postgres_db: String,
    /// Nome do assistente (até 32 unidades UTF-16).
    pub assistant_name: String,
}

impl Default for DeploymentOptions {
    fn default() -> Self {
        Self {
            brain_name: DEFAULT_BRAIN_NAME.to_owned(),
            mode: DeploymentMode::LocalSqlite,
            port: DEFAULT_PORT,
            enable_ollama: true,
            enable_remote_gateway: true,
            enable_python_worker: true,
            enable_go_gateway: true,
            data_dir: DEFAULT_DATA_DIR.to_owned(),
            postgres_db: DEFAULT_POSTGRES_DB.to_owned(),
            assistant_name: DEFAULT_ASSISTANT_NAME.to_owned(),
        }
    }
}

/// Um arquivo gerado do servidor (o `GeneratedServerArtifact` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GeneratedArtifact {
    /// Caminho relativo à raiz do pacote.
    pub path: String,
    /// Linguagem declarada (yaml, dockerfile, env, typescript, bash, caddy,
    /// markdown, go, python ou text).
    pub language: String,
    /// Descrição em português.
    pub description: String,
    /// Conteúdo completo do arquivo.
    pub content: String,
}

/// Pacote do servidor: arquivos, ZIP pronto e nome do download.
#[derive(Debug)]
pub struct BundleZip {
    /// Os artefatos que entraram no ZIP.
    pub files: Vec<GeneratedArtifact>,
    /// Bytes do ZIP (entradas armazenadas).
    pub zip: Vec<u8>,
    /// Nome do arquivo, com o slug do modo.
    pub filename: String,
}

/// `resolveDeploymentOptions` de `server/brain/brainServer.ts`.
///
/// Reproduz a coerção do JS: `||` usa truthiness, `String(...)` aceita
/// qualquer valor JSON, `Boolean(x)` para as flags (`'false'`, `[]` e `{}`
/// viram `true`; `0`, `''` e `null` viram `false`) e `Number(...)` para a porta
/// (`"8080"` → 8080, `"abc"` → 3000, `null` → 3000).
pub fn resolve_deployment_options(body: &Value) -> DeploymentOptions {
    let defaults = DeploymentOptions::default();

    let raw_mode = match body.get("mode") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => defaults.mode.as_str().to_owned(),
    };
    let mode = if raw_mode == "local_sqlite" {
        DeploymentMode::LocalSqlite
    } else {
        DeploymentMode::DockerPostgres
    };

    let port_value = match body.get("port") {
        Some(value) if js_truthy(value) => js_number(value),
        _ => f64::from(defaults.port),
    };
    // `Number(...) || 3000`: NaN e 0 (inclusive -0) caem no padrão.
    let port_number = if port_value == 0.0 || port_value.is_nan() {
        3000.0
    } else {
        port_value
    };
    // `Math.min(65535, Math.max(1024, ...))`.
    let port = port_number.clamp(1024.0, 65535.0) as u16;

    DeploymentOptions {
        brain_name: resolve_string_field(body, "brainName", &defaults.brain_name, 64),
        mode,
        port,
        enable_ollama: resolve_bool_field(body, "enableOllama"),
        enable_remote_gateway: resolve_bool_field(body, "enableRemoteGateway"),
        enable_python_worker: resolve_bool_field(body, "enablePythonWorker"),
        enable_go_gateway: resolve_bool_field(body, "enableGoGateway"),
        data_dir: resolve_string_field(body, "dataDir", &defaults.data_dir, 120),
        postgres_db: resolve_string_field(body, "postgresDb", &defaults.postgres_db, 40),
        assistant_name: resolve_string_field(body, "assistantName", DEFAULT_ASSISTANT_NAME, 32),
    }
}

/// `String(body?.key || fallback).trim().slice(0, max) || fallback`.
fn resolve_string_field(body: &Value, key: &str, fallback: &str, max_units: usize) -> String {
    let raw = match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    };
    let sliced = js_slice(js_trim(&raw), max_units);
    if sliced.is_empty() {
        fallback.to_owned()
    } else {
        sliced
    }
}

/// `body?.key !== undefined ? Boolean(body.key) : true`.
fn resolve_bool_field(body: &Value, key: &str) -> bool {
    match body.get(key) {
        Some(value) => js_truthy(value),
        None => true,
    }
}

/// `Number(value)` do JS para os tipos que chegam em JSON.
///
/// Duplicado localmente de `routes::brain` (o helper de lá é privado da árvore
/// de rotas) com a mesma semântica: `null` → 0, booleano → 1/0, número como
/// está, string pelo literal do JS, array via `Array.prototype.toString` e
/// objeto → NaN.
fn js_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(boolean) => {
            if *boolean {
                1.0
            } else {
                0.0
            }
        }
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => js_number_text(text),
        Value::Array(items) => {
            let joined = items.iter().map(js_string).collect::<Vec<_>>().join(",");
            js_number_text(&joined)
        }
        Value::Object(_) => f64::NAN,
    }
}

/// `Number(text)` do JS (gramática `StringNumericLiteral`).
fn js_number_text(text: &str) -> f64 {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return 0.0;
    }
    match trimmed {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0b", 2),
        ("0B", 2),
        ("0o", 8),
        ("0O", 8),
    ] {
        if let Some(digits) = trimmed.strip_prefix(prefix) {
            return parse_js_radix(digits, radix);
        }
    }
    if is_js_decimal_literal(trimmed) {
        return trimmed.parse::<f64>().unwrap_or(f64::NAN);
    }
    f64::NAN
}

/// Dígitos de `0x`/`0b`/`0o` (sem sinal e com ao menos um dígito válido).
fn parse_js_radix(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut exact: Option<u128> = Some(0);
    let mut approx = 0.0_f64;
    for character in digits.chars() {
        let Some(digit) = character.to_digit(radix) else {
            return f64::NAN;
        };
        exact = exact
            .and_then(|value| value.checked_mul(u128::from(radix)))
            .and_then(|value| value.checked_add(u128::from(digit)));
        approx = approx * f64::from(radix) + f64::from(digit);
    }
    exact.map(|value| value as f64).unwrap_or(approx)
}

/// Gramática `StrDecimalLiteral` do ECMAScript (`Infinity` já tratado).
fn is_js_decimal_literal(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut index = 0;
    if index < bytes.len() && (bytes[index] == b'+' || bytes[index] == b'-') {
        index += 1;
    }
    let start = index;
    while index < bytes.len() && bytes[index].is_ascii_digit() {
        index += 1;
    }
    let mut digits = index - start;
    if index < bytes.len() && bytes[index] == b'.' {
        index += 1;
        let start = index;
        while index < bytes.len() && bytes[index].is_ascii_digit() {
            index += 1;
        }
        digits += index - start;
    }
    if digits == 0 {
        return false;
    }
    if index < bytes.len() && (bytes[index] == b'e' || bytes[index] == b'E') {
        index += 1;
        if index < bytes.len() && (bytes[index] == b'+' || bytes[index] == b'-') {
            index += 1;
        }
        let start = index;
        while index < bytes.len() && bytes[index].is_ascii_digit() {
            index += 1;
        }
        if index == start {
            return false;
        }
    }
    index == bytes.len()
}

/// `sanitizeDbName` do Node: minúsculas, fora `[a-z0-9_]` vira `_`, sem `_`
/// iniciais, no máximo 40 unidades e nunca vazio.
fn sanitize_db_name(name: &str) -> String {
    let source = if name.is_empty() {
        DEFAULT_POSTGRES_DB
    } else {
        name
    };
    let lowered = source.to_lowercase();
    let mut replaced = String::with_capacity(lowered.len());
    for character in lowered.chars() {
        let keep = character.is_ascii()
            && (character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_');
        if keep {
            replaced.push(character);
        } else {
            // O regex do JS (sem flag `u`) troca CADA unidade UTF-16 por `_`.
            for _ in 0..character.len_utf16() {
                replaced.push('_');
            }
        }
    }
    let sliced = js_slice(replaced.trim_start_matches('_'), 40);
    if sliced.is_empty() {
        DEFAULT_POSTGRES_DB.to_owned()
    } else {
        sliced
    }
}

/// `String(text || fallback).trim().slice(0, max) || fallback`.
fn trim_slice_or(text: &str, max_units: usize, fallback: &str) -> String {
    let raw = if text.is_empty() { fallback } else { text };
    let sliced = js_slice(js_trim(raw), max_units);
    if sliced.is_empty() {
        fallback.to_owned()
    } else {
        sliced
    }
}

/// As normalizações que `buildDualModeServerArtifacts` refaz sobre `partial`.
fn normalize_options(options: &DeploymentOptions) -> DeploymentOptions {
    let port_number = if options.port == 0 {
        f64::from(DEFAULT_PORT)
    } else {
        f64::from(options.port)
    };
    DeploymentOptions {
        brain_name: trim_slice_or(&options.brain_name, 64, DEFAULT_BRAIN_NAME),
        mode: options.mode,
        port: port_number.clamp(1024.0, 65535.0) as u16,
        enable_ollama: options.enable_ollama,
        enable_remote_gateway: options.enable_remote_gateway,
        enable_python_worker: options.enable_python_worker,
        enable_go_gateway: options.enable_go_gateway,
        data_dir: trim_slice_or(&options.data_dir, 120, DEFAULT_DATA_DIR),
        postgres_db: sanitize_db_name(&options.postgres_db),
        assistant_name: trim_slice_or(&options.assistant_name, 32, DEFAULT_ASSISTANT_NAME),
    }
}

/// Volumes extras do Compose, na ordem do Node e pulando os desligados.
fn extra_volumes(opts: &DeploymentOptions) -> String {
    let mut lines: Vec<&str> = Vec::new();
    if opts.enable_ollama {
        lines.push("  calmon_ollama_models:");
    }
    if opts.enable_remote_gateway {
        lines.push("  calmon_caddy_data:\n  calmon_caddy_config:");
    }
    lines.join("\n")
}

/// `ollamaBlock` do Node: serviço Ollama opcional do Compose.
const OLLAMA_BLOCK: &str = r#"
  # Motor local opcional de modelos privados (ativar com: docker compose --profile local-ai up -d)
  calmon-ollama:
    image: ollama/ollama:latest
    container_name: calmon-ollama
    profiles: ["local-ai"]
    restart: unless-stopped
    ports:
      - "11434:11434"
    volumes:
      - calmon_ollama_models:/root/.ollama
"#;

/// `ollamaBlock` do Node: serviço Ollama opcional do Compose. Vazio quando desligado.
fn ollama_block(opts: &DeploymentOptions) -> String {
    if opts.enable_ollama {
        OLLAMA_BLOCK.to_owned()
    } else {
        String::new()
    }
}

/// `gatewayBlock` do Node: proxy Caddy opcional do Compose.
const GATEWAY_BLOCK: &str = r#"
  # Proxy HTTPS automático para acesso remoto seguro do App Android (ativar com: --profile remote)
  calmon-gateway:
    image: caddy:2-alpine
    container_name: calmon-gateway
    profiles: ["remote"]
    restart: unless-stopped
    depends_on:
      - calmon-brain-api
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - calmon_caddy_data:/data
      - calmon_caddy_config:/config
"#;

/// `gatewayBlock` do Node: proxy Caddy opcional do Compose. Vazio quando desligado.
fn gateway_block(opts: &DeploymentOptions) -> String {
    if opts.enable_remote_gateway {
        GATEWAY_BLOCK.to_owned()
    } else {
        String::new()
    }
}

/// `pythonWorkerBlock` do Node: worker Python opcional do Compose.
const PYTHON_WORKER_BLOCK: &str = r#"
  # Worker Python 3.11 para RAG híbrido FTS5+vetores, extração Hermes e automações (--profile python-worker)
  calmon-python-worker:
    build:
      context: ./services/python-worker
      dockerfile: Dockerfile
    container_name: calmon-python-worker
    profiles: ["python-worker"]
    restart: unless-stopped
    environment:
      - BRAIN_API_URL=http://calmon-brain-api:3000
      - REDIS_URL=redis://calmon-brain-redis:6379
    volumes:
      - calmon_brain_storage:/app/storage:ro
"#;

/// `pythonWorkerBlock` do Node: worker Python opcional do Compose. Vazio quando desligado.
fn python_worker_block(opts: &DeploymentOptions) -> String {
    if opts.enable_python_worker {
        PYTHON_WORKER_BLOCK.to_owned()
    } else {
        String::new()
    }
}

/// `goGatewayBlock` do Node: gateway Go opcional do Compose.
const GO_GATEWAY_BLOCK: &str = r#"
  # Serviço Go (Edge Gateway + WebSockets + Crawler Concorrente) (--profile go-gateway)
  calmon-go-gateway:
    build:
      context: ./services/go-gateway
      dockerfile: Dockerfile
    container_name: calmon-go-gateway
    profiles: ["go-gateway"]
    restart: unless-stopped
    depends_on:
      - calmon-brain-api
    ports:
      - "${GO_GATEWAY_PORT:-8080}:8080"
    environment:
      - UPSTREAM_BRAIN_URL=http://calmon-brain-api:3000
      - GATEWAY_PORT=8080
      - RATE_LIMIT_RPS=40
      - INTERNAL_GATEWAY_TOKEN=${INTERNAL_GATEWAY_TOKEN:-}
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:8080/gateway/health"]
      interval: 20s
      timeout: 4s
      retries: 3
"#;

/// `goGatewayBlock` do Node: gateway Go opcional do Compose. Vazio quando desligado.
fn go_gateway_block(opts: &DeploymentOptions) -> String {
    if opts.enable_go_gateway {
        GO_GATEWAY_BLOCK.to_owned()
    } else {
        String::new()
    }
}

/// `dockerCompose` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn docker_compose(opts: &DeploymentOptions) -> String {
    let ollama_block = ollama_block(opts);
    let gateway_block = gateway_block(opts);
    let python_worker_block = python_worker_block(opts);
    let go_gateway_block = go_gateway_block(opts);
    let extra_volumes = extra_volumes(opts);
    let mut out = String::new();
    out.push_str(
        r#"# Calmon Studio — Cérebro Dual-Mode (Docker Compose Avançado)
# Suba o núcleo completo com: docker compose up -d
# Com IA local Ollama:          docker compose --profile local-ai up -d
# Com HTTPS remoto (Caddy):     docker compose --profile remote up -d

services:
  calmon-brain-api:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: calmon-brain-api
    restart: unless-stopped
    ports:
      - "${PORT:-"#,
    );
    out.push_str(&opts.port.to_string());
    out.push_str(
        r#"}:3000"
    environment:
      - NODE_ENV=production
      - PORT=3000
      - BRAIN_MODE=docker_postgres
      - BRAIN_NAME=${BRAIN_NAME:-"#,
    );
    out.push_str(&opts.brain_name);
    out.push_str(
        r#"}
      - ASSISTANT_NAME=${ASSISTANT_NAME:-"#,
    );
    out.push_str(&opts.assistant_name);
    out.push_str(r#"}
      - DATABASE_URL=postgresql://${POSTGRES_USER:-calmon}:${POSTGRES_PASSWORD:?Defina POSTGRES_PASSWORD no .env}@calmon-brain-db:5432/${POSTGRES_DB:-"#);
    out.push_str(&opts.postgres_db);
    out.push_str(
        r#"}
      - REDIS_URL=redis://calmon-brain-redis:6379
      - GEMINI_API_KEY=${GEMINI_API_KEY:-}
      - GITHUB_TOKEN=${GITHUB_TOKEN:-}
      - OLLAMA_HOST=${OLLAMA_HOST:-http://calmon-ollama:11434}
      - JWT_SECRET=${JWT_SECRET:?Defina JWT_SECRET no .env}
      - MDNS_ENABLED=true
    depends_on:
      calmon-brain-db:
        condition: service_healthy
      calmon-brain-redis:
        condition: service_healthy
    volumes:
      - calmon_brain_storage:/app/storage
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/api/v1/brain/health"]
      interval: 20s
      timeout: 5s
      retries: 3

  calmon-brain-db:
    image: pgvector/pgvector:pg16
    container_name: calmon-brain-db
    restart: unless-stopped
    environment:
      - POSTGRES_USER=${POSTGRES_USER:-calmon}
      - POSTGRES_PASSWORD=${POSTGRES_PASSWORD:?Defina POSTGRES_PASSWORD no .env}
      - POSTGRES_DB=${POSTGRES_DB:-"#,
    );
    out.push_str(&opts.postgres_db);
    out.push_str(
        r#"}
    volumes:
      - calmon_pg_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-calmon} -d ${POSTGRES_DB:-"#,
    );
    out.push_str(&opts.postgres_db);
    out.push_str(
        r#"}"]
      interval: 10s
      timeout: 5s
      retries: 5

  calmon-brain-redis:
    image: redis:7-alpine
    container_name: calmon-brain-redis
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - calmon_redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 3s
      retries: 5
"#,
    );
    out.push_str(&ollama_block);
    out.push_str(&gateway_block);
    out.push_str(&python_worker_block);
    out.push_str(&go_gateway_block);
    out.push_str(
        r#"
volumes:
  calmon_brain_storage:
  calmon_pg_data:
  calmon_redis_data:
"#,
    );
    out.push_str(&extra_volumes);
    out.push('\n');
    out
}

/// `dockerfile` do Node: imagem multi-stage Node 22 Alpine.
const DOCKERFILE: &str = r#"# Imagem multi-stage ultra-leve (~90MB) para o Cérebro Calmon Studio em TypeScript/Node 22
FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY --from=builder /app/package*.json ./
RUN npm ci --omit=dev && mkdir -p /app/storage && chown -R node:node /app
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/server.ts ./server.ts
COPY --from=builder --chown=node:node /app/server ./server
COPY --from=builder --chown=node:node /app/src/services ./src/services

USER node
EXPOSE 3000

HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/v1/brain/health || exit 1

CMD ["npx", "tsx", "server.ts"]
"#;

/// `envExample` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn env_example(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(
        r#"# ==========================================================
# Calmon Studio — Configuração do Servidor ("Cérebro")
# Copie para .env e preencha apenas o necessário.
# NUNCA faça commit do arquivo .env com chaves reais!
# ==========================================================

# Escolha o modo do banco:
#   local_sqlite    -> Sem Docker (salva tudo em ~/Calmon-Brain/brain.db)
#   docker_postgres -> Com Docker Compose (PostgreSQL 16 + pgvector + Redis)
BRAIN_MODE="#,
    );
    out.push_str(opts.mode.as_str());
    out.push_str(
        r#"
BRAIN_NAME="#,
    );
    out.push_str(&opts.brain_name);
    out.push_str(
        r#"
ASSISTANT_NAME="#,
    );
    out.push_str(&opts.assistant_name);
    out.push_str(
        r#"
PORT="#,
    );
    out.push_str(&opts.port.to_string());
    out.push_str(
        r#"

# Modo Local (Sem Docker)
SQLITE_DATA_DIR="#,
    );
    out.push_str(&opts.data_dir);
    out.push_str(
        r#"
SQLITE_DB_PATH="#,
    );
    out.push_str(&opts.data_dir);
    out.push_str(
        r#"/brain.db

# Modo Docker (PostgreSQL + pgvector + Redis)
POSTGRES_USER=calmon
POSTGRES_PASSWORD=
POSTGRES_DB="#,
    );
    out.push_str(&opts.postgres_db);
    out.push_str(
        r#"
DATABASE_URL=
REDIS_URL=redis://localhost:6379

# Segurança da Sessão (gere uma string aleatória longa)
JWT_SECRET=

# Provedores de IA & Integrações (ficam SOMENTE no servidor)
GEMINI_API_KEY=
GITHUB_TOKEN=
OLLAMA_HOST=http://127.0.0.1:11434
"#,
    );
    out
}

/// `drizzleSchema` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn drizzle_schema(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(
        r#"/**
 * Modelagem de Dados Unificada — calmon Brain (SQLite Local & PostgreSQL Docker)
 *
 * Mantém o mesmo contrato de entidades nos dois motores:
 *   - Modo Comum (Sem Docker): SQLite WAL + sqlite-vec
 *   - Modo Avançado (Docker):  PostgreSQL 16 + pgvector
 */

export interface BrainIdentityRow {
  id: string;
  name: string;
  mode: 'local_sqlite' | 'docker_postgres';
  schema_version: string;
  assistant_name: string;
  created_at: string;
}

export interface PairedDeviceRow {
  id: string;
  user_id: string;
  device_name: string;
  platform: 'android' | 'desktop' | 'web';
  token_hash: string;
  revoked_at: string | null;
  last_seen_at: string;
}

export interface AgentRow {
  role: string;
  name: string;
  handle: string;
  description: string;
  system_prompt: string;
  preferred_model: string;
  autonomy_level: 'confirm' | 'auto_safe' | 'autonomous';
  is_custom: boolean;
  version: number;
  updated_at: string;
}

export interface SkillRow {
  id: string;
  name: string;
  origin: 'system' | 'custom' | 'github';
  domain: string;
  description: string;
  instructions: string;
  is_approved: boolean;
  updated_at: string;
}

export interface AgentSkillLinkRow {
  agent_role: string;
  skill_id: string;
  linked_at: string;
}

export interface ChatSessionRow {
  id: string;
  user_id: string;
  title: string;
  mode: 'standard' | 'agent' | 'debate';
  created_at: string;
  updated_at: string;
}

export interface KnowledgeDocumentRow {
  id: string;
  name: string;
  category: string;
  content: string;
  embedding_dim: number;
  indexed_at: string;
}

export interface WorkflowRow {
  id: string;
  title: string;
  description: string;
  schedule_cron: string | null;
  schedule_enabled: boolean;
  graph_json: string;
  updated_at: string;
}

export const SQL_BOOTSTRAP_SQLITE = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS brain_identity (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'local_sqlite',
  schema_version TEXT NOT NULL DEFAULT '1.0',
  assistant_name TEXT NOT NULL DEFAULT '"#,
    );
    out.push_str(&opts.assistant_name);
    out.push_str(
        r#"',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paired_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  role TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  description TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  preferred_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  autonomy_level TEXT NOT NULL DEFAULT 'confirm',
  is_custom INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'custom',
  domain TEXT NOT NULL DEFAULT 'geral',
  description TEXT NOT NULL,
  instructions TEXT NOT NULL,
  is_approved INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_skills (
  agent_role TEXT NOT NULL REFERENCES agents(role) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (agent_role, skill_id)
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'standard',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  agent_role TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  indexed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  schedule_cron TEXT,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  graph_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
"#,
    );
    out
}

/// `dualDriver` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn dual_driver(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(
        r#"/**
 * Adaptador Dual-Mode do Cérebro Calmon Studio
 * Detecta automaticamente se deve abrir SQLite Local (sem Docker) ou PostgreSQL (Docker).
 */
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

export interface ActiveBrainDriverInfo {
  mode: 'local_sqlite' | 'docker_postgres';
  engine: string;
  location: string;
  vectorSupport: string;
  queueBackend: string;
}

export function resolveBrainDriverFromEnv(env = process.env): ActiveBrainDriverInfo {
  const hasPostgres = Boolean(env.DATABASE_URL && env.DATABASE_URL.startsWith('postgres'));
  const explicitDocker = env.BRAIN_MODE === 'docker_postgres';

  if (explicitDocker || hasPostgres) {
    return {
      mode: 'docker_postgres',
      engine: 'PostgreSQL 16 + pgvector',
      location: 'Container Docker (calmon-brain-db:5432)',
      vectorSupport: 'pgvector HNSW',
      queueBackend: env.REDIS_URL ? 'Redis 7' : 'In-Memory Queue',
    };
  }

  const rawDir = env.SQLITE_DATA_DIR || '"#,
    );
    out.push_str(&opts.data_dir);
    out.push_str(
        r#"';
  const expandedDir = rawDir.startsWith('~/')
    ? path.join(os.homedir(), rawDir.slice(2))
    : rawDir;

  if (!fs.existsSync(expandedDir)) {
    fs.mkdirSync(expandedDir, { recursive: true });
  }

  const dbPath = path.join(expandedDir, 'brain.db');
  return {
    mode: 'local_sqlite',
    engine: 'SQLite WAL + sqlite-vec',
    location: dbPath,
    vectorSupport: 'sqlite-vec (embarcado)',
    queueBackend: 'Agendador Local Nativo',
  };
}
"#,
    );
    out
}

/// `startLocalScript` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn start_local_script(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(
        r#"#!/usr/bin/env bash
set -euo pipefail

# Inicia o Cérebro Calmon Studio diretamente na máquina (SEM Docker) com banco SQLite local.
DATA_DIR="${SQLITE_DATA_DIR:-$HOME/Calmon-Brain}"
mkdir -p "$DATA_DIR/media" "$DATA_DIR/spreadsheets" "$DATA_DIR/backups"

export BRAIN_MODE="local_sqlite"
export BRAIN_NAME=""#,
    );
    out.push_str(&opts.brain_name);
    out.push_str(
        r#""
export ASSISTANT_NAME=""#,
    );
    out.push_str(&opts.assistant_name);
    out.push_str(
        r#""
export SQLITE_DATA_DIR="$DATA_DIR"
export PORT="${PORT:-"#,
    );
    out.push_str(&opts.port.to_string());
    out.push_str(
        r#"}"

echo "============================================================"
echo "  calmon Brain · Modo Local (Sem Docker)"
echo "  Banco de dados: $DATA_DIR/brain.db (SQLite WAL)"
echo "  URL Local:      http://localhost:$PORT"
echo "  mDNS Wi-Fi:     _calmon-brain._tcp.local"
echo "============================================================"

npm install --no-audit --no-fund
npm run dev
"#,
    );
    out
}

/// `caddyfile` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn caddyfile(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(
        r#"# Gateway HTTPS Automático para o Cérebro Calmon Studio (Modo Docker --profile remote)
# Substitua seu-dominio.exemplo.com pelo domínio apontado para o seu servidor
# ou use Tailscale Serve (tailscale serve https / http://127.0.0.1:"#,
    );
    out.push_str(&opts.port.to_string());
    out.push_str(
        r#") sem abrir portas!

{
  email seu-email@exemplo.com
}

seu-cerebro.exemplo.com {
  encode zstd gzip
  reverse_proxy calmon-brain-api:3000 {
    flush_interval -1
  }
}
"#,
    );
    out
}

/// `readme` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn readme(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(r#"# "#);
    out.push_str(&opts.brain_name);
    out.push_str(r#" — Guia do Servidor Dual-Mode (Sem Docker vs. Docker)

Este pacote permite rodar o **Cérebro do Calmon Studio** exatamente do jeito que faz sentido para você — usando **o mesmo código-fonte em TypeScript + Node.js 22 LTS** e o mesmo contrato de API `/api/v1`:

---

## Opção 1 — Usuário Comum (Sem Docker, direto na máquina)
Ideal para quem quer instalar rápido no próprio notebook ou PC sem configurar contêineres.

- **Banco de Dados**: SQLite em modo WAL + `sqlite-vec` salvo em pasta única (`"#);
    out.push_str(&opts.data_dir);
    out.push_str(
        r#"/brain.db`).
- **Backup fácil**: basta copiar a pasta `"#,
    );
    out.push_str(&opts.data_dir);
    out.push_str(
        r#"` ou clicar em **Exportar .calmon-pack** no Hub.
- **Como iniciar**:
  ```bash
  cp .env.example .env
  chmod +x scripts/start-local-brain.sh
  ./scripts/start-local-brain.sh
  ```

---

## Opção 2 — Usuário Avançado (Docker Compose Completo)
Ideal para rodar em um Mini PC, NAS, servidor doméstico ou VPS com alta escala e fila assíncrona.

- **Serviços incluídos**:
  1. `calmon-brain-api` — API TypeScript + SSE/WebSocket (porta `"#,
    );
    out.push_str(&opts.port.to_string());
    out.push_str(r#"`)
  2. `calmon-brain-db` — **PostgreSQL 16 + pgvector**
  3. `calmon-brain-redis` — Fila de jobs, fluxos agendados e cache rápido
  4. `calmon-ollama` *(opcional `--profile local-ai`)* — Modelos privados 100% offline
  5. `calmon-gateway` *(opcional `--profile remote`)* — HTTPS automático com Caddy
- **Como iniciar**:
  ```bash
  cp .env.example .env
  # Preencha POSTGRES_PASSWORD, JWT_SECRET e GEMINI_API_KEY no arquivo .env
  docker compose up -d
  # Ou com IA local Ollama:
  docker compose --profile local-ai up -d
  ```

---

## Conectando Múltiplos Cérebros (Web + App Android)
1. No Hub Web ou no App Android, abra **Cérebros & Servidor**.
2. Cadastre quantos cérebros quiser (*Notebook Local*, *Casa Docker*, *Escritório HTTPS*).
3. Alterne entre eles com **1 clique** — ou migre seus agentes, habilidades, fluxos e memória do **SQLite Local → Docker PostgreSQL** usando **Exportar / Importar `.calmon-pack.json`**.
"#);
    out
}

/// `goMod` do Node: módulo Go do gateway.
const GO_MOD: &str = r#"module calmon-go-gateway

go 1.23
"#;

/// `goMain` de `brainArchitectureEngine.ts`, transcrito verbatim.
fn go_main(opts: &DeploymentOptions) -> String {
    let mut out = String::new();
    out.push_str(r#"// Calmon Studio — Serviço Go (Edge Gateway de Alta Concorrência + Crawler)
// Inspirado nos utilitários concorrentes do OpenClaw/OpenBot para VPS e servidores domésticos.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

type rateBucket struct {
	tokens float64
	last   time.Time
}

type ipLimiter struct {
	mu      sync.Mutex
	rps     float64
	burst   float64
	buckets map[string]*rateBucket
}

func newIPLimiter(rps float64) *ipLimiter {
	if rps < 5 {
		rps = 40
	}
	return &ipLimiter{rps: rps, burst: rps * 2, buckets: make(map[string]*rateBucket)}
}

func (l *ipLimiter) allow(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	b, ok := l.buckets[ip]
	if !ok {
		l.buckets[ip] = &rateBucket{tokens: l.burst - 1, last: now}
		return true
	}
	elapsed := now.Sub(b.last).Seconds()
	b.tokens += elapsed * l.rps
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func isPublicHTTPTarget(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("URL inválida")
	}
	if u.Scheme != "https" {
		return nil, fmt.Errorf("Crawler permite apenas URLs públicas HTTPS")
	}
	host := strings.ToLower(u.Hostname())
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".local") || host == "metadata.google.internal" {
		return nil, fmt.Errorf("Host privado ou reservado bloqueado")
	}
	ips, err := net.LookupIP(host)
	if err != nil {
		return nil, fmt.Errorf("Falha ao resolver DNS do alvo")
	}
	for _, ip := range ips {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
			return nil, fmt.Errorf("Endereço IP interno bloqueado")
		}
	}
	return u, nil
}

type crawlRequest struct {
	URLs []string `json:"urls"`
}

type crawlItem struct {
	URL        string `json:"url"`
	StatusCode int    `json:"status_code"`
	Bytes      int    `json:"bytes"`
	DurationMs int64  `json:"duration_ms"`
	Error      string `json:"error,omitempty"`
}

func main() {
	port := os.Getenv("GATEWAY_PORT")
	if port == "" {
		port = "8080"
	}
	upstreamRaw := os.Getenv("UPSTREAM_BRAIN_URL")
	if upstreamRaw == "" {
		upstreamRaw = "http://calmon-brain-api:"#);
    out.push_str(&opts.port.to_string());
    out.push_str(
        r#""
	}
	upstream, err := url.Parse(upstreamRaw)
	if err != nil {
		log.Fatalf("UPSTREAM_BRAIN_URL inválida: %v", err)
	}

	startedAt := time.Now()
	limiter := newIPLimiter(40)
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	internalToken := strings.TrimSpace(os.Getenv("INTERNAL_GATEWAY_TOKEN"))

	mux := http.NewServeMux()

	mux.HandleFunc("/gateway/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status":         "online",
			"service":        "calmon-go-gateway",
			"brain_name":     ""#,
    );
    out.push_str(&opts.brain_name);
    out.push_str(r#"",
			"upstream":       upstream.String(),
			"uptime_seconds": int(time.Since(startedAt).Seconds()),
		})
	})

	// Crawler concorrente com goroutines (máx. 8 URLs por lote, apenas HTTPS público)
	mux.HandleFunc("/gateway/crawl", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
			return
		}
		if internalToken != "" && r.Header.Get("X-Gateway-Token") != internalToken {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		var req crawlRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			http.Error(w, "JSON inválido", http.StatusBadRequest)
			return
		}
		if len(req.URLs) > 8 {
			req.URLs = req.URLs[:8]
		}

		client := &http.Client{Timeout: 6 * time.Second}
		results := make([]crawlItem, len(req.URLs))
		var wg sync.WaitGroup
		for idx, rawURL := range req.URLs {
			wg.Add(1)
			go func(i int, target string) {
				defer wg.Done()
				t0 := time.Now()
				parsed, vErr := isPublicHTTPTarget(target)
				if vErr != nil {
					results[i] = crawlItem{URL: target, Error: vErr.Error(), DurationMs: time.Since(t0).Milliseconds()}
					return
				}
				ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
				defer cancel()
				hReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
				hReq.Header.Set("User-Agent", "calmon-Go-Crawler/1.0")
				resp, err := client.Do(hReq)
				if err != nil {
					results[i] = crawlItem{URL: target, Error: err.Error(), DurationMs: time.Since(t0).Milliseconds()}
					return
				}
				defer resp.Body.Close()
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
				results[i] = crawlItem{
					URL:        parsed.String(),
					StatusCode: resp.StatusCode,
					Bytes:      len(body),
					DurationMs: time.Since(t0).Milliseconds(),
				}
			}(idx, rawURL)
		}
		wg.Wait()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"results": results})
	})

	// Proxy reverso para todas as rotas do Cérebro Node.js (/api/v1/*)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		host, _, _ := net.SplitHostPort(r.RemoteAddr)
		if host == "" {
			host = r.RemoteAddr
		}
		if !limiter.allow(host) {
			http.Error(w, "Rate limit exceeded", http.StatusTooManyRequests)
			return
		}
		proxy.ServeHTTP(w, r)
	})

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("[calmon Go Gateway] ouvindo na porta %s -> %s", port, upstream.String())
	log.Fatal(srv.ListenAndServe())
}
"#);
    out
}

/// `goDockerfile` do Node: build multi-stage do gateway Go.
const GO_DOCKERFILE: &str = r#"# Binário estático Go (~12 MB) para Edge Gateway + Crawler da Calmon IA
FROM golang:1.23-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY main.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/calmon-go-gateway .

FROM alpine:3.20
RUN adduser -D -H -u 10001 calmon && apk add --no-cache ca-certificates wget
COPY --from=builder /out/calmon-go-gateway /usr/local/bin/calmon-go-gateway
USER calmon
EXPOSE 8080
CMD ["/usr/local/bin/calmon-go-gateway"]
"#;

/// `pythonRequirements` do Node: dependências do worker Python.
const PYTHON_REQUIREMENTS: &str = r#"# Calmon Studio — Worker Python 3.11 (FastAPI + LangChain/LangGraph + OpenClaw Vector Store)
fastapi>=0.115.0,<1.0.0
uvicorn[standard]>=0.32.0,<1.0.0
pydantic>=2.9.0,<3.0.0
sqlalchemy>=2.0.35,<3.0.0
aiosqlite>=0.20.0,<1.0.0
psycopg[binary]>=3.2.0,<4.0.0
langchain>=0.3.0,<1.0.0
langchain-core>=0.3.0,<1.0.0
langchain-community>=0.3.0,<1.0.0
langgraph>=0.2.40,<1.0.0
langchain-text-splitters>=0.3.0,<1.0.0
sentence-transformers>=3.1.0,<4.0.0
chromadb>=0.5.15,<1.0.0
numpy>=1.26.0,<3.0.0
httpx>=0.27.0,<1.0.0
python-dotenv>=1.0.1,<2.0.0
"#;

/// `pythonDockerfile` do Node: imagem do worker Python.
const PYTHON_DOCKERFILE: &str = r#"# Container Python 3.11 FastAPI + LangGraph + ChromaDB + SQLAlchemy (OpenClaw RAG Worker)
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends build-essential curl && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
RUN useradd -m -u 10001 calmon && mkdir -p /app/chroma_data && chown -R calmon:calmon /app
USER calmon
EXPOSE 8001
HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 CMD curl -fsS http://127.0.0.1:8001/health || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
"#;

/// `pythonWorkerArtifact` do Node: FastAPI mínimo do worker.
const PYTHON_WORKER_ARTIFACT: &str = r#""""Calmon Studio — FastAPI Worker (LangChain/LangGraph + SQLAlchemy + ChromaDB + OpenClaw)."""
from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="calmon Python RAG Worker", version="2.0.0")

class RagQuery(BaseModel):
    query: str
    workspace_slug: str = "default"
    top_k: int = 5

@app.get("/health")
def health():
    return {
        "status": "online",
        "service": "calmon-python-worker",
        "engine": "fastapi+langgraph+chromadb+sqlalchemy",
        "openclaw_compatible": True,
    }

@app.post("/rag/query")
def rag_query(req: RagQuery):
    return {"workspace_slug": req.workspace_slug, "query": req.query, "top_k": req.top_k, "hits": []}
"#;

/// `buildDualModeServerArtifacts` do Node.
///
/// Os 8 arquivos-base saem sempre; os 3 do gateway Go dependem de
/// `enableGoGateway` e os 3 do worker Python de `enablePythonWorker`.
pub fn build_dual_mode_server_artifacts(options: &DeploymentOptions) -> Vec<GeneratedArtifact> {
    let opts = normalize_options(options);
    let mut artifacts = vec![
        artifact(
            r#"docker-compose.yml"#,
            r#"yaml"#,
            r#"Stack Poliglota completa: Node 22 + Python 3.11 FastAPI/LangGraph + Go Gateway/Crawler + Postgres/pgvector + Redis"#,
            docker_compose(&opts),
        ),
        artifact(
            r#"Dockerfile"#,
            r#"dockerfile"#,
            r#"Imagem de produção multi-stage Node.js 22 Alpine (~90MB, usuário não-root e healthcheck)"#,
            DOCKERFILE.to_owned(),
        ),
        artifact(
            r#".env.example"#,
            r#"env"#,
            r#"Variáveis de ambiente Dual-Mode + chaves de provedores externos (sem segredos embutidos)"#,
            env_example(&opts),
        ),
        artifact(
            r#"src/db/schema.ts"#,
            r#"typescript"#,
            r#"Modelagem unificada (brain_identity, workspaces, memory_chunks_fts, embeddings, lanes, mcp_servers, provider_vault_keys)"#,
            drizzle_schema(&opts),
        ),
        artifact(
            r#"src/db/driver.ts"#,
            r#"typescript"#,
            r#"Adaptador automático: abre SQLite WAL local ou PostgreSQL Docker conforme ambiente"#,
            dual_driver(&opts),
        ),
        artifact(
            r#"scripts/start-local-brain.sh"#,
            r#"bash"#,
            r#"Inicializador 1-comando para usuários comuns rodarem sem Docker (SQLite WAL + Python Worker)"#,
            start_local_script(&opts),
        ),
        artifact(
            r#"Caddyfile"#,
            r#"caddy"#,
            r#"Proxy reverso HTTPS automático para conectar o App Android de qualquer lugar"#,
            caddyfile(&opts),
        ),
        artifact(
            r#"README_CEREBRO_DUAL_MODE.md"#,
            r#"markdown"#,
            r#"Guia completo em português: Modo Local vs Docker Poliglota (Node + Python FastAPI + Go)"#,
            readme(&opts),
        ),
    ];
    if opts.enable_go_gateway {
        artifacts.push(artifact(
            r#"services/go-gateway/go.mod"#,
            r#"text"#,
            r#"Módulo Go 1.23 do Edge Gateway & Crawler concorrente"#,
            GO_MOD.to_owned(),
        ));
        artifacts.push(artifact(
            r#"services/go-gateway/main.go"#,
            r#"go"#,
            r#"Serviço Go completo: Reverse Proxy (/ + /rag/), Rate Limiter por IP, Healthcheck Infra e Crawler concorrente HTTPS"#,
            go_main(&opts),
        ));
        artifacts.push(artifact(
            r#"services/go-gateway/Dockerfile"#,
            r#"dockerfile"#,
            r#"Build multi-stage Go 1.23 → Alpine (~12 MB estático não-root)"#,
            GO_DOCKERFILE.to_owned(),
        ));
    }
    if opts.enable_python_worker {
        artifacts.push(artifact(
            r#"services/python-worker/app/main.py"#,
            r#"python"#,
            r#"Serviço FastAPI + LangChain/LangGraph + ChromaDB + SQLAlchemy compatível com OpenClaw (SOUL/MEMORY/USER.md)"#,
            PYTHON_WORKER_ARTIFACT.to_owned(),
        ));
        artifacts.push(artifact(
            r#"services/python-worker/requirements.txt"#,
            r#"text"#,
            r#"Dependências Python 3.11: fastapi, sqlalchemy, langchain, langgraph, sentence-transformers e chromadb"#,
            PYTHON_REQUIREMENTS.to_owned(),
        ));
        artifacts.push(artifact(
            r#"services/python-worker/Dockerfile"#,
            r#"dockerfile"#,
            r#"Imagem Python 3.11-slim não-root para o serviço FastAPI de RAG vetorial (porta 8001)"#,
            PYTHON_DOCKERFILE.to_owned(),
        ));
    }
    artifacts
}

/// Monta um artefato com os campos do Node.
fn artifact(path: &str, language: &str, description: &str, content: String) -> GeneratedArtifact {
    GeneratedArtifact {
        path: path.to_owned(),
        language: language.to_owned(),
        description: description.to_owned(),
        content,
    }
}

/// `buildDualModeBundleZip` de `server/brain/brainServer.ts`.
///
/// Mesma lista de entradas do JSZip: primeiro a pasta raiz, depois cada
/// arquivo na ordem dos artefatos e as pastas-pai na primeira vez que
/// aparecem. Todas as entradas usam `modified_ms` como data.
pub fn build_dual_mode_bundle_zip(
    options: &DeploymentOptions,
    modified_ms: i64,
) -> Result<BundleZip, ZipError> {
    let files = build_dual_mode_server_artifacts(options);
    let mut writer = ZipWriter::new();
    writer.add_directory(BUNDLE_ROOT, modified_ms)?;
    let mut created: HashSet<String> = HashSet::new();
    for file in &files {
        let segments: Vec<&str> = file.path.split('/').collect();
        let mut prefix = BUNDLE_ROOT.to_owned();
        for segment in &segments[..segments.len().saturating_sub(1)] {
            prefix.push('/');
            prefix.push_str(segment);
            if created.insert(prefix.clone()) {
                writer.add_directory(&prefix, modified_ms)?;
            }
        }
        writer.add_entry(
            &format!("{BUNDLE_ROOT}/{}", file.path),
            file.content.as_bytes(),
            modified_ms,
        )?;
    }
    let zip = writer.finish()?;
    let slug = match options.mode {
        DeploymentMode::LocalSqlite => "local-sqlite",
        DeploymentMode::DockerPostgres => "docker-compose",
    };
    Ok(BundleZip {
        files,
        zip,
        filename: format!("calmon-brain-server-{slug}.zip"),
    })
}

#[cfg(test)]
mod tests {
    use super::{
        build_dual_mode_bundle_zip, build_dual_mode_server_artifacts, resolve_deployment_options,
        DeploymentMode, DeploymentOptions,
    };
    use crate::control_plane::zip::read_zip;
    use serde_json::Value;
    use std::collections::HashSet;

    const GOLDEN: &str = include_str!("../../tests/golden/bundle_artifacts.golden.json");

    /// Primeira diferença entre dois textos, com contexto (índice em caracteres).
    fn describe_first_diff(actual: &str, expected: &str) -> String {
        let position = actual
            .chars()
            .zip(expected.chars())
            .take_while(|(a, e)| a == e)
            .count();
        let context = |text: &str| -> String {
            text.chars()
                .skip(position.saturating_sub(40))
                .take(80)
                .collect()
        };
        format!(
            "primeira diferença no caractere {position}: obtido {:?}, esperado {:?}",
            context(actual),
            context(expected)
        )
    }

    fn assert_same_json(actual: &Value, expected: &Value, context: &str) {
        if actual != expected {
            panic!("{context} divergente\n  obtido:   {actual}\n  esperado: {expected}");
        }
    }

    #[test]
    fn golden_artifacts_match_the_node_bundle() {
        let golden: Value = serde_json::from_str(GOLDEN).expect("golden é JSON válido");
        assert_same_json(
            &serde_json::to_value(DeploymentOptions::default()).expect("options serializam"),
            &golden["defaults"],
            "defaults",
        );

        let cases = golden["cases"].as_array().expect("golden tem cases");
        for (index, case) in cases.iter().enumerate() {
            let options = resolve_deployment_options(&case["body"]);
            assert_same_json(
                &serde_json::to_value(&options).expect("options serializam"),
                &case["options"],
                &format!("caso {index}: options"),
            );

            let files = build_dual_mode_server_artifacts(&options);
            let expected = case["files"].as_array().expect("caso tem files");
            assert_eq!(
                files.len(),
                expected.len(),
                "caso {index}: quantidade de arquivos"
            );
            for (file_index, (file, expected_file)) in files.iter().zip(expected).enumerate() {
                let actual = serde_json::to_value(file).expect("artefato serializa");
                if actual == *expected_file {
                    continue;
                }
                let path = expected_file["path"].as_str().unwrap_or("<sem path>");
                let mut detail = format!("caso {index}, arquivo {file_index} ({path}) divergente");
                for field in ["path", "language", "description"] {
                    if actual[field] != expected_file[field] {
                        detail.push_str(&format!(
                            "\n  {field}: obtido {}, esperado {}",
                            actual[field], expected_file[field]
                        ));
                    }
                }
                if let (Some(a), Some(e)) = (
                    actual["content"].as_str(),
                    expected_file["content"].as_str(),
                ) {
                    if a != e {
                        detail.push_str(&format!("\n  content: {}", describe_first_diff(a, e)));
                    }
                }
                panic!("{detail}");
            }
        }
    }

    #[test]
    fn zip_contains_directories_and_files_in_order() {
        let options = DeploymentOptions::default();
        let bundle = build_dual_mode_bundle_zip(&options, 1_700_000_000_000).expect("ZIP gerado");
        assert_eq!(bundle.filename, "calmon-brain-server-local-sqlite.zip");

        let entries = read_zip(&bundle.zip).expect("ZIP lido");
        let mut expected_names = vec!["calmon-brain-server/".to_owned()];
        let mut directories = HashSet::new();
        for file in &bundle.files {
            let segments: Vec<&str> = file.path.split('/').collect();
            let mut prefix = String::from("calmon-brain-server");
            for segment in &segments[..segments.len().saturating_sub(1)] {
                prefix.push('/');
                prefix.push_str(segment);
                if directories.insert(prefix.clone()) {
                    expected_names.push(format!("{prefix}/"));
                }
            }
            expected_names.push(format!("calmon-brain-server/{}", file.path));
        }
        let actual_names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(actual_names, expected_names);

        let mut files = bundle.files.iter();
        for entry in &entries {
            if entry.is_dir {
                assert!(entry.data.is_empty(), "diretório {} com dados", entry.name);
            } else {
                let file = files.next().expect("arquivo correspondente");
                assert_eq!(
                    entry.data,
                    file.content.as_bytes(),
                    "conteúdo de {}",
                    entry.name
                );
            }
        }
        assert!(files.next().is_none());

        let docker = DeploymentOptions {
            mode: DeploymentMode::DockerPostgres,
            ..DeploymentOptions::default()
        };
        let bundle = build_dual_mode_bundle_zip(&docker, 0).expect("ZIP docker");
        assert_eq!(bundle.filename, "calmon-brain-server-docker-compose.zip");
    }
}
