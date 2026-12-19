//! Política efetiva de ferramentas por agente (`server/agents/agentToolPolicy.ts`).
//!
//! Ponto único de decisão usado pelo tool calling nativo e pelo loop autônomo
//! (Sandbox/MCP):
//!
//! - `allowed_tools` é uma **lista fechada** (vazia = nenhuma ferramenta);
//! - `is_read_only`/`autonomy_level === "read_only"` bloqueia qualquer risco
//!   acima de leitura;
//! - a autonomia vem do **agente**, não do papel do usuário da requisição;
//! - o papel do usuário só limita escopos do Gateway (menor privilégio).
//!
//! Funções puras: o agente, o papel do usuário e as skills ativas entram por
//! parâmetro; não há estado global nem acesso ao SQLite.
//!
//! # Cadeia portada
//!
//! - [`build_agent_tool_policy`] (`buildAgentToolPolicy`) com os defaults do
//!   Node: `userRole` ausente = `auditor`, autonomia ausente = `ask_approval`,
//!   `agentName` cai no `role` e a lista fechada é normalizada/ordenada;
//! - [`is_tool_in_allowed_list`] (`isToolInAllowedList`) com
//!   `matchesNativeTool`, `matchesSandbox` e `matchesMcpTool`, incluindo o mapa
//!   vocabulário declarado → ferramenta real do executor;
//! - [`evaluate_agent_tool_access`] (`evaluateAgentToolAccess`), que nega por
//!   padrão com os mesmos códigos e as mesmas mensagens;
//! - [`classify_native_tool_risk`], [`classify_sandbox_command_risk`] e
//!   [`classify_mcp_tool_risk`] com as mesmas heurísticas conservadoras
//!   (destrutiva > externa > escrita > leitura > padrão escrita).
//!
//! # Diferenças declaradas
//!
//! - `AgentAutonomyLevel` vira [`AutonomyLevel`] e `AgentUserRole` vira
//!   [`ActorRole`] (mesmos valores; serde `snake_case`/`lowercase`). O default
//!   `auditor` do `userRole` é aplicado explicitamente, porque
//!   `ActorRole::default()` é `Companion`.
//! - `allowedTools` ordena por code points (Rust) em vez de unidades UTF-16
//!   (`.sort()` do JS); a ordem é idêntica para o vocabulário ASCII real.
//! - `trim`/`toLowerCase` seguem a semântica Unicode do Rust; a tokenização de
//!   MCP depois descarta tudo que não é `[a-z0-9]`, como o regex do Node.
//! - `args.command` é coagido como `String(...)` para string, número e
//!   booleano; array/objeto viram vazio (o Node produz `"1,2"`/`"[object
//!   Object]"`). A classificação resultante é `write` nos dois casos.
//! - `gateway_scopes` não existe em `agentToolPolicy.ts`: o Node aplica
//!   `normalizeScopes(userRole)` em `agentToolLoop.ts`. Aqui o limite por papel
//!   do usuário é exposto junto da política, delegando a
//!   [`crate::control_plane::policy::normalize_scopes`].
//! - Skills ativas entram por [`ActiveSkillSummary`] (o Node recebe
//!   `extraAllowedTools` já achatado por `skillsUsed.flatMap(...)`).
//! - A conversão `TurnAgent` → [`AgentToolPolicySource`] é uma adição de
//!   integração: o Node lê o registro estruturalmente, sem conversão.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::control_plane::policy::normalize_scopes;
use crate::control_plane::turn_context::{ActiveSkillSummary, TurnAgent};
use crate::control_plane::types::{ActorRole, AutonomyLevel, RiskLevel};

// ---------------------------------------------------------------------------
// Tipos da política (espelham o módulo do Node)
// ---------------------------------------------------------------------------

/// Entrada de [`build_agent_tool_policy`] (`AgentToolPolicySource` do Node).
///
/// É o recorte estrutural do registro do agente que a política lê; campos
/// opcionais do Node viram campos com default.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentToolPolicySource {
    /// Papel do agente (`agent.role`).
    pub role: String,
    /// Nome do agente; vazio cai no papel, como `agent.name || agent.role`.
    pub name: String,
    /// Ferramentas declaradas pelo agente (lista fechada, pode vir vazia).
    pub allowed_tools: Vec<String>,
    /// `true` bloqueia qualquer risco acima de leitura.
    pub is_read_only: bool,
    /// `read_only` | `ask_approval` | `autonomous`; desconhecido cai em
    /// `ask_approval`.
    pub autonomy_level: Option<String>,
}

