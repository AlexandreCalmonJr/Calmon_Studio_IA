//! Contexto do turno do assistente (fatia 3f do ADR-017).
//!
//! Porte de `server/agents/turnContext.ts` (`resolveTurnAgent` e
//! `buildTurnContext`) com as dependências do `serverState` injetadas: o
//! catálogo de agentes, o resumo durável do `AgentCore`, as referências do
//! pacote e as coleções do Segundo Cérebro entram por [`BuildTurnContextInput`],
//! sem variável global.
//!
//! # Cadeia portada
//!
//! `buildTurnContext` delega a montagem do pacote a `agentPackagePrompt.ts` e a
//! do prompt final a `agentRuntime.ts`. Para medir paridade do resultado inteiro
//! contra o Node real, esta fatia porta também os trechos puros desses módulos
//! dos quais o turno depende (todos privados deste arquivo, pois os módulos
//! definitivos pertencem a outras fatias):
//!
//! - `agentPackagePrompt.ts`: seleção de memória, índice de skills, derivação
//!   de skills das referências e [`build_agent_package_prompt`];
//! - `agentRuntime.ts`: precedência de modelo, skills ativas, normalização do
//!   histórico e [`build_agent_runtime_context`] com o orçamento de contexto;
//! - `contextBudget.ts`: [`AGENT_CONTEXT_LIMITS`], [`truncate_section`],
//!   [`fit_sections_to_budget`] e a compactação do histórico;
//! - `skillActivation.ts`: pontuação determinística das skills;
//! - `skillPackage.ts`: só o corpo do `SKILL.md` (o frontmatter não é lido pelo
//!   turno, então o parser YAML reduzido do Node não foi portado);
//! - `secondBrain.ts`: busca determinística em memórias (embedding local de 64
//!   dimensões) usada para o resumo do Segundo Cérebro.
//!
//! # Diferenças declaradas
//!
//! - `String.prototype.length`/`slice` contam unidades UTF-16; aqui o corte usa
//!   [`crate::control_plane::domains::text::slice_utf16`] (um par substituto
//!   cortado ao meio é descartado inteiro, o Node deixaria um surrogate solto).
//! - A decomposição NFD é reproduzida por uma tabela de acentos latinos (a
//!   mesma aproximação de `commands.rs`); escritas fora da tabela não dobram.
//! - `localeCompare` (desempate de skills e ordenação de memórias por
//!   `updated_at`) vira a ordem de code points do Rust: idêntica para slugs e
//!   timestamps ISO-8601 ASCII.
//! - `Math.round` do JS arredonda metade para +∞; `f64::round` arredonda metade
//!   para longe do zero. Os valores arredondados aqui nunca são negativos.
//! - O `getAgentCore` real semeia um núcleo a partir do blueprint quando não
//!   existe; a semeadura fica fora desta fatia - o resumo já pronto é injetado.
//! - Os arquivos de regra do projeto (`.calmonrules`/`CLAUDE.md` lidos de
//!   `process.cwd()`) entram por [`ProjectRuleFile`], na mesma ordem e com a
//!   mesma regra "primeiro conteúdo não vazio vence".
//! - `new Date().toISOString()` do fallback embutido de `resolveTurnAgent` vira
//!   o parâmetro `nowIso` de [`resolve_turn_agent`].

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::control_plane::domains::text::{
    collapse_whitespace, is_js_whitespace, slice_utf16, utf16_len,
};

// ---------------------------------------------------------------------------
// Limites de contexto (`AGENT_CONTEXT_LIMITS` de contextBudget.ts)
// ---------------------------------------------------------------------------

/// Teto agregado por turno em tokens estimados (`maxTurnTokens`).
pub const MAX_TURN_TOKENS: usize = 9_000;
/// Mesmo teto em caracteres (`maxTurnChars`).
pub const MAX_TURN_CHARS: usize = MAX_TURN_TOKENS * 4;
/// Turns de histórico preservados (`historyMaxTurns`).
pub const HISTORY_MAX_TURNS: usize = 12;
/// Caracteres de histórico preservados (`historyMaxChars`).
pub const HISTORY_MAX_CHARS: usize = 9_000;
/// Limites por seção, na ordem do objeto do Node.
pub const SYSTEM_PROMPT_CHARS: usize = 4_000;
pub const MISSION_CHARS: usize = 1_000;
pub const SOUL_CHARS: usize = 1_800;
pub const MEMORY_CHARS: usize = 1_200;
pub const SKILL_INDEX_CHARS: usize = 600;
pub const SKILL_ESSENTIALS_CHARS: usize = 1_200;
pub const SKILL_BODY_CHARS: usize = 4_000;
pub const REFERENCES_INDEX_CHARS: usize = 600;
pub const DIRECTIVES_CHARS: usize = 900;
pub const PROJECT_RULES_CHARS: usize = 1_400;
pub const ACTIVE_SKILL_CHARS: usize = 600;
pub const AGENT_MEMORY_CHARS: usize = 260;
pub const AGENT_MEMORIES_MAX: usize = 6;
pub const BRAIN_MEMORY_CHARS: usize = 280;
pub const BRAIN_MEMORIES_MAX: usize = 6;
pub const CONTEXT_SET_CHARS: usize = 320;
pub const CONTEXT_SETS_MAX: usize = 2;
pub const PROJECT_DESCRIPTION_CHARS: usize = 500;
pub const PROJECT_MEMORY_CHARS: usize = 400;
pub const PROJECT_MEMORIES_MAX: usize = 4;
pub const NOTE_CHARS: usize = 600;

/// Marcador de corte de seção (`CONTEXT_TRUNCATION_NOTE`).
pub const CONTEXT_TRUNCATION_NOTE: &str = "…[trecho truncado pelo orçamento de contexto]";
/// Marcador interno do `fitSectionsToBudget` (`TRUNCATION_NOTE`).
const BUDGET_TRUNCATION_NOTE: &str = "\n…[seção truncada pelo orçamento de contexto]";
/// Menor fragmento útil ao truncar uma seção sem mínimo (`MIN_USEFUL_FRAGMENT`).
const MIN_USEFUL_FRAGMENT: usize = 80;
/// Separador entre seções (`'\n\n'`, 2 caracteres).
const SECTION_SEPARATOR_CHARS: usize = 2;

/// Papéis reconhecidos como Maestro (`MASTER_AGENT_ROLES` de agentFallback.ts).
const MASTER_AGENT_ROLES: &[&str] = &["calmon_master", "jarvis_master", "maestro"];

// ---------------------------------------------------------------------------
// Tipos injetados (o que o Node lê de serverState/store)
// ---------------------------------------------------------------------------

/// Mascote do agente (`AgentServerRecord['mascot']`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Mascot {
    pub id: String,
    pub color: String,
    pub accessory: String,
    pub mood: String,
}

/// Registro de agente do catálogo (`AgentServerRecord` do Node).
///
/// Só os campos que o turno lê ou devolve entram; campos opcionais do Node
/// (`description`, `installed_skills`...) ficam fora porque não influenciam o
/// contexto montado. Cada campo tem default de desserialização porque o Node lê
/// propriedades ausentes como `undefined` (ex.: `agent.strict_focus`): um
/// registro parcial no `agents_list` não pode zerar o catálogo inteiro.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnAgent {
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub proper_name: String,
    #[serde(default)]
    pub handle: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub mission: String,
    #[serde(default)]
    pub preferred_model: String,
    #[serde(default)]
    pub routing_policy: String,
    #[serde(default)]
    pub autonomy_level: String,
    #[serde(default)]
    pub is_read_only: bool,
    #[serde(default)]
    pub strict_focus: bool,
    #[serde(default)]
    pub strict_topic: String,
    #[serde(default)]
    pub delegation_targets: Vec<String>,
    #[serde(default)]
    pub allowed_tools: Vec<String>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub mascot: Mascot,
    #[serde(default)]
    pub version: u64,
    #[serde(default)]
    pub updated_at: String,
}

impl TurnAgent {
    /// Agente embutido de último recurso do `resolveTurnAgent`.
    ///
    /// Reproduz o objeto literal do Node trocando `new Date().toISOString()`
    /// por `now_iso` (tempo injetado, sem relógio global).
    pub fn master_default(now_iso: &str) -> Self {
        Self {
            role: "calmon_master".to_owned(),
            name: "Maestro Orquestrador".to_owned(),
            proper_name: "Maestro".to_owned(),
            handle: "@maestro".to_owned(),
            category: "orchestration".to_owned(),
            mission: "Orquestra especialistas e sintetiza resultados.".to_owned(),
            preferred_model: "auto".to_owned(),
            routing_policy: "auto_hybrid".to_owned(),
            autonomy_level: "ask_approval".to_owned(),
            is_read_only: false,
            strict_focus: false,
            strict_topic: String::new(),
            delegation_targets: Vec::new(),
            allowed_tools: Vec::new(),
            system_prompt: "Você é o Maestro Orquestrador.".to_owned(),
            mascot: Mascot {
                id: "maestro_slime".to_owned(),
                color: "#f97316".to_owned(),
                accessory: "headphones".to_owned(),
                mood: "idle".to_owned(),
            },
            version: 1,
            updated_at: now_iso.to_owned(),
        }
    }
}

/// Resumo durável do núcleo do agente (`AgentCoreConfig` do store).
///
/// Espelha exatamente os campos que `turnContext`/`agentRuntime` leem do
/// `AgentCoreConfig` do Node (snake_case, como o registro real).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCoreSummary {
    #[serde(default)]
    pub soul_markdown: String,
    #[serde(default)]
    pub memory_markdown: String,
    #[serde(default)]
    pub skill_markdown: String,
    #[serde(default)]
    pub primary_provider: String,
    #[serde(default)]
    pub primary_model: String,
    #[serde(default)]
    pub fallback_model: String,
    #[serde(default)]
    pub system_directives: String,
}

/// Referência do pacote do agente (`AgentReferenceRecord` resumido).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentReferenceSummary {
    pub path: String,
    pub title: String,
    pub when_to_load: String,
}

/// Memória individual do agente (`serverState.agentMemories`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentMemoryRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default)]
    pub content: String,
}

/// Memória do Segundo Cérebro (`BrainMemoryItem` de secondBrain.ts).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BrainMemory {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub layer: String,
    #[serde(default)]
    pub owner_user_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_name: Option<String>,
    #[serde(default)]
    pub source_kind: String,
    #[serde(default)]
    pub source_label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding: Option<Vec<f64>>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// Hit da busca do Segundo Cérebro (`BrainSearchHit`).
#[derive(Debug, Clone, PartialEq)]
pub struct BrainMemoryHit {
    pub memory: BrainMemory,
    pub score: f64,
}

/// Context set do catálogo (`ContextSetRecord`, campos lidos pelo turno).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextSet {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub allowed_agents: Vec<String>,
}

