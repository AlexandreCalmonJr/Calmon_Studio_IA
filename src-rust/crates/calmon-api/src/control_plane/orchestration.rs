//! Orquestração multiagente do chat (fatia 3f do ADR-017).
//!
//! Porte da orquestração de chat do Node para o backend Rust:
//!
//! - [`plan_multi_agent_execution`], [`detect_invoked_agents`],
//!   [`resolve_master_agent`], [`resolve_session_agent`],
//!   [`select_secondary_agents`], [`detect_natural_media_intent`] e
//!   [`detect_deliverable_kind`] vêm de
//!   `src/services/agents/multiOrchestrator.ts`;
//! - [`is_master_agent_role`] e o fallback do Maestro vêm de
//!   `server/agents/agentFallback.ts`;
//! - [`IterationBudget`] vem de `server/agents/iterationBudget.ts`;
//! - [`build_progress_recitation`] vem de `server/agents/contextBudget.ts`
//!   (somente essa função; o orçamento de contexto já está em
//!   `turn_context.rs`);
//! - [`detect_invoked_agent`] vem de `server/state/serverState.ts` (somente
//!   essa função);
//! - [`should_enable_web_search`] vem de
//!   `server/providers/hybridAiEngine.ts` (somente a função pura);
//! - [`is_maestro_owned_intent`] vem de
//!   `server/routes/assistantIntents/maestroOwnedIntents.ts`, com a cadeia
//!   `intentResolution.ts` → `intentDetector.ts` reproduzida no fim do
//!   arquivo.
//!
//! Tudo é puro e determinístico: o catálogo de agentes entra por
//! `&[TurnAgent]` (nunca pelo `serverState` global), não há SQLite nem
//! relógio (nenhuma das funções portadas usa `Date.now()`/`new Date()`).
//!
//! # Diferenças declaradas
//!
//! - A decomposição NFD é a tabela de acentos latinos de
//!   `calmon_storage::normalize_token` (a mesma aproximação já declarada em
//!   `commands.rs`).
//! - `\b`/`\w` do Rust são Unicode; os do JS são ASCII. O texto de intenções é
//!   normalizado para ASCII antes das regras, então a diferença só aparece em
//!   nomes próprios acentuados (`detect_invoked_agent`, prompt bruto).
//! - `detect_invoked_agents` interpola handle/nome sem escapar no RegExp, como
//!   o Node (metacaracteres agem como regex); um padrão inválido, que no Node
//!   lançaria exceção, aqui simplesmente não casa.
//! - [`OrchestratorAgentRef`] projeta os seis campos da interface do Node; no
//!   Node o objeto inteiro do catálogo é passado por referência e o SSE pode
//!   carregar campos extras do `AgentServerRecord`.
//! - [`is_maestro_owned_intent`]: o `detectIntent` do Node também usa o índice
//!   de exemplos dos catálogos JSON (casamento exato antes das regras e
//!   similaridade Dice depois). Os catálogos não são portados; aqui vale só a
//!   cadeia determinística (regras na ordem + desempates do
//!   `intentResolution`). As 11 intenções do Maestro têm regra, então o
//!   resultado só diverge quando um exemplo exato do catálogo sequestraria o
//!   pedido para outra intenção.
//! - [`IterationBudget`]: as opções são tipadas (`i64`/`f64`), então a
//!   coerção `Number(...)` e o caminho `NaN` de configuração não existem;
//!   `Math.round` é reproduzido como `floor(x + 0.5)`.
//! - [`detect_invoked_agent`] devolve `Option<TurnAgent>`: catálogo vazio é
//!   `None` (o tipo do Node promete `AgentServerRecord`, mas o valor real é
//!   `undefined`).

use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::control_plane::domains::text::{collapse_whitespace, is_js_whitespace, utf16_len};
use crate::control_plane::hash::format_f64_js;
use crate::control_plane::turn_context::TurnAgent;
use calmon_storage::{detect_deliverable_kind as storage_detect_deliverable_kind, normalize_token};

/// Compila um padrão estático uma única vez por ponto de chamada e testa.
///
/// Cada expansão tem o próprio `OnceLock`, então padrões diferentes nunca
/// compartilham cache.
macro_rules! regex_matches {
    ($pattern:expr, $text:expr) => {{
        static RE: OnceLock<Option<Regex>> = OnceLock::new();
        RE.get_or_init(|| Regex::new($pattern).ok())
            .as_ref()
            .map(|regex| regex.is_match(&$text))
            .unwrap_or(false)
    }};
}

/// Nome padrão do assistente (`assistantName = 'Calmon IA'` no Node).
pub const DEFAULT_ASSISTANT_NAME: &str = "Calmon IA";

/// Limite padrão de secundários: cobre todo o catálogo de agentes, sem o
/// corte fixo de 3 especialistas.
pub const DEFAULT_SECONDARY_AGENT_LIMIT: usize = 64;

// ---------------------------------------------------------------------------
// Tipos do orquestrador (multiOrchestrator.ts)
// ---------------------------------------------------------------------------

/// Modo do plano (`OrchestrationMode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrchestrationMode {
    /// Uma única inferência.
    Single,
    /// Especialistas em sequência.
    Sequential,
    /// Especialistas em paralelo.
    Parallel,
    /// Mesa Redonda.
    Roundtable,
    /// Pesquisa profunda multi-etapas.
    DeepResearch,
}

impl OrchestrationMode {
    /// Nome usado pelo Node (`'single'`, `'deep_research'`...).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Sequential => "sequential",
            Self::Parallel => "parallel",
            Self::Roundtable => "roundtable",
            Self::DeepResearch => "deep_research",
        }
    }
}

/// Entregável detectado (`DeliverableKind`; o `null` do Node vira `None`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeliverableKind {
    /// Apresentação `.pptx`.
    Pptx,
    /// Documento `.pdf`.
    Pdf,
    /// Imagem `.png`.
    Png,
}

impl DeliverableKind {
    /// Extensão usada nas mensagens (`pptx`, `pdf`, `png`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pptx => "pptx",
            Self::Pdf => "pdf",
            Self::Png => "png",
        }
    }
}

/// Mídia pedida em linguagem natural (`NaturalMediaIntent`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NaturalMediaIntent {
    /// Imagem.
    Image,
    /// Vídeo/Animação.
    Video,
    /// Planilha.
    Spreadsheet,
}

/// Referência de agente no plano (`OrchestratorAgentRef`).
///
/// Os campos opcionais seguem o Node: ausentes são omitidos no JSON (lá são
/// `undefined`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrchestratorAgentRef {
    /// Papel canônico.
    pub role: String,
    /// Nome do agente.
    pub name: String,
    /// Nome próprio (`proper_name`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proper_name: Option<String>,
    /// Handle (`@nome`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    /// Categoria.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    /// Missão.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mission: Option<String>,
}

impl OrchestratorAgentRef {
    /// Projeta um registro do catálogo nos campos da interface do Node.
    pub fn from_turn_agent(agent: &TurnAgent) -> Self {
        Self {
            role: agent.role.clone(),
            name: agent.name.clone(),
            proper_name: Some(agent.proper_name.clone()),
            handle: Some(agent.handle.clone()),
            category: Some(agent.category.clone()),
            mission: Some(agent.mission.clone()),
        }
    }

    /// `ag.proper_name || ag.name`: nome próprio vazio cai no nome.
    pub fn display_name(&self) -> &str {
        match self.proper_name.as_deref() {
            Some(proper_name) if !proper_name.is_empty() => proper_name,
            _ => &self.name,
        }
    }
}

/// Plano multiagente (`MultiAgentPlan`).
///
/// Serializa com os mesmos nomes do Node (`mode`, `invoked_agents`,
/// `deliverable`, `steps`, `enable_web_search`, `summary`): esses objetos vão
/// para eventos SSE.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MultiAgentPlan {
    pub mode: OrchestrationMode,
    pub invoked_agents: Vec<OrchestratorAgentRef>,
    /// `null` no Node quando não há entregável (por isso não é omitido).
    pub deliverable: Option<DeliverableKind>,
    pub steps: Vec<String>,
    pub enable_web_search: bool,
    pub summary: String,
}

/// Opções de [`plan_multi_agent_execution`] (`PlanMultiAgentOptions`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PlanMultiAgentOptions {
    /// Especialista dono do turno (sessão `agent_<role>` ou agente citado).
    ///
    /// Quando informado, ele é sempre o primário do plano e o Maestro não é
    /// anexado como secundário sem motivo.
    pub active_agent: Option<OrchestratorAgentRef>,
    /// O prompt casou uma intenção que pertence ao Maestro (clima, notícias,
    /// mídia, cálculo, casa...). Só neste caso o Maestro ainda entra no plano
    /// de uma sessão dedicada, como secundário.
    pub maestro_owned_intent: bool,
}

/// Papéis reconhecidos como Maestro (`MASTER_AGENT_ROLES` de
/// `agentFallback.ts`).
const MASTER_AGENT_ROLES: &[&str] = &["calmon_master", "jarvis_master", "maestro"];

/// `isMasterAgentRole(role?)` de `agentFallback.ts`.
pub fn is_master_agent_role(role: Option<&str>) -> bool {
    role.map(|role| !role.is_empty() && MASTER_AGENT_ROLES.contains(&role))
        .unwrap_or(false)
}

/// `pickFallbackAgent(agents)`: Maestro quando existe, senão o primeiro.
fn pick_fallback_agent(agents: &[TurnAgent]) -> Option<&TurnAgent> {
    agents
        .iter()
        .find(|agent| is_master_agent_role(Some(&agent.role)))
        .or_else(|| agents.first())
}

/// `resolveMasterAgent(catalog, assistantName)`.
///
/// Reaproveita o Maestro do catálogo; sem ele, cria a referência embutida
/// (`@` + `normalizeToken(assistantName)` ou `calmon`).
pub fn resolve_master_agent(catalog: &[TurnAgent], assistant_name: &str) -> OrchestratorAgentRef {
    catalog
        .iter()
        .find(|agent| is_master_agent_role(Some(&agent.role)))
        .map(OrchestratorAgentRef::from_turn_agent)
        .unwrap_or_else(|| {
            let token = normalize_token(assistant_name);
            OrchestratorAgentRef {
                role: "calmon_master".to_owned(),
                name: format!("{assistant_name} Maestro"),
                proper_name: Some(assistant_name.to_owned()),
                handle: Some(format!(
                    "@{}",
                    if token.is_empty() { "calmon" } else { &token }
                )),
                category: None,
                mission: None,
            }
        })
}

/// `detectDeliverableKind(prompt)` com o tipo do Node.
///
/// A implementação é a única já existente (`calmon_storage::workflows`), que
/// também é o porte deste mesmo trecho para o Flow Architect.
pub fn detect_deliverable_kind(prompt: &str) -> Option<DeliverableKind> {
    match storage_detect_deliverable_kind(prompt) {
        Some("pptx") => Some(DeliverableKind::Pptx),
        Some("pdf") => Some(DeliverableKind::Pdf),
        Some("png") => Some(DeliverableKind::Png),
        _ => None,
    }
}

/// `detectNaturalMediaIntent(prompt)`.
pub fn detect_natural_media_intent(prompt: &str) -> Option<NaturalMediaIntent> {
    let norm = normalize_token(prompt);
    if norm.is_empty() {
        return None;
    }
    if regex_matches!(
        r"\b(gere|gerar|crie|criar|faca|fazer|produz[ia]r?)\b.*\b(video|animacao|clipe)\b",
        norm
    ) || regex_matches!(r"\b(video|animacao)\b.*\b(de|sobre|com)\b", norm)
    {
        return Some(NaturalMediaIntent::Video);
    }
    if regex_matches!(
        r"\b(planilha|excel|xlsx|tabela financeira|orcamento em tabela)\b",
        norm
    ) {
        return Some(NaturalMediaIntent::Spreadsheet);
    }
    if regex_matches!(
        r"\b(gere|gerar|crie|criar|faca|fazer|desenh[eo]|ilustre)\b.*\b(imagem|foto|fotografia|ilustracao|poster|banner|capa|arte|logo)\b",
        norm
    ) {
        return Some(NaturalMediaIntent::Image);
    }
    None
}

/// Acrescenta o agente uma única vez (o `Set` de papéis do Node), preservando
/// a ordem de primeira ocorrência.
fn push_unique_agent(
    matched: &mut Vec<OrchestratorAgentRef>,
    seen: &mut Vec<String>,
    agent: Option<&TurnAgent>,
) {
    let Some(agent) = agent else {
        return;
    };
    if seen.iter().any(|role| role == &agent.role) {
        return;
    }
    seen.push(agent.role.clone());
    matched.push(OrchestratorAgentRef::from_turn_agent(agent));
}

/// Monta o RegExp dinâmico de menção exatamente como o Node (sem escapar).
fn dynamic_mention_regex(value: &str, prefix: &str) -> Option<Regex> {
    Regex::new(&format!("(?:{prefix}){value}(?:$|[\\s,.;:!?])")).ok()
}