impl From<&TurnAgent> for AgentToolPolicySource {
    fn from(agent: &TurnAgent) -> Self {
        Self {
            role: agent.role.clone(),
            name: agent.name.clone(),
            allowed_tools: agent.allowed_tools.clone(),
            is_read_only: agent.is_read_only,
            autonomy_level: Some(agent.autonomy_level.clone()),
        }
    }
}

/// Política efetiva do agente (`AgentToolPolicy` do Node).
///
/// É o formato de retorno consumido pela declaração de ferramentas nativas:
/// [`evaluate_agent_tool_access`] lê `allowed_tools`, `read_only` e
/// `agent_role`; `autonomy` e `user_role` alimentam o loop autônomo/Gateway.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolPolicy {
    /// Papel do agente (`agent.role`), sem trim.
    pub agent_role: String,
    /// Nome exibível; cai no papel quando o cadastro não tem nome.
    pub agent_name: String,
    /// Lista fechada e normalizada (minúsculas), em ordem.
    pub allowed_tools: Vec<String>,
    /// Modo somente leitura efetivo do agente.
    pub read_only: bool,
    /// Autonomia efetiva do agente (nunca do papel do usuário).
    pub autonomy: AutonomyLevel,
    /// Papel do solicitante humano; usado apenas para escopos do Gateway.
    pub user_role: ActorRole,
}

impl AgentToolPolicy {
    /// Escopos do Gateway derivados do papel do solicitante (`normalizeScopes`).
    ///
    /// O Node os calcula em `agentToolLoop.ts`; expô-los aqui mantém o contrato
    /// "o papel do usuário só limita escopos" no mesmo lugar da política.
    pub fn gateway_scopes(&self) -> Vec<String> {
        normalize_scopes(self.user_role)
    }
}

/// Origem da chamada de ferramenta (`ToolAccessKind` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolAccessKind {
    /// Ferramenta nativa do executor.
    Native,
    /// Comando do Sandbox confinado.
    Sandbox,
    /// Ferramenta de um servidor MCP.
    Mcp,
}

/// Pedido de acesso a uma ferramenta (`ToolAccessRequest` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolAccessRequest {
    /// Origem da ferramenta.
    pub kind: ToolAccessKind,
    /// Nome da ferramenta (ou binário, no Sandbox).
    pub tool_name: String,
    /// Risco já classificado da ação concreta.
    pub risk: RiskLevel,
    /// Servidor MCP, quando `kind == Mcp`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_name: Option<String>,
}

impl ToolAccessRequest {
    /// Pedido mínimo: origem, ferramenta e risco (sem servidor MCP).
    pub fn new(kind: ToolAccessKind, tool_name: impl Into<String>, risk: RiskLevel) -> Self {
        Self {
            kind,
            tool_name: tool_name.into(),
            risk,
            server_name: None,
        }
    }

    /// Vincula o pedido a um servidor MCP.
    #[must_use]
    pub fn with_server_name(mut self, server_name: impl Into<String>) -> Self {
        self.server_name = Some(server_name.into());
        self
    }
}

/// Código de negação (`ToolAccessDenialCode` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolAccessDenialCode {
    /// Sem política de agente: execução negada por padrão.
    PolicyMissing,
    /// Ferramenta fora da lista fechada.
    ToolNotAllowed,
    /// Agente em modo somente leitura e risco acima de leitura.
    ReadOnlyDenied,
}

impl ToolAccessDenialCode {
    /// String usada nos eventos e na resposta ao modelo (igual ao Node).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PolicyMissing => "policy_missing",
            Self::ToolNotAllowed => "tool_not_allowed",
            Self::ReadOnlyDenied => "read_only_denied",
        }
    }
}

/// Decisão de acesso (`ToolAccessDecision` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolAccessDecision {
    /// Ferramenta autorizada pela política.
    Allowed,
    /// Ferramenta negada, com o motivo em português.
    Denied {
        /// Código estável da negação.
        code: ToolAccessDenialCode,
        /// Motivo legível (mesma mensagem do Node).
        reason: String,
    },
}

impl ToolAccessDecision {
    /// `true` quando a política autorizou a chamada.
    pub fn is_allowed(&self) -> bool {
        matches!(self, Self::Allowed)
    }

    /// Código da negação, quando houver.
    pub fn code(&self) -> Option<ToolAccessDenialCode> {
        match self {
            Self::Allowed => None,
            Self::Denied { code, .. } => Some(*code),
        }
    }

    /// Motivo da negação, quando houver.
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Allowed => None,
            Self::Denied { reason, .. } => Some(reason.as_str()),
        }
    }
}