/// Projeto do workspace (`WorkspaceProjectContext`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceProject {
    pub id: String,
    pub name: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub project_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
}

/// Memória durável de um projeto (`serverState.projectMemories`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectMemory {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default)]
    pub content: String,
}

/// Skill do catálogo (`ActiveSkillRecord` de agentRuntime.ts).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default)]
    pub allowed_tools: Vec<String>,
    #[serde(default)]
    pub assigned_agents: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_approved: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_revoked: Option<bool>,
}

/// Rota de modelo por (dono, agente) (`AgentRouteEntry` + dono).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentRoute {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
}

/// Mensagem crua do histórico (`{ role?, content? }`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryMessage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

/// Arquivo de regra do projeto (`.calmonrules`/`CLAUDE.md` lido do cwd).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRuleFile {
    pub name: String,
    pub content: String,
}

/// Entrada de [`build_turn_context`]: o `BuildTurnContextInput` do Node com o
/// estado do servidor e do store injetado.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildTurnContextInput {
    /// `serverState.agentsList`.
    #[serde(default)]
    pub agents: Vec<TurnAgent>,
    /// `store.getAgentCore(...)` já resolvido.
    #[serde(default)]
    pub memory_summary: AgentCoreSummary,
    /// `store.listAgentReferences(...)`.
    #[serde(default)]
    pub agent_references: Vec<AgentReferenceSummary>,
    /// `serverState.agentMemories` (chave `owner\0role`).
    #[serde(default)]
    pub agent_memories: BTreeMap<String, Vec<AgentMemoryRecord>>,
    /// `serverState.brainMemories`.
    #[serde(default)]
    pub brain_memories: Vec<BrainMemory>,
    /// `serverState.contextSets`.
    #[serde(default)]
    pub context_sets: Vec<ContextSet>,
    /// `serverState.workspaceProjects`.
    #[serde(default)]
    pub workspace_projects: Vec<WorkspaceProject>,
    /// `serverState.projectMemories`.
    #[serde(default)]
    pub project_memories: BTreeMap<String, Vec<ProjectMemory>>,
    /// `serverState.skillsList`.
    #[serde(default)]
    pub skills_list: Vec<SkillRecord>,
    /// `serverState.agentRoutes`.
    #[serde(default)]
    pub agent_routes: Vec<AgentRoute>,
    /// Dono do turno (`ownerUserId`).
    pub owner_user_id: String,
    /// Pedido do usuário.
    pub prompt: String,
    /// Papel do agente ativo; ausente/vazio/desconhecido cai no Maestro.
    #[serde(default)]
    pub agent_role: Option<String>,
    /// Histórico bruto da conversa.
    #[serde(default)]
    pub history_messages: Vec<HistoryMessage>,
    /// Projeto vinculado ao turno.
    #[serde(default)]
    pub project_id: Option<String>,
    /// Sobrescrita manual do modelo (seletor do Chat).
    #[serde(default)]
    pub requested_model: Option<String>,
    /// Modelo padrão do sistema.
    #[serde(default)]
    pub system_default_model: Option<String>,
    /// Provedor Gemini pronto (`false` bloqueia modelos Gemini).
    #[serde(default)]
    pub gemini_ready: Option<bool>,
    /// `off`/`project_only` desligam a busca no Segundo Cérebro.
    #[serde(default)]
    pub memory_scope: Option<String>,
    /// `plan`/`ask`/`auto` (Playground).
    #[serde(default)]
    pub execution_mode_hint: Option<String>,
    /// Notas extras (plano multi-agente etc.).
    #[serde(default)]
    pub extra_notes: Vec<String>,
    /// Conteúdo dos arquivos de regra do projeto, na ordem de leitura.
    #[serde(default)]
    pub project_rule_files: Vec<ProjectRuleFile>,
    /// Tempo injetado para o fallback embutido (`new Date().toISOString()`).
    #[serde(default)]
    pub now_iso: String,
}

// ---------------------------------------------------------------------------
// Saída
// ---------------------------------------------------------------------------

/// Skill ativada pelo pacote (`ActivatedSkill`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivatedSkill {
    pub slug: String,
    pub score: f64,
    /// `explicit` ou `match`.
    pub reason: String,
}

/// Pacote montado (`AgentPackagePromptResult`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPackagePromptResult {
    pub sections: Vec<String>,
    pub activated: Vec<ActivatedSkill>,
    pub references_available: Vec<AgentReferenceSummary>,
    pub tokens_estimated: usize,
}

/// Resumo de skill usada (`ActiveSkillSummary`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveSkillSummary {
    pub id: String,
    pub name: String,
    pub domain: String,
    pub allowed_tools: Vec<String>,
}

/// Modelo resolvido (`ResolvedAgentModel`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedAgentModel {
    pub requested_model: String,
    /// `chat_override` | `agent_route` | `agent_core` | `agent_preferred` |
    /// `system_default`.
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_model: Option<String>,
}

/// Uso do orçamento do turno (`ContextBudgetUsage`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBudgetUsage {
    pub max_turn_chars: usize,
    pub max_turn_tokens: usize,
    pub system_chars: usize,
    pub history_chars: usize,
    pub total_chars: usize,
    pub estimated_tokens: usize,
    pub dropped_section_ids: Vec<String>,
    pub truncated_section_ids: Vec<String>,
}

/// Contexto de runtime montado (`BuiltAgentRuntimeContext`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltAgentRuntimeContext {
    pub system_instruction: String,
    pub skills_used: Vec<ActiveSkillSummary>,
    pub history: Vec<ChatHistoryTurn>,
    pub resolved_model: ResolvedAgentModel,
    pub context_budget: ContextBudgetUsage,
}

/// Resultado completo (`BuiltTurnContext`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltTurnContext {
    pub agent: TurnAgent,
    pub agent_core: AgentCoreSummary,
    pub agent_package: AgentPackagePromptResult,
    pub runtime: BuiltAgentRuntimeContext,
}

/// Turno de histórico normalizado (`ChatHistoryTurn`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatHistoryTurn {
    pub role: String,
    pub content: String,
}

/// Seção com orçamento (`BudgetedSection` de contextBudget.ts).
#[derive(Debug, Clone, PartialEq)]
struct BudgetedSection {
    id: String,
    content: String,
    priority: f64,
    min_chars: usize,
}

/// Resultado do ajuste de orçamento (`ContextBudgetResult`, sem o
/// `totalChars` que o runtime do Node não lê).
#[derive(Debug, Clone, PartialEq)]
struct ContextBudgetResult {
    sections: Vec<BudgetedSection>,
    dropped: Vec<String>,
    truncated: Vec<String>,
}

// ---------------------------------------------------------------------------
// Helpers de texto com a semântica do JavaScript
// ---------------------------------------------------------------------------

/// `String.prototype.trim`.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `String.prototype.trimEnd`.
fn js_trim_end(text: &str) -> &str {
    text.trim_end_matches(is_js_whitespace)
}

/// `String.prototype.length` (unidades UTF-16).
fn js_len(text: &str) -> usize {
    utf16_len(text)
}

/// `String.prototype.slice(-n)` (`slice(-0)` devolve o texto inteiro).
fn slice_utf16_end(text: &str, max_units: usize) -> String {
    if max_units == 0 {
        return text.to_owned();
    }
    let len = js_len(text);
    let start = len.saturating_sub(max_units);
    if start == 0 {
        return text.to_owned();
    }
    let mut units = 0usize;
    for (index, character) in text.char_indices() {
        if units >= start {
            return text.get(index..).unwrap_or_default().to_owned();
        }
        units += character.len_utf16();
    }
    String::new()
}

/// Dobra acentos latinos comuns (aproximação declarada do NFD + remoção de
/// marcas combinantes).
fn fold_latin(text: &str) -> String {
    text.chars()
        .filter(|character| !('\u{0300}'..='\u{036f}').contains(character))
        .map(|character| match character {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            'ý' | 'ÿ' => 'y',
            other => other,
        })
        .collect()
}

/// `Math.ceil(String(text || '').length / 4)`.
fn estimate_tokens(text: &str) -> usize {
    js_len(text).div_ceil(4)
}

/// Corte determinístico com marcador dentro do limite (`truncateSection`).
fn truncate_section_with_note(text: &str, max_chars: usize, note: &str) -> String {
    let clean = js_trim(text);
    if max_chars == 0 || js_len(clean) <= max_chars {
        return clean.to_owned();
    }
    let keep = max_chars.saturating_sub(js_len(note));
    format!("{}{}", js_trim_end(&slice_utf16(clean, keep)), note)
}

/// `truncateSection` com o marcador padrão.
fn truncate_section(text: &str, max_chars: usize) -> String {
    truncate_section_with_note(text, max_chars, CONTEXT_TRUNCATION_NOTE)
}

// ---------------------------------------------------------------------------
// resolveTurnAgent (turnContext.ts + agentFallback.ts)
// ---------------------------------------------------------------------------

/// `true` para os papéis reconhecidos como Maestro.
fn is_master_agent_role(role: Option<&str>) -> bool {
    role.map(|role| !role.is_empty() && MASTER_AGENT_ROLES.contains(&role))
        .unwrap_or(false)
}

/// Escolhe o agente de fallback: Maestro quando existe, senão o primeiro.
fn pick_fallback_agent(agents: &[TurnAgent]) -> Option<&TurnAgent> {
    agents
        .iter()
        .find(|agent| is_master_agent_role(Some(&agent.role)))
        .or_else(|| agents.first())
}

/// Agente dono do turno (`resolveTurnAgent`).
///
/// O papel pedido vence quando existe no catálogo; senão o Maestro (nunca um
/// especialista operacional arbitrário). `now_iso` substitui o
/// `new Date().toISOString()` do objeto embutido de último recurso.
pub fn resolve_turn_agent(
    agent_role: Option<&str>,
    agents: &[TurnAgent],
    now_iso: &str,
) -> TurnAgent {
    let role = js_trim(agent_role.unwrap_or(""));
    let requested = if role.is_empty() {
        None
    } else {
        agents.iter().find(|agent| agent.role == role)
    };
    if let Some(agent) = requested {
        return agent.clone();
    }
    pick_fallback_agent(agents)
        .or_else(|| agents.first())
        .cloned()
        .unwrap_or_else(|| TurnAgent::master_default(now_iso))
}

// ---------------------------------------------------------------------------
// skillPackage.ts: corpo do SKILL.md
// ---------------------------------------------------------------------------

/// Regex do frontmatter (`/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/`).
fn frontmatter_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?s)^---\n(.*?)\n---(?:\n|$)(.*)$").ok())
        .as_ref()
}