/// `detectInvokedAgents(prompt, catalog)`.
///
/// Casa handle e nome próprio (>= 3 unidades UTF-16) com fronteira de palavra
/// do jeito do Node e, quando nada casou, aplica o casamento por intenção
/// natural (segurança, slides, inglês, pesquisa profunda).
pub fn detect_invoked_agents(prompt: &str, catalog: &[TurnAgent]) -> Vec<OrchestratorAgentRef> {
    let norm_prompt = normalize_token(prompt);
    if norm_prompt.is_empty() {
        return Vec::new();
    }

    let mut matched: Vec<OrchestratorAgentRef> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    for agent in catalog {
        if agent.role == "calmon_master" {
            continue;
        }
        let normalized_handle = normalize_token(&agent.handle);
        let handle = normalized_handle
            .strip_prefix('@')
            .unwrap_or(&normalized_handle);
        let proper = normalize_token(&agent.proper_name);

        if !handle.is_empty() {
            if let Some(regex) = dynamic_mention_regex(handle, r"^|[\s,.;:!?@]") {
                if regex.is_match(&norm_prompt) {
                    push_unique_agent(&mut matched, &mut seen, Some(agent));
                    continue;
                }
            }
        }
        if utf16_len(&proper) >= 3 {
            if let Some(regex) = dynamic_mention_regex(&proper, r"^|[\s,.;:!?]") {
                if regex.is_match(&norm_prompt) {
                    push_unique_agent(&mut matched, &mut seen, Some(agent));
                    continue;
                }
            }
        }
    }

    // Casamento por intenção natural quando o usuário não nomeou ninguém.
    if matched.is_empty() {
        if regex_matches!(
            r"\b(pdf|veridico|phishing|seguranca|golpe|auditoria|owasp|senhas)\b",
            norm_prompt
        ) {
            push_unique_agent(
                &mut matched,
                &mut seen,
                catalog.iter().find(|agent| {
                    agent.role == "sentinel_security" || agent.role == "cybersecurity_engineer"
                }),
            );
        }
        if regex_matches!(r"\b(slides?|powerpoint|pptx|apresentacao)\b", norm_prompt) {
            push_unique_agent(
                &mut matched,
                &mut seen,
                catalog.iter().find(|agent| {
                    agent.role == "presentation_creator" || agent.role == "ux_ui_designer"
                }),
            );
        }
        if regex_matches!(r"\b(ingles|english|pronuncia|vocabulario)\b", norm_prompt) {
            push_unique_agent(
                &mut matched,
                &mut seen,
                catalog.iter().find(|agent| agent.role == "english_tutor"),
            );
        }
        if regex_matches!(
            r"\b(pesquisa profunda|deep research|pesquise na web|fontes atualizadas)\b",
            norm_prompt
        ) {
            push_unique_agent(
                &mut matched,
                &mut seen,
                catalog
                    .iter()
                    .find(|agent| agent.role == "research_analyst"),
            );
        }
    }

    matched
}

/// `planMultiAgentExecution(prompt, catalog, assistantName, options)`.
///
/// Decide o modo (`single`/`sequential`/`parallel`/`roundtable`/
/// `deep_research`), os agentes invocados (dono da sessão sempre primário) e
/// os passos exibidos no chat.
pub fn plan_multi_agent_execution(
    prompt: &str,
    catalog: &[TurnAgent],
    assistant_name: &str,
    options: &PlanMultiAgentOptions,
) -> MultiAgentPlan {
    let norm = normalize_token(prompt);
    let deliverable = detect_deliverable_kind(prompt);
    let is_roundtable = regex_matches!(
        r"\b(/debate|mesa redonda|modo conselho|debatam|conselho de agentes|opinioes)\b",
        norm
    );
    let is_deep_research = regex_matches!(
        r"\b(deep research|pesquisa profunda|investigacao completa|pesquisar a fundo)\b",
        norm
    );
    let master = resolve_master_agent(catalog, assistant_name);
    // O Maestro nunca é "especialista ativo": em sessão genérica o fallback
    // antigo continua valendo; em sessão dedicada o dono é sempre especialista.
    let active_agent = options
        .active_agent
        .as_ref()
        .filter(|agent| !is_master_agent_role(Some(&agent.role)));

    let mut invoked = detect_invoked_agents(prompt, catalog);

    if is_roundtable && invoked.len() < 2 {
        let defaults: Vec<&TurnAgent> = [
            "software_architect",
            "sentinel_security",
            "ux_ui_designer",
            "research_analyst",
        ]
        .iter()
        .filter_map(|role| catalog.iter().find(|agent| agent.role == *role))
        .collect();
        for agent in defaults {
            if !invoked.iter().any(|item| item.role == agent.role) {
                invoked.push(OrchestratorAgentRef::from_turn_agent(agent));
            }
            if invoked.len() >= 3 {
                break;
            }
        }
    }

    if is_deep_research && invoked.is_empty() {
        if let Some(research) = catalog
            .iter()
            .find(|agent| agent.role == "research_analyst")
        {
            invoked = vec![OrchestratorAgentRef::from_turn_agent(research)];
        }
    }

    if let Some(active) = active_agent {
        let others: Vec<OrchestratorAgentRef> = invoked
            .iter()
            .filter(|agent| agent.role != active.role)
            .cloned()
            .collect();
        if is_roundtable {
            // Roundtable continua com 3 participantes; o dono abre a mesa.
            invoked = std::iter::once(active.clone())
                .chain(others)
                .take(3)
                .collect();
        } else if is_deep_research && others.is_empty() {
            invoked = vec![active.clone(), master.clone()];
        } else if !others.is_empty() {
            // Pedido multi-agente explícito (ou handoff citado): dono primário.
            invoked = std::iter::once(active.clone()).chain(others).collect();
        } else if options.maestro_owned_intent {
            invoked = vec![active.clone(), master.clone()];
        } else {
            // Turno simples em sessão dedicada: 1 agente, 1 inferência.
            invoked = vec![active.clone()];
        }
    } else if invoked.is_empty() {
        invoked = vec![master];
    }

    let mode = if is_roundtable {
        OrchestrationMode::Roundtable
    } else if is_deep_research {
        OrchestrationMode::DeepResearch
    } else if invoked.len() >= 2 {
        if regex_matches!(r"\b(paralelo|simultaneo|ao mesmo tempo|enquanto)\b", norm) {
            OrchestrationMode::Parallel
        } else {
            OrchestrationMode::Sequential
        }
    } else {
        OrchestrationMode::Single
    };

    let names_list = invoked
        .iter()
        .map(OrchestratorAgentRef::display_name)
        .collect::<Vec<_>>()
        .join(", ");

    let mut steps: Vec<String> = Vec::new();
    match mode {
        OrchestrationMode::Roundtable => {
            steps.push(format!(
                "{assistant_name} convocou Mesa Redonda com: {names_list}"
            ));
            for (index, agent) in invoked.iter().enumerate() {
                steps.push(format!(
                    "Rodada {}: parecer especializado de {}",
                    index + 1,
                    agent.display_name()
                ));
            }
            steps.push(format!(
                "Veredito consolidado por {assistant_name} e registro no Segundo Cérebro"
            ));
        }
        OrchestrationMode::DeepResearch => {
            steps.push("Decomposição da pesquisa em 3 frentes investigativas".to_owned());
            steps.push(format!(
                "Varredura web verificada com citações ({names_list})"
            ));
            steps.push("Síntese estruturada e destilação automática no Segundo Cérebro".to_owned());
        }
        OrchestrationMode::Sequential | OrchestrationMode::Parallel => {
            steps.push(if mode == OrchestrationMode::Parallel {
                format!("Execução paralela acionada por {assistant_name}: {names_list}")
            } else {
                format!("Encadeamento sequencial coordenado por {assistant_name}: {names_list}")
            });
            for (index, agent) in invoked.iter().enumerate() {
                steps.push(format!(
                    "Etapa {}: {} ({})",
                    index + 1,
                    agent.display_name(),
                    agent.name
                ));
            }
            if let Some(kind) = deliverable {
                steps.push(format!(
                    "Geração do entregável .{} no Painel de Artefatos",
                    kind.as_str()
                ));
            }
        }
        OrchestrationMode::Single => {
            steps.push(format!("Especialista ativo: {names_list}"));
            if let Some(kind) = deliverable {
                steps.push(format!(
                    "Compilação de artefato .{} pronto para download",
                    kind.as_str()
                ));
            }
        }
    }

    let enable_web_search = is_deep_research
        || invoked.iter().any(|agent| agent.role == "research_analyst")
        || regex_matches!(
            r"\b(pesquise|internet|web|noticias|fontes|atualizado)\b",
            norm
        );

    let summary = match mode {
        OrchestrationMode::Roundtable => {
            format!("Mesa Redonda ({} especialistas)", invoked.len())
        }
        OrchestrationMode::DeepResearch => "Deep Research multi-etapas com fontes".to_owned(),
        _ if invoked.len() > 1 => format!(
            "Multi-Orquestração {} ({names_list})",
            if mode == OrchestrationMode::Parallel {
                "Paralela"
            } else {
                "Sequencial"
            }
        ),
        _ => format!("Execução direta · {names_list}"),
    };

    MultiAgentPlan {
        mode,
        invoked_agents: invoked,
        deliverable,
        steps,
        enable_web_search,
        summary,
    }
}

/// `resolveSessionAgent(sessionId, catalog)`: dono de uma sessão dedicada
/// (`agent_<role>` / `agent-<role>`), ou `None` em sessão genérica.
pub fn resolve_session_agent(
    session_id: &str,
    catalog: &[TurnAgent],
) -> Option<OrchestratorAgentRef> {
    let role = session_id
        .strip_prefix("agent_")
        .or_else(|| session_id.strip_prefix("agent-"))?;
    catalog
        .iter()
        .find(|agent| agent.role == role)
        .map(OrchestratorAgentRef::from_turn_agent)
}

/// `selectSecondaryAgents(plan, primaryRole, limit = 3)`.
///
/// Especialistas que geram inferência extra: todos os do plano menos o
/// primário (no máximo `limit`). Lista vazia = uma única inferência.
pub fn select_secondary_agents(
    plan: &MultiAgentPlan,
    primary_role: &str,
    limit: usize,
) -> Vec<OrchestratorAgentRef> {
    plan.invoked_agents
        .iter()
        .filter(|agent| agent.role != primary_role)
        .take(limit)
        .cloned()
        .collect()
}

// ---------------------------------------------------------------------------
// Orçamento de iterações (iterationBudget.ts)
// ---------------------------------------------------------------------------

/// Limiares padrão de aviso (`DEFAULT_WARN_AT`).
const DEFAULT_WARN_AT: &[f64] = &[0.7, 0.9];
/// Máximo de passos padrão (`maxSteps ?? 12`).
const DEFAULT_MAX_STEPS: i64 = 12;
/// Profundidade padrão de delegação (`maxDelegationDepth ?? 2`).
const DEFAULT_MAX_DELEGATION_DEPTH: i64 = 2;

/// Opções de [`IterationBudget`] (`IterationBudgetOptions`).
///
/// Diferença declarada: os campos são tipados (`i64`/`f64`); a coerção
/// `Number(...)` do Node não é reproduzida.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct IterationBudgetOptions {
    /// Máximo de passos por execução (padrão 12, mínimo 1).
    pub max_steps: Option<i64>,
    /// Profundidade máxima de handoffs (padrão 2, mínimo 0).
    pub max_delegation_depth: Option<i64>,
    /// Teto de tokens ESTIMADOS por execução; 0/ausente desativa.
    pub max_tokens: Option<i64>,
    /// Limiares de aviso (padrão `[0.7, 0.9]`).
    pub warn_at: Option<Vec<f64>>,
}

/// Retrato do orçamento (`IterationBudgetSnapshot`), com os mesmos campos do
/// Node (camelCase no JSON).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IterationBudgetSnapshot {
    /// Passos usados.
    pub used: i64,
    /// Máximo de passos.
    pub max: i64,
    /// Passos restantes.
    pub remaining: i64,
    /// Percentual de uso arredondado.
    pub usage_percent: i64,
    /// Profundidade atual de delegação.
    pub delegation_depth: i64,
    /// Profundidade máxima.
    pub max_delegation_depth: i64,
    /// Orçamento de passos esgotado.
    pub exhausted: bool,
    /// Tokens estimados usados.
    pub tokens_used: i64,
    /// Teto de tokens (0 = desativado).
    pub max_tokens: i64,
    /// Percentual de tokens arredondado.
    pub token_usage_percent: i64,
    /// Teto de tokens esgotado.
    pub token_exhausted: bool,
}

/// Orçamento de iterações/delegações para orquestrações agênticas.
///
/// Porte de `IterationBudget` sem estado global: cada execução tem sua
/// instância. Os avisos de convergência saem uma única vez por limiar; o aviso
/// de esgotamento se repete a cada chamada, como no Node.
#[derive(Debug, Clone, PartialEq)]
pub struct IterationBudget {
    max_steps: i64,
    max_delegation_depth: i64,
    max_tokens: i64,
    warn_at: Vec<f64>,
    used: i64,
    depth: i64,
    tokens_used: i64,
    emitted_warnings: usize,
    emitted_token_warnings: usize,
}

impl IterationBudget {
    /// Cria o orçamento com os mesmos defaults e clamps do Node.
    pub fn new(options: IterationBudgetOptions) -> Self {
        let max_steps = 1.max(options.max_steps.unwrap_or(DEFAULT_MAX_STEPS));
        let max_delegation_depth = 0.max(
            options
                .max_delegation_depth
                .unwrap_or(DEFAULT_MAX_DELEGATION_DEPTH),
        );
        let max_tokens = 0.max(options.max_tokens.unwrap_or(0));
        let warn_at = match options.warn_at {
            Some(values) if !values.is_empty() => values,
            _ => DEFAULT_WARN_AT.to_vec(),
        };
        Self {
            max_steps,
            max_delegation_depth,
            max_tokens,
            warn_at,
            used: 0,
            depth: 0,
            tokens_used: 0,
            emitted_warnings: 0,
            emitted_token_warnings: 0,
        }
    }

    /// Passos usados (`stepsUsed`).
    pub fn steps_used(&self) -> i64 {
        self.used
    }

    /// Passos restantes (`remaining`).
    pub fn remaining(&self) -> i64 {
        0.max(self.max_steps - self.used)
    }

    /// Orçamento de passos esgotado (`exhausted`).
    pub fn exhausted(&self) -> bool {
        self.used >= self.max_steps
    }

    /// Fração de passos usada, limitada a 1 (`usageRatio`).
    pub fn usage_ratio(&self) -> f64 {
        1.0_f64.min(self.used as f64 / self.max_steps as f64)
    }