/// Descritor MCP lido pela classificação de risco (`classifyMcpToolRisk`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct McpToolRiskInput<'a> {
    /// Nome da ferramenta.
    pub name: &'a str,
    /// Descrição opcional, também tokenizada.
    pub description: Option<&'a str>,
    /// Aprovação exigida pelo servidor: força risco destrutivo.
    pub requires_approval: bool,
}

impl<'a> McpToolRiskInput<'a> {
    /// Descritor mínimo com apenas o nome.
    pub fn new(name: &'a str) -> Self {
        Self {
            name,
            description: None,
            requires_approval: false,
        }
    }

    /// Acrescenta a descrição usada na heurística.
    #[must_use]
    pub fn with_description(mut self, description: &'a str) -> Self {
        self.description = Some(description);
        self
    }

    /// Marca que o servidor exige aprovação humana.
    #[must_use]
    pub fn requiring_approval(mut self) -> Self {
        self.requires_approval = true;
        self
    }
}

// ---------------------------------------------------------------------------
// Constantes (vocabulário declarado → ferramenta real)
// ---------------------------------------------------------------------------

/// Concessões que habilitam execução no Sandbox (`SANDBOX_EXEC_GRANTS`).
const SANDBOX_EXEC_GRANTS: &[&str] = &[
    "run_sandbox_command",
    "sandbox",
    "run_tests",
    "run_linter",
    "execute_command",
];

/// Binários que o Sandbox confinado aceita (todos somente leitura por política).
const SANDBOX_READ_BINARIES: &[&str] = &["node", "python3", "git", "ls", "cat", "wc", "pwd"];

/// Subcomandos `git` considerados somente leitura.
const GIT_READ_SUBCOMMANDS: &[&str] = &["status", "log", "diff", "show", "branch", "rev-parse"];

/// Tokens que indicam ação destrutiva.
const DESTRUCTIVE_TOKENS: &[&str] = &[
    "delete",
    "remove",
    "drop",
    "purge",
    "destroy",
    "reset",
    "overwrite",
    "truncate",
    "erase",
    "rm",
    "kill",
    "shutdown",
    "revoke",
    "uninstall",
    "clear",
    "wipe",
    "terminate",
    "format",
    "deploy",
];

/// Tokens que indicam efeito externo (envio/publicação).
const EXTERNAL_TOKENS: &[&str] = &[
    "send", "post", "publish", "upload", "email", "mail", "webhook", "tweet", "message",
    "transfer", "pay", "purchase", "notify", "push", "share", "submit",
];

/// Tokens que indicam escrita.
const WRITE_TOKENS: &[&str] = &[
    "create",
    "update",
    "write",
    "set",
    "insert",
    "add",
    "edit",
    "patch",
    "move",
    "rename",
    "commit",
    "save",
    "store",
    "put",
    "merge",
    "apply",
    "run",
    "execute",
    "start",
    "stop",
    "enable",
    "disable",
    "configure",
    "install",
    "open",
    "play",
];

/// Tokens que indicam leitura.
const READ_TOKENS: &[&str] = &[
    "get", "list", "read", "search", "query", "fetch", "lookup", "status", "info", "describe",
    "find", "show", "count", "health", "ping", "version", "inspect", "view", "report", "metrics",
    "weather", "diff", "log",
];

/// Vocabulário declarado → ferramenta real do executor (`NATIVE_TOOL_GRANTS`).
///
/// A chave é o nome **cru** da ferramenta, como no acesso ao objeto do Node
/// (sem normalização).
fn native_tool_grants(tool_name: &str) -> &'static [&'static str] {
    match tool_name {
        "list_workspace_files" => &["read_file", "list_directory", "workspace_read"],
        "read_workspace_file" => &["read_file", "workspace_read"],
        "read_agent_reference" => &["read_file", "read_agent_reference"],
        "search_brain_memory" => &[
            "search_memory",
            "brain_search",
            "recall_memory",
            "memory_read",
        ],
        "search_project_rag" => &["search_project", "project_rag"],
        "run_sandbox_command" => SANDBOX_EXEC_GRANTS,
        _ => &[],
    }
}

// ---------------------------------------------------------------------------
// Normalização e casamento da allowlist
// ---------------------------------------------------------------------------

/// `normalizeToolName`: `String(value || '').trim().toLowerCase()`.
fn normalize_tool_name(value: &str) -> String {
    value.trim().to_lowercase()
}