/// Corpo do `SKILL.md` como `parseSkillPackage(...).body`.
///
/// O frontmatter só é descartado; seus campos não são lidos pelo turno.
fn parse_skill_body(raw: &str) -> String {
    let text = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    match frontmatter_regex().and_then(|regex| regex.captures(&text)) {
        Some(captures) => captures
            .get(2)
            .map(|body| body.as_str().trim_start_matches('\n').to_owned())
            .unwrap_or_default(),
        None => js_trim(&text).to_owned(),
    }
}

/// Regex de separação de seções Markdown (`/^##\s+/m`).
fn section_split_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)^##\s+").ok()).as_ref()
}

/// Seções `## ...` pedidas do `SKILL.md`, com fallback pelas primeiras
/// (`extractSkillSections`).
fn extract_skill_sections(
    skill_markdown: &str,
    headings: &[&str],
    fallback_count: usize,
) -> String {
    let body = parse_skill_body(skill_markdown);
    let Some(splitter) = section_split_regex() else {
        return String::new();
    };
    let blocks: Vec<&str> = splitter
        .split(&body)
        .map(js_trim)
        .filter(|block| !block.is_empty())
        .collect();
    if blocks.is_empty() {
        return String::new();
    }
    let wanted: Vec<&str> = blocks
        .iter()
        .filter(|block| {
            let lowered = block.to_lowercase();
            headings
                .iter()
                .any(|heading| lowered.starts_with(&heading.to_lowercase()))
        })
        .copied()
        .collect();
    let selected = if wanted.is_empty() {
        blocks[..fallback_count.min(blocks.len())].to_vec()
    } else {
        wanted
    };
    js_trim(
        &selected
            .iter()
            .map(|block| format!("## {block}"))
            .collect::<Vec<_>>()
            .join("\n\n"),
    )
    .to_owned()
}

// ---------------------------------------------------------------------------
// skillActivation.ts
// ---------------------------------------------------------------------------

/// Stopwords do casamento de skills (`PT_BR_STOPWORDS`).
const PT_BR_STOPWORDS: &[&str] = &[
    "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "da", "do", "das", "dos", "em", "na",
    "no", "nas", "nos", "por", "pelo", "pela", "pelos", "pelas", "com", "sem", "para", "pra",
    "que", "qual", "quais", "como", "onde", "quando", "porque", "sobre", "ao", "aos", "e", "ou",
    "mas", "se", "ja", "nao", "sim", "meu", "minha", "meus", "minhas", "seu", "sua", "seus",
    "suas", "este", "esta", "esse", "essa", "isso", "aquele", "aquela", "eu", "voce", "ele", "ela",
    "nos", "voces", "eles", "elas", "sou", "estou", "ser", "ter", "fazer", "faz", "faco", "quero",
    "preciso", "gostaria", "pode", "poderia", "mais", "menos", "muito", "pouco", "tambem", "ate",
    "depois", "antes", "agora", "hoje", "the", "and", "for", "with", "from", "this", "that", "you",
    "your", "are", "was",
];

/// Termos que nunca ativam uma skill sozinhos (`GENERIC_TERMS`).
const GENERIC_TERMS: &[&str] = &[
    "dados",
    "sistema",
    "ajuda",
    "ajudar",
    "coisa",
    "coisas",
    "problema",
    "duvida",
    "informacao",
    "informacoes",
    "conteudo",
    "exemplo",
    "favor",
    "obrigado",
    "arquivo",
    "arquivos",
    "texto",
    "tela",
    "app",
    "api",
    "geral",
];

/// Score mínimo padrão (`DEFAULT_ACTIVATION_MIN_SCORE`).
const DEFAULT_ACTIVATION_MIN_SCORE: f64 = 0.35;
/// Máximo de skills ativas padrão (`DEFAULT_MAX_ACTIVE_SKILLS`).
const DEFAULT_MAX_ACTIVE_SKILLS: usize = 2;

/// Candidato de skill (`SkillCandidate`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct SkillCandidate {
    slug: String,
    name: String,
    description: String,
    when_to_use: String,
    keywords: Vec<String>,
}

/// Resultado da ativação (`SkillActivationResult`).
#[derive(Debug, Clone, Default, PartialEq)]
struct SkillActivationResult {
    active: Vec<ActivatedSkill>,
    suppressed: Vec<(String, f64)>,
}

/// Minúsculas, sem acentos, só letras/números separados por espaço
/// (`normalizeForMatch`).
fn normalize_for_match(text: &str) -> String {
    let folded = fold_latin(&text.to_lowercase());
    let mut output = String::with_capacity(folded.len());
    let mut pending_space = false;
    for character in folded.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            if pending_space && !output.is_empty() {
                output.push(' ');
            }
            pending_space = false;
            output.push(character);
        } else {
            pending_space = true;
        }
    }
    output
}

/// Tokens úteis, únicos, na ordem de primeira ocorrência (`tokenizeForMatch`).
fn tokenize_for_match(text: &str) -> Vec<String> {
    let normalized = normalize_for_match(text);
    let mut seen = BTreeSet::new();
    let mut tokens = Vec::new();
    for token in normalized.split(' ') {
        let token = token.trim();
        if token.len() < 3
            || PT_BR_STOPWORDS.contains(&token)
            || GENERIC_TERMS.contains(&token)
            || !seen.insert(token.to_owned())
        {
            continue;
        }
        tokens.push(token.to_owned());
    }
    tokens
}

/// Tokens do candidato (nome, descrição, quando usar e keywords).
fn skill_tokens(skill: &SkillCandidate) -> Vec<String> {
    let mut parts = vec![
        skill.name.as_str(),
        skill.description.as_str(),
        skill.when_to_use.as_str(),
    ];
    parts.extend(skill.keywords.iter().map(String::as_str));
    let mut seen = BTreeSet::new();
    tokenize_for_match(&parts.join(" "))
        .into_iter()
        .filter(|token| seen.insert(token.clone()))
        .collect()
}

/// Fração de keywords da skill presentes no prompt (`keywordHits`).
fn keyword_hits(prompt_tokens: &[String], skill: &SkillCandidate) -> f64 {
    let keywords: Vec<String> = skill
        .keywords
        .iter()
        .flat_map(|keyword| tokenize_for_match(keyword))
        .collect();
    if keywords.is_empty() {
        return 0.0;
    }
    let unique: BTreeSet<&String> = keywords.iter().collect();
    let matched = unique
        .iter()
        .filter(|keyword| prompt_tokens.iter().any(|token| token == **keyword))
        .count();
    matched as f64 / unique.len() as f64
}

/// Compara tokens aceitando plural/gênero (`tokensMatch`).
fn tokens_match(left: &str, right: &str) -> bool {
    if left.is_empty() || right.is_empty() {
        return false;
    }
    if left == right {
        return true;
    }
    let (shorter, longer) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    shorter.len() >= 5 && longer.starts_with(shorter) && longer.len() - shorter.len() <= 2
}

/// Arredonda a 3 casas como `Math.round(x * 1000) / 1000`.
fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// Score determinístico de 0 a 1 (`scoreSkillForPrompt`).
fn score_skill_for_prompt(prompt: &str, skill: &SkillCandidate) -> f64 {
    let prompt_tokens = tokenize_for_match(prompt);
    if prompt_tokens.is_empty() {
        return 0.0;
    }
    let candidates = skill_tokens(skill);
    if candidates.is_empty() {
        return 0.0;
    }
    let matched = prompt_tokens
        .iter()
        .filter(|token| {
            candidates.iter().any(|candidate| *token == candidate)
                || candidates
                    .iter()
                    .any(|candidate| tokens_match(token, candidate))
        })
        .count();
    if matched == 0 {
        return 0.0;
    }
    let overlap = 1.0f64.min(matched as f64 / (prompt_tokens.len() as f64).min(8.0));
    let bonus = keyword_hits(&prompt_tokens, skill);
    round3(0.6 * overlap + 0.4 * bonus)
}

/// Escolhe as skills ativas da mensagem (`activateSkills`).
fn activate_skills(
    prompt: &str,
    explicit_slug: Option<&str>,
    skills: &[SkillCandidate],
    max_active: Option<usize>,
) -> SkillActivationResult {
    let skills: Vec<&SkillCandidate> = skills
        .iter()
        .filter(|skill| !skill.slug.is_empty())
        .collect();
    let raw_max = max_active.unwrap_or(DEFAULT_MAX_ACTIVE_SKILLS);
    // `Number(x) || 2`: zero cai no padrão antes do clamp.
    let raw_max = if raw_max == 0 {
        DEFAULT_MAX_ACTIVE_SKILLS
    } else {
        raw_max
    };
    let max_active = raw_max.clamp(1, 5);
    let explicit = js_trim(explicit_slug.unwrap_or("")).to_lowercase();

    if skills.is_empty() {
        return SkillActivationResult::default();
    }

    let explicit_skill = if explicit.is_empty() {
        None
    } else {
        skills
            .iter()
            .find(|skill| skill.slug.to_lowercase() == explicit)
            .copied()
    };
    if let Some(explicit_skill) = explicit_skill {
        let mut others: Vec<(String, f64)> = skills
            .iter()
            .copied()
            .filter(|skill| !std::ptr::eq(*skill, explicit_skill))
            .map(|skill| (skill.slug.clone(), score_skill_for_prompt(prompt, skill)))
            .collect();
        others.sort_by(|left, right| right.1.partial_cmp(&left.1).unwrap_or(Ordering::Equal));
        return SkillActivationResult {
            active: vec![ActivatedSkill {
                slug: explicit_skill.slug.clone(),
                score: 1.0,
                reason: "explicit".to_owned(),
            }],
            suppressed: others,
        };
    }

    let mut scored: Vec<(&SkillCandidate, f64, usize)> = skills
        .iter()
        .map(|skill| {
            let when_to_use = if !skill.when_to_use.is_empty() {
                &skill.when_to_use
            } else {
                &skill.description
            };
            (
                *skill,
                score_skill_for_prompt(prompt, skill),
                js_len(when_to_use),
            )
        })
        .collect();
    scored.sort_by(|left, right| {
        right
            .1
            .partial_cmp(&left.1)
            .unwrap_or(Ordering::Equal)
            .then_with(|| right.2.cmp(&left.2))
            .then_with(|| left.0.slug.cmp(&right.0.slug))
    });

    let mut active = Vec::new();
    let mut suppressed = Vec::new();
    for (skill, score, _) in scored {
        if active.len() < max_active && score >= DEFAULT_ACTIVATION_MIN_SCORE {
            active.push(ActivatedSkill {
                slug: skill.slug.clone(),
                score,
                reason: "match".to_owned(),
            });
        } else {
            suppressed.push((skill.slug.clone(), score));
        }
    }
    SkillActivationResult { active, suppressed }
}

// ---------------------------------------------------------------------------
// agentPackagePrompt.ts
// ---------------------------------------------------------------------------

/// Prioridade das seções de memória (`MEMORY_PRIORITY`).
const MEMORY_PRIORITY: &[&str] = &["fatos duraveis", "preferencias"];