    /// Consome passos; `false` se o orçamento já acabou (`consume`).
    ///
    /// Como no Node, `consume(0)` devolve `true` mesmo esgotado.
    pub fn consume(&mut self, count: i64) -> bool {
        let amount = 0.max(count);
        if self.used.saturating_add(amount) > self.max_steps {
            self.used = self.max_steps;
            return false;
        }
        self.used += amount;
        true
    }

    /// Alias de [`IterationBudget::consume`] (`tryConsume`).
    pub fn try_consume(&mut self, count: i64) -> bool {
        self.consume(count)
    }

    /// Teto de tokens esgotado (`tokensExhausted`).
    pub fn tokens_exhausted(&self) -> bool {
        self.max_tokens > 0 && self.tokens_used >= self.max_tokens
    }

    /// Fração de tokens usada (`tokenUsageRatio`; 0 sem teto).
    pub fn token_usage_ratio(&self) -> f64 {
        if self.max_tokens > 0 {
            1.0_f64.min(self.tokens_used as f64 / self.max_tokens as f64)
        } else {
            0.0
        }
    }

    /// Consome tokens estimados; `false` quando o teto foi atingido
    /// (`consumeTokens`).
    pub fn consume_tokens(&mut self, count: i64) -> bool {
        if self.max_tokens <= 0 {
            return true;
        }
        let amount = 0.max(count);
        if self.tokens_used.saturating_add(amount) > self.max_tokens {
            self.tokens_used = self.max_tokens;
            return false;
        }
        self.tokens_used += amount;
        true
    }

    /// Confirma um handoff e incrementa a profundidade (`enterDelegation`).
    pub fn enter_delegation(&mut self) -> bool {
        if self.exhausted() || self.tokens_exhausted() || self.depth >= self.max_delegation_depth {
            return false;
        }
        if !self.consume(1) {
            return false;
        }
        self.depth += 1;
        true
    }

    /// Encerra o handoff atual (`exitDelegation`).
    pub fn exit_delegation(&mut self) {
        self.depth = 0.max(self.depth - 1);
    }

    /// Textos de convergência ainda não emitidos (`warnings`).
    ///
    /// Cada limiar de passos e de tokens sai uma única vez por execução; os
    /// avisos de esgotamento repetem a cada chamada, como no Node.
    pub fn warnings(&mut self) -> Vec<String> {
        let mut output: Vec<String> = Vec::new();

        let ratio = self.usage_ratio();
        while self.emitted_warnings < self.warn_at.len() {
            let threshold = self.warn_at[self.emitted_warnings];
            if ratio < threshold {
                break;
            }
            output.push(format!(
                "AVISO DE CONVERGÊNCIA ({}% do orçamento): priorize concluir a tarefa atual, evite novas investigações exploratórias e entregue a melhor resposta possível com as evidências já obtidas.",
                format_f64_js(js_round(threshold * 100.0))
            ));
            self.emitted_warnings += 1;
        }
        if self.exhausted() && self.emitted_warnings == self.warn_at.len() {
            output.push(
                "ORÇAMENTO ESGOTADO: não inicie novos passos ou delegações. Sintetize imediatamente o resultado final e declare o que ficou pendente."
                    .to_owned(),
            );
        }

        if self.max_tokens > 0 {
            let token_ratio = self.token_usage_ratio();
            while self.emitted_token_warnings < self.warn_at.len() {
                let threshold = self.warn_at[self.emitted_token_warnings];
                if token_ratio < threshold {
                    break;
                }
                output.push(format!(
                    "AVISO DE TOKENS ({}% do teto estimado): respostas longas estão consumindo o orçamento; seja mais conciso, evite repetir contexto já fornecido e priorize a entrega final.",
                    format_f64_js(js_round(threshold * 100.0))
                ));
                self.emitted_token_warnings += 1;
            }
            if self.tokens_exhausted() && self.emitted_token_warnings == self.warn_at.len() {
                output.push(
                    "TETO DE TOKENS ESTIMADO ESGOTADO: encerre a resposta agora, sem novas chamadas de ferramentas ou delegações."
                        .to_owned(),
                );
            }
        }

        output
    }

    /// Retrato do estado atual (`snapshot`).
    pub fn snapshot(&self) -> IterationBudgetSnapshot {
        IterationBudgetSnapshot {
            used: self.used,
            max: self.max_steps,
            remaining: self.remaining(),
            usage_percent: js_round(self.usage_ratio() * 100.0) as i64,
            delegation_depth: self.depth,
            max_delegation_depth: self.max_delegation_depth,
            exhausted: self.exhausted(),
            tokens_used: self.tokens_used,
            max_tokens: self.max_tokens,
            token_usage_percent: js_round(self.token_usage_ratio() * 100.0) as i64,
            token_exhausted: self.tokens_exhausted(),
        }
    }
}

impl Default for IterationBudget {
    fn default() -> Self {
        Self::new(IterationBudgetOptions::default())
    }
}

// ---------------------------------------------------------------------------
// Recitação de progresso (contextBudget.ts)
// ---------------------------------------------------------------------------

/// Entrada de [`build_progress_recitation`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressRecitationInput {
    /// Objetivo atual.
    #[serde(default)]
    pub objective: String,
    /// Itens concluídos (só os 6 últimos entram).
    #[serde(default)]
    pub completed: Vec<String>,
    /// Itens pendentes (só os 6 primeiros entram).
    #[serde(default)]
    pub remaining: Vec<String>,
    /// Percentual de orçamento usado (ausente/não finito não entra).
    #[serde(default)]
    pub budget_usage_percent: Option<f64>,
}

/// `buildProgressRecitation(input)` de `contextBudget.ts`.
///
/// Bloco curto colocado ao final do contexto em tarefas longas para reforçar
/// o objetivo atual (anti lost-in-the-middle).
pub fn build_progress_recitation(input: ProgressRecitationInput) -> String {
    let objective = js_trim(&input.objective);
    if objective.is_empty() {
        return String::new();
    }

    // `filter(Boolean).slice(-6)` / `.slice(0, 6)` preservam o texto original.
    let completed: Vec<&str> = input
        .completed
        .iter()
        .map(String::as_str)
        .filter(|item| !item.is_empty())
        .collect();
    let completed = &completed[completed.len().saturating_sub(6)..];
    let remaining: Vec<&str> = input
        .remaining
        .iter()
        .map(String::as_str)
        .filter(|item| !item.is_empty())
        .take(6)
        .collect();

    let usage = match input.budget_usage_percent {
        Some(percent) if percent.is_finite() => format!(
            "Orçamento de execução utilizado: {}%.",
            format_f64_js(0.0_f64.max(js_round(percent)))
        ),
        _ => String::new(),
    };

    let lines: Vec<String> = [
        "RECITAÇÃO DE PROGRESSO (lembrete operacional, não repita ao usuário):".to_owned(),
        format!("Objetivo atual: {objective}"),
        if completed.is_empty() {
            String::new()
        } else {
            format!("Concluído: {}", completed.join(" | "))
        },
        if remaining.is_empty() {
            String::new()
        } else {
            format!("Pendente: {}", remaining.join(" | "))
        },
        usage,
        "Mantenha foco no objetivo, evite repetir trabalho já concluído e finalize com a resposta pedida."
            .to_owned(),
    ]
    .into_iter()
    .filter(|line| !line.is_empty())
    .collect();

    lines.join("\n")
}

// ---------------------------------------------------------------------------
// Agente invocado (serverState.ts)
// ---------------------------------------------------------------------------

/// `detectInvokedAgent(prompt, sessionId?)` de `serverState.ts`.
///
/// Ordem do Node: handle citado (substring, sem fronteira) → nome próprio
/// (>= 3 unidades UTF-16, `\b` e case-insensitive, pulando o Maestro) →
/// sessão dedicada `agent_<role>`/`agent-<role>` → fallback do Maestro.
///
/// O catálogo entra por parâmetro em vez do `serverState.agentsList` global;
/// catálogo vazio devolve `None` (o Node devolveria `undefined`).
pub fn detect_invoked_agent(
    prompt: &str,
    session_id: Option<&str>,
    agents: &[TurnAgent],
) -> Option<TurnAgent> {
    let lower = prompt.to_lowercase();

    for agent in agents {
        if !agent.handle.is_empty() && lower.contains(&agent.handle.to_lowercase()) {
            return Some(agent.clone());
        }
    }

    for agent in agents {
        if is_master_agent_role(Some(&agent.role)) {
            continue;
        }
        let proper_name = js_trim(&agent.proper_name);
        if utf16_len(proper_name) >= 3 {
            let pattern = format!(r"(?i)\b{}\b", regex::escape(proper_name));
            if Regex::new(&pattern)
                .map(|regex| regex.is_match(prompt))
                .unwrap_or(false)
            {
                return Some(agent.clone());
            }
        }
    }

    if let Some(session_id) = session_id {
        if let Some(raw_key) = session_id
            .strip_prefix("agent_")
            .or_else(|| session_id.strip_prefix("agent-"))
        {
            if let Some(by_session) = agents.iter().find(|agent| agent.role == raw_key) {
                return Some(by_session.clone());
            }
        }
    }

    pick_fallback_agent(agents).cloned()
}

// ---------------------------------------------------------------------------
// Busca web (hybridAiEngine.ts)
// ---------------------------------------------------------------------------

/// `shouldEnableWebSearch(prompt, explicit?)` de `hybridAiEngine.ts`.
///
/// `explicit` (`Some(true)`/`Some(false)`) vence; sem ele, o padrão do Node
/// decide pelo texto do prompt.
pub fn should_enable_web_search(prompt: &str, explicit: Option<bool>) -> bool {
    match explicit {
        Some(value) => value,
        None => regex_matches!(
            r"(?i)\b(pesquis|not[ií]cia|hoje|atual|pre[cç]o|cota[cç][aã]o|google|internet|web|fonte|ver[ií]dic|2025|2026|lan[cç]amento|quem ganhou)\b",
            prompt
        ),
    }
}

// ---------------------------------------------------------------------------
// Intenções do Maestro
// (maestroOwnedIntents.ts → intentResolution.ts → intentDetector.ts)
// ---------------------------------------------------------------------------

/// Intenções cujo Maestro já resolve melhor (`MAESTRO_OWNED_INTENTS`).
pub const MAESTRO_OWNED_INTENTS: &[&str] = &[
    "get_weather",
    "get_news",
    "play_media",
    "control_media",
    "identify_media",
    "calculate",
    "convert_units",
    "control_device",
    "check_device_status",
    "run_routine",
    "trigger_scene",
];

/// Intenção detectada (`DetectedIntent` de intentDetector.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedIntent {
    /// Nome da intenção.
    pub name: String,
    /// Confiança de 0 a 1.
    pub confidence: f64,
    /// Como casou (fonte do padrão ou `priority:<motivo>`).
    pub matched_by: String,
}

/// Normaliza o texto como `normalizeIntentText`: minúsculo, sem acentos, só
/// `[a-z0-9+%.,:-]` e espaços colapsados.
pub fn normalize_intent_text(value: &str) -> String {
    let folded = normalize_token(value);
    let mut cleaned = String::with_capacity(folded.len());
    for character in folded.chars() {
        match character {
            'a'..='z' | '0'..='9' | '+' | '%' | '.' | ',' | ':' | '-' => cleaned.push(character),
            other if is_js_whitespace(other) => cleaned.push(' '),
            _ => cleaned.push(' '),
        }
    }
    js_trim(&collapse_whitespace(&cleaned)).to_owned()
}

/// Regra do detector (`IntentRule`).
#[derive(Debug, Clone, Copy)]
struct IntentRule {
    name: &'static str,
    confidence: f64,
    patterns: &'static [&'static str],
    requires: Option<&'static str>,
    excludes: Option<&'static str>,
}

/// Regra sem `requires`/`excludes`.
const fn rule(
    name: &'static str,
    confidence: f64,
    patterns: &'static [&'static str],
) -> IntentRule {
    IntentRule {
        name,
        confidence,
        patterns,
        requires: None,
        excludes: None,
    }
}

/// Regra com `requires` (`o texto também precisa casar`).
const fn with_requires(mut rule: IntentRule, pattern: &'static str) -> IntentRule {
    rule.requires = Some(pattern);
    rule
}

/// Regra com `excludes` (`quando casar, a intenção é descartada`).
const fn with_excludes(mut rule: IntentRule, pattern: &'static str) -> IntentRule {
    rule.excludes = Some(pattern);
    rule
}

