//! Núcleo de usuários, sessões e cookies de autenticação
//! (`server/state/authSessionManager.ts`).
//!
//! Origem Node: o módulo `authSessionManager.ts` mantém as Maps globais
//! `users`/`sessions`/`userProfiles`, o cache em memória na frente do SQLite
//! (`auth_users`/`auth_sessions` via `activeAuthStore`), os cookies de sessão e
//! CSRF, os tokens de bootstrap/admin e os guardas `requireAuth`/CSRF/RBAC.
//!
//! Cadeia portada:
//!
//! - `makeAccount`, `hashPassword`/`verifyPassword` (o hash reusa
//!   [`crate::control_plane::password_hash`]), `permissionsForRole` (já portado
//!   em `routes/auth.rs`), `createSessionForUser`, `getSessionFromReq`,
//!   `setSessionCookie`/`clearSessionCookie` (a codificação do valor reusa
//!   `js_encode_uri_component` de `calmon_storage::vault_crypto`);
//! - `requireAuth` (sessão → CSRF/Origin → conta ativa → troca de senha
//!   pendente), `requirePackStudioRole` e `passesCsrfOriginGuard` (reusa
//!   [`crate::auth::passes_csrf_origin_guard`]);
//! - `isAdminTokenValid`, `validateBootstrapToken`/`consumeBootstrapToken`,
//!   `isBootstrapRequestFromLoopback`;
//! - os fluxos de `server/routes/authRouter.ts` que dependem deste núcleo:
//!   login por senha, login por token de admin, troca de bootstrap, logout,
//!   troca de senha, criação/listagem de contas admin, reset de senha e
//!   ativação/desativação de conta;
//! - a persistência de `server/brain/repos/authRepo.ts` (`auth_users` e
//!   `auth_sessions`), aqui em [`SqliteAuthRepository`] sobre um `SqlitePool`
//!   injetado.
//!
//! Relógio e ids são injetados ([`Clock`], [`IdSource`]); nenhum dado de
//! usuário vem de `std::env` nem de estado global do processo.
//!
//! # Diferenças declaradas
//!
//! - As Maps globais do Node viram estado de instância de
//!   [`AuthSessionManager`]; senhas iniciais e listas de tokens entram por
//!   [`AuthSessionConfig`], montada pelo chamador (nunca lida do ambiente aqui).
//! - Não existe repositório de auth no `calmon-storage`: o porte de
//!   `authRepo.ts` vive neste arquivo e recebe o pool SQLite já aberto. Em
//!   produção ele precisa ser o pool do escritor Node; o runtime Rust não abre
//!   escrita por conta própria.
//! - O banco guarda `salt` e `password_hash` em colunas separadas (schema do
//!   Node); para `verify_password` os dois valores são combinados em
//!   `salt:hash` em memória, sem mudar o formato persistido.
//! - Os ids (sessão, CSRF, bootstrap e senhas iniciais geradas) vêm do
//!   [`IdSource`]. O salt continua sendo gerado dentro de `hash_password`
//!   (entropia do SO), como o `randomBytes(16)` do Node.
//! - Senhas e tokens nunca são impressos: a senha inicial do admin e o token
//!   de bootstrap gerado são expostos por acessores de uso único, sem o
//!   `console.log`/`console.warn` do Node.
//! - A rotação das senhas default legadas (`calmon@2026!...`) e a migração do
//!   snapshot `users` para `auth_users` não foram portadas.
//! - `userProfiles`/`learningProgress` ficam nas rotas (`routes/auth.rs`), que
//!   já tratam esse estado; este módulo cobre apenas contas, credenciais,
//!   sessões, cookies e tokens.
//! - Um `role` desconhecido em `auth_users`/`auth_sessions` vira erro tipado
//!   ([`AuthSessionError::InvalidStoredRole`]); o Node mantém a string crua.
//! - `kind` desconhecido é preservado em [`SessionKind::Other`] (o Node apenas
//!   faz cast do valor).
//! - `verify_password` do porte recusa salt vazio; o Node só falharia se o
//!   hash correspondesse a um scrypt com salt vazio (caso legado construído à
//!   mão).
//! - `req.secure` não existe fora do Express: [`is_https_request`] olha só
//!   `X-Forwarded-Proto`; quem tem a informação de TLS passa `is_https`
//!   explicitamente para os construtores de cookie.
//! - A lista de rotas liberadas durante `must_change_password` foi duplicada
//!   de `auth.rs` (que não a exporta), com os mesmos quatro caminhos.
//! - `AuthSessionConfig` recebe papéis já tipados; o Node aceitaria qualquer
//!   string em `POST /auth/users`.
//! - O cookie de sessão não é selado (o Node usa um token opaco aleatório); a
//!   selagem/abertura do cookie de cofre continua em
//!   `calmon_storage::vault_crypto` e não é duplicada aqui.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use axum::http::{HeaderMap, Method};
use calmon_storage::{js_encode_uri_component, js_slice, js_trim};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

use crate::auth::{
    passes_csrf_origin_guard, session_credential, Role, SessionUser, CSRF_COOKIE, SESSION_COOKIE,
};
use crate::control_plane::clock::{Clock, IdSource};
use crate::control_plane::password_hash::{
    hash_password, verify_password, PasswordHashError, STORED_SEPARATOR,
};

/// TTL da sessão: o mesmo `86_400_000` (24 h) usado em `auth_sessions.expires_at`
/// e na checagem do cache em memória do Node.
pub const SESSION_TTL_MS: i64 = 86_400_000;
/// `Max-Age` dos cookies de sessão e CSRF, em segundos.
pub const SESSION_COOKIE_MAX_AGE_SECONDS: i64 = 86_400;
/// Validade do token de bootstrap gerado automaticamente (15 min).
pub const BOOTSTRAP_TOKEN_TTL_MS: i64 = 15 * 60 * 1000;
/// Bytes aleatórios do id de sessão (`randomBytes(32).toString('hex')`).
pub const SESSION_ID_BYTES: usize = 32;
/// Bytes aleatórios do token CSRF (`randomBytes(24).toString('hex')`).
pub const CSRF_TOKEN_BYTES: usize = 24;
/// Bytes aleatórios do token de bootstrap gerado (`randomBytes(24)`).
pub const BOOTSTRAP_TOKEN_BYTES: usize = 24;
/// Bytes aleatórios da senha inicial gerada (`randomBytes(18)`).
pub const GENERATED_PASSWORD_BYTES: usize = 18;
/// Corte do `username` na coluna `auth_users.username` (`slice(0, 64)`).
pub const AUTH_USERNAME_MAX_UNITS: usize = 64;
/// Corte do `display_name` em `auth_users.display_name` (`slice(0, 80)`).
pub const AUTH_DISPLAY_NAME_MAX_UNITS: usize = 80;
/// Tamanho mínimo (em unidades UTF-16, como `.length` no JS) das senhas
/// definidas por login/troca/reset.
pub const MIN_PASSWORD_UNITS: usize = 12;
/// Limite de sessões ativas carregadas do banco (`LIMIT 500` do `authRepo`).
pub const MAX_ACTIVE_SESSIONS: i64 = 500;

/// Detalhe do bloqueio do Estúdio de Pacotes (`requirePackStudioRole`).
pub const PACK_STUDIO_DENIED_DETAIL: &str =
    "Acesso restrito a administradores e desenvolvedores do Estúdio de Pacotes.";

/// Caminhos liberados enquanto `must_change_password` está pendente.
const PASSWORD_CHANGE_EXEMPT_PATHS: [&str; 4] = [
    "/auth/me",
    "/auth/logout",
    "/auth/change-password",
    "/auth/password/change",
];

// ---------------------------------------------------------------------------
// Tipos de domínio
// ---------------------------------------------------------------------------

/// Tipo de portador da sessão (`auth_sessions.kind`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionKind {
    /// Pessoa autenticada por login/cookie.
    Human,
    /// Credencial de serviço.
    Service,
    /// Valor desconhecido preservado como veio do banco (o Node não valida).
    Other(String),
}

impl SessionKind {
    /// Converte a coluna `kind` para o tipo tipado, preservando desconhecidos.
    pub fn from_db(value: &str) -> Self {
        match value {
            "human" => Self::Human,
            "service" => Self::Service,
            other => Self::Other(other.to_owned()),
        }
    }

    /// Valor gravado em `auth_sessions.kind`.
    pub fn as_str(&self) -> &str {
        match self {
            Self::Human => "human",
            Self::Service => "service",
            Self::Other(value) => value,
        }
    }
}

/// Conta de usuário (o `UserAccount` do `server/state/types.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserAccount {
    pub username: String,
    pub display_name: String,
    pub role: Role,
    pub is_active: bool,
    pub must_change_password: bool,
    pub salt: String,
    pub password_hash: String,
    pub created_at: String,
}

/// Sessão autenticada (o `SessionRecord` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    pub session_id: String,
    pub username: String,
    pub role: Role,
    pub kind: SessionKind,
    pub created_at: i64,
}

/// Resultado da resolução de sessão + guardas do `requireAuth`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthContext {
    /// Sessão vinda do header/cookie (com TTL aplicado).
    pub session: SessionRecord,
    /// Principal pronta para as extensões do Axum (papel da sessão).
    pub principal: SessionUser,
}

/// Sessão recém-criada, com o CSRF e os dois `Set-Cookie` do Node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedSession {
    pub session: SessionRecord,
    pub csrf_token: String,
    pub set_cookie: Vec<String>,
}

/// Resposta do login (`{status, user_id, role, display_name, session_token}`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginResult {
    pub status: &'static str,
    pub user_id: String,
    pub role: Role,
    pub display_name: String,
    pub session_token: String,
    pub session: SessionRecord,
    pub csrf_token: String,
    pub set_cookie: Vec<String>,
}

/// Relatório da hidratação a partir do SQLite.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HydrationReport {
    /// Linhas de `auth_users` aplicadas à memória.
    pub users_loaded: usize,
    /// Sessões ativas carregadas para o cache.
    pub sessions_loaded: usize,
    /// Senha inicial do admin a revelar uma única vez, quando for o caso.
    pub initial_admin_password: Option<String>,
}

/// Origem de um token de bootstrap aceito.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootstrapTokenSource {
    /// Veio de `calmon_BOOTSTRAP_TOKEN` (lista injetada).
    Env,
    /// Token aleatório gerado no boot (uso único, só loopback).
    Generated,
}

/// Motivo da recusa de um token de bootstrap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootstrapTokenReason {
    Disabled,
    Invalid,
    Expired,
    Used,
}

/// Resultado da validação de bootstrap (`BootstrapTokenValidation`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BootstrapTokenValidation {
    pub ok: bool,
    pub source: Option<BootstrapTokenSource>,
    pub reason: Option<BootstrapTokenReason>,
}

impl BootstrapTokenValidation {
    fn accepted(source: BootstrapTokenSource) -> Self {
        Self {
            ok: true,
            source: Some(source),
            reason: None,
        }
    }

    fn rejected(reason: BootstrapTokenReason) -> Self {
        Self {
            ok: false,
            source: None,
            reason: Some(reason),
        }
    }
}

// ---------------------------------------------------------------------------
// Erros tipados com as mensagens do Node
// ---------------------------------------------------------------------------

/// Ação administrativa negada (mensagens de `authRouter.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AdminAction {
    #[error("Apenas administradores podem gerir contas.")]
    ManageAccounts,
    #[error("Apenas administradores podem criar contas.")]
    CreateAccounts,
    #[error("Apenas administradores podem redefinir senhas.")]
    ResetPasswords,
    #[error("Apenas administradores podem alterar estados de contas.")]
    ChangeStatus,
}