/// Bloco `## Título` da memória.
struct MemoryBlock {
    title: String,
    body: String,
}

/// Rank da seção de memória; sem correspondência fica depois das prioritárias.
fn memory_rank(title: &str) -> usize {
    let normalized = fold_latin(&title.to_lowercase());
    MEMORY_PRIORITY
        .iter()
        .position(|entry| normalized.starts_with(entry))
        .unwrap_or(MEMORY_PRIORITY.len())
}

/// Divide a memória em blocos `## ...` (`memorySections`).
fn memory_sections(memory: &str) -> Vec<MemoryBlock> {
    let Some(splitter) = section_split_regex() else {
        return Vec::new();
    };
    splitter
        .split(memory)
        .map(js_trim)
        .filter(|block| !block.is_empty())
        .map(|block| {
            let mut lines = block.split('\n');
            let title = lines.next().unwrap_or("").trim().to_owned();
            let body = js_trim(&lines.collect::<Vec<_>>().join("\n")).to_owned();
            MemoryBlock { title, body }
        })
        .collect()
}

/// Mantém as seções prioritárias da memória e corta o excedente
/// (`selectMemoryForPrompt`).
fn select_memory_for_prompt(memory: &str, max_chars: usize) -> String {
    let clean = js_trim(memory);
    if clean.is_empty() {
        return String::new();
    }
    if js_len(clean) <= max_chars {
        return clean.to_owned();
    }
    let has_sections = section_split_regex()
        .map(|regex| regex.is_match(clean))
        .unwrap_or(false);
    if !has_sections {
        return truncate_section(clean, max_chars);
    }
    let blocks = memory_sections(clean);
    if blocks.is_empty() {
        return truncate_section(clean, max_chars);
    }
    let mut ordered = blocks;
    // Ordenação estável por rank (JS `sort` é estável).
    ordered.sort_by_key(|block| memory_rank(&block.title));

    let mut kept: Vec<String> = Vec::new();
    let mut used: usize = 0;
    for block in ordered {
        let text = js_trim(&format!("## {}\n{}", block.title, block.body)).to_owned();
        let text_len = js_len(&text);
        if used + text_len > max_chars {
            let room = max_chars.saturating_sub(used);
            if room > 120 {
                kept.push(truncate_section(&text, room));
            }
            break;
        }
        kept.push(text);
        used += text_len + 2;
    }
    kept.join("\n\n")
}

/// Lista compacta `slug — descrição` (`buildSkillIndex`).
fn build_skill_index(skills: &[SkillCandidate], max_chars: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut used: usize = 0;
    for skill in skills {
        let source = if !skill.description.is_empty() {
            &skill.description
        } else if !skill.name.is_empty() {
            &skill.name
        } else {
            ""
        };
        let description = js_trim(&collapse_whitespace(source)).to_owned();
        let line = format!("- {}: {}", skill.slug, description);
        let line_len = js_len(&line);
        if used + line_len > max_chars && !lines.is_empty() {
            break;
        }
        used += line_len + 1;
        lines.push(line);
    }
    lines.join("\n")
}

/// Converte o corpo do `SKILL.md` e as referências em candidatos
/// (`derivePackageSkills`).
fn derive_package_skills(
    skill_markdown: &str,
    references: &[AgentReferenceSummary],
) -> Vec<SkillCandidate> {
    let body = parse_skill_body(skill_markdown);
    if !references.is_empty() {
        return references
            .iter()
            .map(|reference| {
                let without_prefix = reference
                    .path
                    .strip_prefix("references/")
                    .unwrap_or(&reference.path);
                let slug = without_prefix
                    .strip_suffix(".md")
                    .unwrap_or(without_prefix)
                    .to_owned();
                SkillCandidate {
                    name: if !reference.title.is_empty() {
                        reference.title.clone()
                    } else {
                        reference.path.clone()
                    },
                    description: if !reference.when_to_load.is_empty() {
                        reference.when_to_load.clone()
                    } else if !reference.title.is_empty() {
                        reference.title.clone()
                    } else {
                        reference.path.clone()
                    },
                    when_to_use: reference.when_to_load.clone(),
                    keywords: vec![reference.title.clone(), slug.replace(['-', '_'], " ")]
                        .into_iter()
                        .filter(|keyword| !keyword.is_empty())
                        .collect(),
                    slug,
                }
            })
            .collect();
    }

    let Some(lines_regex) = skill_reference_lines_regex() else {
        return Vec::new();
    };
    let Some(path_regex) = skill_reference_path_regex() else {
        return Vec::new();
    };
    lines_regex
        .find_iter(&body)
        .map(|line_match| {
            let line = line_match.as_str();
            let path = path_regex
                .captures(line)
                .and_then(|captures| captures.get(1))
                .map(|captured| captured.as_str())
                .unwrap_or("");
            let without_prefix = path.strip_prefix("references/").unwrap_or(path);
            let slug = without_prefix.strip_suffix(".md").unwrap_or(without_prefix);
            // `line.replace(/^-\s+/, '').replace(/`[^`]*`/, '').replace(/^[—–-]\s*/, '').trim()`
            let without_dash = strip_leading_dash_space(line);
            let without_path = path_regex.replace(&without_dash, "");
            let condition = js_trim(strip_leading_condition_dash(&without_path)).to_owned();
            SkillCandidate {
                name: slug.replace(['-', '_'], " "),
                description: if condition.is_empty() {
                    slug.to_owned()
                } else {
                    condition.clone()
                },
                when_to_use: condition,
                keywords: Vec::new(),
                slug: slug.to_owned(),
            }
        })
        .collect()
}

/// Regex das linhas `- `references/...`` do corpo (`/^-\s+`references\/[^`]+`[^\n]*$/gm`).
fn skill_reference_lines_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)^-\s+`references/[^`]+`[^\n]*$").ok())
        .as_ref()
}

/// Regex do caminho entre crases (`` /`(references\/[^`]+)`/ ``).
fn skill_reference_path_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"`(references/[^`]+)`").ok())
        .as_ref()
}

/// `line.replace(/^-\s+/, '')`.
fn strip_leading_dash_space(line: &str) -> String {
    match line.strip_prefix('-') {
        Some(rest) => js_trim_start(rest).to_owned(),
        None => line.to_owned(),
    }
}

/// `text.replace(/^[—–-]\s*/, '')`.
fn strip_leading_condition_dash(text: &str) -> &str {
    let without_dash = text
        .strip_prefix('—')
        .or_else(|| text.strip_prefix('–'))
        .or_else(|| text.strip_prefix('-'))
        .unwrap_or(text);
    without_dash.trim_start_matches(is_js_whitespace)
}

/// `String.prototype.trimStart`.
fn js_trim_start(text: &str) -> &str {
    text.trim_start_matches(is_js_whitespace)
}

/// Entrada de [`build_agent_package_prompt`].
struct AgentPackagePromptInput<'a> {
    prompt: &'a str,
    soul_markdown: &'a str,
    memory_markdown: &'a str,
    skill_markdown: &'a str,
    references: &'a [AgentReferenceSummary],
    skills: &'a [SkillCandidate],
    explicit_slug: Option<&'a str>,
    max_active_skills: Option<usize>,
}