/// `tokensOf`: minúsculas separadas por tudo que não é `[a-z0-9]`.
fn tokens_of(value: &str) -> Vec<String> {
    normalize_tool_name(value)
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `matchesNativeTool`: nome direto, curinga ou concessão do mapa declarado.
fn matches_native_tool(allowed: &BTreeSet<String>, tool_name: &str) -> bool {
    if allowed.contains("*") {
        return true;
    }
    if allowed.contains(&normalize_tool_name(tool_name)) {
        return true;
    }
    native_tool_grants(tool_name)
        .iter()
        .any(|grant| allowed.contains(*grant))
}

/// `matchesSandbox`: curinga ou qualquer concessão de execução do Sandbox.
fn matches_sandbox(allowed: &BTreeSet<String>) -> bool {
    allowed.contains("*")
        || SANDBOX_EXEC_GRANTS
            .iter()
            .any(|grant| allowed.contains(*grant))
}

/// `matchesMcpTool`: nome direto, prefixos `mcp:`/`mcp.` e servidor + ferramenta.
fn matches_mcp_tool(
    allowed: &BTreeSet<String>,
    tool_name: &str,
    server_name: Option<&str>,
) -> bool {
    if allowed.contains("*") {
        return true;
    }
    let tool = normalize_tool_name(tool_name);
    let server = normalize_tool_name(server_name.unwrap_or(""));
    if allowed.contains(&tool) {
        return true;
    }
    if allowed.contains(&format!("mcp:{tool}")) || allowed.contains(&format!("mcp.{tool}")) {
        return true;
    }
    if !server.is_empty()
        && (allowed.contains(&format!("{server}:{tool}"))
            || allowed.contains(&format!("mcp:{server}:{tool}")))
    {
        return true;
    }
    false
}

/// `isToolInAllowedList`: decide pelo tipo da chamada; lista vazia nega tudo.
pub fn is_tool_in_allowed_list(allowed_tools: &[String], request: &ToolAccessRequest) -> bool {
    let allowed: BTreeSet<String> = allowed_tools
        .iter()
        .map(|tool| normalize_tool_name(tool))
        .filter(|tool| !tool.is_empty())
        .collect();
    match request.kind {
        ToolAccessKind::Sandbox => matches_sandbox(&allowed),
        ToolAccessKind::Mcp => {
            matches_mcp_tool(&allowed, &request.tool_name, request.server_name.as_deref())
        }
        ToolAccessKind::Native => matches_native_tool(&allowed, &request.tool_name),
    }
}

// ---------------------------------------------------------------------------
// Montagem e avaliação da política
// ---------------------------------------------------------------------------

/// Monta a política efetiva do agente (`buildAgentToolPolicy`).
///
/// `extra_allowed_tools` é a soma das skills ativas (o Node recebe
/// `skillsUsed.flatMap((skill) => skill.allowed_tools)`); entradas vazias são
/// descartadas e duplicatas somem na lista fechada. `user_role` ausente vira
/// `auditor`, como `options.userRole || 'auditor'`.
pub fn build_agent_tool_policy(
    agent: &AgentToolPolicySource,
    user_role: Option<ActorRole>,
    extra_allowed_tools: &[String],
) -> AgentToolPolicy {
    let mut allowed: BTreeSet<String> = BTreeSet::new();
    for entry in agent.allowed_tools.iter().chain(extra_allowed_tools) {
        let normalized = normalize_tool_name(entry);
        if !normalized.is_empty() {
            allowed.insert(normalized);
        }
    }

    let raw_autonomy = agent.autonomy_level.as_deref().unwrap_or("");
    let read_only = agent.is_read_only || raw_autonomy == "read_only";
    let autonomy = if read_only {
        AutonomyLevel::ReadOnly
    } else if raw_autonomy == "autonomous" {
        AutonomyLevel::Autonomous
    } else {
        AutonomyLevel::AskApproval
    };

    AgentToolPolicy {
        agent_role: agent.role.clone(),
        agent_name: if agent.name.is_empty() {
            agent.role.clone()
        } else {
            agent.name.clone()
        },
        allowed_tools: allowed.into_iter().collect(),
        read_only,
        autonomy,
        user_role: user_role.unwrap_or(ActorRole::Auditor),
    }
}

/// Ferramentas declaradas pelas skills ativas, na ordem de entrada.
///
/// Equivale a `skillsUsed.flatMap((skill) => skill.allowed_tools)`; a
/// normalização/deduplicação fica com [`build_agent_tool_policy`].
pub fn active_skill_allowed_tools(skills: &[ActiveSkillSummary]) -> Vec<String> {
    skills
        .iter()
        .flat_map(|skill| skill.allowed_tools.iter().cloned())
        .collect()
}

/// Atalho: monta a política já somando as ferramentas das skills ativas.
pub fn build_agent_tool_policy_with_skills(
    agent: &AgentToolPolicySource,
    user_role: Option<ActorRole>,
    skills: &[ActiveSkillSummary],
) -> AgentToolPolicy {
    build_agent_tool_policy(agent, user_role, &active_skill_allowed_tools(skills))
}

/// Decide se o agente pode executar a ferramenta; nega por padrão
/// (`evaluateAgentToolAccess`).
pub fn evaluate_agent_tool_access(
    policy: Option<&AgentToolPolicy>,
    request: &ToolAccessRequest,
) -> ToolAccessDecision {
    let Some(policy) = policy else {
        return ToolAccessDecision::Denied {
            code: ToolAccessDenialCode::PolicyMissing,
            reason: "Política de ferramentas do agente ausente: execução negada por padrão."
                .to_owned(),
        };
    };
    if !is_tool_in_allowed_list(&policy.allowed_tools, request) {
        let agent = if policy.agent_role.is_empty() {
            "agente"
        } else {
            policy.agent_role.as_str()
        };
        return ToolAccessDecision::Denied {
            code: ToolAccessDenialCode::ToolNotAllowed,
            reason: format!(
                "Ferramenta \"{}\" fora da lista allowed_tools de {agent}.",
                request.tool_name
            ),
        };
    }
    if policy.read_only && request.risk != RiskLevel::Read {
        return ToolAccessDecision::Denied {
            code: ToolAccessDenialCode::ReadOnlyDenied,
            reason: format!(
                "Agente {} está em modo somente leitura e \"{}\" tem risco {}.",
                policy.agent_role,
                request.tool_name,
                request.risk.as_str()
            ),
        };
    }
    ToolAccessDecision::Allowed
}

// ---------------------------------------------------------------------------
// Classificação de risco
// ---------------------------------------------------------------------------

/// `args.command` como `String(args.command || '')` para escalares.
fn command_arg(args: &Map<String, Value>) -> String {
    match args.get("command") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

/// Risco de uma ferramenta nativa do executor (`classifyNativeToolRisk`).
///
/// Só `run_sandbox_command` tem risco variável; as demais são leitura.
pub fn classify_native_tool_risk(tool_name: &str, args: &Map<String, Value>) -> RiskLevel {
    if tool_name == "run_sandbox_command" {
        return classify_sandbox_command_risk(&command_arg(args), &[]);
    }
    RiskLevel::Read
}

/// Risco de um comando de Sandbox (`classifySandboxCommandRisk`).
///
/// O runner só aceita binários/subcomandos somente leitura; qualquer coisa fora
/// da allowlist é tratada como escrita (e ainda será bloqueada pelo runner).
pub fn classify_sandbox_command_risk(command: &str, args: &[String]) -> RiskLevel {
    let raw = command.trim();
    let mut parts = raw.split_whitespace();
    let binary = parts.next().unwrap_or("").to_lowercase();
    let inline: Vec<String> = parts.map(str::to_lowercase).collect();

    if !SANDBOX_READ_BINARIES.contains(&binary.as_str()) {
        return RiskLevel::Write;
    }
    if binary == "git" {
        let sub = inline
            .first()
            .or_else(|| args.first())
            .map(|arg| arg.to_lowercase())
            .unwrap_or_default();
        return if GIT_READ_SUBCOMMANDS.contains(&sub.as_str()) {
            RiskLevel::Read
        } else {
            RiskLevel::Write
        };
    }
    if binary == "node" || binary == "python3" {
        let flags: Vec<String> = inline
            .iter()
            .chain(args.iter())
            .map(|arg| arg.to_lowercase())
            .collect();
        let version_only =
            !flags.is_empty() && flags.iter().all(|flag| flag == "-v" || flag == "--version");
        return if version_only {
            RiskLevel::Read
        } else {
            RiskLevel::Write
        };
    }
    RiskLevel::Read
}

/// Risco de uma ferramenta MCP a partir de nome/descrição/metadados
/// (`classifyMcpToolRisk`).
///
/// MCP não declara risco no protocolo; a heurística é conservadora:
/// destrutiva > externa > escrita > leitura > padrão escrita.
pub fn classify_mcp_tool_risk(tool: McpToolRiskInput<'_>) -> RiskLevel {
    let mut tokens: BTreeSet<String> = BTreeSet::new();
    tokens.extend(tokens_of(tool.name));
    tokens.extend(tokens_of(tool.description.unwrap_or("")));
    let has = |set: &[&str]| tokens.iter().any(|token| set.contains(&token.as_str()));

    if tool.requires_approval || has(DESTRUCTIVE_TOKENS) {
        return RiskLevel::Destructive;
    }
    if has(EXTERNAL_TOKENS) {
        return RiskLevel::External;
    }
    if has(WRITE_TOKENS) {
        return RiskLevel::Write;
    }
    if has(READ_TOKENS) {
        return RiskLevel::Read;
    }
    // Ferramenta desconhecida não é presumida inofensiva.
    RiskLevel::Write
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn agent(role: &str, tools: &[&str]) -> AgentToolPolicySource {
        AgentToolPolicySource {
            role: role.to_owned(),
            allowed_tools: tools.iter().map(|tool| (*tool).to_owned()).collect(),
            ..AgentToolPolicySource::default()
        }
    }

    fn skill(id: &str, tools: &[&str]) -> ActiveSkillSummary {
        ActiveSkillSummary {
            id: id.to_owned(),
            name: format!("Skill {id}"),
            domain: "dev".to_owned(),
            allowed_tools: tools.iter().map(|tool| (*tool).to_owned()).collect(),
        }
    }

    fn request(kind: ToolAccessKind, tool: &str, risk: RiskLevel) -> ToolAccessRequest {
        ToolAccessRequest::new(kind, tool, risk)
    }

    #[test]
    fn agente_com_allowlist_respeita_lista_fechada() {
        let mut source = agent("dev", &["read_file"]);
        source.autonomy_level = Some("autonomous".to_owned());
        let policy = build_agent_tool_policy(&source, Some(ActorRole::Developer), &[]);

        assert!(evaluate_agent_tool_access(
            Some(&policy),
            &request(
                ToolAccessKind::Native,
                "read_workspace_file",
                RiskLevel::Read
            )
        )
        .is_allowed());
        // `read_file` é concessão de `read_workspace_file`, não de memória.
        assert!(!evaluate_agent_tool_access(
            Some(&policy),
            &request(
                ToolAccessKind::Native,
                "search_brain_memory",
                RiskLevel::Read
            )
        )
        .is_allowed());
        assert!(!evaluate_agent_tool_access(
            Some(&policy),
            &request(ToolAccessKind::Sandbox, "node", RiskLevel::Read)
        )
        .is_allowed());
        assert!(!evaluate_agent_tool_access(
            Some(&policy),
            &request(ToolAccessKind::Mcp, "weather.lookup", RiskLevel::Read)
        )
        .is_allowed());
    }

    #[test]
    fn allowlist_vazia_nega_tudo() {
        let policy = build_agent_tool_policy(&agent("ux", &[]), None, &[]);
        let decision = evaluate_agent_tool_access(
            Some(&policy),
            &request(
                ToolAccessKind::Native,
                "read_workspace_file",
                RiskLevel::Read,
            ),
        );
        assert!(!decision.is_allowed());
        assert_eq!(decision.code(), Some(ToolAccessDenialCode::ToolNotAllowed));
        assert_eq!(
            decision.reason(),
            Some("Ferramenta \"read_workspace_file\" fora da lista allowed_tools de ux.")
        );
    }

    #[test]
    fn sem_politica_a_decisao_e_negar_por_padrao() {
        let decision = evaluate_agent_tool_access(
            None,
            &request(
                ToolAccessKind::Native,
                "read_workspace_file",
                RiskLevel::Read,
            ),
        );
        assert!(!decision.is_allowed());
        assert_eq!(decision.code(), Some(ToolAccessDenialCode::PolicyMissing));
        assert_eq!(
            decision.reason(),
            Some("Política de ferramentas do agente ausente: execução negada por padrão.")
        );
    }

    #[test]
    fn read_only_bloqueia_risco_acima_de_leitura() {
        let mut source = agent("study", &["delete_all", "read_file"]);
        source.is_read_only = true;
        let policy = build_agent_tool_policy(&source, Some(ActorRole::Admin), &[]);

        assert_eq!(policy.autonomy, AutonomyLevel::ReadOnly);
        let denied = evaluate_agent_tool_access(
            Some(&policy),
            &request(ToolAccessKind::Mcp, "delete_all", RiskLevel::Destructive),
        );
        assert_eq!(denied.code(), Some(ToolAccessDenialCode::ReadOnlyDenied));
        assert_eq!(
            denied.reason(),
            Some(
                "Agente study está em modo somente leitura e \"delete_all\" tem risco destructive."
            )
        );
        assert!(evaluate_agent_tool_access(
            Some(&policy),
            &request(
                ToolAccessKind::Native,
                "read_workspace_file",
                RiskLevel::Read
            )
        )
        .is_allowed());
    }

    #[test]
    fn autonomia_vem_do_agente_nao_do_papel_do_usuario() {
        let mut read_only = agent("study", &["read_file"]);
        read_only.is_read_only = true;
        let read_only_admin = build_agent_tool_policy(&read_only, Some(ActorRole::Admin), &[]);
        assert_eq!(read_only_admin.autonomy, AutonomyLevel::ReadOnly);

        let mut autonomous = agent("master", &["read_file"]);
        autonomous.autonomy_level = Some("autonomous".to_owned());
        let autonomous_auditor =
            build_agent_tool_policy(&autonomous, Some(ActorRole::Auditor), &[]);
        assert_eq!(autonomous_auditor.autonomy, AutonomyLevel::Autonomous);
        assert_eq!(autonomous_auditor.user_role, ActorRole::Auditor);

        // Defaults: autonomia `ask_approval` e usuário `auditor`.
        let default = build_agent_tool_policy(&agent("x", &[]), None, &[]);
        assert_eq!(default.autonomy, AutonomyLevel::AskApproval);
        assert_eq!(default.user_role, ActorRole::Auditor);
    }

    #[test]
    fn skills_ativas_somam_ferramentas() {
        let skills = [
            skill("s1", &["read_file"]),
            skill("s2", &["brain_search", "read_file"]),
        ];
        let policy = build_agent_tool_policy_with_skills(
            &agent("dev", &["workspace_read"]),
            Some(ActorRole::Developer),
            &skills,
        );

        assert_eq!(
            policy.allowed_tools,
            vec!["brain_search", "read_file", "workspace_read"]
        );
        assert!(evaluate_agent_tool_access(
            Some(&policy),
            &request(
                ToolAccessKind::Native,
                "search_brain_memory",
                RiskLevel::Read
            )
        )
        .is_allowed());
    }

    #[test]
    fn papel_do_usuario_limita_escopos_do_gateway() {
        let cases = [
            (ActorRole::Admin, vec!["*"]),
            (ActorRole::System, vec!["*"]),
            (
                ActorRole::Developer,
                vec![
                    "studio:read",
                    "studio:write",
                    "studio:execute",
                    "audit:read",
                ],
            ),
            (ActorRole::Auditor, vec!["studio:read", "audit:read"]),
            (ActorRole::Companion, vec!["studio:read"]),
        ];
        for (role, expected) in cases {
            let policy = build_agent_tool_policy(&agent("x", &[]), Some(role), &[]);
            assert_eq!(policy.gateway_scopes(), expected, "{role:?}");
        }

        // Sem papel informado, o default do Node é auditor (não companion).
        let default = build_agent_tool_policy(&agent("x", &[]), None, &[]);
        assert_eq!(default.user_role, ActorRole::Auditor);
        assert_eq!(default.gateway_scopes(), vec!["studio:read", "audit:read"]);
    }

    #[test]
    fn allowlist_normaliza_deduplica_e_ordena() {
        let mut source = agent(
            "dev",
            &[" Search_Brain_Memory ", "read_file", "read_file", ""],
        );
        source.allowed_tools.push("workspace_read".to_owned());
        let policy = build_agent_tool_policy(
            &source,
            None,
            &["READ_FILE".to_owned(), "brain_search".to_owned()],
        );

        assert_eq!(
            policy.allowed_tools,
            vec![
                "brain_search",
                "read_file",
                "search_brain_memory",
                "workspace_read"
            ]
        );
        assert_eq!(policy.agent_name, "dev");
    }

    #[test]
    fn nome_do_agente_cai_no_papel_e_formato_serializado_espelha_o_node() {
        let policy = build_agent_tool_policy(&agent("calmon_master", &["read_file"]), None, &[]);
        assert_eq!(policy.agent_name, "calmon_master");

        let value = serde_json::to_value(&policy).expect("serializa");
        assert_eq!(value["agentRole"], json!("calmon_master"));
        assert_eq!(value["agentName"], json!("calmon_master"));
        assert_eq!(value["allowedTools"], json!(["read_file"]));
        assert_eq!(value["readOnly"], json!(false));
        assert_eq!(value["autonomy"], json!("ask_approval"));
        assert_eq!(value["userRole"], json!("auditor"));
    }

    #[test]
    fn turn_agent_converte_para_a_origem_da_politica() {
        let turn_agent = TurnAgent::master_default("2026-01-01T00:00:00.000Z");
        let source = AgentToolPolicySource::from(&turn_agent);
        assert_eq!(source.role, "calmon_master");
        assert_eq!(source.name, "Maestro Orquestrador");
        assert_eq!(source.autonomy_level.as_deref(), Some("ask_approval"));
        assert!(source.allowed_tools.is_empty());
    }

    #[test]
    fn casamento_mcp_aceita_prefixos_e_servidor() {
        let allowed = ["mcp:weather.lookup".to_owned()];
        assert!(is_tool_in_allowed_list(
            &allowed,
            &request(ToolAccessKind::Mcp, "weather.lookup", RiskLevel::Read)
        ));
        let allowed = ["mcp.weather.lookup".to_owned()];
        assert!(is_tool_in_allowed_list(
            &allowed,
            &request(ToolAccessKind::Mcp, "weather.lookup", RiskLevel::Read)
        ));
        let allowed = ["meu-servidor:lookup".to_owned()];
        assert!(is_tool_in_allowed_list(
            &allowed,
            &request(ToolAccessKind::Mcp, "lookup", RiskLevel::Read)
                .with_server_name("Meu-Servidor")
        ));
        assert!(!is_tool_in_allowed_list(
            &allowed,
            &request(ToolAccessKind::Mcp, "lookup", RiskLevel::Read).with_server_name("outro")
        ));
    }

    #[test]
    fn sandbox_aceita_concessoes_de_execucao() {
        let policy = build_agent_tool_policy(&agent("dev", &["run_tests"]), None, &[]);
        assert!(evaluate_agent_tool_access(
            Some(&policy),
            &request(ToolAccessKind::Sandbox, "node", RiskLevel::Read)
        )
        .is_allowed());
        let wildcard = build_agent_tool_policy(&agent("root", &["*"]), None, &[]);
        assert!(evaluate_agent_tool_access(
            Some(&wildcard),
            &request(ToolAccessKind::Sandbox, "qualquer", RiskLevel::Read)
        )
        .is_allowed());
    }

    #[test]
    fn classificacao_de_risco_do_sandbox_segue_a_allowlist() {
        assert_eq!(
            classify_sandbox_command_risk("node -v", &[]),
            RiskLevel::Read
        );
        assert_eq!(
            classify_sandbox_command_risk("git status --short", &[]),
            RiskLevel::Read
        );
        assert_eq!(
            classify_sandbox_command_risk("git", &["diff".to_owned()]),
            RiskLevel::Read
        );
        assert_eq!(
            classify_sandbox_command_risk("node script.js", &[]),
            RiskLevel::Write
        );
        assert_eq!(
            classify_sandbox_command_risk("rm -rf /", &[]),
            RiskLevel::Write
        );
        assert_eq!(
            classify_sandbox_command_risk("git push", &[]),
            RiskLevel::Write
        );
        assert_eq!(
            classify_sandbox_command_risk("python3 --version", &[]),
            RiskLevel::Read
        );
    }

    #[test]
    fn classificacao_de_risco_mcp_e_conservadora() {
        assert_eq!(
            classify_mcp_tool_risk(
                McpToolRiskInput::new("weather.lookup").with_description("Clima")
            ),
            RiskLevel::Read
        );
        assert_eq!(
            classify_mcp_tool_risk(McpToolRiskInput::new("files.list")),
            RiskLevel::Read
        );
        assert_eq!(
            classify_mcp_tool_risk(McpToolRiskInput::new("notes.create")),
            RiskLevel::Write
        );
        assert_eq!(
            classify_mcp_tool_risk(McpToolRiskInput::new("records.delete_all")),
            RiskLevel::Destructive
        );
        assert_eq!(
            classify_mcp_tool_risk(
                McpToolRiskInput::new("mail.send").with_description("Envia e-mail")
            ),
            RiskLevel::External
        );
        assert_eq!(
            classify_mcp_tool_risk(McpToolRiskInput::new("opaque_tool")),
            RiskLevel::Write
        );
        assert_eq!(
            classify_mcp_tool_risk(McpToolRiskInput::new("bridge.status").requiring_approval()),
            RiskLevel::Destructive
        );
    }

    #[test]
    fn classificacao_de_risco_nativa_delega_ao_sandbox() {
        let empty = Map::new();
        assert_eq!(
            classify_native_tool_risk("read_workspace_file", &empty),
            RiskLevel::Read
        );
        let args = json!({ "command": "node -v" })
            .as_object()
            .cloned()
            .expect("objeto");
        assert_eq!(
            classify_native_tool_risk("run_sandbox_command", &args),
            RiskLevel::Read
        );
        let args = json!({ "command": "node script.js" })
            .as_object()
            .cloned()
            .expect("objeto");
        assert_eq!(
            classify_native_tool_risk("run_sandbox_command", &args),
            RiskLevel::Write
        );
    }
}