/// Falha do fluxo de bootstrap (mensagens de `authRouter.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum BootstrapFailure {
    #[error("Bootstrap desativado: nenhum token configurado ou gerado.")]
    Disabled,
    #[error("Token inicial inválido ou expirado.")]
    Invalid,
    #[error("Token inicial expirado.")]
    Expired,
    #[error("Token inicial já utilizado.")]
    Used,
    #[error(
        "O token inicial gerado automaticamente só pode ser usado a partir de loopback \
         (127.0.0.1/::1)."
    )]
    LoopbackRequired,
    #[error("Token inicial inválido, expirado ou já utilizado.")]
    Consumed,
}

/// Erros do núcleo de autenticação.
#[derive(Debug, thiserror::Error)]
pub enum AuthSessionError {
    #[error("Utilizador ou palavra-passe inválidos.")]
    InvalidCredentials,
    #[error("Sessão não autenticada. Faça login para continuar.")]
    NotAuthenticated,
    #[error("Requisição bloqueada pela verificação de origem da sessão.")]
    CsrfOriginBlocked,
    #[error("Conta inativa ou sessão revogada.")]
    InactiveAccount,
    #[error("Troca de senha inicial obrigatória antes de acessar o sistema.")]
    PasswordChangeRequired,
    #[error("A nova palavra-passe deve ter pelo menos 12 caracteres.")]
    NewPasswordTooShort,
    #[error("Informe a palavra-passe atual para confirmar a troca.")]
    CurrentPasswordRequired,
    #[error("Palavra-passe atual inválida.")]
    InvalidCurrentPassword,
    #[error("A nova palavra-passe deve ser diferente da atual.")]
    PasswordUnchanged,
    #[error("{0}")]
    AdminOnly(AdminAction),
    #[error("Acesso restrito a administradores e desenvolvedores do Estúdio de Pacotes.")]
    PackStudioDenied,
    #[error("O utilizador @{0} já existe.")]
    UserExists(String),
    #[error("Utilizador não encontrado.")]
    UserNotFound,
    #[error("A palavra-passe precisa de pelo menos 12 caracteres.")]
    PasswordTooShort,
    #[error("Preencha utilizador, nome apresentado e senha (mínimo 12 caracteres).")]
    InvalidUserFields,
    #[error("Não é possível desativar a própria conta ativa.")]
    CannotDeactivateSelf,
    #[error(
        "Login por token de administrador desativado: configure calmon_ADMIN_TOKEN \
         para habilitar."
    )]
    AdminTokenDisabled,
    #[error("Token de administrador inválido.")]
    InvalidAdminToken,
    #[error("{0}")]
    Bootstrap(BootstrapFailure),
    #[error("Conta local indisponível.")]
    LocalAccountUnavailable,
    #[error("Papel inválido em {table}: {value}")]
    InvalidStoredRole { table: &'static str, value: String },
    #[error("Falha no banco de autenticação: {0}")]
    Storage(#[from] sqlx::Error),
    #[error("Falha ao processar a senha: {0}")]
    PasswordHash(#[from] PasswordHashError),
}

// ---------------------------------------------------------------------------
// Configuração injetada (substitui as leituras de process.env)
// ---------------------------------------------------------------------------

/// Configuração de boot do gerenciador.
///
/// Equivale às variáveis lidas no topo de `authSessionManager.ts`:
/// `ADMIN_PASSWORD`, `DEV_PASSWORD`, `calmon_ADMIN_TOKEN` e
/// `calmon_BOOTSTRAP_TOKEN` (as duas últimas como lista separada por vírgula).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuthSessionConfig {
    pub admin_password: Option<String>,
    pub dev_password: Option<String>,
    pub admin_token_list: Option<String>,
    pub bootstrap_token_list: Option<String>,
}

// ---------------------------------------------------------------------------
// Helpers de JS (comprimento, corte, base64url, tokens)
// ---------------------------------------------------------------------------

/// `String(value).length` do JS: unidades UTF-16, não `char`s.
fn js_length(value: &str) -> usize {
    value.encode_utf16().count()
}

/// `parseTokenList(raw)` do Node: separa por vírgula, faz trim, descarta vazios
/// e duplicados preservando a ordem.
pub fn parse_token_list(raw: Option<&str>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut tokens = Vec::new();
    for token in raw.unwrap_or("").split(',') {
        let token = js_trim(token);
        if !token.is_empty() && seen.insert(token.to_owned()) {
            tokens.push(token.to_owned());
        }
    }
    tokens
}

/// Comparação em tempo constante com padding implícito, como
/// `crypto.timingSafeEqual` sobre buffers do mesmo tamanho.
fn timing_safe_token_equal(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    let size = left.len().max(right.len()).max(1);
    let mut diff = 0u8;
    for index in 0..size {
        let a = left.get(index).copied().unwrap_or(0);
        let b = right.get(index).copied().unwrap_or(0);
        diff |= a ^ b;
    }
    std::hint::black_box(diff) == 0 && left.len() == right.len()
}

fn token_matches_any(token: &str, candidates: &[String]) -> bool {
    if token.is_empty() {
        return false;
    }
    let mut matched = false;
    for candidate in candidates {
        if timing_safe_token_equal(token, candidate) {
            matched = true;
        }
    }
    matched
}

fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decodifica hex tolerando o que o Node toleraria (`Buffer.from(hex)`).
fn hex_to_bytes(hex: &str) -> Vec<u8> {
    let bytes = hex.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut index = 0;
    while index + 1 < bytes.len() {
        let (Some(high), Some(low)) = (hex_digit(bytes[index]), hex_digit(bytes[index + 1])) else {
            break;
        };
        out.push((high << 4) | low);
        index += 2;
    }
    out
}

const BASE64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// `Buffer.toString('base64url')` sem padding.
fn base64url_no_pad(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = u32::from(chunk[0]);
        let second = u32::from(chunk.get(1).copied().unwrap_or(0));
        let third = u32::from(chunk.get(2).copied().unwrap_or(0));
        let combined = (first << 16) | (second << 8) | third;
        out.push(BASE64URL[((combined >> 18) & 0x3f) as usize] as char);
        out.push(BASE64URL[((combined >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(BASE64URL[((combined >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(BASE64URL[(combined & 0x3f) as usize] as char);
        }
    }
    out
}

/// `crypto.randomBytes(bytes).toString('base64url')` a partir do [`IdSource`].
///
/// Público no crate para o desafio da segurança local (`routes/auth.rs`), que
/// precisa do mesmo formato do `crypto.randomBytes(32).toString('base64url')`.
pub(crate) fn random_base64url(ids: &dyn IdSource, bytes: usize) -> String {
    base64url_no_pad(&hex_to_bytes(&ids.random_hex(bytes)))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Inserção na ordem de uma `Map` do JS: chave existente mantém a posição.
fn upsert_user(users: &mut Vec<UserAccount>, user: UserAccount) {
    if let Some(slot) = users
        .iter_mut()
        .find(|existing| existing.username == user.username)
    {
        *slot = user;
    } else {
        users.push(user);
    }
}

// ---------------------------------------------------------------------------
// Conta e senha
// ---------------------------------------------------------------------------

/// `makeAccount`: conta ativa com salt/hash scrypt e `created_at` do relógio.
pub fn make_account(
    username: &str,
    display_name: &str,
    password: &str,
    role: Role,
    must_change_password: bool,
    clock: &dyn Clock,
) -> Result<UserAccount, AuthSessionError> {
    let stored = hash_password(password)?;
    let (salt, password_hash) = stored
        .split_once(STORED_SEPARATOR)
        .unwrap_or(("", stored.as_str()));
    Ok(UserAccount {
        username: username.to_owned(),
        display_name: display_name.to_owned(),
        role,
        is_active: true,
        must_change_password,
        salt: salt.to_owned(),
        password_hash: password_hash.to_owned(),
        created_at: clock.now_iso(),
    })
}

/// Confere `password` contra as colunas `salt`/`password_hash` do banco.
pub fn verify_account_password(password: &str, salt: &str, password_hash: &str) -> bool {
    verify_password(
        password,
        &format!("{salt}{STORED_SEPARATOR}{password_hash}"),
    )
}

/// `isLoopbackIp` do Node: `127.*`, `::1` e o IPv4 mapeado `::ffff:127.0.0.1`.
pub fn is_loopback_ip(ip: &str) -> bool {
    let normalized = js_trim(ip).to_lowercase();
    if normalized == "::1" || normalized == "::ffff:127.0.0.1" {
        return true;
    }
    normalized.starts_with("127.")
}

/// `isBootstrapRequestFromLoopback`: socket real E IP resolvido precisam ser
/// loopback (evita `X-Forwarded-For` forjado ampliar a origem aceita).
pub fn is_bootstrap_request_from_loopback(socket_ip: &str, client_ip: &str) -> bool {
    let socket_ip = js_trim(socket_ip);
    if socket_ip.is_empty() || !is_loopback_ip(socket_ip) {
        return false;
    }
    is_loopback_ip(client_ip)
}

/// `permissionsForRole` não foi duplicado: o porte vive em `routes/auth.rs`.
///
/// `requirePackStudioRole` em forma pura: admin ou developer.
pub fn can_access_pack_studio(role: Role) -> bool {
    matches!(role, Role::Admin | Role::Developer)
}

/// `requirePackStudioRole` como erro tipado.
pub fn require_pack_studio_role(role: Role) -> Result<(), AuthSessionError> {
    if can_access_pack_studio(role) {
        Ok(())
    } else {
        Err(AuthSessionError::PackStudioDenied)
    }
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

/// `isHttps` parcial: só `X-Forwarded-Proto` (contains 'https').
///
/// O `req.secure` do Express precisa da conexão TLS; quem a conhece soma esse
/// valor ao resultado (ver a documentação do módulo).
pub fn is_https_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_ascii_lowercase().contains("https"))
        .unwrap_or(false)
}

fn cookie_same_site(is_https: bool) -> &'static str {
    if is_https {
        "SameSite=None; Secure; Partitioned"
    } else {
        "SameSite=Lax"
    }
}

/// `setSessionCookie`: cookie de sessão (HttpOnly) + cookie CSRF.
pub fn build_session_cookie_headers(
    session_id: &str,
    csrf_token: &str,
    is_https: bool,
) -> Vec<String> {
    let same_site = cookie_same_site(is_https);
    vec![
        format!(
            "{SESSION_COOKIE}={}; Path=/; HttpOnly; Max-Age={SESSION_COOKIE_MAX_AGE_SECONDS}; {same_site}",
            js_encode_uri_component(session_id)
        ),
        format!(
            "{CSRF_COOKIE}={}; Path=/; Max-Age={SESSION_COOKIE_MAX_AGE_SECONDS}; {same_site}",
            js_encode_uri_component(csrf_token)
        ),
    ]
}

/// `clearSessionCookie`: os dois cookies com valor vazio e `Max-Age=0`.
pub fn build_clear_session_cookie_headers(is_https: bool) -> Vec<String> {
    let same_site = cookie_same_site(is_https);
    vec![
        format!("{SESSION_COOKIE}=; Path=/; HttpOnly; Max-Age=0; {same_site}"),
        format!("{CSRF_COOKIE}=; Path=/; Max-Age=0; {same_site}"),
    ]
}

// ---------------------------------------------------------------------------
// Repositório SQLite (porte de server/brain/repos/authRepo.ts)
// ---------------------------------------------------------------------------

/// Repositório de `auth_users`/`auth_sessions` sobre um pool injetado.
#[derive(Debug, Clone)]
pub struct SqliteAuthRepository {
    pool: SqlitePool,
}

impl SqliteAuthRepository {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Pool subjacente (o chamador é dono da conexão).
    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// `upsertAuthUser`: INSERT ... ON CONFLICT UPDATE com os cortes UTF-16 de
    /// `username` (64) e `display_name` (80); `created_at` nunca é sobrescrito.
    pub async fn upsert_auth_user(
        &self,
        user: &UserAccount,
        updated_at: &str,
    ) -> Result<(), AuthSessionError> {
        sqlx::query(
            "INSERT INTO auth_users
                (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(username) DO UPDATE SET
                display_name = excluded.display_name,
                role = excluded.role,
                is_active = excluded.is_active,
                must_change_password = excluded.must_change_password,
                salt = excluded.salt,
                password_hash = excluded.password_hash,
                updated_at = excluded.updated_at",
        )
        .bind(js_slice(&user.username, AUTH_USERNAME_MAX_UNITS))
        .bind(js_slice(&user.display_name, AUTH_DISPLAY_NAME_MAX_UNITS))
        .bind(user.role.as_str())
        .bind(i64::from(user.is_active))
        .bind(i64::from(user.must_change_password))
        .bind(&user.salt)
        .bind(&user.password_hash)
        .bind(&user.created_at)
        .bind(updated_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Persiste uma coleção de contas numa única transação. Erro de escrita
    /// aborta a operação: autenticação não pode confirmar estado apenas em memória.
    pub async fn upsert_auth_users(
        &self,
        users: &[UserAccount],
        updated_at: &str,
    ) -> Result<(), AuthSessionError> {
        let mut tx = self.pool.begin().await?;
        for user in users {
            sqlx::query(
                "INSERT INTO auth_users
                    (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(username) DO UPDATE SET
                    display_name = excluded.display_name,
                    role = excluded.role,
                    is_active = excluded.is_active,
                    must_change_password = excluded.must_change_password,
                    salt = excluded.salt,
                    password_hash = excluded.password_hash,
                    updated_at = excluded.updated_at",
            )
            .bind(js_slice(&user.username, AUTH_USERNAME_MAX_UNITS))
            .bind(js_slice(&user.display_name, AUTH_DISPLAY_NAME_MAX_UNITS))
            .bind(user.role.as_str())
            .bind(i64::from(user.is_active))
            .bind(i64::from(user.must_change_password))
            .bind(&user.salt)
            .bind(&user.password_hash)
            .bind(&user.created_at)
            .bind(updated_at)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Cria/atualiza a conta e a sessão atomicamente antes de emitir cookies.
    pub async fn upsert_auth_user_and_session(
        &self,
        user: &UserAccount,
        session: &SessionRecord,
        updated_at: &str,
    ) -> Result<(), AuthSessionError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO auth_users
                (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(username) DO UPDATE SET
                display_name = excluded.display_name,
                role = excluded.role,
                is_active = excluded.is_active,
                must_change_password = excluded.must_change_password,
                salt = excluded.salt,
                password_hash = excluded.password_hash,
                updated_at = excluded.updated_at",
        )
        .bind(js_slice(&user.username, AUTH_USERNAME_MAX_UNITS))
        .bind(js_slice(&user.display_name, AUTH_DISPLAY_NAME_MAX_UNITS))
        .bind(user.role.as_str())
        .bind(i64::from(user.is_active))
        .bind(i64::from(user.must_change_password))
        .bind(&user.salt)
        .bind(&user.password_hash)
        .bind(&user.created_at)
        .bind(updated_at)
        .execute(&mut *tx)
        .await?;
        let expires_at = session.created_at.saturating_add(SESSION_TTL_MS);
        sqlx::query(
            "INSERT INTO auth_sessions (session_id, username, role, kind, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(session_id) DO NOTHING",
        )
        .bind(&session.session_id)
        .bind(&session.username)
        .bind(session.role.as_str())
        .bind(session.kind.as_str())
        .bind(session.created_at)
        .bind(expires_at)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Atualiza credenciais/estado e revoga sessões na mesma transação.
    pub async fn upsert_auth_user_and_revoke_sessions(
        &self,
        user: &UserAccount,
        updated_at: &str,
        except_session_id: Option<&str>,
    ) -> Result<u64, AuthSessionError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO auth_users
                (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(username) DO UPDATE SET
                display_name = excluded.display_name,
                role = excluded.role,
                is_active = excluded.is_active,
                must_change_password = excluded.must_change_password,
                salt = excluded.salt,
                password_hash = excluded.password_hash,
                updated_at = excluded.updated_at",
        )
        .bind(js_slice(&user.username, AUTH_USERNAME_MAX_UNITS))
        .bind(js_slice(&user.display_name, AUTH_DISPLAY_NAME_MAX_UNITS))
        .bind(user.role.as_str())
        .bind(i64::from(user.is_active))
        .bind(i64::from(user.must_change_password))
        .bind(&user.salt)
        .bind(&user.password_hash)
        .bind(&user.created_at)
        .bind(updated_at)
        .execute(&mut *tx)
        .await?;
        let deleted = if let Some(session_id) = except_session_id {
            sqlx::query("DELETE FROM auth_sessions WHERE username = ?1 AND session_id != ?2")
                .bind(&user.username)
                .bind(session_id)
                .execute(&mut *tx)
                .await?
        } else {
            sqlx::query("DELETE FROM auth_sessions WHERE username = ?1")
                .bind(&user.username)
                .execute(&mut *tx)
                .await?
        };
        tx.commit().await?;
        Ok(deleted.rows_affected())
    }

    /// `getAuthUser`: metadados sem salt/hash (vazios, como no Node).
    pub async fn get_auth_user(
        &self,
        username: &str,
    ) -> Result<Option<UserAccount>, AuthSessionError> {
        let row = sqlx::query(
            "SELECT username, display_name, role, is_active, must_change_password, created_at
             FROM auth_users WHERE username = ?1",
        )
        .bind(username)
        .fetch_optional(&self.pool)
        .await?;
        row.as_ref()
            .map(|row| user_from_row(row, false))
            .transpose()
    }

    /// `listAuthUsers`: ordem de inserção (`ORDER BY created_at ASC`).
    pub async fn list_auth_users(&self) -> Result<Vec<UserAccount>, AuthSessionError> {
        let rows = sqlx::query(
            "SELECT username, display_name, role, is_active, must_change_password, created_at
             FROM auth_users ORDER BY created_at ASC",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|row| user_from_row(row, false)).collect()
    }

    /// `getAuthUserCredentials`: inclui `salt`/`password_hash`.
    pub async fn get_auth_user_credentials(
        &self,
        username: &str,
    ) -> Result<Option<UserAccount>, AuthSessionError> {
        let row = sqlx::query(
            "SELECT username, display_name, role, is_active, must_change_password, salt,
                    password_hash, created_at
             FROM auth_users WHERE username = ?1",
        )
        .bind(username)
        .fetch_optional(&self.pool)
        .await?;
        row.as_ref().map(|row| user_from_row(row, true)).transpose()
    }

    /// `deleteAuthUser`.
    pub async fn delete_auth_user(&self, username: &str) -> Result<(), AuthSessionError> {
        sqlx::query("DELETE FROM auth_users WHERE username = ?1")
            .bind(username)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// `upsertAuthSession`: `expires_at = created_at + 24h` e
    /// `ON CONFLICT(session_id) DO NOTHING`.
    pub async fn upsert_auth_session(
        &self,
        session: &SessionRecord,
    ) -> Result<(), AuthSessionError> {
        let expires_at = session.created_at.saturating_add(SESSION_TTL_MS);
        sqlx::query(
            "INSERT INTO auth_sessions (session_id, username, role, kind, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(session_id) DO NOTHING",
        )
        .bind(&session.session_id)
        .bind(&session.username)
        .bind(session.role.as_str())
        .bind(session.kind.as_str())
        .bind(session.created_at)
        .bind(expires_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// `getAuthSession`: só devolve sessão com `expires_at > now`.
    pub async fn get_auth_session(
        &self,
        session_id: &str,
        now_ms: i64,
    ) -> Result<Option<SessionRecord>, AuthSessionError> {
        let row =
            sqlx::query("SELECT * FROM auth_sessions WHERE session_id = ?1 AND expires_at > ?2")
                .bind(session_id)
                .bind(now_ms)
                .fetch_optional(&self.pool)
                .await?;
        row.as_ref().map(session_from_row).transpose()
    }

    /// `deleteAuthSession`.
    pub async fn delete_auth_session(&self, session_id: &str) -> Result<(), AuthSessionError> {
        sqlx::query("DELETE FROM auth_sessions WHERE session_id = ?1")
            .bind(session_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// `deleteAuthSessionsByUser(username, exceptSessionId?)`.
    pub async fn delete_auth_sessions_by_user(
        &self,
        username: &str,
        except_session_id: Option<&str>,
    ) -> Result<u64, AuthSessionError> {
        let result = if let Some(except) = except_session_id {
            sqlx::query("DELETE FROM auth_sessions WHERE username = ?1 AND session_id != ?2")
                .bind(username)
                .bind(except)
                .execute(&self.pool)
                .await?
        } else {
            sqlx::query("DELETE FROM auth_sessions WHERE username = ?1")
                .bind(username)
                .execute(&self.pool)
                .await?
        };
        Ok(result.rows_affected())
    }

    /// `listActiveAuthSessions`: mais recentes primeiro, teto de 500.
    pub async fn list_active_auth_sessions(
        &self,
        now_ms: i64,
    ) -> Result<Vec<SessionRecord>, AuthSessionError> {
        let rows = sqlx::query(
            "SELECT * FROM auth_sessions WHERE expires_at > ?1
             ORDER BY created_at DESC LIMIT ?2",
        )
        .bind(now_ms)
        .bind(MAX_ACTIVE_SESSIONS)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(session_from_row).collect()
    }

    /// `purgeExpiredAuthSessions`: apaga `expires_at <= now` e devolve quantas.
    pub async fn purge_expired_auth_sessions(&self, now_ms: i64) -> Result<u64, AuthSessionError> {
        let result = sqlx::query("DELETE FROM auth_sessions WHERE expires_at <= ?1")
            .bind(now_ms)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected())
    }
}

fn user_from_row(row: &SqliteRow, with_credentials: bool) -> Result<UserAccount, AuthSessionError> {
    let role_raw: String = row.try_get("role")?;
    let role = Role::from_db(&role_raw).ok_or_else(|| AuthSessionError::InvalidStoredRole {
        table: "auth_users",
        value: role_raw,
    })?;
    Ok(UserAccount {
        username: row.try_get("username")?,
        display_name: row.try_get("display_name")?,
        role,
        is_active: row.try_get::<i64, _>("is_active")? != 0,
        must_change_password: row.try_get::<i64, _>("must_change_password")? != 0,
        salt: if with_credentials {
            row.try_get("salt")?
        } else {
            String::new()
        },
        password_hash: if with_credentials {
            row.try_get("password_hash")?
        } else {
            String::new()
        },
        created_at: row.try_get("created_at")?,
    })
}

fn session_from_row(row: &SqliteRow) -> Result<SessionRecord, AuthSessionError> {
    let role_raw: String = row.try_get("role")?;
    let role = Role::from_db(&role_raw).ok_or_else(|| AuthSessionError::InvalidStoredRole {
        table: "auth_sessions",
        value: role_raw,
    })?;
    let kind_raw: String = row.try_get("kind")?;
    Ok(SessionRecord {
        session_id: row.try_get("session_id")?,
        username: row.try_get("username")?,
        role,
        kind: SessionKind::from_db(&kind_raw),
        created_at: row.try_get("created_at")?,
    })
}

// ---------------------------------------------------------------------------
// Gerenciador em memória
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct GeneratedBootstrapToken {
    token: String,
    expires_at: i64,
    used: bool,
}

/// Estado de autenticação de uma instância (substitui as Maps globais).
pub struct AuthSessionManager {
    /// Contas na ordem de inserção da `Map` do Node.
    users: Mutex<Vec<UserAccount>>,
    /// Cache em memória das sessões (`sessions` do Node).
    sessions: Mutex<HashMap<String, SessionRecord>>,
    /// Persistência injetada (`activeAuthStore`, opcional como no Node).
    store: Option<SqliteAuthRepository>,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdSource>,
    admin_tokens: Vec<String>,
    bootstrap_tokens: Vec<String>,
    generated_bootstrap_token: Mutex<Option<GeneratedBootstrapToken>>,
    initial_admin_password_once: Mutex<Option<String>>,
    /// Hash semeado do admin: usado para saber se a senha inicial ainda vale.
    seeded_admin_hash: String,
    /// `ADMIN_PASSWORD` definido no boot (senão a senha foi gerada).
    admin_password_from_env: bool,
}

impl AuthSessionManager {
    /// Runtime Axum request-scoped: não gera token de bootstrap efêmero que
    /// seria perdido ao fim da requisição. Bootstrap só é aceito quando um token
    /// explícito foi configurado no ambiente; o primeiro uso local continua pelo
    /// fluxo loopback `/auth/local`.
    pub fn new_without_generated_bootstrap_token(
        config: AuthSessionConfig,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdSource>,
        store: Option<SqliteAuthRepository>,
    ) -> Result<Self, AuthSessionError> {
        let manager = Self::new(config, clock, ids, store)?;
        *lock(&manager.generated_bootstrap_token) = None;
        Ok(manager)
    }

    /// Monta o gerenciador com as contas `admin`/`dev` e os tokens do boot.
    ///
    /// Senhas ausentes são geradas (base64url, 18 bytes) e marcam
    /// `must_change_password`, como no Node.
    pub fn new(
        config: AuthSessionConfig,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdSource>,
        store: Option<SqliteAuthRepository>,
    ) -> Result<Self, AuthSessionError> {
        let admin_password_env = js_trim(config.admin_password.as_deref().unwrap_or("")).to_owned();
        let dev_password_env = js_trim(config.dev_password.as_deref().unwrap_or("")).to_owned();

        let generated_admin_password = if admin_password_env.is_empty() {
            Some(random_base64url(ids.as_ref(), GENERATED_PASSWORD_BYTES))
        } else {
            None
        };
        let admin_requires_change = admin_password_env.is_empty();
        let dev_requires_change = dev_password_env.is_empty();
        let initial_admin_password = if admin_requires_change {
            generated_admin_password.clone().unwrap_or_default()
        } else {
            admin_password_env
        };
        let initial_dev_password = if dev_requires_change {
            random_base64url(ids.as_ref(), GENERATED_PASSWORD_BYTES)
        } else {
            dev_password_env
        };

        let admin = make_account(
            "admin",
            "Administrador",
            &initial_admin_password,
            Role::Admin,
            admin_requires_change,
            clock.as_ref(),
        )?;
        let dev = make_account(
            "dev",
            "Desenvolvedor",
            &initial_dev_password,
            Role::Developer,
            dev_requires_change,
            clock.as_ref(),
        )?;
        let seeded_admin_hash = admin.password_hash.clone();

        let admin_tokens = parse_token_list(config.admin_token_list.as_deref());
        let bootstrap_tokens = parse_token_list(config.bootstrap_token_list.as_deref());
        let generated_bootstrap_token = if bootstrap_tokens.is_empty() {
            Some(GeneratedBootstrapToken {
                token: ids.random_hex(BOOTSTRAP_TOKEN_BYTES),
                expires_at: clock.now_ms().saturating_add(BOOTSTRAP_TOKEN_TTL_MS),
                used: false,
            })
        } else {
            None
        };

        Ok(Self {
            users: Mutex::new(vec![admin, dev]),
            sessions: Mutex::new(HashMap::new()),
            store,
            clock,
            ids,
            admin_tokens,
            bootstrap_tokens,
            generated_bootstrap_token: Mutex::new(generated_bootstrap_token),
            initial_admin_password_once: Mutex::new(generated_admin_password),
            seeded_admin_hash,
            admin_password_from_env: !admin_requires_change,
        })
    }

    // ---------------- acessores ----------------

    /// Conta por nome (a `users.get` do Node).
    pub fn user(&self, username: &str) -> Option<UserAccount> {
        lock(&self.users)
            .iter()
            .find(|user| user.username == username)
            .cloned()
    }

    /// Todas as contas na ordem de inserção da `Map`.
    pub fn users(&self) -> Vec<UserAccount> {
        lock(&self.users).clone()
    }

    /// Sessão do cache em memória.
    pub fn session(&self, session_id: &str) -> Option<SessionRecord> {
        lock(&self.sessions).get(session_id).cloned()
    }

    /// Sessões do cache em memória.
    pub fn sessions(&self) -> Vec<SessionRecord> {
        lock(&self.sessions).values().cloned().collect()
    }

    /// Senha inicial gerada do admin, uma única vez (`INITIAL_ADMIN_PASSWORD_ONCE`).
    pub fn consume_initial_admin_password_once(&self) -> Option<String> {
        lock(&self.initial_admin_password_once).take()
    }

    /// Token de bootstrap gerado (o Node o imprime no boot).
    pub fn generated_bootstrap_token(&self) -> Option<String> {
        lock(&self.generated_bootstrap_token)
            .as_ref()
            .map(|token| token.token.clone())
    }

    /// Repositório injetado, quando houver.
    pub fn store(&self) -> Option<&SqliteAuthRepository> {
        self.store.as_ref()
    }

    // ---------------- hidratação ----------------

    /// Aplica `auth_users` sobre a memória, repara credenciais ausentes,
    /// persiste as contas, limpa sessões expiradas e carrega as ativas.
    ///
    /// Equivale ao núcleo de `hydrateStateFromSqlite` (sem a rotação de senhas
    /// legadas e sem a migração do snapshot `users`, declaradas fora do
    /// escopo).
    pub async fn hydrate_from_store(&self) -> Result<HydrationReport, AuthSessionError> {
        let Some(store) = &self.store else {
            return Ok(HydrationReport::default());
        };

        let rows = store.list_auth_users().await?;
        let mut users_loaded = 0usize;
        if !rows.is_empty() {
            for row in rows {
                let credentials = store.get_auth_user_credentials(&row.username).await?;
                let existing = self.user(&row.username);
                let stored_salt = credentials
                    .as_ref()
                    .map(|credential| credential.salt.clone())
                    .filter(|salt| !salt.is_empty())
                    .unwrap_or_else(|| row.salt.clone());
                let stored_hash = credentials
                    .as_ref()
                    .map(|credential| credential.password_hash.clone())
                    .filter(|hash| !hash.is_empty())
                    .unwrap_or_else(|| row.password_hash.clone());
                let has_stored_credentials = !stored_salt.is_empty() && !stored_hash.is_empty();
                let user = UserAccount {
                    username: row.username,
                    display_name: row.display_name,
                    role: row.role,
                    is_active: row.is_active,
                    must_change_password: if has_stored_credentials {
                        row.must_change_password
                    } else {
                        existing
                            .as_ref()
                            .map(|account| account.must_change_password)
                            .unwrap_or(true)
                    },
                    salt: if has_stored_credentials {
                        stored_salt
                    } else {
                        existing
                            .as_ref()
                            .map(|account| account.salt.clone())
                            .unwrap_or_default()
                    },
                    password_hash: if has_stored_credentials {
                        stored_hash
                    } else {
                        existing
                            .as_ref()
                            .map(|account| account.password_hash.clone())
                            .unwrap_or_default()
                    },
                    created_at: row.created_at,
                };
                let mut users = lock(&self.users);
                upsert_user(&mut users, user);
                users_loaded += 1;
            }
        }

        let now_iso = self.clock.now_iso();
        let now_ms = self.clock.now_ms();
        store.upsert_auth_users(&self.users(), &now_iso).await?;
        store.purge_expired_auth_sessions(now_ms).await?;
        let active_sessions = store.list_active_auth_sessions(now_ms).await?;
        let sessions_loaded = active_sessions.len();
        {
            let mut sessions = lock(&self.sessions);
            for session in active_sessions {
                sessions.insert(session.session_id.clone(), session);
            }
        }

        // A senha inicial gerada só é revelada quando o hash do admin ainda é o
        // semeado no boot, como no Node.
        let initial_admin_password = if !self.admin_password_from_env
            && self
                .user("admin")
                .map(|admin| admin.password_hash == self.seeded_admin_hash)
                .unwrap_or(false)
        {
            self.consume_initial_admin_password_once()
        } else {
            None
        };

        Ok(HydrationReport {
            users_loaded,
            sessions_loaded,
            initial_admin_password,
        })
    }

    // ---------------- sessões ----------------

    fn create_session_record(&self, user: &UserAccount, is_https: bool) -> CreatedSession {
        let session_id = self.ids.random_hex(SESSION_ID_BYTES);
        let record = SessionRecord {
            session_id: session_id.clone(),
            username: user.username.clone(),
            role: user.role,
            kind: SessionKind::Human,
            created_at: self.clock.now_ms(),
        };
        lock(&self.sessions).insert(session_id.clone(), record.clone());
        let csrf_token = self.ids.random_hex(CSRF_TOKEN_BYTES);
        let set_cookie = build_session_cookie_headers(&session_id, &csrf_token, is_https);
        CreatedSession {
            session: record,
            csrf_token,
            set_cookie,
        }
    }

    /// Persiste conta e sessão atomicamente. Nenhum cookie/token é emitido
    /// quando a gravação falha.
    pub async fn create_session_for_user(
        &self,
        user: &UserAccount,
        is_https: bool,
    ) -> Result<CreatedSession, AuthSessionError> {
        let created = self.create_session_record(user, is_https);
        if let Some(store) = &self.store {
            let now_iso = self.clock.now_iso();
            store
                .upsert_auth_user_and_session(user, &created.session, &now_iso)
                .await?;
        }
        Ok(created)
    }

    /// `getSessionFromReq`: header explícito → Bearer → cookie, com o TTL de
    /// 24 h no cache e hidratação sob demanda a partir do banco.
    ///
    /// Erros de leitura são tratados como ausência de sessão (fail closed); nunca
    /// autorizam a requisição com estado apenas em memória.
    pub async fn get_session_from_req(&self, headers: &HeaderMap) -> Option<SessionRecord> {
        let session_id = session_credential(headers)?;

        let cached = self.session(&session_id);
        if let Some(cached) = cached {
            let delta = i128::from(self.clock.now_ms()) - i128::from(cached.created_at);
            if delta < i128::from(SESSION_TTL_MS) {
                return Some(cached);
            }
            lock(&self.sessions).remove(&session_id);
            if let Some(store) = &self.store {
                if let Err(error) = store.delete_auth_session(&session_id).await {
                    tracing::warn!(%error, "falha ao remover sessão expirada (não bloqueia)");
                }
            }
            return None;
        }

        if let Some(store) = &self.store {
            match store
                .get_auth_session(&session_id, self.clock.now_ms())
                .await
            {
                Ok(Some(persisted)) => {
                    lock(&self.sessions).insert(session_id, persisted.clone());
                    return Some(persisted);
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(%error, "falha ao ler sessão do SQLite (não bloqueia)");
                }
            }
        }
        None
    }

    /// `requireAuth`: sessão válida, CSRF/Origin, conta ativa e troca de senha
    /// pendente (exceto nas rotas liberadas).
    pub async fn authenticate(
        &self,
        method: &Method,
        headers: &HeaderMap,
        path: &str,
        configured_origins: &str,
        is_production: bool,
    ) -> Result<AuthContext, AuthSessionError> {
        let session = self
            .get_session_from_req(headers)
            .await
            .ok_or(AuthSessionError::NotAuthenticated)?;

        if !passes_csrf_origin_guard(method, headers, configured_origins, is_production) {
            return Err(AuthSessionError::CsrfOriginBlocked);
        }

        let user = self
            .user(&session.username)
            .filter(|account| account.is_active);
        let Some(user) = user else {
            lock(&self.sessions).remove(&session.session_id);
            if let Some(store) = &self.store {
                if let Err(error) = store.delete_auth_session(&session.session_id).await {
                    tracing::warn!(%error, "falha ao revogar sessão (não bloqueia)");
                }
            }
            return Err(AuthSessionError::InactiveAccount);
        };

        if user.must_change_password && !is_password_change_exempt(path) {
            return Err(AuthSessionError::PasswordChangeRequired);
        }

        let principal = SessionUser {
            session_id: session.session_id.clone(),
            username: user.username.clone(),
            role: session.role,
            display_name: user.display_name.clone(),
            must_change_password: user.must_change_password,
        };
        Ok(AuthContext { session, principal })
    }

    /// Remove uma sessão (logout) e devolve os cookies de limpeza.
    pub async fn logout(
        &self,
        session_id: Option<&str>,
        is_https: bool,
    ) -> Result<Vec<String>, AuthSessionError> {
        if let Some(session_id) = session_id {
            if let Some(store) = &self.store {
                store.delete_auth_session(session_id).await?;
            }
            lock(&self.sessions).remove(session_id);
        }
        Ok(build_clear_session_cookie_headers(is_https))
    }

    // ---------------- login ----------------

    async fn finish_login(
        &self,
        user: &UserAccount,
        is_https: bool,
    ) -> Result<LoginResult, AuthSessionError> {
        let created = self.create_session_for_user(user, is_https).await?;
        Ok(LoginResult {
            status: "authenticated",
            user_id: user.username.clone(),
            role: user.role,
            display_name: user.display_name.clone(),
            session_token: created.session.session_id.clone(),
            session: created.session,
            csrf_token: created.csrf_token,
            set_cookie: created.set_cookie,
        })
    }

    /// `POST /auth/password-login`: credenciais do banco vencem as da memória.
    pub async fn login_with_password(
        &self,
        username: &str,
        password: &str,
        is_https: bool,
    ) -> Result<LoginResult, AuthSessionError> {
        let username = js_trim(username).to_lowercase();
        let user = self.user(&username);
        let credentials = match &self.store {
            Some(store) => store.get_auth_user_credentials(&username).await?,
            None => None,
        };
        let salt = credentials
            .as_ref()
            .map(|credential| credential.salt.clone())
            .filter(|salt| !salt.is_empty())
            .or_else(|| user.as_ref().map(|account| account.salt.clone()))
            .filter(|salt| !salt.is_empty())
            .unwrap_or_default();
        let password_hash = credentials
            .as_ref()
            .map(|credential| credential.password_hash.clone())
            .filter(|hash| !hash.is_empty())
            .or_else(|| user.as_ref().map(|account| account.password_hash.clone()))
            .filter(|hash| !hash.is_empty())
            .unwrap_or_default();

        let Some(user) = user else {
            return Err(AuthSessionError::InvalidCredentials);
        };
        if !user.is_active || !verify_account_password(password, &salt, &password_hash) {
            return Err(AuthSessionError::InvalidCredentials);
        }
        self.finish_login(&user, is_https).await
    }

    /// `POST /auth/login`: token de admin (lista injetada) autentica `admin`.
    pub async fn login_with_admin_token(
        &self,
        token: &str,
        is_https: bool,
    ) -> Result<LoginResult, AuthSessionError> {
        if self.admin_tokens.is_empty() {
            return Err(AuthSessionError::AdminTokenDisabled);
        }
        if !self.is_admin_token_valid(token) {
            return Err(AuthSessionError::InvalidAdminToken);
        }
        let admin = self
            .user("admin")
            .ok_or(AuthSessionError::LocalAccountUnavailable)?;
        self.finish_login(&admin, is_https).await
    }

    /// `isAdminTokenValid`: compara em tempo constante com cada token.
    pub fn is_admin_token_valid(&self, token: &str) -> bool {
        token_matches_any(js_trim(token), &self.admin_tokens)
    }

    // ---------------- bootstrap ----------------

    /// `validateBootstrapToken` (uso único e validade do token gerado).
    pub fn validate_bootstrap_token(&self, token: &str) -> BootstrapTokenValidation {
        let value = js_trim(token);
        let generated = lock(&self.generated_bootstrap_token);
        if self.bootstrap_tokens.is_empty() && generated.is_none() {
            return BootstrapTokenValidation::rejected(BootstrapTokenReason::Disabled);
        }
        if token_matches_any(value, &self.bootstrap_tokens) {
            return BootstrapTokenValidation::accepted(BootstrapTokenSource::Env);
        }
        if let Some(generated) = generated.as_ref() {
            if timing_safe_token_equal(value, &generated.token) {
                if generated.used {
                    return BootstrapTokenValidation::rejected(BootstrapTokenReason::Used);
                }
                if self.clock.now_ms() > generated.expires_at {
                    return BootstrapTokenValidation::rejected(BootstrapTokenReason::Expired);
                }
                return BootstrapTokenValidation::accepted(BootstrapTokenSource::Generated);
            }
        }
        BootstrapTokenValidation::rejected(BootstrapTokenReason::Invalid)
    }

    /// `consumeBootstrapToken`: marca o token gerado como usado.
    pub fn consume_bootstrap_token(&self, token: &str) -> BootstrapTokenValidation {
        let validation = self.validate_bootstrap_token(token);
        if validation.ok && validation.source == Some(BootstrapTokenSource::Generated) {
            if let Some(generated) = lock(&self.generated_bootstrap_token).as_mut() {
                generated.used = true;
            }
        }
        validation
    }

    /// `POST /auth/bootstrap/exchange`: valida, exige loopback para o token
    /// gerado, consome e autentica o admin.
    pub async fn exchange_bootstrap_token(
        &self,
        token: &str,
        socket_ip: &str,
        client_ip: &str,
        is_https: bool,
    ) -> Result<LoginResult, AuthSessionError> {
        let validation = self.validate_bootstrap_token(token);
        if !validation.ok {
            return Err(AuthSessionError::Bootstrap(match validation.reason {
                Some(BootstrapTokenReason::Disabled) => BootstrapFailure::Disabled,
                Some(BootstrapTokenReason::Expired) => BootstrapFailure::Expired,
                Some(BootstrapTokenReason::Used) => BootstrapFailure::Used,
                _ => BootstrapFailure::Invalid,
            }));
        }
        if validation.source == Some(BootstrapTokenSource::Generated)
            && !is_bootstrap_request_from_loopback(socket_ip, client_ip)
        {
            return Err(AuthSessionError::Bootstrap(
                BootstrapFailure::LoopbackRequired,
            ));
        }
        let consumed = self.consume_bootstrap_token(token);
        if !consumed.ok {
            return Err(AuthSessionError::Bootstrap(BootstrapFailure::Consumed));
        }
        let admin = self
            .user("admin")
            .ok_or(AuthSessionError::LocalAccountUnavailable)?;
        self.finish_login(&admin, is_https).await
    }

    // ---------------- troca de senha / invalidação ----------------

    /// `POST /auth/change-password`: valida a senha atual, grava a nova e
    /// revoga as outras sessões do usuário (mantém a sessão atual).
    pub async fn change_password(
        &self,
        principal: &SessionUser,
        current_password: &str,
        new_password: &str,
    ) -> Result<UserAccount, AuthSessionError> {
        if js_length(new_password) < MIN_PASSWORD_UNITS {
            return Err(AuthSessionError::NewPasswordTooShort);
        }
        if current_password.is_empty() {
            return Err(AuthSessionError::CurrentPasswordRequired);
        }
        let mut user = self
            .user(&principal.username)
            .ok_or(AuthSessionError::NotAuthenticated)?;
        let credentials = match &self.store {
            Some(store) => store.get_auth_user_credentials(&user.username).await?,
            None => None,
        };
        let salt = credentials
            .as_ref()
            .map(|credential| credential.salt.clone())
            .filter(|salt| !salt.is_empty())
            .unwrap_or_else(|| user.salt.clone());
        let password_hash = credentials
            .as_ref()
            .map(|credential| credential.password_hash.clone())
            .filter(|hash| !hash.is_empty())
            .unwrap_or_else(|| user.password_hash.clone());
        if salt.is_empty()
            || password_hash.is_empty()
            || !verify_account_password(current_password, &salt, &password_hash)
        {
            return Err(AuthSessionError::InvalidCurrentPassword);
        }
        if new_password == current_password {
            return Err(AuthSessionError::PasswordUnchanged);
        }

        let stored = hash_password(new_password)?;
        let (new_salt, new_hash) = stored
            .split_once(STORED_SEPARATOR)
            .unwrap_or(("", stored.as_str()));
        user.salt = new_salt.to_owned();
        user.password_hash = new_hash.to_owned();
        user.must_change_password = false;
        if let Some(store) = &self.store {
            let now_iso = self.clock.now_iso();
            store
                .upsert_auth_user_and_revoke_sessions(&user, &now_iso, Some(&principal.session_id))
                .await?;
        }
        {
            let mut users = lock(&self.users);
            upsert_user(&mut users, user.clone());
        }
        // Revoga em memória somente depois do commit durável.
        let revoked = self.revoke_user_sessions(&user.username, Some(&principal.session_id));
        tracing::debug!(
            count = revoked.len(),
            "sessões revogadas após troca de senha"
        );
        Ok(user)
    }

    fn revoke_user_sessions(&self, username: &str, except: Option<&str>) -> Vec<String> {
        let mut sessions = lock(&self.sessions);
        let revoked: Vec<String> = sessions
            .iter()
            .filter(|(session_id, session)| {
                session.username == username
                    && except
                        .map(|keep| keep != session_id.as_str())
                        .unwrap_or(true)
            })
            .map(|(session_id, _)| session_id.clone())
            .collect();
        for session_id in &revoked {
            sessions.remove(session_id);
        }
        revoked
    }

    async fn persist_all_users(&self) -> Result<(), AuthSessionError> {
        let Some(store) = &self.store else {
            return Ok(());
        };
        let now_iso = self.clock.now_iso();
        store.upsert_auth_users(&self.users(), &now_iso).await
    }

    // ---------------- registro pessoal ----------------

    /// `POST /auth/register-personal`: cria a conta pessoal do onboarding
    /// (papel `developer`, sem troca de senha obrigatória) e persiste.
    ///
    /// As validações de formato ficam na rota, como no Node; o gerenciador
    /// garante a unicidade e o hash scrypt. A ordem de checagem também é a do
    /// Express: os erros de campo vencem o conflito de usuário existente.
    pub async fn register_personal_user(
        &self,
        username: &str,
        display_name: &str,
        password: &str,
    ) -> Result<UserAccount, AuthSessionError> {
        if self.user(username).is_some() {
            return Err(AuthSessionError::UserExists(username.to_owned()));
        }
        let user = make_account(
            username,
            display_name,
            password,
            Role::Developer,
            false,
            self.clock.as_ref(),
        )?;
        {
            let mut users = lock(&self.users);
            upsert_user(&mut users, user.clone());
        }
        self.persist_all_users().await?;
        Ok(user)
    }

    /// Registro inicial usado pelo endpoint: conta e sessão são gravadas
    /// juntas, antes de a resposta de autenticação ser emitida.
    pub async fn register_personal_user_with_session(
        &self,
        username: &str,
        display_name: &str,
        password: &str,
        is_https: bool,
    ) -> Result<(UserAccount, CreatedSession), AuthSessionError> {
        if self.user(username).is_some() {
            return Err(AuthSessionError::UserExists(username.to_owned()));
        }
        let user = make_account(
            username,
            display_name,
            password,
            Role::Developer,
            false,
            self.clock.as_ref(),
        )?;
        let created = self.create_session_record(&user, is_https);
        if let Some(store) = &self.store {
            let now_iso = self.clock.now_iso();
            store
                .upsert_auth_user_and_session(&user, &created.session, &now_iso)
                .await?;
        }
        {
            let mut users = lock(&self.users);
            upsert_user(&mut users, user.clone());
        }
        Ok((user, created))
    }

    // ---------------- contas admin ----------------

    fn require_admin(principal: &SessionUser, action: AdminAction) -> Result<(), AuthSessionError> {
        if principal.role == Role::Admin {
            Ok(())
        } else {
            Err(AuthSessionError::AdminOnly(action))
        }
    }

    /// `GET /auth/users` (admin): lista as contas na ordem da `Map`.
    pub fn list_users(
        &self,
        principal: &SessionUser,
    ) -> Result<Vec<UserAccount>, AuthSessionError> {
        Self::require_admin(principal, AdminAction::ManageAccounts)?;
        Ok(self.users())
    }

    /// `POST /auth/users` (admin): cria conta com papel e senha (mínimo 12).
    pub async fn create_user(
        &self,
        principal: &SessionUser,
        username: &str,
        display_name: &str,
        password: &str,
        role: Role,
    ) -> Result<UserAccount, AuthSessionError> {
        Self::require_admin(principal, AdminAction::CreateAccounts)?;
        let username = js_trim(username).to_lowercase();
        let display_name = js_trim(display_name);
        if username.is_empty()
            || display_name.is_empty()
            || js_length(password) < MIN_PASSWORD_UNITS
        {
            return Err(AuthSessionError::InvalidUserFields);
        }
        if self.user(&username).is_some() {
            return Err(AuthSessionError::UserExists(username));
        }
        let user = make_account(
            &username,
            display_name,
            password,
            role,
            false,
            self.clock.as_ref(),
        )?;
        {
            let mut users = lock(&self.users);
            upsert_user(&mut users, user.clone());
        }
        self.persist_all_users().await?;
        Ok(user)
    }

    /// `PUT /auth/users/:username/password` (admin): redefine a senha e
    /// revoga as sessões do alvo, exceto a sessão do admin que fez a troca.
    pub async fn reset_user_password(
        &self,
        principal: &SessionUser,
        target_username: &str,
        password: &str,
    ) -> Result<UserAccount, AuthSessionError> {
        Self::require_admin(principal, AdminAction::ResetPasswords)?;
        let target_username = target_username.to_lowercase();
        let mut target = self
            .user(&target_username)
            .ok_or(AuthSessionError::UserNotFound)?;
        if js_length(password) < MIN_PASSWORD_UNITS {
            return Err(AuthSessionError::PasswordTooShort);
        }
        let stored = hash_password(password)?;
        let (salt, hash) = stored
            .split_once(STORED_SEPARATOR)
            .unwrap_or(("", stored.as_str()));
        target.salt = salt.to_owned();
        target.password_hash = hash.to_owned();
        if let Some(store) = &self.store {
            let now_iso = self.clock.now_iso();
            store
                .upsert_auth_user_and_revoke_sessions(
                    &target,
                    &now_iso,
                    Some(&principal.session_id),
                )
                .await?;
        }
        {
            let mut users = lock(&self.users);
            upsert_user(&mut users, target.clone());
        }
        self.revoke_user_sessions(&target.username, Some(&principal.session_id));
        Ok(target)
    }

    /// `PATCH /auth/users/:username/status` (admin): ativa/desativa conta.
    pub async fn set_user_active(
        &self,
        principal: &SessionUser,
        target_username: &str,
        is_active: bool,
    ) -> Result<UserAccount, AuthSessionError> {
        Self::require_admin(principal, AdminAction::ChangeStatus)?;
        let target_username = target_username.to_lowercase();
        let mut target = self
            .user(&target_username)
            .ok_or(AuthSessionError::UserNotFound)?;
        if target.username == principal.username {
            return Err(AuthSessionError::CannotDeactivateSelf);
        }
        target.is_active = is_active;
        if let Some(store) = &self.store {
            let now_iso = self.clock.now_iso();
            if is_active {
                store.upsert_auth_user(&target, &now_iso).await?;
            } else {
                store
                    .upsert_auth_user_and_revoke_sessions(&target, &now_iso, None)
                    .await?;
            }
        }
        {
            let mut users = lock(&self.users);
            upsert_user(&mut users, target.clone());
        }
        if !is_active {
            self.revoke_user_sessions(&target.username, None);
        }
        Ok(target)
    }

    /// `user.display_name = ...` + `persistAllUsersAndProfiles(store)` de
    /// `POST /user/profile`: atualiza a conta na memória e no SQLite.
    ///
    /// Devolve `None` quando o usuário não existe (o Node lançaria ao acessar
    /// `user.display_name` de `undefined`; a rota já exige sessão válida).
    pub async fn update_display_name(
        &self,
        username: &str,
        display_name: &str,
    ) -> Result<Option<UserAccount>, AuthSessionError> {
        let updated = {
            let mut users = lock(&self.users);
            match users.iter_mut().find(|user| user.username == username) {
                Some(user) => {
                    user.display_name = display_name.to_owned();
                    Some(user.clone())
                }
                None => None,
            }
        };
        if updated.is_some() {
            self.persist_all_users().await?;
        }
        Ok(updated)
    }
}

/// Regra de isenção do `must_change_password` (mesma lista de `auth.rs`).
fn is_password_change_exempt(path: &str) -> bool {
    let relative = path.strip_prefix("/api/v1").unwrap_or(path);
    PASSWORD_CHANGE_EXEMPT_PATHS.contains(&relative)
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::{Row, SqlitePool};

    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};

    const ADMIN_PASSWORD: &str = "calmon@2026!Admin";
    const DEV_PASSWORD: &str = "calmon@2026!Dev";
    const NEW_PASSWORD: &str = "NovaSenha@2026!Ok";
    const NOW_MS: i64 = 1_700_000_000_000;

    struct Fixture {
        _dir: tempfile::TempDir,
        pool: SqlitePool,
    }

    /// Banco de fixture com o schema real de `auth_users`/`auth_sessions`
    /// (`server/brain/models.ts`, migração 2).
    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true)
                    .foreign_keys(true),
            )
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE auth_users (
                username TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'developer',
                is_active INTEGER NOT NULL DEFAULT 1,
                must_change_password INTEGER NOT NULL DEFAULT 0,
                salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE auth_sessions (
                session_id TEXT PRIMARY KEY,
                username TEXT NOT NULL REFERENCES auth_users(username) ON DELETE CASCADE,
                role TEXT NOT NULL DEFAULT 'developer',
                kind TEXT NOT NULL DEFAULT 'human',
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("CREATE INDEX idx_auth_sessions_username ON auth_sessions(username)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE INDEX idx_auth_sessions_expires ON auth_sessions(expires_at)")
            .execute(&pool)
            .await
            .unwrap();
        Fixture { _dir: dir, pool }
    }

    fn fixed_clock() -> Arc<FixedClock> {
        Arc::new(FixedClock::new(NOW_MS))
    }

    fn configured() -> AuthSessionConfig {
        AuthSessionConfig {
            admin_password: Some(ADMIN_PASSWORD.to_owned()),
            dev_password: Some(DEV_PASSWORD.to_owned()),
            admin_token_list: None,
            bootstrap_token_list: None,
        }
    }

    fn manager_with(
        pool: &SqlitePool,
        clock: &Arc<FixedClock>,
        config: AuthSessionConfig,
    ) -> AuthSessionManager {
        AuthSessionManager::new(
            config,
            clock.clone(),
            Arc::new(SequentialIdSource::new(0)),
            Some(SqliteAuthRepository::new(pool.clone())),
        )
        .unwrap()
    }

    fn manager(pool: &SqlitePool, clock: &Arc<FixedClock>) -> AuthSessionManager {
        manager_with(pool, clock, configured())
    }

    fn session_header(session_id: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("x-calmon-session", session_id.parse().unwrap());
        headers
    }

    fn cookie_headers(session_id: &str, csrf_token: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            "cookie",
            format!("calmon_session={session_id}; calmon_csrf={csrf_token}")
                .parse()
                .unwrap(),
        );
        headers
    }

    async fn repo(pool: &SqlitePool) -> SqliteAuthRepository {
        SqliteAuthRepository::new(pool.clone())
    }

    // ---------------- login ----------------

    #[tokio::test]
    async fn login_correto_cria_sessao_persistida_e_cookies_do_node() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);

        let login = manager
            .login_with_password(" ADMIN ", ADMIN_PASSWORD, false)
            .await
            .unwrap();

        assert_eq!(login.status, "authenticated");
        assert_eq!(login.user_id, "admin");
        assert_eq!(login.role, Role::Admin);
        assert_eq!(login.display_name, "Administrador");
        assert_eq!(login.session_token.len(), SESSION_ID_BYTES * 2);
        assert_eq!(login.csrf_token.len(), CSRF_TOKEN_BYTES * 2);
        assert_eq!(login.session.kind, SessionKind::Human);
        assert_eq!(login.session.created_at, NOW_MS);
        assert_eq!(
            login.set_cookie,
            vec![
                format!(
                    "calmon_session={}; Path=/; HttpOnly; Max-Age=86400; SameSite=Lax",
                    login.session_token
                ),
                format!(
                    "calmon_csrf={}; Path=/; Max-Age=86400; SameSite=Lax",
                    login.csrf_token
                ),
            ]
        );

        let repository = repo(&fixture.pool).await;
        let persisted = repository
            .get_auth_session(&login.session_token, clock.now_ms())
            .await
            .unwrap()
            .expect("sessão persistida");
        assert_eq!(persisted.username, "admin");
        assert_eq!(persisted.role, Role::Admin);
    }

    #[tokio::test]
    async fn login_errado_ou_conta_inativa_usa_a_mensagem_do_node() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);

        let wrong = manager
            .login_with_password("admin", "senha-errada", false)
            .await
            .unwrap_err();
        assert!(matches!(wrong, AuthSessionError::InvalidCredentials));
        assert_eq!(wrong.to_string(), "Utilizador ou palavra-passe inválidos.");

        let missing = manager
            .login_with_password("ninguem", ADMIN_PASSWORD, false)
            .await
            .unwrap_err();
        assert!(matches!(missing, AuthSessionError::InvalidCredentials));

        let admin = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();
        let principal = manager
            .authenticate(
                &Method::GET,
                &session_header(&admin.session_token),
                "/api/v1/auth/me",
                "",
                false,
            )
            .await
            .unwrap()
            .principal;
        manager
            .create_user(&principal, "ana", "Ana", NEW_PASSWORD, Role::Developer)
            .await
            .unwrap();
        manager
            .set_user_active(&principal, "ana", false)
            .await
            .unwrap();

        let inactive = manager
            .login_with_password("ana", NEW_PASSWORD, false)
            .await
            .unwrap_err();
        assert!(matches!(inactive, AuthSessionError::InvalidCredentials));
    }

    #[tokio::test]
    async fn sessao_expirada_e_removida_do_cache_e_do_banco() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let login = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();
        let headers = session_header(&login.session_token);

        assert!(manager.get_session_from_req(&headers).await.is_some());

        // Exatamente no TTL o Node já expira (delta < TTL é falso).
        clock.advance(SESSION_TTL_MS);
        assert!(manager.get_session_from_req(&headers).await.is_none());
        assert!(manager.session(&login.session_token).is_none());
        assert!(repo(&fixture.pool)
            .await
            .get_auth_session(&login.session_token, clock.now_ms())
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn sessao_persistida_e_hidratada_sob_demanda_em_outra_instancia() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let first = manager(&fixture.pool, &clock);
        let login = first
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();

        // Instância nova: cache vazio, mas a sessão continua no SQLite.
        let second = manager(&fixture.pool, &clock);
        let session = second
            .get_session_from_req(&session_header(&login.session_token))
            .await
            .expect("hidratada do banco");
        assert_eq!(session.username, "admin");
        assert!(second.session(&login.session_token).is_some());
    }

    #[tokio::test]
    async fn cookie_ausente_invalido_ou_sessao_desconhecida_nao_autenticam() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);

        assert!(manager
            .get_session_from_req(&HeaderMap::new())
            .await
            .is_none());
        assert!(manager
            .get_session_from_req(&session_header("inexistente"))
            .await
            .is_none());
        let mut cookie_only = HeaderMap::new();
        cookie_only.insert("cookie", "calmon_session=inexistente".parse().unwrap());
        assert!(manager.get_session_from_req(&cookie_only).await.is_none());
    }

    #[tokio::test]
    async fn credencial_explicita_vence_o_cookie_como_no_node() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let login = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();

        let mut headers = cookie_headers(&login.session_token, &login.csrf_token);
        headers.insert("x-calmon-session", "invalida".parse().unwrap());
        assert!(manager.get_session_from_req(&headers).await.is_none());

        let mut headers = cookie_headers("invalida", "x");
        headers.insert(
            "authorization",
            format!("Bearer {}", login.session_token).parse().unwrap(),
        );
        assert!(manager.get_session_from_req(&headers).await.is_some());
    }

    // ---------------- CSRF / troca de senha pendente ----------------

    #[tokio::test]
    async fn authenticate_aplica_csrf_e_isencao_por_credencial_explicita() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let login = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();

        // Cookie-only sem o header CSRF: bloqueado no POST.
        let cookie_only = cookie_headers(&login.session_token, &login.csrf_token);
        let blocked = manager
            .authenticate(&Method::POST, &cookie_only, "/api/v1/x", "", false)
            .await
            .unwrap_err();
        assert!(matches!(blocked, AuthSessionError::CsrfOriginBlocked));

        // Double-submit válido: passa.
        let mut double_submit = cookie_headers(&login.session_token, &login.csrf_token);
        double_submit.insert("x-csrf-token", login.csrf_token.parse().unwrap());
        assert!(manager
            .authenticate(&Method::POST, &double_submit, "/api/v1/x", "", false)
            .await
            .is_ok());

        // Credencial explícita é isenta do double-submit.
        assert!(manager
            .authenticate(
                &Method::POST,
                &session_header(&login.session_token),
                "/api/v1/x",
                "",
                false,
            )
            .await
            .is_ok());

        // GET não exige CSRF.
        assert!(manager
            .authenticate(&Method::GET, &cookie_only, "/api/v1/x", "", false)
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_bloqueia_so_rotas_liberadas() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager_with(
            &fixture.pool,
            &clock,
            AuthSessionConfig {
                admin_password: None,
                dev_password: Some(DEV_PASSWORD.to_owned()),
                ..AuthSessionConfig::default()
            },
        );
        let initial = manager
            .consume_initial_admin_password_once()
            .expect("senha inicial gerada");
        let login = manager
            .login_with_password("admin", &initial, false)
            .await
            .unwrap();
        let headers = session_header(&login.session_token);

        let blocked = manager
            .authenticate(&Method::GET, &headers, "/api/v1/chat", "", false)
            .await
            .unwrap_err();
        assert!(matches!(blocked, AuthSessionError::PasswordChangeRequired));
        assert_eq!(
            blocked.to_string(),
            "Troca de senha inicial obrigatória antes de acessar o sistema."
        );

        for path in [
            "/api/v1/auth/me",
            "/api/v1/auth/logout",
            "/api/v1/auth/change-password",
            "/api/v1/auth/password/change",
        ] {
            assert!(
                manager
                    .authenticate(&Method::GET, &headers, path, "", false)
                    .await
                    .is_ok(),
                "{path}"
            );
        }
    }

    // ---------------- troca de senha / logout ----------------

    #[tokio::test]
    async fn falha_ao_gravar_sessao_reverte_criacao_da_conta() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let user = make_account(
            "atomic_user",
            "Atomic User",
            "Senha@2026",
            Role::Developer,
            false,
            clock.as_ref(),
        )
        .unwrap();
        sqlx::query(
            "CREATE TRIGGER reject_auth_session BEFORE INSERT ON auth_sessions
             BEGIN SELECT RAISE(ABORT, 'session write rejected'); END",
        )
        .execute(&fixture.pool)
        .await
        .unwrap();

        assert!(manager.create_session_for_user(&user, false).await.is_err());
        let persisted: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM auth_users WHERE username = 'atomic_user'")
                .fetch_one(&fixture.pool)
                .await
                .unwrap();
        assert_eq!(persisted, 0, "a conta deve sofrer rollback com a sessão");
    }

    #[tokio::test]
    async fn troca_de_senha_invalida_sessoes_antigas_e_mantem_a_atual() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let first = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();
        let current = manager
            .authenticate(
                &Method::GET,
                &session_header(&first.session_token),
                "/api/v1/auth/me",
                "",
                false,
            )
            .await
            .unwrap();
        let second = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();

        let updated = manager
            .change_password(&current.principal, ADMIN_PASSWORD, NEW_PASSWORD)
            .await
            .unwrap();
        assert!(!updated.must_change_password);

        assert!(manager
            .get_session_from_req(&session_header(&first.session_token))
            .await
            .is_some());
        assert!(manager
            .get_session_from_req(&session_header(&second.session_token))
            .await
            .is_none());
        assert!(repo(&fixture.pool)
            .await
            .get_auth_session(&second.session_token, clock.now_ms())
            .await
            .unwrap()
            .is_none());

        assert!(matches!(
            manager
                .login_with_password("admin", ADMIN_PASSWORD, false)
                .await
                .unwrap_err(),
            AuthSessionError::InvalidCredentials
        ));
        assert!(manager
            .login_with_password("admin", NEW_PASSWORD, false)
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn troca_de_senha_valida_os_erros_na_ordem_do_node() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let login = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();
        let current = manager
            .authenticate(
                &Method::GET,
                &session_header(&login.session_token),
                "/api/v1/auth/me",
                "",
                false,
            )
            .await
            .unwrap();

        // Tamanho da nova senha vem antes da senha atual vazia.
        assert!(matches!(
            manager
                .change_password(&current.principal, "", "curta")
                .await
                .unwrap_err(),
            AuthSessionError::NewPasswordTooShort
        ));
        assert!(matches!(
            manager
                .change_password(&current.principal, "", NEW_PASSWORD)
                .await
                .unwrap_err(),
            AuthSessionError::CurrentPasswordRequired
        ));
        assert!(matches!(
            manager
                .change_password(&current.principal, "errada", NEW_PASSWORD)
                .await
                .unwrap_err(),
            AuthSessionError::InvalidCurrentPassword
        ));
        assert!(matches!(
            manager
                .change_password(&current.principal, ADMIN_PASSWORD, ADMIN_PASSWORD)
                .await
                .unwrap_err(),
            AuthSessionError::PasswordUnchanged
        ));
    }

    #[tokio::test]
    async fn logout_remove_sessao_e_devolve_cookies_de_limpeza() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let login = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();

        let cleared = manager
            .logout(Some(&login.session_token), false)
            .await
            .unwrap();
        assert_eq!(
            cleared,
            vec![
                "calmon_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax".to_owned(),
                "calmon_csrf=; Path=/; Max-Age=0; SameSite=Lax".to_owned(),
            ]
        );
        assert!(manager
            .get_session_from_req(&session_header(&login.session_token))
            .await
            .is_none());
        assert!(repo(&fixture.pool)
            .await
            .get_auth_session(&login.session_token, clock.now_ms())
            .await
            .unwrap()
            .is_none());

        // Sem sessão o cookie também é limpo (o Node sempre responde assim).
        let cleared = manager.logout(None, true).await.unwrap();
        assert_eq!(
            cleared[0],
            "calmon_session=; Path=/; HttpOnly; Max-Age=0; SameSite=None; Secure; Partitioned"
        );
        assert_eq!(
            cleared[1],
            "calmon_csrf=; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned"
        );
    }

    // ---------------- contas admin ----------------

    #[tokio::test]
    async fn admin_gerencia_contas_e_papeis() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let admin_login = manager
            .login_with_password("admin", ADMIN_PASSWORD, false)
            .await
            .unwrap();
        let admin = manager
            .authenticate(
                &Method::GET,
                &session_header(&admin_login.session_token),
                "/api/v1/auth/users",
                "",
                false,
            )
            .await
            .unwrap()
            .principal;

        let users = manager.list_users(&admin).unwrap();
        assert_eq!(
            users
                .iter()
                .map(|user| user.username.as_str())
                .collect::<Vec<_>>(),
            vec!["admin", "dev"]
        );

        let ana = manager
            .create_user(&admin, "ANA", "Ana", NEW_PASSWORD, Role::Auditor)
            .await
            .unwrap();
        assert_eq!(ana.username, "ana");
        assert_eq!(ana.role, Role::Auditor);
        assert!(!ana.must_change_password);

        assert!(matches!(
            manager
                .create_user(&admin, "ana", "Outra", NEW_PASSWORD, Role::Developer)
                .await
                .unwrap_err(),
            AuthSessionError::UserExists(name) if name == "ana"
        ));
        assert!(matches!(
            manager
                .create_user(&admin, "curto", "", NEW_PASSWORD, Role::Developer)
                .await
                .unwrap_err(),
            AuthSessionError::InvalidUserFields
        ));
        assert!(matches!(
            manager
                .create_user(&admin, "curto", "Curto", "123", Role::Developer)
                .await
                .unwrap_err(),
            AuthSessionError::InvalidUserFields
        ));

        // Auditor não administra nada.
        let auditor_login = manager
            .login_with_password("ana", NEW_PASSWORD, false)
            .await
            .unwrap();
        let auditor = manager
            .authenticate(
                &Method::GET,
                &session_header(&auditor_login.session_token),
                "/api/v1/auth/users",
                "",
                false,
            )
            .await
            .unwrap()
            .principal;
        assert!(matches!(
            manager.list_users(&auditor).unwrap_err(),
            AuthSessionError::AdminOnly(AdminAction::ManageAccounts)
        ));
        assert!(matches!(
            manager
                .create_user(&auditor, "x", "X", NEW_PASSWORD, Role::Developer)
                .await
                .unwrap_err(),
            AuthSessionError::AdminOnly(AdminAction::CreateAccounts)
        ));
        assert!(matches!(
            manager
                .set_user_active(&auditor, "dev", false)
                .await
                .unwrap_err(),
            AuthSessionError::AdminOnly(AdminAction::ChangeStatus)
        ));

        // Reset de senha revoga as sessões do alvo.
        manager
            .reset_user_password(&admin, "ana", "OutraSenha@2026!")
            .await
            .unwrap();
        assert!(manager
            .get_session_from_req(&session_header(&auditor_login.session_token))
            .await
            .is_none());
        assert!(manager
            .login_with_password("ana", NEW_PASSWORD, false)
            .await
            .is_err());
        assert!(manager
            .login_with_password("ana", "OutraSenha@2026!", false)
            .await
            .is_ok());

        // Não é possível desativar a própria conta.
        assert!(matches!(
            manager
                .set_user_active(&admin, "admin", false)
                .await
                .unwrap_err(),
            AuthSessionError::CannotDeactivateSelf
        ));
        assert!(matches!(
            manager
                .reset_user_password(&admin, "ninguem", NEW_PASSWORD)
                .await
                .unwrap_err(),
            AuthSessionError::UserNotFound
        ));
        assert!(matches!(
            manager
                .reset_user_password(&admin, "ana", "123")
                .await
                .unwrap_err(),
            AuthSessionError::PasswordTooShort
        ));
    }

    #[tokio::test]
    async fn registro_pessoal_cria_conta_developer_e_persiste() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);

        let user = manager
            .register_personal_user("nova", "Nova Pessoa", "Senha@2026")
            .await
            .unwrap();
        assert_eq!(user.username, "nova");
        assert_eq!(user.display_name, "Nova Pessoa");
        assert_eq!(user.role, Role::Developer);
        assert!(user.is_active);
        assert!(!user.must_change_password);

        // Persistido: um gerenciador novo hidrata a conta do SQLite.
        let outro = manager_with(&fixture.pool, &clock, configured());
        outro.hydrate_from_store().await.unwrap();
        assert!(outro.user("nova").is_some());

        assert!(matches!(
            manager
                .register_personal_user("nova", "Outra", "Senha@2026")
                .await
                .unwrap_err(),
            AuthSessionError::UserExists(name) if name == "nova"
        ));
    }

    #[tokio::test]
    async fn token_de_admin_respeita_lista_injetada() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let disabled = manager(&fixture.pool, &clock);
        assert!(matches!(
            disabled
                .login_with_admin_token("qualquer", false)
                .await
                .unwrap_err(),
            AuthSessionError::AdminTokenDisabled
        ));

        let manager = manager_with(
            &fixture.pool,
            &clock,
            AuthSessionConfig {
                admin_password: Some(ADMIN_PASSWORD.to_owned()),
                dev_password: Some(DEV_PASSWORD.to_owned()),
                admin_token_list: Some("token-a, token-b".to_owned()),
                bootstrap_token_list: None,
            },
        );
        assert!(manager.is_admin_token_valid(" token-a "));
        assert!(!manager.is_admin_token_valid("token-c"));
        assert!(matches!(
            manager
                .login_with_admin_token("token-c", false)
                .await
                .unwrap_err(),
            AuthSessionError::InvalidAdminToken
        ));
        let login = manager
            .login_with_admin_token("token-b", false)
            .await
            .unwrap();
        assert_eq!(login.user_id, "admin");
        assert_eq!(login.role, Role::Admin);
    }

    // ---------------- bootstrap ----------------

    #[tokio::test]
    async fn bootstrap_gerado_e_de_uso_unico_com_expiraco_estrita() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let generated = manager.generated_bootstrap_token().expect("token gerado");
        assert_eq!(generated.len(), BOOTSTRAP_TOKEN_BYTES * 2);

        let validation = manager.validate_bootstrap_token(&generated);
        assert!(validation.ok);
        assert_eq!(validation.source, Some(BootstrapTokenSource::Generated));

        assert_eq!(
            manager.validate_bootstrap_token("errado").reason,
            Some(BootstrapTokenReason::Invalid)
        );

        // Expira só depois do instante exato (o Node usa `>`).
        clock.advance(BOOTSTRAP_TOKEN_TTL_MS);
        assert!(manager.validate_bootstrap_token(&generated).ok);
        clock.advance(1);
        assert_eq!(
            manager.validate_bootstrap_token(&generated).reason,
            Some(BootstrapTokenReason::Expired)
        );

        // Uso único: consumir marca como usado mesmo depois de expirado.
        let fresh = manager_with(&fixture.pool, &fixed_clock(), configured());
        let token = fresh.generated_bootstrap_token().unwrap();
        assert!(fresh.consume_bootstrap_token(&token).ok);
        assert_eq!(
            fresh.validate_bootstrap_token(&token).reason,
            Some(BootstrapTokenReason::Used)
        );
    }

    #[tokio::test]
    async fn bootstrap_de_env_nao_gera_token_e_ignora_vazios() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager_with(
            &fixture.pool,
            &clock,
            AuthSessionConfig {
                admin_password: Some(ADMIN_PASSWORD.to_owned()),
                dev_password: Some(DEV_PASSWORD.to_owned()),
                admin_token_list: None,
                bootstrap_token_list: Some("abc, ,def".to_owned()),
            },
        );
        assert!(manager.generated_bootstrap_token().is_none());
        assert_eq!(
            manager.validate_bootstrap_token(" abc ").source,
            Some(BootstrapTokenSource::Env)
        );
        assert_eq!(
            manager.validate_bootstrap_token("def").source,
            Some(BootstrapTokenSource::Env)
        );
        assert_eq!(
            manager.validate_bootstrap_token("").reason,
            Some(BootstrapTokenReason::Invalid)
        );
    }

    #[tokio::test]
    async fn exchange_de_bootstrap_gerado_exige_loopback() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager(&fixture.pool, &clock);
        let token = manager.generated_bootstrap_token().unwrap();

        let denied = manager
            .exchange_bootstrap_token(&token, "203.0.113.9", "203.0.113.9", false)
            .await
            .unwrap_err();
        assert!(matches!(
            denied,
            AuthSessionError::Bootstrap(BootstrapFailure::LoopbackRequired)
        ));

        let login = manager
            .exchange_bootstrap_token(&token, "127.0.0.1", "::1", false)
            .await
            .unwrap();
        assert_eq!(login.user_id, "admin");
        assert_eq!(login.role, Role::Admin);

        assert!(matches!(
            manager
                .exchange_bootstrap_token(&token, "127.0.0.1", "127.0.0.1", false)
                .await
                .unwrap_err(),
            AuthSessionError::Bootstrap(BootstrapFailure::Used)
        ));
    }

    // ---------------- cookies ----------------

    #[test]
    fn formato_do_cookie_do_header_e_identico_ao_node() {
        assert_eq!(
            build_session_cookie_headers("abc 123", "tok/1", false),
            vec![
                "calmon_session=abc%20123; Path=/; HttpOnly; Max-Age=86400; SameSite=Lax"
                    .to_owned(),
                "calmon_csrf=tok%2F1; Path=/; Max-Age=86400; SameSite=Lax".to_owned(),
            ]
        );
        assert_eq!(
            build_session_cookie_headers("sid", "csrf", true),
            vec![
                "calmon_session=sid; Path=/; HttpOnly; Max-Age=86400; SameSite=None; Secure; Partitioned"
                    .to_owned(),
                "calmon_csrf=csrf; Path=/; Max-Age=86400; SameSite=None; Secure; Partitioned"
                    .to_owned(),
            ]
        );
        assert_eq!(
            build_clear_session_cookie_headers(false),
            vec![
                "calmon_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax".to_owned(),
                "calmon_csrf=; Path=/; Max-Age=0; SameSite=Lax".to_owned(),
            ]
        );
    }

    #[test]
    fn estudio_de_pacotes_exige_admin_ou_developer() {
        assert!(require_pack_studio_role(Role::Admin).is_ok());
        assert!(require_pack_studio_role(Role::Developer).is_ok());
        let denied = require_pack_studio_role(Role::Auditor).unwrap_err();
        assert!(matches!(denied, AuthSessionError::PackStudioDenied));
        assert_eq!(denied.to_string(), PACK_STUDIO_DENIED_DETAIL);
    }

    #[test]
    fn https_vem_apenas_do_x_forwarded_proto() {
        let mut headers = HeaderMap::new();
        assert!(!is_https_request(&headers));
        headers.insert("x-forwarded-proto", "https".parse().unwrap());
        assert!(is_https_request(&headers));
        headers.insert("x-forwarded-proto", "HTTPS, http".parse().unwrap());
        assert!(is_https_request(&headers));
        headers.insert("x-forwarded-proto", "http".parse().unwrap());
        assert!(!is_https_request(&headers));
    }

    // ---------------- hidratação / repositório ----------------

    #[tokio::test]
    async fn hydrate_carrega_usuarios_e_sessoes_do_sqlite() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let repository = repo(&fixture.pool).await;

        let stored = hash_password(NEW_PASSWORD).unwrap();
        let (salt, hash) = stored.split_once(STORED_SEPARATOR).unwrap();
        let zara = UserAccount {
            username: "zara".to_owned(),
            display_name: "Zara".to_owned(),
            role: Role::Developer,
            is_active: true,
            must_change_password: false,
            salt: salt.to_owned(),
            password_hash: hash.to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        };
        repository
            .upsert_auth_user(&zara, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();
        let session = SessionRecord {
            session_id: "sess-zara".to_owned(),
            username: "zara".to_owned(),
            role: Role::Developer,
            kind: SessionKind::Human,
            created_at: NOW_MS,
        };
        repository.upsert_auth_session(&session).await.unwrap();

        let manager = manager(&fixture.pool, &clock);
        let report = manager.hydrate_from_store().await.unwrap();
        assert_eq!(report.users_loaded, 1);
        assert_eq!(report.sessions_loaded, 1);
        assert!(report.initial_admin_password.is_none());

        assert_eq!(manager.user("zara").unwrap().role, Role::Developer);
        assert_eq!(
            manager
                .get_session_from_req(&session_header("sess-zara"))
                .await
                .unwrap()
                .username,
            "zara"
        );
        assert_eq!(
            manager
                .login_with_password("zara", NEW_PASSWORD, false)
                .await
                .unwrap()
                .user_id,
            "zara"
        );
    }

    #[tokio::test]
    async fn hydrate_revela_a_senha_inicial_uma_unica_vez() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let manager = manager_with(
            &fixture.pool,
            &clock,
            AuthSessionConfig {
                admin_password: None,
                dev_password: Some(DEV_PASSWORD.to_owned()),
                ..AuthSessionConfig::default()
            },
        );
        let seeded = manager.user("admin").unwrap();
        let repository = repo(&fixture.pool).await;
        repository
            .upsert_auth_user(&seeded, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();

        let report = manager.hydrate_from_store().await.unwrap();
        assert!(report.initial_admin_password.is_some());
        assert!(manager.consume_initial_admin_password_once().is_none());
    }

    #[tokio::test]
    async fn repositorio_aplica_cortes_utf16_do_node() {
        let fixture = fixture().await;
        let repository = repo(&fixture.pool).await;
        let user = UserAccount {
            // 65 emojis = 130 unidades UTF-16; o corte de 64 mantém 32 emojis.
            username: "😀".repeat(65),
            display_name: "x".repeat(90),
            role: Role::Admin,
            is_active: true,
            must_change_password: false,
            salt: "salt".to_owned(),
            password_hash: "hash".to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        };
        repository
            .upsert_auth_user(&user, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();

        let row = sqlx::query("SELECT username, display_name FROM auth_users LIMIT 1")
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
        let username: String = row.get("username");
        let display_name: String = row.get("display_name");
        assert_eq!(username, "😀".repeat(32));
        assert_eq!(display_name, "x".repeat(80));
    }

    #[tokio::test]
    async fn upsert_de_sessao_grava_expires_at_de_24h_e_ignora_conflito() {
        let fixture = fixture().await;
        let clock = fixed_clock();
        let repository = repo(&fixture.pool).await;
        let user = UserAccount {
            username: "ana".to_owned(),
            display_name: "Ana".to_owned(),
            role: Role::Developer,
            is_active: true,
            must_change_password: false,
            salt: "salt".to_owned(),
            password_hash: "hash".to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        };
        repository
            .upsert_auth_user(&user, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();
        let session = SessionRecord {
            session_id: "s1".to_owned(),
            username: "ana".to_owned(),
            role: Role::Developer,
            kind: SessionKind::Human,
            created_at: clock.now_ms(),
        };
        repository.upsert_auth_session(&session).await.unwrap();

        let expires_at: i64 =
            sqlx::query("SELECT expires_at FROM auth_sessions WHERE session_id = 's1'")
                .fetch_one(&fixture.pool)
                .await
                .unwrap()
                .get("expires_at");
        assert_eq!(expires_at, clock.now_ms() + SESSION_TTL_MS);

        // ON CONFLICT DO NOTHING: um segundo upsert não altera a linha.
        let mut conflicting = session.clone();
        conflicting.username = "admin".to_owned();
        conflicting.created_at = clock.now_ms() + 1_000;
        repository.upsert_auth_session(&conflicting).await.unwrap();
        let stored = repository
            .get_auth_session("s1", clock.now_ms())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.username, "ana");
        assert_eq!(stored.created_at, clock.now_ms());
    }

    #[tokio::test]
    async fn papel_desconhecido_no_banco_vira_erro_tipado() {
        let fixture = fixture().await;
        sqlx::query(
            "INSERT INTO auth_users
                (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
             VALUES ('eve', 'Eve', 'root', 1, 0, 's', 'h', '2026-01-01', '2026-01-01')",
        )
        .execute(&fixture.pool)
        .await
        .unwrap();

        let error = repo(&fixture.pool)
            .await
            .get_auth_user("eve")
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            AuthSessionError::InvalidStoredRole {
                table: "auth_users",
                ..
            }
        ));
    }
}