/// Monta as seções do pacote para o system instruction
/// (`buildAgentPackagePrompt`).
fn build_agent_package_prompt(input: AgentPackagePromptInput<'_>) -> AgentPackagePromptResult {
    let mut sections: Vec<String> = Vec::new();
    let soul = truncate_section(input.soul_markdown, SOUL_CHARS);
    let memory = select_memory_for_prompt(input.memory_markdown, MEMORY_CHARS);
    let skill_markdown = input.skill_markdown;
    let references = input.references;
    let skills: Vec<SkillCandidate> = if !input.skills.is_empty() {
        input.skills.to_vec()
    } else {
        derive_package_skills(skill_markdown, references)
    };
    let activation = activate_skills(
        input.prompt,
        input.explicit_slug,
        &skills,
        input.max_active_skills,
    );

    if !soul.is_empty() {
        sections.push(format!("Identidade do Especialista (SOUL.md):\n{soul}"));
    }
    if !memory.is_empty() {
        sections.push(format!("Memória do Especialista (MEMORY.md):\n{memory}"));
    }

    let body = parse_skill_body(skill_markdown);
    if !js_trim(&body).is_empty() {
        if !activation.active.is_empty() {
            let full_body = truncate_section(&body, SKILL_BODY_CHARS);
            let names = activation
                .active
                .iter()
                .map(|item| item.slug.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            sections.push(format!(
                "Procedimento Central (SKILL.md — skills ativadas: {names}):\n{full_body}"
            ));
            if !references.is_empty() {
                let paths: Vec<String> = activation
                    .active
                    .iter()
                    .filter_map(|item| {
                        references.iter().find(|reference| {
                            reference.path.ends_with(&format!("{}.md", item.slug))
                        })
                    })
                    .map(|reference| format!("{} ({})", reference.path, reference.title))
                    .collect();
                if !paths.is_empty() {
                    sections.push(format!(
                        "Leia com read_agent_reference antes de responder: {}.",
                        paths.join("; ")
                    ));
                }
            }
        } else {
            let essentials =
                extract_skill_sections(skill_markdown, &["When to use", "Decision rules"], 2);
            let text = truncate_section(&essentials, SKILL_ESSENTIALS_CHARS);
            if !text.is_empty() {
                sections.push(format!(
                    "Procedimento Central (SKILL.md — trecho essencial):\n{text}"
                ));
            }
        }
    }

    if !references.is_empty() {
        let index = references
            .iter()
            .map(|reference| {
                format!(
                    "- {} — {}: {}",
                    reference.path, reference.title, reference.when_to_load
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!(
            "Referências do Pacote (só leia com a ferramenta read_agent_reference, quando a condição se aplicar):\n{}",
            truncate_section(&index, REFERENCES_INDEX_CHARS)
        ));
    }

    let skill_index = build_skill_index(&skills, SKILL_INDEX_CHARS);
    if !skill_index.is_empty() && activation.active.is_empty() {
        sections.push(format!("Índice de Skills do Especialista:\n{skill_index}"));
    }

    let joined = sections.join("\n\n");
    AgentPackagePromptResult {
        sections,
        activated: activation.active,
        references_available: references.to_vec(),
        tokens_estimated: estimate_tokens(&joined),
    }
}

// ---------------------------------------------------------------------------
// contextBudget.ts: ajuste de seções
// ---------------------------------------------------------------------------

/// Item interno do ajuste (índice preservado para o desempate).
struct BudgetItem {
    id: String,
    content: String,
    priority: f64,
    min_chars: usize,
    index: usize,
}

/// Ajusta seções a um teto de caracteres (`fitSectionsToBudget`).
fn fit_sections_to_budget(input: Vec<BudgetedSection>, max_chars: usize) -> ContextBudgetResult {
    let mut items: Vec<BudgetItem> = input
        .into_iter()
        .enumerate()
        .map(|(index, section)| BudgetItem {
            id: if section.id.is_empty() {
                format!("section_{index}")
            } else {
                section.id
            },
            content: section.content,
            priority: section.priority,
            min_chars: section.min_chars,
            index,
        })
        .collect();

    let effective_length = |items: &[BudgetItem]| -> usize {
        items
            .iter()
            .map(|item| {
                if item.content.is_empty() {
                    0
                } else {
                    js_len(&item.content) + SECTION_SEPARATOR_CHARS
                }
            })
            .sum()
    };

    let mut dropped: HashSet<String> = HashSet::new();
    let mut truncated: HashSet<String> = HashSet::new();
    let mut used = effective_length(&items);

    while used > max_chars {
        let mut candidates: Vec<usize> = items
            .iter()
            .enumerate()
            .filter(|(_, item)| js_len(&item.content) > item.min_chars)
            .map(|(index, _)| index)
            .collect();
        if candidates.is_empty() {
            break;
        }
        candidates.sort_by(|&left, &right| {
            items[left]
                .priority
                .partial_cmp(&items[right].priority)
                .unwrap_or(Ordering::Equal)
                .then_with(|| items[right].index.cmp(&items[left].index))
        });
        let target = candidates[0];
        let overflow = used - max_chars;
        let floor = items[target].min_chars;
        let content_len = js_len(&items[target].content);
        let desired = floor.max(content_len.saturating_sub(overflow));
        if desired == 0 || (floor == 0 && desired < MIN_USEFUL_FRAGMENT) {
            items[target].content.clear();
            dropped.insert(items[target].id.clone());
        } else if desired < content_len {
            let note = if desired > js_len(BUDGET_TRUNCATION_NOTE) {
                BUDGET_TRUNCATION_NOTE
            } else {
                ""
            };
            let body = js_trim_end(&slice_utf16(
                &items[target].content,
                desired.saturating_sub(js_len(note)),
            ))
            .to_owned();
            items[target].content = format!("{body}{note}");
            truncated.insert(items[target].id.clone());
        } else {
            // Nada mais a reduzir sem violar o mínimo: evita laço infinito.
            items[target].min_chars = content_len;
            continue;
        }
        used = effective_length(&items);
    }

    let sections: Vec<BudgetedSection> = items
        .iter()
        .filter(|item| !item.content.is_empty())
        .map(|item| BudgetedSection {
            id: item.id.clone(),
            content: item.content.clone(),
            priority: item.priority,
            min_chars: item.min_chars,
        })
        .collect();
    let dropped = items
        .iter()
        .filter(|item| dropped.contains(&item.id))
        .map(|item| item.id.clone())
        .collect();
    let truncated = items
        .iter()
        .filter(|item| truncated.contains(&item.id))
        .map(|item| item.id.clone())
        .collect();
    ContextBudgetResult {
        sections,
        dropped,
        truncated,
    }
}

// ---------------------------------------------------------------------------
// contextBudget.ts: histórico
// ---------------------------------------------------------------------------

/// `truncateMessageContent`.
fn truncate_message_content(content: &str, max_chars: usize) -> String {
    if max_chars == 0 || js_len(content) <= max_chars {
        return content.to_owned();
    }
    format!(
        "{}\n… [conteúdo antigo truncado para preservar o orçamento de contexto]",
        slice_utf16(content, max_chars)
    )
}

/// Soma de tokens estimados do histórico (`estimateHistoryTokens`).
fn estimate_history_tokens(history: &[ChatHistoryTurn]) -> usize {
    history
        .iter()
        .map(|turn| estimate_tokens(&turn.content))
        .sum()
}

/// Resumo estrutural do miolo omitido (`buildOmissionSummary`).
fn build_omission_summary(
    omitted: usize,
    first: Option<&ChatHistoryTurn>,
    last: Option<&ChatHistoryTurn>,
) -> String {
    let range = match (first, last) {
        (Some(first), Some(last)) => format!(
            " De \"{}…\" até \"…{}\".",
            js_trim(&slice_utf16(&first.content, 60)),
            js_trim(&slice_utf16_end(&last.content, 60))
        ),
        _ => String::new(),
    };
    format!(
        "[Contexto compactado: {omitted} turno(s) intermediário(s) omitido(s) para manter o orçamento de tokens.{range}]"
    )
}

/// Compactação em 2 estágios (`compactHistory`), devolvendo só o histórico.
fn compact_history(
    history: &[ChatHistoryTurn],
    max_tokens: usize,
    keep_recent_turns: usize,
    anchor_turns: usize,
    max_chars_per_message: usize,
) -> Vec<ChatHistoryTurn> {
    let source: Vec<ChatHistoryTurn> = history
        .iter()
        .filter(|turn| !turn.content.is_empty())
        .cloned()
        .collect();
    let max_tokens = max_tokens.max(256);
    let keep_recent_turns = keep_recent_turns.max(1);
    let max_chars_per_message = max_chars_per_message.max(200);

    if source.is_empty() {
        return Vec::new();
    }

    // Estágio 1: truncamento de mensagens antigas gigantes.
    let recent_start = source.len().saturating_sub(keep_recent_turns);
    let stage1: Vec<ChatHistoryTurn> = source
        .iter()
        .enumerate()
        .map(|(index, turn)| {
            if index < recent_start {
                ChatHistoryTurn {
                    role: turn.role.clone(),
                    content: truncate_message_content(
                        &turn.content,
                        max_chars_per_message.min(2_000),
                    ),
                }
            } else {
                turn.clone()
            }
        })
        .collect();
    let stage1_tokens = estimate_history_tokens(&stage1);
    if stage1_tokens <= max_tokens || source.len() <= keep_recent_turns + anchor_turns {
        return stage1;
    }

    // Estágio 2: âncoras iniciais + janela recente, miolo resumido.
    let head = stage1[..anchor_turns.min(stage1.len())].to_vec();
    let tail = stage1[recent_start.min(stage1.len())..].to_vec();
    let middle = &stage1[anchor_turns.min(stage1.len())..recent_start.min(stage1.len())];
    let summary = ChatHistoryTurn {
        role: "assistant".to_owned(),
        content: build_omission_summary(middle.len(), middle.first(), middle.last()),
    };
    let mut compacted = head;
    compacted.push(summary);
    compacted.extend(tail);
    compacted
}

/// Mantém a janela recente da conversa dentro dos limites
/// (`normalizeConversationHistory`).
fn normalize_conversation_history(
    raw_messages: &[HistoryMessage],
    max_turns: usize,
    max_chars: usize,
) -> Vec<ChatHistoryTurn> {
    let mut valid: Vec<ChatHistoryTurn> = Vec::new();
    for message in raw_messages {
        let content = js_trim(message.content.as_deref().unwrap_or(""));
        if content.is_empty() {
            continue;
        }
        let role = match message.role.as_deref() {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => continue,
        };
        valid.push(ChatHistoryTurn {
            role: role.to_owned(),
            content: slice_utf16(content, 2_400),
        });
    }

    let compacted = compact_history(
        &valid,
        (max_chars.div_ceil(4)).max(256),
        max_turns.max(1),
        0,
        2_400,
    );
    let recent_start = compacted.len().saturating_sub(max_turns);
    let recent = &compacted[recent_start..];
    let mut kept: Vec<ChatHistoryTurn> = Vec::new();
    let mut char_budget = 0usize;
    for turn in recent.iter().rev() {
        if char_budget + js_len(&turn.content) > max_chars && !kept.is_empty() {
            break;
        }
        kept.insert(0, turn.clone());
        char_budget += js_len(&turn.content);
    }
    kept
}

// ---------------------------------------------------------------------------
// agentRuntime.ts: modelo
// ---------------------------------------------------------------------------

/// `true` quando o valor é vazio/`auto`/`auto_hybrid` (`isAutoModelSelection`).
fn is_auto_model_selection(value: Option<&str>) -> bool {
    let clean = js_trim(value.unwrap_or("")).to_lowercase();
    clean.is_empty() || clean == "auto" || clean == "auto_hybrid"
}

/// Nome de modelo Gemini (`isGeminiModelName` de modelRouting.ts).
fn is_gemini_model_name(model: &str) -> bool {
    let value = js_trim(model).to_lowercase();
    value.starts_with("gemini-") || value == "online" || value == "gemini"
}

/// Entrada da precedência de modelo.
struct ModelResolutionInput<'a> {
    explicit_chat_override: Option<&'a str>,
    agent_route: Option<&'a AgentRoute>,
    agent_core: &'a AgentCoreSummary,
    agent_preferred_model: &'a str,
    system_default_model: Option<&'a str>,
    gemini_ready: Option<bool>,
}

/// Precedência determinística em 5 níveis (`resolveAgentTargetModel`).
fn resolve_agent_target_model(input: ModelResolutionInput<'_>) -> ResolvedAgentModel {
    let fallback_candidate = {
        let trimmed = js_trim(&input.agent_core.fallback_model);
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    };

    if !is_auto_model_selection(input.explicit_chat_override) {
        return ResolvedAgentModel {
            requested_model: js_trim(input.explicit_chat_override.unwrap_or("")).to_owned(),
            source: "chat_override".to_owned(),
            fallback_model: fallback_candidate,
        };
    }

    let route_model = js_trim(
        input
            .agent_route
            .and_then(|route| route.model.as_deref())
            .unwrap_or(""),
    );
    if !route_model.is_empty()
        && !is_auto_model_selection(Some(route_model))
        && !(input.gemini_ready == Some(false) && is_gemini_model_name(route_model))
    {
        return ResolvedAgentModel {
            requested_model: route_model.to_owned(),
            source: "agent_route".to_owned(),
            fallback_model: fallback_candidate,
        };
    }

    let core_model = js_trim(&input.agent_core.primary_model);
    if !core_model.is_empty()
        && !is_auto_model_selection(Some(core_model))
        && !(input.gemini_ready == Some(false) && is_gemini_model_name(core_model))
    {
        return ResolvedAgentModel {
            requested_model: core_model.to_owned(),
            source: "agent_core".to_owned(),
            fallback_model: fallback_candidate,
        };
    }
    if input.agent_core.primary_provider == "ollama" {
        return ResolvedAgentModel {
            requested_model: "calmon-ia:latest".to_owned(),
            source: "agent_core".to_owned(),
            fallback_model: fallback_candidate,
        };
    }

    let preferred_model = js_trim(input.agent_preferred_model);
    if !preferred_model.is_empty()
        && !is_auto_model_selection(Some(preferred_model))
        && !(input.gemini_ready == Some(false) && is_gemini_model_name(preferred_model))
    {
        return ResolvedAgentModel {
            requested_model: preferred_model.to_owned(),
            source: "agent_preferred".to_owned(),
            fallback_model: fallback_candidate,
        };
    }

    let system_default = {
        let raw = js_trim(input.system_default_model.unwrap_or(""));
        if raw.is_empty() {
            "auto".to_owned()
        } else {
            raw.to_owned()
        }
    };
    ResolvedAgentModel {
        requested_model: system_default,
        source: "system_default".to_owned(),
        fallback_model: fallback_candidate,
    }
}

// ---------------------------------------------------------------------------
// agentRuntime.ts: skills ativas
// ---------------------------------------------------------------------------

/// Filtra habilidades aprovadas, não revogadas e vinculadas ao papel
/// (`resolveActiveSkillsForAgent`).
fn resolve_active_skills_for_agent<'a>(
    skills_list: &'a [SkillRecord],
    agent_role: &str,
) -> Vec<&'a SkillRecord> {
    if agent_role.is_empty() {
        return Vec::new();
    }
    skills_list
        .iter()
        .filter(|skill| {
            if skill.is_approved == Some(false) || skill.is_revoked == Some(true) {
                return false;
            }
            skill.assigned_agents.iter().any(|role| role == agent_role)
        })
        .collect()
}