/// Regras na ordem do Node: a primeira que casar vence.
const INTENT_RULES: &[IntentRule] = &[
    // ── Saúde / bem-estar ────────────────────────────────────────────────────
    rule(
        "log_symptom_or_vital",
        0.86,
        &[
            r"\b(registrar?|anotar?|marcar?|medir?|medi)\b.*\b(sintoma|dor|febre|pressao|glicemia|batimentos|frequencia cardiaca|exame)\b",
            r"\b(estou com|sinto)\b.*\b(dor|febre|tontura|nausea|falta de ar)\b",
            r"\b(minha|meu)\b.*\b(pressao|glicemia|frequencia cardiaca)\b.*\b(esta|foi|deu|mediu)\b",
        ],
    ),
    rule(
        "query_health_history",
        0.82,
        &[
            r"\b(historico|registros?|consultas?|vacinas?|exames?)\b.*\b(saude|sintomas?|pressao|medicamentos?|vitais)\b",
            r"\b(quais|mostre|liste|ver)\b.*\b(meus|minhas)\b.*\b(registros|exames|vacinas|consultas|sintomas)\b",
            r"\b(como (esta|foi|estao|foram)|resumo|evolucao)\b.*\b(sono|humor|energia|sintomas?|pressao|glicose|peso|exercicio|medicacao|vitais)\b",
            r"\b(meus|minhas)\s+(registros?|dados|historicos?)\b.*\b(saude|sono|humor|sintomas?)\b",
        ],
    ),
    rule(
        "manage_health_appointment",
        0.84,
        &[
            r"\b(agendar|marcar|remarcar|desmarcar|cancelar|consultar)\b.*\b(consulta|exame|retorno|especialidade|medico|medica|dentista|clinica)\b",
            r"\b(consulta|exame|retorno)\b.*\b(com|no|na)\b.*\b(medico|medica|dentista|clinica|hospital)\b",
        ],
    ),
    rule(
        "general_health_info",
        0.76,
        &[
            r"\b(o que e|informacoes|prevencao|cuidados|sintomas de|tratamento|como evitar|como prevenir)\b.*\b(saude|doenca|exame|vacina|diabetes|hipertensao|colesterol|gripe|fadiga|dor)\b",
            r"\b(como prevenir|prevencao de|cuidados com)\b",
        ],
    ),
    rule(
        "manage_medication",
        0.86,
        &[
            r"\b(comprimido|medicamento|remedio|medicacao|dose|tomei|tomar)\b",
            r"\b(a que horas|qual o horario|proxima dose|horarios? de (dose|medicacao))\b",
        ],
    ),
    rule(
        "track_habit",
        0.82,
        &[
            r"\b(habito|habitos|sequencia|streak|rotina diaria)\b",
            r"\b(marcar?|concluir?|fiz|fazer?)\b.*\b(leitura|exercicio|meditacao|agua|estudo)\b.*\b(hoje|feito|concluido|como)\b",
        ],
    ),
    rule(
        "log_health_metric",
        0.84,
        &[
            r"\b(bebi|tomar? agua|litros? de agua|ml de agua)\b",
            r"\b(dormi|sono de|horas de sono|acordei)\b",
            r"\b(meu )?(peso|massa muscular|gordura corporal)\b",
            r"\b(treino|exercicio fisico|academia|caminhada|corrida)\b.*\b(fiz|completei|registrar?|anotar?)\b",
            r"\b(registrar?|anotar?|marcar?)\b.*\b(agua|sono|peso|treino|refeicao)\b",
            r"\b(refeicao|almoco|jantar|cafe da manha)\b.*\b(registrar?|anotar?|comi)\b",
        ],
    ),
    rule(
        "log_mood_and_energy",
        0.82,
        &[
            r"\b(registrar?|anotar?|marcar?)\b.*\b(humor|energia|estresse|cansaco|motivacao|ansiedade)\b",
            r"\b(estou|me sinto|hoje eu estou)\b.*\b(feliz|triste|cansado|cansada|ansioso|ansiosa|estressado|estressada|motivado|desanimado|com energia|sem energia)\b",
            r"\b(nivel de|minha|meu)\b.*\b(humor|energia|estresse)\b.*\b(esta|foi|e)\b",
        ],
    ),
    rule(
        "start_wellbeing_exercise",
        0.8,
        &[
            r"\b(respiracao|alongamento|relaxamento|pausa ativa|meditacao|exercicio de respiracao|higiene do sono|mindfulness)\b",
            r"\b(me guie|guiar|iniciar|comecar)\b.*\b(respiracao|alongamento|meditacao|relaxamento)\b",
        ],
    ),
    rule(
        "suggest_wind_down_routine",
        0.78,
        &[
            r"\b(rotina|sugestao|sugere|sugira)\b.*\b(descanso|dormir|sono|desconexao|desacelerar|relaxar|recuperacao)\b",
            r"\b(como|quero)\b.*\b(dormir melhor|desacelerar|desconectar|relaxar antes de dormir)\b",
        ],
    ),
    // ── Finanças ─────────────────────────────────────────────────────────────
    with_excludes(
        rule(
            "log_expense",
            0.86,
            &[
                r"\b(gastei|paguei|comprei|gasto de|despesa de|registrar? (uma )?despesa|anotar? (um )?gasto)\b",
                r"\b(despesa|gasto)\b.*\b(no|na|com|de)\b.*\b(supermercado|farmacia|restaurante|uber|combustivel|mercado|loja)\b",
            ],
        ),
        r"\b(recebi|ganhei|entrada de dinheiro)\b",
    ),
    rule(
        "log_income",
        0.84,
        &[
            r"\b(recebi|ganhei|entrou|entrada de|registrar? (uma )?receita|pagamento recebido)\b.*\b(reais|euros|dolares|r\$|valor|salario|servico|freela|cliente)\b",
            r"\b(receita|renda|salario)\b.*\b(de|do|da)\b",
        ],
    ),
    rule(
        "check_budget",
        0.82,
        &[
            r"\b(quanto|qual)\b.*\b(ja )?(gastei|gasto|gastando)\b",
            r"\b(orcamento|saldo|resumo (de )?gastos|limite de gastos|fatura pendente|quanto tenho|meus gastos|minhas despesas|balanco)\b",
        ],
    ),
    with_excludes(
        rule(
            "track_bill",
            0.84,
            &[
                r"\b(fatura|boleto|conta de (luz|agua|internet|telefone|gas)|contas recorrentes)\b",
                r"\b(marcar?|pagar?|quitar?)\b.*\b(conta|fatura|boleto)\b.*\b(paga|pago|quitada)\b",
                r"\b(quando vence|vencimento)\b.*\b(conta|fatura|boleto)\b",
            ],
        ),
        r"\b(lembra|lembrar|lembrete|me lembre)\b",
    ),
    // ── Estudo / foco ────────────────────────────────────────────────────────
    rule(
        "review_spaced_repetition",
        0.86,
        &[
            r"\b(revisao espacada|revisao espacada|spaced repetition|revisar? (os )?(cartoes|flashcards|conteudos pendentes))\b",
            r"\b(revisar?|revisao)\b.*\b(deck|cartoes|flashcards|pendentes de fixacao)\b",
        ],
    ),
    rule(
        "generate_flashcards",
        0.84,
        &[
            r"\b(flashcards?|cartoes de revisao|cartoes de estudo|perguntas de pratica)\b",
            r"\b(gerar?|criar?|montar?)\b.*\b(cartoes|flashcards)\b",
        ],
    ),
    rule(
        "quiz_me",
        0.82,
        &[
            r"\b(quiz|me (pergunte|teste|avalie)|teste rapido|perguntas? (de|sobre)|pratique|simulado)\b",
            r"\b(faca|fazer|aplicar?)\b.*\b(perguntas|teste|quiz)\b",
        ],
    ),
    rule(
        "plan_study_schedule",
        0.86,
        &[
            r"\b(plano de estudos|cronograma de estudos|rotina de estudos|planejar? (os )?estudos|agenda de estudos)\b",
        ],
    ),
    rule(
        "log_study_session",
        0.84,
        &[
            r"\b(estudei|sessao de estudo|tempo estudado|exercicios feitos|progredi nos estudos|registrar? estudo)\b",
            r"\b(estudei|estudando)\b.*\b(por|durante|horas?|minutos?)\b",
        ],
    ),
    rule(
        "build_study_guide",
        0.82,
        &[
            r"\b(resumo estruturado|mapa mental|glossario|ficha de revisao|guia de estudo|material de estudo)\b",
            r"\b(gerar?|montar?|criar?)\b.*\b(guia|resumo|ficha|mapa mental|glossario)\b.*\b(estudo|prova|entrevista)\b",
        ],
    ),
    rule(
        "start_focus_session",
        0.84,
        &[
            r"\b(pomodoro|sessao de foco|temporizador de foco|modo foco|iniciar? foco|pausar? o temporizador|pausa o foco)\b",
            r"\b(concentrar|focar)\b.*\b(estudar?|trabalhar?|por \d+)\b",
        ],
    ),
    with_excludes(
        rule(
            "explain_concept",
            0.78,
            &[
                r"^(explique|explica|explicar|me explique|me explica)\b",
                r"\b(explique|explica|explicar)\b.*\b(conceito|como funciona|de forma simples|para (criancas|iniciantes|leigos)|com analogia|em niveis?)\b",
            ],
        ),
        r"\b(erro|log|stack|bug|codigo)\b",
    ),
    // ── Trabalho / documentos ────────────────────────────────────────────────
    rule(
        "manage_project_task",
        0.82,
        &[
            r"\b(projeto|issue|sprint|backlog)\b.*\b(tarefa|criar?|adicionar?|atualizar?|listar?|concluir?|status|prioridade)\b",
            r"\b(tarefa|issue)\b.*\b(do|no|para o)\b.*\b(projeto|sprint|backlog)\b",
        ],
    ),
    with_excludes(
        rule(
            "summarize_content",
            0.78,
            &[
                r"\b(resuma|resumir|sintetize|sintetizar|resumo de|fazer? (um )?resumo)\b",
                r"\b(extrair?|extraia|liste? os principais)\b.*\b(pontos|problemas|topicos|ideias)\b",
            ],
        ),
        r"\b(mensagens|emails|e-mails|caixa de entrada|noticias|dia)\b",
    ),
    rule(
        "draft_content",
        0.8,
        &[
            r"\b(escreva|escrever|redija|redigir|rascunho|draft|componha|elabore|monte)\b.*\b(email|e-mail|mensagem|relatorio|documentacao|post|comunicado|proposta|texto)\b",
            r"\b(preciso de|quero)\b.*\b(um|uma)\b.*\b(email|e-mail|rascunho|relatorio|post|comunicado|proposta)\b",
        ],
    ),
    rule(
        "search_files",
        0.82,
        &[
            r"\b(procurar?|buscar?|localizar?|encontrar?|achar?|onde esta|onde estao)\b.*\b(arquivo|ficheiro|documento|anexo|pasta|pdf|planilha)\b",
        ],
    ),
    // ── Compras / casa ───────────────────────────────────────────────────────
    rule(
        "track_pantry_inventory",
        0.84,
        &[
            r"\b(despensa|estoque|stock|inventario|suprimentos|acabou o|acabou a|tem na despensa)\b",
            r"\b(adicionar?|reduzir?|remover?|consultar?)\b.*\b(item|produto)\b.*\b(despensa|estoque)\b",
        ],
    ),
    rule(
        "get_recipe",
        0.8,
        &[
            r"\b(receita|como (fazer|cozinhar|preparar)|sugerir? (um )?prato|o que (posso )?(fazer|cozinhar) com)\b",
            r"\b(ingredientes|porcoes|adaptar? (a )?receita)\b",
        ],
    ),
    rule(
        "compare_products",
        0.82,
        &[
            r"\b(comparar?|comparacao|qual (e )?(o )?melhor|vale mais a pena)\b.*\b(produto|celular|iphone|galaxy|notebook|tv|tablet|opcoes?|modelo|ssd|placa)\b",
            r"\b(preco|especificacoes)\b.*\b(comparar?|melhor|opcoes?)\b",
        ],
    ),
    // ── Viagens ──────────────────────────────────────────────────────────────
    with_excludes(
        rule(
            "check_booking",
            0.78,
            &[r"\b(reserva|reservas|check-?in|voo|hotel|passagem|booking|hospedagem)\b"],
        ),
        r"\b(quero|gostaria|preciso)\b.*\b(planejar|montar|roteiro)\b",
    ),
    rule(
        "plan_itinerary",
        0.84,
        &[
            r"\b(roteiro|itinerario|planejar? (uma )?viagem|montar? (uma )?viagem|passeios?|agenda de viagem)\b",
        ],
    ),
    // ── Localização ──────────────────────────────────────────────────────────
    rule(
        "set_location_reminder",
        0.86,
        &[
            r"\b(quando (eu )?(chegar|sair|estiver perto)|lembrete de local|lembrar? (quando|ao) (chegar|sair))\b",
            r"\b(ao (chegar|sair))\b.*\b(me )?(avise|lembre|faca)\b",
        ],
    ),
    rule(
        "share_location",
        0.82,
        &[
            r"\b(compartilhar?|partilhar?|enviar?|manda)\b.*\b(localizacao|onde estou|chegada|eta)\b",
        ],
    ),
    rule(
        "check_distance_and_eta",
        0.8,
        &[
            r"\b(distancia|quao longe|tempo estimado|eta|quanto tempo (ate|para chegar)|previsao de chegada)\b",
        ],
    ),
    rule(
        "get_current_location",
        0.88,
        &[
            r"\b(onde (eu )?estou|minha localizacao|localizacao atual|meu endereco|minhas coordenadas|em que lugar estou)\b",
        ],
    ),
    rule(
        "save_place",
        0.8,
        &[
            r"\b(salvar?|guardar?|adicionar?|renomear?|apagar?|remover?)\b.*\b(lugar|local|endereco|casa|trabalho|ginasio|favorito|frequente)\b",
        ],
    ),
    // ── Trader / mercado ─────────────────────────────────────────────────────
    rule(
        "calculate_position_size",
        0.9,
        &[
            r"\b(tamanho (da|de) posicao|position size|risco por operacao|stop loss|take profit|alavancagem|lote|relacao risco.retorno)\b",
        ],
    ),
    rule(
        "set_price_alert",
        0.86,
        &[
            r"\b(alerta|aviso|avisar?)\b.*\b(preco|cotacao|ativo|acao|bitcoin|dolar|abaixo de|acima de)\b",
        ],
    ),
    rule(
        "track_portfolio",
        0.82,
        &[
            r"\b(carteira|portfolio|minhas acoes|meus ativos|posicao atual|registrar? (uma )?operacao|ordem)\b",
        ],
    ),
    with_requires(
        rule(
            "analyze_chart_or_setup",
            0.84,
            &[
                r"\b(analisar?|analise|setup|grafico|suporte|resistencia|tendencia|indicadores? tecnicos?|padrao de velas)\b",
            ],
        ),
        r"\b(ativo|acao|bitcoin|btc|ethereum|dolar|mercado|trade|trading|petr4|vale3|ibovespa)\b",
    ),
    rule(
        "check_market_price",
        0.86,
        &[
            r"\b(cotacao|preco|valor|quanto (esta|ta|custa))\b.*\b(dolar|euro|bitcoin|btc|ethereum|acao|acoes|ibovespa|petr4|vale3|ouro|petroleo|nasdaq|sp500)\b",
            r"^(quanto (esta|ta))\b.*\b(dolar|euro|bitcoin|ibovespa)\b",
        ],
    ),
    with_excludes(
        rule(
            "check_economic_calendar",
            0.78,
            &[
                r"\b(calendario economico|eventos? macro\w*|agenda macro|eventos? economic\w*|decisao de juros|copom|payroll|pib|inflacao|selic)\b",
            ],
        ),
        r"\b(cotacao|preco|bitcoin|dolar agora)\b",
    ),
    rule(
        "explain_macro_or_market_event",
        0.8,
        &[
            r"\b(explique|explica|por que|porque|o que (aconteceu|significa))\b.*\b(mercado|economia|juros|inflacao|dolar|selic|liquidez|monetaria|bolsa|crise)\b",
        ],
    ),
    // ── Comunicação ──────────────────────────────────────────────────────────
    rule(
        "read_notifications",
        0.84,
        &[
            r"\b(notificacoes|nao lidas|mensagens nao lidas|ler (as )?mensagens|tenho mensagens|caixa de entrada)\b",
        ],
    ),
    rule(
        "summarize_messages",
        0.86,
        &[
            r"\b(resumir?|resumo|sintetizar?)\b.*\b(mensagens|emails|e-mails|caixa de entrada|conversas)\b",
        ],
    ),
    rule(
        "send_email",
        0.88,
        &[
            r"\b(envie|enviar|mande|mandar|escreva|compor?)\b.*\b(email|e-mail)\b",
            r"\b(email|e-mail)\b.*\b(para|com assunto)\b",
        ],
    ),
    // ── Produtividade (alarmes e lembretes antes de chamadas/mensagens) ──────
    rule("set_alarm", 0.9, &[r"\b(alarme|despertador)\b"]),
    rule(
        "create_reminder",
        0.9,
        &[r"\b(lembra(-me)? de|lembrete|me lembra|me lembre|criar? (um )?lembrete)\b"],
    ),
    rule(
        "send_message",
        0.82,
        &[
            r"\b(envie|enviar|mande|mandar)\b.*\b(mensagem|whatsapp|telegram|sms)\b",
            r"\b(mensagem|whatsapp|telegram|sms)\b.*\b(para|ao|a)\b.*\b[a-z]",
        ],
    ),
    rule(
        "make_call",
        0.84,
        &[
            r"\b(ligar?|ligue|chamada|videochamada|call)\b.*\b(para|com)\b",
            r"\b(faca|iniciar?)\b.*\b(chamada|videochamada)\b",
        ],
    ),
    rule(
        "search_notes",
        0.86,
        &[r"\b(pesquisar?|buscar?|procurar?|encontrar?)\b.*\b(notas?|anotacoes?)\b"],
    ),
    rule(
        "take_note",
        0.84,
        &[r"\b(anote|anota|anotar|guardar? (uma )?nota|salvar? (uma )?nota|criar? (uma )?nota)\b"],
    ),
    rule(
        "manage_calendar",
        0.86,
        &[
            r"\b(agenda|calendario|evento|compromisso|reuniao)\b.*\b(criar?|marcar?|agendar?|cancelar?|alterar?|remarcar?|consultar?|o que tenho|listar?)\b",
            r"\b(criar?|marcar?|agendar?|cancelar?|remarcar?|consultar?)\b.*\b(agenda|calendario|evento|compromisso|reuniao)\b",
            r"\b(o que tenho|minha agenda|meus compromissos)\b",
        ],
    ),
    rule(
        "manage_tasks",
        0.84,
        &[
            r"\b(tarefas?|to[\s-]do|pendencias?)\b.*\b(adicionar?|criar?|listar?|concluir?|alterar?|remover?|prioridade|status)\b",
            r"\b(adicionar?|criar?|listar?|concluir?|alterar?|remover?)\b.*\b(tarefas?|to[\s-]do|pendencias?)\b",
            r"\b(minhas tarefas|lista de tarefas|tarefas pendentes)\b",
        ],
    ),
    rule(
        "todo_list",
        0.84,
        &[
            r"\b(lista de compras|lista de tarefas|lista de pendencias|adicionar? a lista|tirar? da lista)\b",
        ],
    ),
    rule(
        "manage_memory",
        0.84,
        &[
            r"\b(lembra(-me)? que|guarda? (que|isso)|memoriza|esqueca|o que voce sabe sobre|minhas preferencias|salvar? (na|como) memoria)\b",
            r"\b(atualizar?|apagar?|remover?)\b.*\b(memoria|preferencia|fato)\b",
        ],
    ),
    rule(
        "toggle_privacy_mode",
        0.84,
        &[
            r"\b(privacidade|modo local|air.?gapped|modo privado|historico|microfone|camera)\b.*\b(ativar?|desativar?|ligar?|desligar?|mudar?|toggle)\b",
            r"\b(ativar?|desativar?|ligar?|desligar?)\b.*\b(privacidade|modo local|modo privado|microfone|camera)\b",
        ],
    ),
    rule(
        "confirm_action",
        0.8,
        &[
            r"\b(confirmo|confirmar|autorizo|aprovado|pode executar|pode prosseguir|sim,? (pode|confirma))\b",
            r"\b(recuso|recusar|nao autorizo|nao confirmo|cancela a acao)\b",
        ],
    ),
    // ── Busca / conhecimento ─────────────────────────────────────────────────
    with_excludes(
        rule(
            "get_weather",
            0.88,
            &[
                r"\b(clima|previsao do tempo|temperatura|vai chover|vai fazer sol|como esta o tempo)\b",
            ],
        ),
        r"\bservidor\s+mcp\b|\bferramenta\b.*\bmcp\b|\bmcp\b.*\bferramenta\b|\b(cpu|processador|ram|memoria|disco|gpu|hardware|placa de video)\b",
    ),
    rule(
        "get_news",
        0.86,
        &[r"\b(noticias?|manchetes|ultimas noticias|jornal de hoje|novidades de hoje)\b"],
    ),
    rule(
        "convert_units",
        0.86,
        &[
            r"\b(converter?|converta|converte|equivalente|equivale a)\b",
            r"\b(quantos?|quantas?)\b.*\b(km|quilometros|milhas|metros|centimetros|celsius|fahrenheit|quilos|kg|libras|litros|dolares|euros|reais)\b.*\b(em|para)\b",
        ],
    ),
    rule(
        "calculate",
        0.84,
        &[
            r"\b(calcular?|calcule|resultado de|quanto (e|da|fica))\b",
            r"^[0-9\s+\-*/%().,]+$",
            r"\b\d+\s*%\s*(de|do|da)\s*\d+",
        ],
    ),
    with_excludes(
        rule(
            "web_search",
            0.78,
            &[
                r"\b(pesquisar?|buscar?|procurar?|google|procure na web|busque na internet)\b",
                r"\b(o que (esta|ta) acontecendo|ultimas informacoes|informacoes atualizadas)\b",
            ],
        ),
        r"\b(minhas?|meus?)\b.*\b(notas?|tarefas?|mensagens|arquivos?)\b",
    ),
    rule(
        "get_answer",
        0.76,
        &[
            r"\b(o que (e|sao)|quem (e|foi)|defina|definicao de|significado de|traduzir?|traducao)\b",
        ],
    ),
    // ── Mídia ────────────────────────────────────────────────────────────────
    rule(
        "identify_media",
        0.86,
        &[
            r"\b(que musica|qual musica|identificar? (uma )?musica|shazam|sugerir? (uma )?(musica|filme|serie|podcast))\b",
        ],
    ),
    rule(
        "control_media",
        0.88,
        &[
            r"\b(pausar?|pausa|proxima|proximo|pular?|avancar?|voltar?|continuar?|retomar?)\b.*\b(musica|video|faixa|playback|som)\b",
            r"\b(aumentar?|abaixar?|diminuir?|silenciar?|mutar?)\b.*\b(volume|som)\b",
            r"\b(pausa a musica|para a musica|proxima musica|volta a musica)\b",
        ],
    ),
    with_excludes(
        rule(
            "play_media",
            0.78,
            &[
                r"\b(tocar?|toque|reproduzir?|ouvir|escutar|colocar?|play)\b",
                r"\b(spotify|youtube|playlist|podcast)\b",
            ],
        ),
        r"\b(noticias|radio|mensagem|audio|livro)\b",
    ),
    // ── Navegação ────────────────────────────────────────────────────────────
    rule(
        "get_directions",
        0.86,
        &[
            r"\b(rota|como chegar|caminho ate|direcoes|distancia ate|trajeto)\b",
            r"\b(quanto tempo)\b.*\b(chegar|levar)\b.*\b(ate|para)\b",
        ],
    ),
    rule(
        "find_places",
        0.8,
        &[
            r"\b(onde (tem|fica|encontrar)|perto de mim|proximos?|proximas?)\b",
            r"\b(posto|farmacia|mercado|restaurante|academia|banco|cafe|padaria)\b.*\b(perto|proximo|aqui|aberto)\b",
        ],
    ),
    with_requires(
        rule(
            "check_transit",
            0.8,
            &[r"\b(onibus|metro|trem|transporte publico|linha|horario do onibus|atraso)\b"],
        ),
        r"\b(horario|linha|atraso|onibus|metro|trem|transporte)\b",
    ),
    // ── Casa inteligente ─────────────────────────────────────────────────────
    rule(
        "control_device",
        0.86,
        &[
            r"\b(ligar?|liga|ligue|desligar?|desliga|acender?|apagar?|ajustar?|ajuste)\b.*\b(luz|lampada|ar.condicionado|ventilador|tv|televisao|dispositivo|tomada|cortina|aquecedor)\b",
        ],
    ),
    rule(
        "trigger_scene",
        0.86,
        &[
            r"\b(cena|scene)\b.*\b(ativar?|ligar?|acionar?|iniciar?)\b",
            r"\b(modo|cena) (cinema|leitura|festa|relax|jantar|trabalho)\b",
        ],
    ),
    rule(
        "run_routine",
        0.84,
        &[
            r"\b(rotina|routine)\b.*\b(ativar?|executar?|rodar?|acionar?)\b",
            r"\b(boa noite|bom dia)\b.*\b(rotina|modo)\b",
        ],
    ),
    rule(
        "check_device_status",
        0.82,
        &[
            r"\b(status|estado|temperatura|bateria|sensor)\b.*\b(dispositivo|luz|ar.condicionado|camera|sensor|tomada)\b",
            r"\b(como esta|verificar?)\b.*\b(dispositivo|sensor|camera|ar.condicionado)\b",
        ],
    ),
    // ── Sistema ──────────────────────────────────────────────────────────────
    rule(
        "execute_command",
        0.9,
        &[
            r"\b(executar?|rode|rodar?|comando)\b.*\b(shell|terminal|cmd|powershell|comando do sistema)\b",
            r"^(exec|sudo)\s+",
        ],
    ),
    rule(
        "run_script",
        0.86,
        &[
            r"\b(script|fluxo automatizado|automacao)\b.*\b(rodar?|executar?|correr?|run)\b",
            r"\b(rodar?|executar?|correr?)\b.*\b(script|fluxo)\b",
        ],
    ),
    rule(
        "network_diagnostics",
        0.84,
        &[
            r"\b(ping|latencia|dns|wi-?fi|rede|dispositivos conectados|velocidade da internet|diagnostico de rede)\b",
        ],
    ),
    rule(
        "system_monitoring",
        0.82,
        &[
            r"\b(cpu|memoria ram|memoria|disco|hardware|recursos|servicos|containers|desempenho do (pc|computador)|saude do (pc|sistema))\b",
            r"\b(saude|estado|desempenho|uso de (cpu|memoria|disco))\b.*\b(pc|computador|notebook|maquina|servidor|sistema)\b",
            r"\b(pc|computador|notebook|maquina|servidor)\b.*\b(saude|estado|desempenho|memoria|cpu|disco)\b",
        ],
    ),
    // ── Conectores: servidores MCP e Calmon Studio ───────────────────────────
    rule(
        "mcp_call_tool",
        0.92,
        &[
            r"^/mcp\s+",
            r"\b(usar?|use|chamar?|chame|executar?|execute|invocar?|invoke)\b.*\b(ferramenta|tool)\b.*\bmcp\b",
            r"\b(ferramenta|tool)\b.*\bmcp\b.*\b(executa|execute|chama|chame|usa|use)\b",
        ],
    ),
    rule(
        "mcp_add_server",
        0.92,
        &[
            r"\b(adicionar?|adicione|cadastrar?|cadastre|registrar?|registre|conectar?|conecte)\b.*\bservidor\s+mcp\b",
        ],
    ),
    rule(
        "mcp_approve",
        0.93,
        &[
            r"\b(aprova|aprovar|autoriza|autorizar|revoga|revogar|bloqueia|bloquear|libera|liberar)\b.*\b(servidor\s+mcp|mcp)\b",
        ],
    ),
    rule(
        "mcp_list_tools",
        0.9,
        &[
            r"\b(ferramentas|tools|capacidades)\b.*\bmcp\b",
            r"\bmcp\b.*\b(ferramentas|tools)\b",
            r"^/mcp$",
        ],
    ),
    rule(
        "mcp_status",
        0.9,
        &[
            r"\b(status|estado|saude|conexao|conectado|diagnostico|servidores)\b.*\bmcp\b",
            r"\bmcp\b.*\b(status|estado|conexao|servidores|funcionando|conectado)\b",
        ],
    ),
    rule(
        "studio_status",
        0.9,
        &[
            r"\b(status|estado|saude|conexao|conectado|funcionando)\b.*\b(calmon\s+)?studio\b",
            r"\b(calmon\s+)?studio\b.*\b(status|estado|conexao|conectado|funcionando|comandos|modulos)\b",
        ],
    ),
    rule(
        "debug_assistant",
        0.8,
        &[
            r"\b(erro|stack ?trace|exception|log|logs|falha|crash|debug|traceback)\b.*\b(analisar?|analise|corrigir?|resolver?|explicar?|ver|investigar?)\b",
            r"\b(analisar?|analise|corrigir?|resolver?|explicar?|investigar?)\b.*\b(erro|stack ?trace|exception|log|logs|falha|crash|debug|traceback)\b",
        ],
    ),
    with_excludes(
        rule(
            "code_helper",
            0.82,
            &[
                r"\b(gerar?|gerar|escrever?|escreva|criar?|crie|refatorar?|refatore|corrigir?|corrija|implementar?|implemente|explicar?)\b.*\b(codigo|funcao|classe|componente|script|snippet|algoritmo)\b",
                r"\b(codigo|funcao|classe|componente)\b.*\b(typescript|javascript|python|react|sql|java|c#|rust|go)\b",
            ],
        ),
        r"\b(executar?|rodar?)\b.*\b(script|comando)\b",
    ),
    // ── Meta / conversação (por último) ───────────────────────────────────────
    rule(
        "list_capabilities",
        0.92,
        &[
            r"\b(o que (voce )?(pode|consegue) fazer|capacidades|lista de (comandos|funcionalidades)|o que voce faz|seus recursos)\b",
        ],
    ),
    rule(
        "help",
        0.9,
        &[
            r"^(ajuda|help|socorro)\b",
            r"\b(como (usar|funciona) (voce|o assistente)|preciso de ajuda|me ajude a usar)\b",
            r"\b(comandos disponiveis|mostrar? ajuda)\b",
        ],
    ),
    rule(
        "undo",
        0.9,
        &[r"\b(desfazer|desfaz|reverter?|reverta|undo|voltar atras|desfazer a ultima acao)\b"],
    ),
    with_excludes(
        rule(
            "cancel",
            0.86,
            &[
                r"^(cancelar?|cancele|cancela)\b",
                r"\b(cancelar?|cancele)\b.*\b(execucao|operacao|acao|fluxo|comando|tarefa pendente)\b",
            ],
        ),
        r"\b(consulta|evento|reserva|alarme|lembrete|tarefa agendada)\b",
    ),
    rule(
        "stop",
        0.84,
        &[
            r"^(para|pare|parar|stop|silencio|silencia|chega)\b",
            r"\b(interromper?|interrompa|parar? (a )?(execucao|fala|audio|resposta))\b",
        ],
    ),
    rule(
        "farewell",
        0.88,
        &[
            r"^(tchau|ate mais|ate logo|adeus|falou|bye|encerrar|finalizar)\b",
            r"^boa noite$",
            r"\b(boa noite,? (calmon|jarvis)|pode encerrar|por hoje e so)\b",
        ],
    ),
    rule(
        "greeting",
        0.86,
        &[r"^(oi|ola|olá|bom dia|boa tarde|boa noite|e ai|eae|hey|salve|opa)\b"],
    ),
    rule(
        "small_talk",
        0.8,
        &[
            r"\b(como (voce )?esta|tudo bem|como vai|o que (voce )?(acha|pensa)|conte (uma )?piada|fale sobre voce|quem e voce)\b",
            r"^(obrigad[oa]|valeu|agradeco|muito obrigad[oa])\b",
        ],
    ),
];