// ---------------------------------------------------------------------------
// agentRuntime.ts: buildAgentRuntimeContext
// ---------------------------------------------------------------------------

// Prioridade das seções (`SECTION_PRIORITY`).
const P_SYSTEM_PROMPT: f64 = 100.0;
const P_MISSION: f64 = 95.0;
const P_EXECUTION_MODE: f64 = 92.0;
const P_SOUL: f64 = 88.0;
const P_ACTIVE_SKILLS: f64 = 82.0;
const P_SKILL_PROCEDURE: f64 = 78.0;
const P_DIRECTIVES: f64 = 72.0;
const P_MEMORY: f64 = 68.0;
const P_PROJECT_RULES: f64 = 62.0;
const P_PROJECT_IDENTITY: f64 = 58.0;
const P_SKILL_INDEX: f64 = 52.0;
const P_REFERENCES: f64 = 48.0;
const P_REFERENCE_HINT: f64 = 46.0;
const P_BRAIN_MEMORIES: f64 = 42.0;
const P_AGENT_MEMORIES: f64 = 36.0;
const P_CONTEXT_SETS: f64 = 28.0;
const P_PROJECT_MEMORIES: f64 = 22.0;
const P_EXTRA_NOTES: f64 = 10.0;

/// Metadados de uma seção do pacote (`packageSectionMeta`).
fn package_section_meta(section: &str, index: usize) -> (String, f64, usize) {
    if section.starts_with("Identidade do Especialista (SOUL.md)") {
        ("package:soul".to_owned(), P_SOUL, 400)
    } else if section.starts_with("Memória do Especialista (MEMORY.md)") {
        ("package:memory".to_owned(), P_MEMORY, 200)
    } else if section.starts_with("Procedimento Central") {
        ("package:skill".to_owned(), P_SKILL_PROCEDURE, 300)
    } else if section.starts_with("Referências do Pacote") {
        ("package:references".to_owned(), P_REFERENCES, 0)
    } else if section.starts_with("Leia com read_agent_reference") {
        ("package:referenceHint".to_owned(), P_REFERENCE_HINT, 0)
    } else if section.starts_with("Índice de Skills") {
        ("package:skillIndex".to_owned(), P_SKILL_INDEX, 0)
    } else {
        (format!("package:{index}"), P_SKILL_PROCEDURE, 0)
    }
}

/// Acrescenta uma seção não vazia (`pushSection`).
fn push_section(
    drafts: &mut Vec<BudgetedSection>,
    id: impl Into<String>,
    content: &str,
    priority: f64,
    min_chars: usize,
) {
    let clean = js_trim(content);
    if !clean.is_empty() {
        drafts.push(BudgetedSection {
            id: id.into(),
            content: clean.to_owned(),
            priority,
            min_chars,
        });
    }
}

/// Trecho essencial do `SKILL.md` (`extractSkillEssentials`).
fn extract_skill_essentials(skill_markdown: &str, max_chars: usize) -> String {
    let text = extract_skill_sections(skill_markdown, &["When to use", "Decision rules"], 2);
    if js_len(&text) > max_chars {
        format!(
            "{}\n[…trecho truncado]",
            js_trim_end(&slice_utf16(&text, max_chars))
        )
    } else {
        text
    }
}

/// Entrada de [`build_agent_runtime_context`] com tudo já coletado.
struct RuntimeInput<'a> {
    agent: &'a TurnAgent,
    agent_core: &'a AgentCoreSummary,
    skills_list: &'a [SkillRecord],
    agent_memories: &'a [AgentMemoryRecord],
    brain_memories: &'a [BrainMemoryHit],
    context_sets: &'a [&'a ContextSet],
    workspace_project: Option<&'a WorkspaceProject>,
    project_memories: &'a [ProjectMemory],
    history_messages: &'a [HistoryMessage],
    agent_route: Option<&'a AgentRoute>,
    agent_package: &'a AgentPackagePromptResult,
    explicit_chat_override: Option<&'a str>,
    system_default_model: Option<&'a str>,
    gemini_ready: Option<bool>,
    extra_notes: &'a [String],
    execution_mode_hint: Option<&'a str>,
    project_rule_files: &'a [ProjectRuleFile],
}