/// Regra compilada do detector.
struct CompiledIntentRule {
    name: &'static str,
    confidence: f64,
    patterns: Vec<Regex>,
    requires: Option<Regex>,
    excludes: Option<Regex>,
}

/// Regras compiladas uma única vez (ordem preservada).
fn compiled_intent_rules() -> &'static [CompiledIntentRule] {
    static RULES: OnceLock<Vec<CompiledIntentRule>> = OnceLock::new();
    RULES
        .get_or_init(|| {
            INTENT_RULES
                .iter()
                .map(|rule| CompiledIntentRule {
                    name: rule.name,
                    confidence: rule.confidence,
                    patterns: rule
                        .patterns
                        .iter()
                        .filter_map(|pattern| Regex::new(pattern).ok())
                        .collect(),
                    requires: rule.requires.and_then(|pattern| Regex::new(pattern).ok()),
                    excludes: rule.excludes.and_then(|pattern| Regex::new(pattern).ok()),
                })
                .collect()
        })
        .as_slice()
}

/// Primeira regra que casa (`matchRules`), sem o índice de exemplos.
fn match_intent_rules(normalized: &str) -> Option<DetectedIntent> {
    for rule in compiled_intent_rules() {
        if let Some(requires) = &rule.requires {
            if !requires.is_match(normalized) {
                continue;
            }
        }
        if let Some(excludes) = &rule.excludes {
            if excludes.is_match(normalized) {
                continue;
            }
        }
        for pattern in &rule.patterns {
            if pattern.is_match(normalized) {
                return Some(DetectedIntent {
                    name: rule.name.to_owned(),
                    confidence: rule.confidence,
                    matched_by: pattern.as_str().to_owned(),
                });
            }
        }
    }
    None
}