/// Monta o system instruction e o orçamento do turno
/// (`buildAgentRuntimeContext`).
fn build_agent_runtime_context(input: RuntimeInput<'_>) -> BuiltAgentRuntimeContext {
    let agent = input.agent;
    let agent_core = input.agent_core;
    let active_skills = resolve_active_skills_for_agent(input.skills_list, &agent.role);
    let skills_used: Vec<ActiveSkillSummary> = active_skills
        .iter()
        .map(|skill| ActiveSkillSummary {
            id: skill.id.clone(),
            name: skill.name.clone(),
            // `String(sk.domain || 'general')`, sem trim.
            domain: match skill.domain.as_deref() {
                Some(domain) if !domain.is_empty() => domain.to_owned(),
                _ => "general".to_owned(),
            },
            allowed_tools: skill.allowed_tools.clone(),
        })
        .collect();

    let resolved_model = resolve_agent_target_model(ModelResolutionInput {
        explicit_chat_override: input.explicit_chat_override,
        agent_route: input.agent_route,
        agent_core,
        agent_preferred_model: &agent.preferred_model,
        system_default_model: input.system_default_model,
        gemini_ready: input.gemini_ready,
    });

    let mut drafts: Vec<BudgetedSection> = Vec::new();

    // 1. Persona e missão base.
    let base_prompt = js_trim(&agent.system_prompt);
    if !base_prompt.is_empty() {
        push_section(
            &mut drafts,
            "system_prompt",
            &truncate_section(base_prompt, SYSTEM_PROMPT_CHARS),
            P_SYSTEM_PROMPT,
            400,
        );
    }
    if !agent.mission.is_empty() {
        let who = if agent.proper_name.is_empty() {
            &agent.name
        } else {
            &agent.proper_name
        };
        push_section(
            &mut drafts,
            "mission",
            &format!(
                "Missão principal do especialista ({who}): {}",
                truncate_section(&agent.mission, MISSION_CHARS)
            ),
            P_MISSION,
            200,
        );
    }

    // 2. Núcleo cognitivo (pacote completo ou SOUL/MEMORY/SKILL avulsos).
    let package_sections: Vec<&String> = input
        .agent_package
        .sections
        .iter()
        .filter(|section| !js_trim(section).is_empty())
        .collect();
    if !package_sections.is_empty() {
        for (index, section) in package_sections.iter().enumerate() {
            let (id, priority, min_chars) = package_section_meta(section, index);
            push_section(&mut drafts, id, section, priority, min_chars);
        }
    } else {
        let soul_markdown = js_trim(&agent_core.soul_markdown);
        if !soul_markdown.is_empty() {
            push_section(
                &mut drafts,
                "soul",
                &format!(
                    "Núcleo de Identidade (SOUL.md):\n{}",
                    truncate_section(soul_markdown, SOUL_CHARS)
                ),
                P_SOUL,
                400,
            );
        }
        let memory_markdown = js_trim(&agent_core.memory_markdown);
        if !memory_markdown.is_empty() {
            push_section(
                &mut drafts,
                "memory",
                &format!(
                    "Memória Persistente do Agente (MEMORY.md):\n{}",
                    truncate_section(memory_markdown, MEMORY_CHARS)
                ),
                P_MEMORY,
                200,
            );
        }
        let skill_markdown = js_trim(&agent_core.skill_markdown);
        if !skill_markdown.is_empty() {
            let essentials = extract_skill_essentials(skill_markdown, SKILL_ESSENTIALS_CHARS);
            if !essentials.is_empty() {
                push_section(
                    &mut drafts,
                    "skill",
                    &format!(
                        "Procedimento Central do Especialista (SKILL.md — trecho essencial):\n{essentials}"
                    ),
                    P_SKILL_PROCEDURE,
                    300,
                );
            }
        }
    }
    let directives = js_trim(&agent_core.system_directives);
    if !directives.is_empty() {
        push_section(
            &mut drafts,
            "directives",
            &format!(
                "Diretivas Operacionais do Núcleo:\n{}",
                truncate_section(directives, DIRECTIVES_CHARS)
            ),
            P_DIRECTIVES,
            150,
        );
    }

    // Regras do projeto: primeiro arquivo existente com conteúdo vence.
    for rule_name in [".calmonrules", "CLAUDE.md"] {
        let Some(rule_file) = input
            .project_rule_files
            .iter()
            .find(|rule_file| rule_file.name == rule_name)
        else {
            continue;
        };
        let content = js_trim(&rule_file.content);
        if !content.is_empty() {
            push_section(
                &mut drafts,
                "project_rules",
                &format!(
                    "Regras do Projeto ({rule_name}):\n{}",
                    truncate_section(content, PROJECT_RULES_CHARS)
                ),
                P_PROJECT_RULES,
                150,
            );
            break;
        }
    }

    // 3. Habilidades ativas vinculadas.
    if !active_skills.is_empty() {
        let skill_lines: Vec<String> = active_skills
            .iter()
            .map(|skill| {
                let tools_text = if skill.allowed_tools.is_empty() {
                    String::new()
                } else {
                    format!(" [Ferramentas: {}]", skill.allowed_tools.join(", "))
                };
                let instruction_source = skill
                    .instructions
                    .as_deref()
                    .filter(|value| !value.is_empty())
                    .or(skill.description.as_deref())
                    .unwrap_or("");
                let instruction = truncate_section(instruction_source, ACTIVE_SKILL_CHARS);
                let domain = skill
                    .domain
                    .as_deref()
                    .filter(|domain| !domain.is_empty())
                    .unwrap_or("geral");
                format!("- **{}** ({domain}){tools_text}: {instruction}", skill.name)
            })
            .collect();
        push_section(
            &mut drafts,
            "active_skills",
            &format!(
                "Habilidades Ativas Vinculadas (aplique estas instruções quando pertinentes ao pedido):\n{}",
                skill_lines.join("\n")
            ),
            P_ACTIVE_SKILLS,
            200,
        );
    }

    // 4. Memórias individuais do agente.
    if !input.agent_memories.is_empty() {
        let memory_lines: Vec<String> = input
            .agent_memories
            .iter()
            .take(AGENT_MEMORIES_MAX)
            .filter_map(|memory| {
                let key = memory
                    .key
                    .as_deref()
                    .filter(|key| !key.is_empty())
                    .or_else(|| {
                        memory
                            .category
                            .as_deref()
                            .filter(|category| !category.is_empty())
                    })
                    .unwrap_or("nota");
                let content = js_trim(&memory.content);
                if content.is_empty() {
                    None
                } else {
                    Some(format!(
                        "- [{key}] {}",
                        slice_utf16(content, AGENT_MEMORY_CHARS)
                    ))
                }
            })
            .collect();
        if !memory_lines.is_empty() {
            push_section(
                &mut drafts,
                "agent_memories",
                &format!(
                    "Lembranças Salvas deste Especialista:\n{}",
                    memory_lines.join("\n")
                ),
                P_AGENT_MEMORIES,
                0,
            );
        }
    }

    // 5. Segundo Cérebro.
    if !input.brain_memories.is_empty() {
        let brain_lines: Vec<String> = input
            .brain_memories
            .iter()
            .take(BRAIN_MEMORIES_MAX)
            .map(|hit| {
                format!(
                    "- [{}] {}: {}",
                    hit.memory.layer,
                    hit.memory.title,
                    slice_utf16(&hit.memory.content, BRAIN_MEMORY_CHARS)
                )
            })
            .collect();
        push_section(
            &mut drafts,
            "brain_memories",
            &format!(
                "Memórias Relevantes do Segundo Cérebro:\n{}",
                brain_lines.join("\n")
            ),
            P_BRAIN_MEMORIES,
            0,
        );
    }

    // 6. Context sets permitidos.
    if !input.context_sets.is_empty() {
        let pack_lines: Vec<String> = input
            .context_sets
            .iter()
            .take(CONTEXT_SETS_MAX)
            .map(|context_set| {
                format!(
                    "- {}: {}",
                    context_set.name,
                    slice_utf16(&context_set.content, CONTEXT_SET_CHARS)
                )
            })
            .collect();
        push_section(
            &mut drafts,
            "context_sets",
            &format!("Context Sets Acoplados:\n{}", pack_lines.join("\n")),
            P_CONTEXT_SETS,
            0,
        );
    }

    // 7. Projeto do workspace vinculado.
    if let Some(project) = input.workspace_project {
        let files_hint = if project.files.is_empty() {
            String::new()
        } else {
            format!(
                " | Arquivos principais: {}",
                project
                    .files
                    .iter()
                    .take(12)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        };
        let project_type = project
            .project_type
            .as_deref()
            .filter(|value| !value.is_empty())
            .map(|value| format!(", {value}"))
            .unwrap_or_default();
        let description = project.description.as_deref().unwrap_or("");
        let description = if description.is_empty() {
            "Workspace ativo"
        } else {
            description
        };
        push_section(
            &mut drafts,
            "project",
            &format!(
                "Projeto Vinculado: {} ({}{project_type}) — {}{files_hint}",
                project.name,
                project.id,
                truncate_section(description, PROJECT_DESCRIPTION_CHARS)
            ),
            P_PROJECT_IDENTITY,
            120,
        );
        if !input.project_memories.is_empty() {
            let lines: Vec<String> = input
                .project_memories
                .iter()
                .take(PROJECT_MEMORIES_MAX)
                .filter_map(|memory| {
                    let content = js_trim(&memory.content);
                    if content.is_empty() {
                        return None;
                    }
                    let key = memory
                        .key
                        .as_deref()
                        .filter(|key| !key.is_empty())
                        .or_else(|| {
                            memory
                                .category
                                .as_deref()
                                .filter(|category| !category.is_empty())
                        })
                        .unwrap_or("regra");
                    Some(format!(
                        "- Diretriz do projeto [{key}]: {}",
                        truncate_section(content, PROJECT_MEMORY_CHARS)
                    ))
                })
                .collect();
            if !lines.is_empty() {
                push_section(
                    &mut drafts,
                    "project_memories",
                    &format!("Diretrizes do Projeto Vinculado:\n{}", lines.join("\n")),
                    P_PROJECT_MEMORIES,
                    0,
                );
            }
        }
    }

    // 8. Modo operacional.
    match input.execution_mode_hint {
        Some("plan") => push_section(
            &mut drafts,
            "execution_mode",
            "MODO OPERACIONAL: PLANO (somente análise, arquitetura e plano de ação; não execute alterações destrutivas).",
            P_EXECUTION_MODE,
            0,
        ),
        Some("ask") => push_section(
            &mut drafts,
            "execution_mode",
            "MODO OPERACIONAL: ASSISTIDO (explique cada passo crítico antes de sugerir alterações sensíveis).",
            P_EXECUTION_MODE,
            0,
        ),
        Some("auto") => push_section(
            &mut drafts,
            "execution_mode",
            "MODO OPERACIONAL: AUTÔNOMO (entregue solução direta, completa e acionável dentro das ferramentas permitidas).",
            P_EXECUTION_MODE,
            0,
        ),
        _ => {}
    }

    // 9. Notas extras.
    for (index, note) in input.extra_notes.iter().enumerate() {
        push_section(
            &mut drafts,
            format!("extra_note:{index}"),
            &truncate_section(note, NOTE_CHARS),
            P_EXTRA_NOTES,
            0,
        );
    }

    // 10. Histórico com teto próprio; o restante do teto agregado fica para as
    //     seções estáticas.
    let history = normalize_conversation_history(
        input.history_messages,
        HISTORY_MAX_TURNS,
        HISTORY_MAX_CHARS,
    );
    let history_chars: usize = history.iter().map(|turn| js_len(&turn.content)).sum();
    let fitted = fit_sections_to_budget(drafts, MAX_TURN_CHARS.saturating_sub(history_chars));
    let system_instruction = fitted
        .sections
        .iter()
        .map(|section| section.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let system_chars = js_len(&system_instruction);
    let total_chars = system_chars + history_chars;

    BuiltAgentRuntimeContext {
        system_instruction,
        skills_used,
        history,
        resolved_model,
        context_budget: ContextBudgetUsage {
            max_turn_chars: MAX_TURN_CHARS,
            max_turn_tokens: MAX_TURN_TOKENS,
            system_chars,
            history_chars,
            total_chars,
            estimated_tokens: total_chars.div_ceil(4),
            dropped_section_ids: fitted.dropped,
            truncated_section_ids: fitted.truncated,
        },
    }
}

// ---------------------------------------------------------------------------
// secondBrain.ts: busca determinística
// ---------------------------------------------------------------------------

/// Stopwords da tokenização semântica (`STOPWORDS` de secondBrain.ts).
const SEMANTIC_STOPWORDS: &[&str] = &[
    "a", "o", "e", "de", "do", "da", "dos", "das", "em", "no", "na", "nos", "nas", "um", "uma",
    "para", "por", "com", "sem", "que", "se", "como", "mais", "muito", "the", "and", "for", "with",
    "from", "that", "this", "are", "was", "were",
];

/// Dimensões do embedding local (`computeTextEmbedding`).
const EMBEDDING_DIMS: usize = 64;

/// Tokens da busca semântica (`tokenizeSemanticText`).
fn tokenize_semantic_text(text: &str) -> Vec<String> {
    let folded = fold_latin(&text.to_lowercase());
    let cleaned: String = folded
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || character == '_'
                || character == '-'
                || is_js_whitespace(character)
            {
                character
            } else {
                ' '
            }
        })
        .collect();
    cleaned
        .split(is_js_whitespace)
        .filter(|token| token.len() >= 2 && !SEMANTIC_STOPWORDS.contains(token))
        .map(str::to_owned)
        .collect()
}

/// Arredonda a `digits` casas (`Number(x.toFixed(digits))`).
fn round_to(value: f64, digits: i32) -> f64 {
    let factor = 10f64.powi(digits);
    (value * factor).round() / factor
}

/// Embedding semântico determinístico de 64 dimensões (`computeTextEmbedding`).
fn compute_text_embedding(text: &str) -> Vec<f64> {
    let mut vector = vec![0.0f64; EMBEDDING_DIMS];
    let tokens = tokenize_semantic_text(text);
    if tokens.is_empty() {
        return vector;
    }
    for token in &tokens {
        let mut hash: i32 = 2_166_136_261u32 as i32;
        for unit in token.encode_utf16() {
            hash ^= i32::from(unit);
            hash = hash.wrapping_mul(16_777_619);
        }
        let index = hash.unsigned_abs() as usize % EMBEDDING_DIMS;
        vector[index] += 1.4;

        if token.len() >= 4 {
            for start in 0..=(token.len() - 3) {
                let trigram = &token[start..start + 3];
                let mut trigram_hash: i32 = 2_166_136_261u32 as i32;
                for unit in trigram.encode_utf16() {
                    trigram_hash ^= i32::from(unit);
                    trigram_hash = trigram_hash.wrapping_mul(16_777_619);
                }
                let index = trigram_hash.unsigned_abs() as usize % EMBEDDING_DIMS;
                vector[index] += 0.45;
            }
        }
    }
    let norm: f64 = vector.iter().map(|value| value * value).sum();
    let magnitude = norm.sqrt();
    if magnitude == 0.0 {
        return vector;
    }
    vector
        .iter()
        .map(|value| round_to(value / magnitude, 6))
        .collect()
}

/// Similaridade de cosseno (`cosineSimilarity`).
fn cosine_similarity(left: &[f64], right: &[f64]) -> f64 {
    if left.is_empty() || left.len() != right.len() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut norm_left = 0.0;
    let mut norm_right = 0.0;
    for (a, b) in left.iter().zip(right) {
        dot += a * b;
        norm_left += a * a;
        norm_right += b * b;
    }
    if norm_left == 0.0 || norm_right == 0.0 {
        return 0.0;
    }
    dot / (norm_left.sqrt() * norm_right.sqrt())
}

/// Visibilidade da memória para o usuário (`canUserReadMemory`).
fn can_user_read_memory(memory: &BrainMemory, username: &str) -> bool {
    if memory.layer == "household" {
        return true;
    }
    if memory.owner_user_id == username {
        return true;
    }
    if memory.owner_user_id == "system" || memory.owner_user_id == "admin" {
        return memory.layer != "private" || username == "admin";
    }
    false
}