/// `detectIntent` restrito à cadeia de regras.
fn detect_intent_rules(prompt: &str) -> Option<DetectedIntent> {
    let normalized = normalize_intent_text(prompt);
    if normalized.is_empty() {
        return None;
    }
    match_intent_rules(&normalized)
}

/// Monta o resultado de um desempate (`withName`): confiança 0.9 e
/// `matchedBy = priority:<motivo>`.
fn priority_intent(name: &str, reason: &str) -> DetectedIntent {
    DetectedIntent {
        name: name.to_owned(),
        confidence: 0.9,
        matched_by: format!("priority:{reason}"),
    }
}

/// `true` quando `!detected || detected.name` está na lista.
fn detected_is_any(detected: Option<&DetectedIntent>, names: &[&str]) -> bool {
    match detected {
        None => true,
        Some(detected) => names.contains(&detected.name.as_str()),
    }
}

/// `resolveAssistantIntent(prompt)` de `intentResolution.ts`.
///
/// Aplica os desempates de prioridade sobre o resultado das regras
/// (hardware > dispositivo > lista > ciclo de tarefa > resumo). O índice de
/// exemplos do catálogo JSON não é portado (diferença declarada no topo).
pub fn resolve_assistant_intent(prompt: &str) -> Option<DetectedIntent> {
    let detected = detect_intent_rules(prompt);
    let normalized = normalize_intent_text(prompt);
    if normalized.is_empty() {
        return detected;
    }

    if regex_matches!(INTENT_PRIORITY_HARDWARE, normalized)
        && detected_is_any(detected.as_ref(), &["get_weather", "check_device_status"])
    {
        return Some(priority_intent(
            "system_monitoring",
            "hardware-over-weather",
        ));
    }

    if regex_matches!(INTENT_PRIORITY_DEVICE, normalized)
        && regex_matches!(INTENT_PRIORITY_DEVICE_READING, normalized)
        && !regex_matches!(INTENT_PRIORITY_EXPLICIT_WEATHER, normalized)
        && detected_is_any(detected.as_ref(), &["get_weather"])
    {
        return Some(priority_intent(
            "check_device_status",
            "device-over-weather",
        ));
    }

    if regex_matches!(INTENT_PRIORITY_LIST_NOUNS, normalized)
        && !regex_matches!(INTENT_PRIORITY_TASK_LIFECYCLE, normalized)
        && detected_is_any(detected.as_ref(), &["manage_tasks", "todo_list"])
    {
        return Some(priority_intent("todo_list", "named-list"));
    }

    if regex_matches!(INTENT_PRIORITY_TASK_LIFECYCLE, normalized)
        && regex_matches!(INTENT_PRIORITY_TASK_WORD, normalized)
        && detected_is_any(detected.as_ref(), &["todo_list", "manage_tasks"])
    {
        return Some(priority_intent("manage_tasks", "task-lifecycle"));
    }

    if regex_matches!(INTENT_PRIORITY_SUMMARY_VERBS, normalized)
        && regex_matches!(INTENT_PRIORITY_MESSAGE_NOUNS, normalized)
        && detected_is_any(
            detected.as_ref(),
            &["read_notifications", "summarize_messages"],
        )
    {
        return Some(priority_intent("summarize_messages", "summary-verb"));
    }

    detected
}

// Padrões dos desempates de prioridade (`intentResolution.ts`).
const INTENT_PRIORITY_HARDWARE: &str = r"\b(cpu|processador|gpu|placa de video|ram|memoria ram|memoria do sistema|disco|ssd|hd|hardware|ventoinha|nucleos?|uso de (cpu|memoria|disco)|temperatura do (pc|computador|notebook|maquina|servidor))\b";
const INTENT_PRIORITY_DEVICE: &str = r"\b(dispositivo|luz|lampada|ar.condicionado|ar condicionado|tomada|cortina|sensor|camera|ventilador|televisao|tv)\b";
const INTENT_PRIORITY_DEVICE_READING: &str =
    r"\b(temperatura|status|estado|bateria|sensor|umidade)\b";
const INTENT_PRIORITY_EXPLICIT_WEATHER: &str = r"\b(clima|previsao do tempo|vai chover|vai fazer sol|como esta o tempo|tempo em|temperatura ambiente)\b";
const INTENT_PRIORITY_LIST_NOUNS: &str = r"\b(lista de compras|lista de tarefas|lista de pendencias|minha lista|na lista|da lista|a lista)\b";
const INTENT_PRIORITY_TASK_LIFECYCLE: &str =
    r"\b(concluir?|concluida|feita|finalizar?|prioridade|status|marcar como)\b";
const INTENT_PRIORITY_TASK_WORD: &str = r"\btarefas?\b";
const INTENT_PRIORITY_SUMMARY_VERBS: &str = r"\b(resum\w*|sintetiz\w*)\b";
const INTENT_PRIORITY_MESSAGE_NOUNS: &str =
    r"\b(mensagens|emails|e-mails|caixa de entrada|conversas|inbox)\b";