/// Busca determinística no Segundo Cérebro (`searchBrainMemories`).
fn search_brain_memories(
    memories: &[BrainMemory],
    query: &str,
    username: &str,
    limit: usize,
) -> Vec<BrainMemoryHit> {
    let visible: Vec<&BrainMemory> = memories
        .iter()
        .filter(|memory| can_user_read_memory(memory, username))
        .collect();
    let trimmed = js_trim(query);

    if trimmed.is_empty() {
        let mut sorted = visible;
        sorted.sort_by(|left, right| {
            if left.pinned != right.pinned {
                return if left.pinned {
                    Ordering::Less
                } else {
                    Ordering::Greater
                };
            }
            right.updated_at.cmp(&left.updated_at)
        });
        return sorted
            .into_iter()
            .take(limit)
            .map(|memory| BrainMemoryHit {
                memory: memory.clone(),
                score: if memory.pinned { 1.0 } else { 0.88 },
            })
            .collect();
    }

    let query_vector = compute_text_embedding(trimmed);
    let query_tokens = tokenize_semantic_text(trimmed);
    let query_lower = trimmed.to_lowercase();

    let mut scored: Vec<BrainMemoryHit> = Vec::new();
    for memory in visible {
        let full_text = format!(
            "{} {} {} {}",
            memory.title,
            memory.content,
            memory.tags.join(" "),
            memory.agent_name.as_deref().unwrap_or("")
        );
        let memory_vector = match &memory.embedding {
            Some(embedding) if embedding.len() == query_vector.len() => embedding.clone(),
            _ => compute_text_embedding(&full_text),
        };

        let cosine = cosine_similarity(&query_vector, &memory_vector);
        let full_lower = full_text.to_lowercase();
        let exact_match = if full_lower.contains(&query_lower) {
            0.32
        } else {
            0.0
        };
        let token_hits = query_tokens
            .iter()
            .filter(|token| full_lower.contains(token.as_str()))
            .count();
        let token_ratio = if query_tokens.is_empty() {
            0.0
        } else {
            token_hits as f64 / query_tokens.len() as f64
        };
        let pinned_boost = if memory.pinned { 0.06 } else { 0.0 };

        let raw_score = cosine * 0.55 + token_ratio * 0.35 + exact_match + pinned_boost;
        if raw_score >= 0.14 || exact_match > 0.0 {
            scored.push(BrainMemoryHit {
                memory: memory.clone(),
                score: round3(0.99f64.min(raw_score)),
            });
        }
    }
    scored.sort_by(|left, right| {
        right
            .score
            .partial_cmp(&left.score)
            .unwrap_or(Ordering::Equal)
    });
    scored.truncate(limit);
    scored
}

// ---------------------------------------------------------------------------
// Escopo por dono (agentOwnerScope.ts + serverState.ts)
// ---------------------------------------------------------------------------

/// Normaliza o dono, caindo no admin local (`normalizeOwnerUserId`).
fn normalize_owner_user_id(value: &str) -> String {
    let clean = js_trim(value);
    if clean.is_empty() {
        "admin".to_owned()
    } else {
        clean.to_owned()
    }
}

/// Chave composta `owner\0role` (`agentMemoryKey`).
fn agent_memory_key(owner_user_id: &str, agent_role: &str) -> String {
    format!(
        "{}\u{0}{}",
        normalize_owner_user_id(owner_user_id),
        js_trim(agent_role)
    )
}

/// Memórias do par (dono, agente) (`getAgentMemoriesForOwner`).
fn get_agent_memories_for_owner<'a>(
    memories: &'a BTreeMap<String, Vec<AgentMemoryRecord>>,
    owner_user_id: &str,
    agent_role: &str,
) -> &'a [AgentMemoryRecord] {
    memories
        .get(&agent_memory_key(owner_user_id, agent_role))
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

/// Rota do par (dono, papel), com o dono normalizado
/// (`findAgentRouteForOwner`).
fn find_agent_route_for_owner<'a>(
    routes: &'a [AgentRoute],
    owner_user_id: &str,
    agent_role: &str,
) -> Option<&'a AgentRoute> {
    let owner = normalize_owner_user_id(owner_user_id);
    routes.iter().find(|route| {
        normalize_owner_user_id(route.owner_user_id.as_deref().unwrap_or("")) == owner
            && route.agent_role.as_deref().unwrap_or("") == agent_role
    })
}

/// Acesso a um recurso do catálogo (`canAgentAccessResource`).
fn can_agent_access_resource(allowed_agents: &[String], agent_role: &str) -> bool {
    if allowed_agents.is_empty() {
        return false;
    }
    if allowed_agents.iter().any(|allowed| allowed == "*") {
        return true;
    }
    allowed_agents.iter().any(|allowed| allowed == agent_role)
}

// ---------------------------------------------------------------------------
// buildTurnContext
// ---------------------------------------------------------------------------

/// Monta o contexto do turno do assistente (`buildTurnContext`).
///
/// Função pura: todo o estado do servidor/store vem de
/// [`BuildTurnContextInput`] e o único tempo usado (fallback de catálogo
/// vazio) é `now_iso`.
pub fn build_turn_context(input: &BuildTurnContextInput) -> BuiltTurnContext {
    let agent = resolve_turn_agent(input.agent_role.as_deref(), &input.agents, &input.now_iso);
    let agent_core = input.memory_summary.clone();

    let references = input.agent_references.clone();
    let agent_package = build_agent_package_prompt(AgentPackagePromptInput {
        prompt: &input.prompt,
        soul_markdown: &agent_core.soul_markdown,
        memory_markdown: &agent_core.memory_markdown,
        skill_markdown: &agent_core.skill_markdown,
        references: &references,
        skills: &[],
        explicit_slug: None,
        max_active_skills: None,
    });

    let memory_scope = match input.memory_scope.as_deref() {
        Some(value) if !value.is_empty() => value,
        _ => "auto",
    };
    let brain_memories = if memory_scope == "off" || memory_scope == "project_only" {
        Vec::new()
    } else {
        let username = if input.owner_user_id.is_empty() {
            "admin"
        } else {
            input.owner_user_id.as_str()
        };
        search_brain_memories(&input.brain_memories, &input.prompt, username, 3)
    };
    let context_sets: Vec<&ContextSet> = input
        .context_sets
        .iter()
        .filter(|context_set| can_agent_access_resource(&context_set.allowed_agents, &agent.role))
        .collect();

    let project_id = match input.project_id.as_deref() {
        Some(value) if !value.is_empty() => value,
        _ => "",
    };
    let workspace_project = if project_id.is_empty() {
        None
    } else {
        input
            .workspace_projects
            .iter()
            .find(|project| project.id == project_id)
    };
    let project_memories: &[ProjectMemory] = if project_id.is_empty() {
        &[]
    } else {
        input
            .project_memories
            .get(project_id)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    };

    let agent_memories =
        get_agent_memories_for_owner(&input.agent_memories, &input.owner_user_id, &agent.role);
    let agent_route =
        find_agent_route_for_owner(&input.agent_routes, &input.owner_user_id, &agent.role);

    let runtime = build_agent_runtime_context(RuntimeInput {
        agent: &agent,
        agent_core: &agent_core,
        skills_list: &input.skills_list,
        agent_memories,
        brain_memories: &brain_memories,
        context_sets: &context_sets,
        workspace_project,
        project_memories,
        history_messages: &input.history_messages,
        agent_route,
        agent_package: &agent_package,
        explicit_chat_override: input.requested_model.as_deref(),
        system_default_model: input.system_default_model.as_deref(),
        gemini_ready: input.gemini_ready,
        extra_notes: &input.extra_notes,
        execution_mode_hint: input.execution_mode_hint.as_deref(),
        project_rule_files: &input.project_rule_files,
    });

    BuiltTurnContext {
        agent,
        agent_core,
        agent_package,
        runtime,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    const GOLDEN: &str = include_str!("../../tests/golden/turn_context.golden.json");

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenCase {
        input: serde_json::Value,
        agents: Vec<TurnAgent>,
        memory_summary: AgentCoreSummary,
        output: serde_json::Value,
    }

    #[test]
    fn registro_parcial_de_agente_usa_defaults_em_vez_de_zerar_o_catalogo() {
        // O `agents_list` persistido pode vir de uma instalação antiga ou de um
        // seed mínimo: o Node lê campos ausentes como `undefined`; o catálogo
        // inteiro não pode sumir por causa de um registro incompleto.
        let agents: Vec<TurnAgent> = serde_json::from_value(serde_json::json!([
            { "role": "tutor", "name": "Tutor" },
            { "role": "outro", "proper_name": "Outro", "mascot": { "id": "x" } }
        ]))
        .expect("registros parciais desserializam");
        assert_eq!(agents.len(), 2);
        assert_eq!(agents[0].role, "tutor");
        assert_eq!(agents[0].preferred_model, "");
        assert!(!agents[0].strict_focus);
        assert_eq!(agents[1].mascot.id, "x");
        assert_eq!(agents[1].mascot.color, "");
        assert_eq!(agents[1].version, 0);
    }

    #[test]
    fn paridade_com_o_contexto_do_node() {
        let cases: Vec<GoldenCase> =
            serde_json::from_str(GOLDEN).expect("golden do contexto de turno válido");
        assert!(cases.len() >= 12, "poucos casos: {}", cases.len());
        for case in cases {
            let mut object = case
                .input
                .as_object()
                .cloned()
                .expect("input do golden é objeto");
            object.insert(
                "agents".to_owned(),
                serde_json::to_value(&case.agents).expect("agentes serializáveis"),
            );
            object.insert(
                "memorySummary".to_owned(),
                serde_json::to_value(&case.memory_summary).expect("resumo serializável"),
            );
            let input: BuildTurnContextInput =
                serde_json::from_value(serde_json::Value::Object(object))
                    .expect("input do golden desserializa");
            let built = build_turn_context(&input);
            let actual = serde_json::to_value(&built).expect("saída serializável");
            assert_eq!(actual, case.output, "caso divergente");
        }
    }

    #[test]
    fn resolve_agente_por_papel_com_fallback_do_maestro() {
        let agents = vec![
            TurnAgent {
                role: "english_tutor".to_owned(),
                ..TurnAgent::master_default("")
            },
            TurnAgent::master_default("2026-01-01T00:00:00.000Z"),
        ];
        assert_eq!(
            resolve_turn_agent(Some("english_tutor"), &agents, "").role,
            "english_tutor"
        );
        assert_eq!(
            resolve_turn_agent(Some("inexistente"), &agents, "").role,
            "calmon_master"
        );
        assert_eq!(resolve_turn_agent(None, &agents, "").role, "calmon_master");
        let resolved = resolve_turn_agent(None, &[], "2026-01-01T00:00:00.000Z");
        assert_eq!(resolved.updated_at, "2026-01-01T00:00:00.000Z");
    }
}