/// `isMaestroOwnedIntent(prompt)`: o prompt casa uma intenção do Maestro.
pub fn is_maestro_owned_intent(prompt: &str) -> bool {
    resolve_assistant_intent(prompt)
        .map(|detected| MAESTRO_OWNED_INTENTS.contains(&detected.name.as_str()))
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Helpers compartilhados
// ---------------------------------------------------------------------------

/// `String.prototype.trim` do ECMAScript.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `Math.round` do ECMAScript: metade para +∞ (`floor(x + 0.5)`).
fn js_round(value: f64) -> f64 {
    if !value.is_finite() || value == 0.0 {
        return value;
    }
    (value + 0.5).floor()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::turn_context::Mascot;

    /// Agente de teste com os campos usados pela orquestração.
    fn agent(role: &str, name: &str, proper: &str, handle: &str) -> TurnAgent {
        TurnAgent {
            role: role.to_owned(),
            name: name.to_owned(),
            proper_name: proper.to_owned(),
            handle: handle.to_owned(),
            category: "test".to_owned(),
            mission: "missão de teste".to_owned(),
            preferred_model: "auto".to_owned(),
            routing_policy: "auto_hybrid".to_owned(),
            autonomy_level: "ask_approval".to_owned(),
            is_read_only: false,
            strict_focus: false,
            strict_topic: String::new(),
            delegation_targets: Vec::new(),
            allowed_tools: Vec::new(),
            system_prompt: String::new(),
            mascot: Mascot {
                id: "m".to_owned(),
                color: "#000000".to_owned(),
                accessory: String::new(),
                mood: "idle".to_owned(),
            },
            version: 1,
            updated_at: String::new(),
        }
    }

    /// Catálogo de teste na ordem típica do seed.
    fn catalog() -> Vec<TurnAgent> {
        vec![
            agent(
                "calmon_master",
                "Maestro Orquestrador",
                "Maestro",
                "@maestro",
            ),
            agent(
                "software_architect",
                "Arquiteto de Software",
                "Vega",
                "@vega",
            ),
            agent(
                "sentinel_security",
                "Segurança & Auditoria",
                "Kira",
                "@kira",
            ),
            agent("ux_ui_designer", "Designer UX/UI", "Lia", "@lia"),
            agent("research_analyst", "Pesquisa & Análise", "Atlas", "@atlas"),
            agent(
                "presentation_creator",
                "Slides & Apresentações",
                "Dante",
                "@dante",
            ),
            agent("english_tutor", "Professora de Inglês", "Clara", "@clara"),
        ]
    }

    fn ref_roles(agents: &[OrchestratorAgentRef]) -> Vec<&str> {
        agents.iter().map(|agent| agent.role.as_str()).collect()
    }

    fn plan(prompt: &str, options: &PlanMultiAgentOptions) -> MultiAgentPlan {
        plan_multi_agent_execution(prompt, &catalog(), DEFAULT_ASSISTANT_NAME, options)
    }

    // ── Planos ──────────────────────────────────────────────────────────────

    #[test]
    fn plano_single_usa_o_maestro_como_especialista_ativo() {
        let plan = plan("oi, tudo bem?", &PlanMultiAgentOptions::default());
        assert_eq!(plan.mode, OrchestrationMode::Single);
        assert_eq!(ref_roles(&plan.invoked_agents), vec!["calmon_master"]);
        assert_eq!(plan.steps, vec!["Especialista ativo: Maestro".to_owned()]);
        assert_eq!(plan.summary, "Execução direta · Maestro");
        assert!(!plan.enable_web_search);
        assert_eq!(plan.deliverable, None);
    }

    #[test]
    fn plano_single_com_entregavel_adiciona_passo_de_compilacao() {
        let plan = plan("gere um banner em png", &PlanMultiAgentOptions::default());
        assert_eq!(plan.mode, OrchestrationMode::Single);
        assert_eq!(plan.deliverable, Some(DeliverableKind::Png));
        assert_eq!(
            plan.steps,
            vec![
                "Especialista ativo: Maestro".to_owned(),
                "Compilação de artefato .png pronto para download".to_owned(),
            ]
        );
    }

    #[test]
    fn plano_handoff_de_sessao_dedicada() {
        let catalog = catalog();
        let active = resolve_session_agent("agent_software_architect", &catalog)
            .expect("sessão dedicada resolve o dono");
        assert_eq!(active.role, "software_architect");
        assert_eq!(
            resolve_session_agent("agent-software_architect", &catalog),
            Some(active.clone())
        );
        assert_eq!(resolve_session_agent("chat_123", &catalog), None);
        assert_eq!(resolve_session_agent("agent_inexistente", &catalog), None);

        let options = PlanMultiAgentOptions {
            active_agent: Some(active.clone()),
            maestro_owned_intent: false,
        };
        let simple = plan("organize o backlog do projeto", &options);
        assert_eq!(simple.mode, OrchestrationMode::Single);
        assert_eq!(simple.invoked_agents, vec![active.clone()]);
        assert_eq!(simple.summary, "Execução direta · Vega");

        // Intenção que pertence ao Maestro mantém o Maestro como secundário.
        let owned = plan(
            "qual a previsão do tempo?",
            &PlanMultiAgentOptions {
                active_agent: Some(active.clone()),
                maestro_owned_intent: true,
            },
        );
        assert_eq!(owned.invoked_agents[0], active);
        assert_eq!(owned.invoked_agents[1].role, "calmon_master");
    }

    #[test]
    fn limite_padrao_permite_mais_de_tres_especialistas_secundarios() {
        let plan = plan(
            "@vega @kira @lia @atlas @dante avaliem o projeto",
            &PlanMultiAgentOptions::default(),
        );
        let secondary = select_secondary_agents(
            &plan,
            "calmon_master",
            DEFAULT_SECONDARY_AGENT_LIMIT,
        );
        assert_eq!(secondary.len(), 5);
        assert!(DEFAULT_SECONDARY_AGENT_LIMIT > 3);
        assert_eq!(
            ref_roles(&secondary),
            vec![
                "software_architect",
                "sentinel_security",
                "ux_ui_designer",
                "research_analyst",
                "presentation_creator",
            ]
        );
    }

    #[test]
    fn plano_handoff_citado_mantem_o_dono_primario() {
        let catalog = catalog();
        let active = resolve_session_agent("agent_software_architect", &catalog).expect("dono");
        let plan = plan_multi_agent_execution(
            "@kira revise a arquitetura",
            &catalog,
            DEFAULT_ASSISTANT_NAME,
            &PlanMultiAgentOptions {
                active_agent: Some(active),
                maestro_owned_intent: false,
            },
        );
        assert_eq!(plan.mode, OrchestrationMode::Sequential);
        assert_eq!(
            ref_roles(&plan.invoked_agents),
            vec!["software_architect", "sentinel_security"]
        );
    }

    #[test]
    fn plano_roundtable_convooca_tres_especialistas() {
        let plan = plan(
            "modo conselho: debatam a arquitetura do app",
            &PlanMultiAgentOptions::default(),
        );
        assert_eq!(plan.mode, OrchestrationMode::Roundtable);
        assert_eq!(
            ref_roles(&plan.invoked_agents),
            vec!["software_architect", "sentinel_security", "ux_ui_designer"]
        );
        assert_eq!(plan.summary, "Mesa Redonda (3 especialistas)");
        assert_eq!(
            plan.steps[0],
            "Calmon IA convocou Mesa Redonda com: Vega, Kira, Lia"
        );
        assert!(plan.steps[1].starts_with("Rodada 1: parecer especializado de Vega"));
        assert!(plan
            .steps
            .last()
            .expect("último passo")
            .contains("Veredito consolidado por Calmon IA"));
    }

    #[test]
    fn plano_roundtable_com_dono_abre_a_mesa_e_limita_a_tres() {
        let catalog = catalog();
        let active = resolve_session_agent("agent_english_tutor", &catalog).expect("dono");
        let plan = plan_multi_agent_execution(
            "mesa redonda sobre idiomas",
            &catalog,
            DEFAULT_ASSISTANT_NAME,
            &PlanMultiAgentOptions {
                active_agent: Some(active),
                maestro_owned_intent: false,
            },
        );
        assert_eq!(plan.mode, OrchestrationMode::Roundtable);
        assert_eq!(plan.invoked_agents.len(), 3);
        assert_eq!(plan.invoked_agents[0].role, "english_tutor");
    }

    #[test]
    fn plano_deep_research_habilita_busca_web() {
        let plan = plan(
            "faça uma pesquisa profunda sobre Rust",
            &PlanMultiAgentOptions::default(),
        );
        assert_eq!(plan.mode, OrchestrationMode::DeepResearch);
        assert_eq!(ref_roles(&plan.invoked_agents), vec!["research_analyst"]);
        assert!(plan.enable_web_search);
        assert_eq!(plan.summary, "Deep Research multi-etapas com fontes");
        assert_eq!(
            plan.steps,
            vec![
                "Decomposição da pesquisa em 3 frentes investigativas".to_owned(),
                "Varredura web verificada com citações (Atlas)".to_owned(),
                "Síntese estruturada e destilação automática no Segundo Cérebro".to_owned(),
            ]
        );
    }

    #[test]
    fn plano_deep_research_com_dono() {
        let catalog = catalog();
        let active = resolve_session_agent("agent_english_tutor", &catalog).expect("dono");
        let options = PlanMultiAgentOptions {
            active_agent: Some(active),
            maestro_owned_intent: false,
        };

        let with_research = plan_multi_agent_execution(
            "investigação completa sobre métodos de estudo",
            &catalog,
            DEFAULT_ASSISTANT_NAME,
            &options,
        );
        assert_eq!(with_research.mode, OrchestrationMode::DeepResearch);
        assert_eq!(
            ref_roles(&with_research.invoked_agents),
            vec!["english_tutor", "research_analyst"]
        );

        // Sem `research_analyst` no catálogo, o dono vem com o Maestro.
        let without_research: Vec<TurnAgent> = catalog
            .into_iter()
            .filter(|agent| agent.role != "research_analyst")
            .collect();
        let fallback = plan_multi_agent_execution(
            "investigação completa sobre métodos de estudo",
            &without_research,
            DEFAULT_ASSISTANT_NAME,
            &options,
        );
        assert_eq!(fallback.mode, OrchestrationMode::DeepResearch);
        assert_eq!(
            ref_roles(&fallback.invoked_agents),
            vec!["english_tutor", "calmon_master"]
        );
    }

    #[test]
    fn plano_sequencial_e_paralelo_por_multiplos_handles() {
        let sequential = plan(
            "@vega @kira @dante organizem o relatório",
            &PlanMultiAgentOptions::default(),
        );
        assert_eq!(sequential.mode, OrchestrationMode::Sequential);
        assert_eq!(
            ref_roles(&sequential.invoked_agents),
            vec![
                "software_architect",
                "sentinel_security",
                "presentation_creator"
            ]
        );
        assert_eq!(
            sequential.summary,
            "Multi-Orquestração Sequencial (Vega, Kira, Dante)"
        );
        assert_eq!(
            sequential.steps[0],
            "Encadeamento sequencial coordenado por Calmon IA: Vega, Kira, Dante"
        );
        assert_eq!(sequential.steps[1], "Etapa 1: Vega (Arquiteto de Software)");

        let parallel = plan(
            "@vega @kira façam em paralelo",
            &PlanMultiAgentOptions::default(),
        );
        assert_eq!(parallel.mode, OrchestrationMode::Parallel);
        assert_eq!(parallel.summary, "Multi-Orquestração Paralela (Vega, Kira)");
        assert!(parallel.steps[0].starts_with("Execução paralela acionada por Calmon IA"));
    }

    // ── Catálogo de agentes ────────────────────────────────────────────────

    #[test]
    fn papeis_de_maestro() {
        assert!(is_master_agent_role(Some("calmon_master")));
        assert!(is_master_agent_role(Some("jarvis_master")));
        assert!(is_master_agent_role(Some("maestro")));
        assert!(!is_master_agent_role(Some("software_architect")));
        assert!(!is_master_agent_role(Some("")));
        assert!(!is_master_agent_role(None));
    }

    #[test]
    fn resolve_master_agent_usa_o_catalogo_ou_o_embutido() {
        let catalog = catalog();
        let master = resolve_master_agent(&catalog, DEFAULT_ASSISTANT_NAME);
        assert_eq!(master.role, "calmon_master");
        assert_eq!(master.name, "Maestro Orquestrador");

        // `jarvis_master` de estados persistidos antigos também é Maestro.
        let legacy = vec![agent("jarvis_master", "Jarvis", "Jarvis", "@jarvis")];
        assert_eq!(
            resolve_master_agent(&legacy, DEFAULT_ASSISTANT_NAME).role,
            "jarvis_master"
        );

        let embedded = resolve_master_agent(&[], DEFAULT_ASSISTANT_NAME);
        assert_eq!(embedded.role, "calmon_master");
        assert_eq!(embedded.name, "Calmon IA Maestro");
        assert_eq!(embedded.proper_name.as_deref(), Some("Calmon IA"));
        assert_eq!(embedded.handle.as_deref(), Some("@calmon ia"));
        assert_eq!(embedded.category, None);
        assert_eq!(embedded.mission, None);
    }

    #[test]
    fn detecta_agentes_invocados_por_handle_nome_e_intencao() {
        let catalog = catalog();

        // A ordem é a do catálogo, não a do prompt.
        assert_eq!(
            ref_roles(&detect_invoked_agents("@atlas @kira", &catalog)),
            vec!["sentinel_security", "research_analyst"]
        );
        // Deduplicação por papel.
        assert_eq!(
            ref_roles(&detect_invoked_agents("@atlas e Atlas de novo", &catalog)),
            vec!["research_analyst"]
        );
        // Nome próprio exige 3+ unidades (o handle não tem esse mínimo).
        let short = vec![agent("short", "Curto", "Li", "@curto")];
        assert!(detect_invoked_agents("Li isso", &short).is_empty());
        // O Maestro é pulado na varredura explícita.
        assert!(detect_invoked_agents("@maestro, tudo bem?", &catalog).is_empty());
        // Intenção natural.
        assert_eq!(
            ref_roles(&detect_invoked_agents(
                "preciso de ajuda com phishing",
                &catalog
            )),
            vec!["sentinel_security"]
        );
        assert_eq!(
            ref_roles(&detect_invoked_agents("quero treinar inglês", &catalog)),
            vec!["english_tutor"]
        );
        assert_eq!(
            ref_roles(&detect_invoked_agents(
                "faça uma pesquisa profunda",
                &catalog
            )),
            vec!["research_analyst"]
        );
        // O `find` de slides escolhe o primeiro do catálogo que casa.
        assert_eq!(
            ref_roles(&detect_invoked_agents("faça slides", &catalog)),
            vec!["ux_ui_designer"]
        );
        let without_ux: Vec<TurnAgent> = catalog
            .into_iter()
            .filter(|agent| agent.role != "ux_ui_designer")
            .collect();
        assert_eq!(
            ref_roles(&detect_invoked_agents("faça slides", &without_ux)),
            vec!["presentation_creator"]
        );
    }

    #[test]
    fn detecta_agente_invocado_por_handle_nome_e_sessao() {
        let catalog = catalog();
        assert_eq!(
            detect_invoked_agent("fala com @kira", None, &catalog).map(|agent| agent.role),
            Some("sentinel_security".to_owned())
        );
        // Handle: substring case-insensitive, sem fronteira.
        assert_eq!(
            detect_invoked_agent("fala com @KIRA", None, &catalog).map(|agent| agent.role),
            Some("sentinel_security".to_owned())
        );
        assert_eq!(
            detect_invoked_agent("chama o Atlas", None, &catalog).map(|agent| agent.role),
            Some("research_analyst".to_owned())
        );
        assert_eq!(
            detect_invoked_agent("qualquer coisa", Some("agent_english_tutor"), &catalog)
                .map(|agent| agent.role),
            Some("english_tutor".to_owned())
        );
        assert_eq!(
            detect_invoked_agent("qualquer coisa", Some("agent-english_tutor"), &catalog)
                .map(|agent| agent.role),
            Some("english_tutor".to_owned())
        );
        // Fallback: Maestro, nunca o primeiro especialista.
        assert_eq!(
            detect_invoked_agent("qualquer coisa", None, &catalog).map(|agent| agent.role),
            Some("calmon_master".to_owned())
        );
        // Catálogo sem Maestro cai no primeiro.
        let no_master: Vec<TurnAgent> = catalog
            .into_iter()
            .filter(|agent| !is_master_agent_role(Some(&agent.role)))
            .collect();
        assert_eq!(
            detect_invoked_agent("qualquer coisa", None, &no_master).map(|agent| agent.role),
            Some("software_architect".to_owned())
        );
        assert_eq!(detect_invoked_agent("qualquer coisa", None, &[]), None);
    }

    #[test]
    fn secundarios_excluem_o_primario_e_respeitam_o_limite() {
        let plan = plan(
            "@vega @kira @dante @atlas relatório completo",
            &PlanMultiAgentOptions::default(),
        );
        // Ordem do catálogo: vega, kira, atlas, dante.
        let secondary =
            select_secondary_agents(&plan, "software_architect", DEFAULT_SECONDARY_AGENT_LIMIT);
        assert_eq!(
            ref_roles(&secondary),
            vec![
                "sentinel_security",
                "research_analyst",
                "presentation_creator"
            ]
        );

        let limited = select_secondary_agents(&plan, "sentinel_security", 1);
        assert_eq!(ref_roles(&limited), vec!["software_architect"]);
        assert!(select_secondary_agents(&plan, "software_architect", 0).is_empty());
    }

    // ── Entregável e mídia ────────────────────────────────────────────────

    #[test]
    fn entregaveis_e_midia_natural() {
        assert_eq!(
            detect_deliverable_kind("monte um deck de slides"),
            Some(DeliverableKind::Pptx)
        );
        assert_eq!(
            detect_deliverable_kind("faça um relatório em pdf"),
            Some(DeliverableKind::Pdf)
        );
        assert_eq!(
            detect_deliverable_kind("gere um banner em png"),
            Some(DeliverableKind::Png)
        );
        assert_eq!(detect_deliverable_kind("converse comigo"), None);

        assert_eq!(
            detect_natural_media_intent("gere um vídeo sobre gatos"),
            Some(NaturalMediaIntent::Video)
        );
        assert_eq!(
            detect_natural_media_intent("vídeo sobre o mar"),
            Some(NaturalMediaIntent::Video)
        );
        assert_eq!(
            detect_natural_media_intent("crie uma planilha de gastos"),
            Some(NaturalMediaIntent::Spreadsheet)
        );
        assert_eq!(
            detect_natural_media_intent("gere uma imagem de pôster"),
            Some(NaturalMediaIntent::Image)
        );
        assert_eq!(detect_natural_media_intent("olá"), None);
    }

    // ── Orçamento ─────────────────────────────────────────────────────────

    #[test]
    fn orcamento_consome_exaure_e_avisa() {
        let mut budget = IterationBudget::new(IterationBudgetOptions {
            max_steps: Some(3),
            warn_at: Some(vec![0.7]),
            ..IterationBudgetOptions::default()
        });
        assert!(budget.consume(2));
        assert_eq!(budget.usage_ratio(), 2.0 / 3.0);
        assert!(budget.warnings().is_empty());

        assert!(budget.consume(1));
        assert!(budget.exhausted());
        assert_eq!(
            budget.warnings(),
            vec![
                "AVISO DE CONVERGÊNCIA (70% do orçamento): priorize concluir a tarefa atual, evite novas investigações exploratórias e entregue a melhor resposta possível com as evidências já obtidas.".to_owned(),
                "ORÇAMENTO ESGOTADO: não inicie novos passos ou delegações. Sintetize imediatamente o resultado final e declare o que ficou pendente.".to_owned(),
            ]
        );
        // O limiar sai uma vez; o aviso de esgotamento se repete a cada chamada.
        assert_eq!(
            budget.warnings(),
            vec!["ORÇAMENTO ESGOTADO: não inicie novos passos ou delegações. Sintetize imediatamente o resultado final e declare o que ficou pendente.".to_owned()]
        );
    }

    #[test]
    fn orcamento_estoura_no_teto_e_consume_zero_sempre_passa() {
        let mut budget = IterationBudget::new(IterationBudgetOptions {
            max_steps: Some(2),
            ..IterationBudgetOptions::default()
        });
        assert!(!budget.consume(5));
        assert_eq!(budget.steps_used(), 2);
        assert!(budget.exhausted());
        // Como no Node, `consume(0)` devolve `true` mesmo esgotado.
        assert!(budget.consume(0));
        assert!(budget.consume(-3));
        assert_eq!(budget.remaining(), 0);
    }

    #[test]
    fn orcamento_de_tokens_avisa_e_bloqueia_delegacao() {
        let mut budget = IterationBudget::new(IterationBudgetOptions {
            max_steps: Some(5),
            max_tokens: Some(10),
            warn_at: Some(vec![0.5]),
            ..IterationBudgetOptions::default()
        });
        assert!(budget.consume_tokens(4));
        assert!(budget.warnings().is_empty());
        assert!(!budget.consume_tokens(7));
        assert_eq!(budget.snapshot().tokens_used, 10);
        assert!(budget.tokens_exhausted());
        assert!(!budget.enter_delegation());

        let warnings = budget.warnings();
        assert_eq!(warnings.len(), 2);
        assert!(warnings[0].starts_with("AVISO DE TOKENS (50% do teto estimado)"));
        assert!(warnings[1].starts_with("TETO DE TOKENS ESTIMADO ESGOTADO"));
    }

    #[test]
    fn orcamento_de_delegacao_respeita_profundidade() {
        let mut budget = IterationBudget::new(IterationBudgetOptions {
            max_steps: Some(4),
            max_delegation_depth: Some(1),
            ..IterationBudgetOptions::default()
        });
        assert!(budget.enter_delegation());
        assert_eq!(budget.steps_used(), 1);
        assert!(!budget.enter_delegation());
        budget.exit_delegation();
        assert_eq!(budget.snapshot().delegation_depth, 0);
        assert!(budget.enter_delegation());
        assert_eq!(budget.snapshot().delegation_depth, 1);
        budget.exit_delegation();
        budget.exit_delegation();
        assert_eq!(budget.snapshot().delegation_depth, 0);
    }

    #[test]
    fn orcamento_snapshot_tem_os_campos_do_node() {
        let mut budget = IterationBudget::new(IterationBudgetOptions {
            max_steps: Some(3),
            max_delegation_depth: Some(1),
            max_tokens: Some(100),
            ..IterationBudgetOptions::default()
        });
        assert!(budget.consume(2));
        let snapshot = budget.snapshot();
        assert_eq!(snapshot.used, 2);
        assert_eq!(snapshot.max, 3);
        assert_eq!(snapshot.remaining, 1);
        assert_eq!(snapshot.usage_percent, 67);
        assert_eq!(snapshot.delegation_depth, 0);
        assert_eq!(snapshot.max_delegation_depth, 1);
        assert!(!snapshot.exhausted);
        assert_eq!(snapshot.tokens_used, 0);
        assert_eq!(snapshot.max_tokens, 100);
        assert_eq!(snapshot.token_usage_percent, 0);
        assert!(!snapshot.token_exhausted);

        let json = serde_json::to_value(&snapshot).expect("snapshot serializável");
        assert_eq!(json["usagePercent"], 67);
        assert_eq!(json["maxDelegationDepth"], 1);
        assert_eq!(json["tokenUsagePercent"], 0);
        assert_eq!(json["tokenExhausted"], false);
    }

    // ── Recitação de progresso ────────────────────────────────────────────

    #[test]
    fn recitacao_de_progresso_respeita_os_limites() {
        assert_eq!(
            build_progress_recitation(ProgressRecitationInput {
                objective: "   ".to_owned(),
                ..ProgressRecitationInput::default()
            }),
            ""
        );

        let text = build_progress_recitation(ProgressRecitationInput {
            objective: "Portar orquestração".to_owned(),
            completed: (0..7).map(|index| format!("c{index}")).collect(),
            remaining: (0..8).map(|index| format!("r{index}")).collect(),
            budget_usage_percent: Some(42.4),
        });
        assert!(text.starts_with("RECITAÇÃO DE PROGRESSO"));
        assert!(text.contains("Objetivo atual: Portar orquestração"));
        // Últimos 6 concluídos.
        assert!(text.contains("Concluído: c1 | c2 | c3 | c4 | c5 | c6"));
        // Primeiros 6 pendentes.
        assert!(text.contains("Pendente: r0 | r1 | r2 | r3 | r4 | r5"));
        assert!(text.contains("Orçamento de execução utilizado: 42%."));
        assert!(text.ends_with("finalize com a resposta pedida."));

        // Percentual não finito não entra.
        let without_usage = build_progress_recitation(ProgressRecitationInput {
            objective: "x".to_owned(),
            budget_usage_percent: Some(f64::INFINITY),
            ..ProgressRecitationInput::default()
        });
        assert!(!without_usage.contains("Orçamento"));
    }

    // ── Busca web ─────────────────────────────────────────────────────────

    #[test]
    fn busca_web_explicita_vence_o_padrao() {
        assert!(should_enable_web_search("preciso de ajuda", Some(true)));
        assert!(!should_enable_web_search(
            "pesquise o preço do dólar",
            Some(false)
        ));
        assert!(should_enable_web_search("qual a cotação do dólar", None));
        assert!(should_enable_web_search("NOTÍCIA urgente", None));
        assert!(should_enable_web_search("notícia de hoje", None));
        assert!(should_enable_web_search("quem ganhou o jogo", None));
        assert!(!should_enable_web_search("bom dia", None));
    }

    // ── Intenções do Maestro ──────────────────────────────────────────────

    #[test]
    fn todas_as_regras_compilam() {
        // A lista tem as 94 regras do RULES do Node.
        assert_eq!(INTENT_RULES.len(), 94);
        for rule in INTENT_RULES {
            for pattern in rule.patterns {
                assert!(
                    Regex::new(pattern).is_ok(),
                    "padrão inválido em {}: {pattern}",
                    rule.name
                );
            }
            if let Some(pattern) = rule.requires {
                assert!(Regex::new(pattern).is_ok(), "requires inválido: {pattern}");
            }
            if let Some(pattern) = rule.excludes {
                assert!(Regex::new(pattern).is_ok(), "excludes inválido: {pattern}");
            }
        }
        let compiled = compiled_intent_rules();
        assert_eq!(compiled.len(), INTENT_RULES.len());
        for (compiled, source) in compiled.iter().zip(INTENT_RULES) {
            assert_eq!(compiled.name, source.name);
            assert_eq!(compiled.patterns.len(), source.patterns.len());
        }
        for pattern in [
            INTENT_PRIORITY_HARDWARE,
            INTENT_PRIORITY_DEVICE,
            INTENT_PRIORITY_DEVICE_READING,
            INTENT_PRIORITY_EXPLICIT_WEATHER,
            INTENT_PRIORITY_LIST_NOUNS,
            INTENT_PRIORITY_TASK_LIFECYCLE,
            INTENT_PRIORITY_TASK_WORD,
            INTENT_PRIORITY_SUMMARY_VERBS,
            INTENT_PRIORITY_MESSAGE_NOUNS,
        ] {
            assert!(Regex::new(pattern).is_ok(), "padrão inválido: {pattern}");
        }
    }

    #[test]
    fn intencao_do_maestro_reconhece_as_onze_regras() {
        assert!(is_maestro_owned_intent("qual a previsão do tempo?"));
        assert!(is_maestro_owned_intent("quais as notícias de hoje"));
        assert!(is_maestro_owned_intent("toque uma música"));
        assert!(is_maestro_owned_intent("aumenta o volume do som"));
        assert!(is_maestro_owned_intent("identificar música do ambiente"));
        assert!(is_maestro_owned_intent("quanto é 15% de 200"));
        assert!(is_maestro_owned_intent("converta 10 km em milhas"));
        assert!(is_maestro_owned_intent("ligar a luz da sala"));
        assert!(is_maestro_owned_intent("qual o status do dispositivo"));
        assert!(is_maestro_owned_intent("rotina da noite, ativar"));
        assert!(is_maestro_owned_intent("ativar cena cinema"));

        // Desempate do intentResolution: dispositivo vence clima.
        assert!(is_maestro_owned_intent("temperatura do ar condicionado"));
    }

    #[test]
    fn intencao_do_maestro_rejeita_especialistas() {
        assert!(!is_maestro_owned_intent("crie uma lista de compras"));
        assert!(!is_maestro_owned_intent("qual a cotação do dólar"));
        assert!(!is_maestro_owned_intent("me conta uma piada"));
        assert!(!is_maestro_owned_intent("status da cpu"));
        assert!(!is_maestro_owned_intent("envie um email para a equipe"));
        assert!(!is_maestro_owned_intent(""));
    }

    #[test]
    fn desempates_de_prioridade_do_intent_resolution() {
        assert_eq!(
            resolve_assistant_intent("resuma minhas mensagens").map(|intent| intent.name),
            Some("summarize_messages".to_owned())
        );
        assert_eq!(
            resolve_assistant_intent("temperatura da cpu").map(|intent| intent.name),
            Some("system_monitoring".to_owned())
        );
        assert_eq!(
            resolve_assistant_intent("concluir tarefa antiga").map(|intent| intent.name),
            Some("manage_tasks".to_owned())
        );
        assert_eq!(resolve_assistant_intent(""), None);
    }

    // ── Serialização (SSE) ───────────────────────────────────────────────

    #[test]
    fn plano_serializa_com_os_nomes_do_node() {
        let plan = plan("oi", &PlanMultiAgentOptions::default());
        let json = serde_json::to_value(&plan).expect("plano serializável");
        let object = json.as_object().expect("objeto");
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "deliverable",
                "enable_web_search",
                "invoked_agents",
                "mode",
                "steps",
                "summary"
            ]
        );
        assert_eq!(json["mode"], "single");
        assert_eq!(json["deliverable"], serde_json::Value::Null);
        assert_eq!(json["enable_web_search"], false);

        let agent = &json["invoked_agents"][0];
        assert_eq!(agent["role"], "calmon_master");
        assert_eq!(agent["proper_name"], "Maestro");
        assert_eq!(agent["handle"], "@maestro");
        assert_eq!(agent["category"], "test");
        assert_eq!(agent["mission"], "missão de teste");
    }

    #[test]
    fn maestro_embutido_serializa_os_campos_do_node() {
        let plan = plan_multi_agent_execution(
            "oi",
            &[],
            DEFAULT_ASSISTANT_NAME,
            &PlanMultiAgentOptions::default(),
        );
        let json = serde_json::to_value(&plan).expect("plano serializável");
        let agent = &json["invoked_agents"][0];
        assert_eq!(agent["role"], "calmon_master");
        assert_eq!(agent["name"], "Calmon IA Maestro");
        assert_eq!(agent["proper_name"], "Calmon IA");
        assert_eq!(agent["handle"], "@calmon ia");
        // Campos `undefined` do Node somem do JSON.
        assert!(agent.get("category").is_none());
        assert!(agent.get("mission").is_none());
    }
}
