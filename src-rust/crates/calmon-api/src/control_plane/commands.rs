//! Motor de comandos do assistente (fatia 3f do ADR-017).
//!
//! Porte de `server/control-plane/commandRegistry.ts`: normaliza a fala,
//! casa cada frase contra a tabela de 45 comandos, pontua a confiança,
//! desambigua e monta os argumentos da capacidade. As rotas
//! `POST /control-plane/commands/resolve` e `.../execute` usam este módulo.
//!
//! # Contrato
//!
//! - [`normalize_utterance`] reproduz `toLowerCase().normalize('NFD')` +
//!   remoção de marcas combinantes + limpeza de pontuação e espaços.
//!   A decomposição NFD é reproduzida por uma tabela de acentos latinos
//!   (diferença declarada para escritas cuja decomposição não está na tabela).
//! - Os padrões JS (`(?<nome>...)`) são compilados como regex do Rust
//!   (`(?P<nome>...)`) uma única vez em cache imutável. `\d`/`\s` do Rust são
//!   Unicode (o `\d` do JS é ASCII) — diferença só para dígitos não-ASCII.
//! - `buildArgs` viram funções `fn` (nenhuma captura estado); o catálogo de
//!   agentes e os refs "latest" entram por parâmetro, sem estado global.
//! - O objeto `command` devolvido nas respostas espelha o JSON do Node:
//!   `patterns` serializa como uma lista de objetos vazios (RegExp não tem
//!   representação JSON), `buildArgs` não aparece e campos opcionais só
//!   existem quando definidos.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::control_plane::domains::text::slice_utf16;

/// Grupos nomeados capturados por um padrão (valores trimados, vazio se
/// ausentes, como `extractGroups` no Node).
pub type Groups = BTreeMap<String, String>;

/// Catálogo de agentes visível ao motor (o `serverState.agentsList` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentRef {
    pub role: String,
    pub name: String,
    pub proper_name: String,
    pub handle: String,
}

/// Dependências externas dos `buildArgs`.
#[derive(Debug, Clone, Copy, Default)]
pub struct ArgsContext<'a> {
    /// Agentes instalados (`agents.pause`/`resume` dependem disso).
    pub agents: &'a [AgentRef],
}

/// Slot declarado de um comando (metadado do help).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CommandSlot {
    pub name: &'static str,
    pub description: &'static str,
    pub required: bool,
}

/// Assinatura de `buildArgs` no Node `(groups, raw)`, com o contexto extra.
pub type BuildArgs = fn(&Groups, &str, &ArgsContext<'_>) -> Value;

/// Definição de comando (mesma forma de `CommandDefinition` no Node).
#[derive(Debug, Clone, Copy)]
pub struct CommandDefinition {
    pub id: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    /// String vazia quando o comando é tratado localmente (Node usa `''`).
    pub capability_id: &'static str,
    pub examples: &'static [&'static str],
    pub patterns: &'static [&'static str],
    pub slots: &'static [CommandSlot],
    pub build_args: Option<BuildArgs>,
    pub universal: bool,
}

impl CommandDefinition {
    /// Projeção JSON do Node (`JSON.stringify` da definição).
    fn to_json(self) -> Value {
        let mut map = Map::new();
        map.insert("id".to_owned(), json!(self.id));
        map.insert("title".to_owned(), json!(self.title));
        map.insert("description".to_owned(), json!(self.description));
        map.insert("capabilityId".to_owned(), json!(self.capability_id));
        map.insert("examples".to_owned(), json!(self.examples));
        // RegExp vira `{}` no JSON.stringify do JS.
        map.insert(
            "patterns".to_owned(),
            Value::Array(vec![json!({}); self.patterns.len()]),
        );
        if !self.slots.is_empty() {
            let slots = self
                .slots
                .iter()
                .map(|slot| {
                    let mut map = Map::new();
                    map.insert("name".to_owned(), json!(slot.name));
                    map.insert("description".to_owned(), json!(slot.description));
                    if slot.required {
                        map.insert("required".to_owned(), json!(true));
                    }
                    Value::Object(map)
                })
                .collect();
            map.insert("slots".to_owned(), Value::Array(slots));
        }
        if self.universal {
            map.insert("universal".to_owned(), json!(true));
        }
        Value::Object(map)
    }
}

/// Desambiguação oferecida ao usuário.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Disambiguation {
    pub question_pt: String,
    pub options: Vec<String>,
}

impl Disambiguation {
    fn to_json(&self) -> Value {
        json!({ "questionPt": self.question_pt, "options": self.options })
    }
}

/// Resultado de um casamento (`CommandMatch` do Node).
#[derive(Debug, Clone)]
pub struct CommandMatch {
    pub command: &'static CommandDefinition,
    pub confidence: f64,
    pub args: Value,
    pub matched_text: String,
    pub needs_disambiguation: bool,
    pub disambiguation: Option<Disambiguation>,
}

impl CommandMatch {
    /// Projeção JSON da resposta das rotas.
    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("command".to_owned(), self.command.to_json());
        map.insert("confidence".to_owned(), json!(self.confidence));
        map.insert("args".to_owned(), self.args.clone());
        map.insert("matchedText".to_owned(), json!(self.matched_text));
        map.insert(
            "needsDisambiguation".to_owned(),
            json!(self.needs_disambiguation),
        );
        if let Some(disambiguation) = &self.disambiguation {
            map.insert("disambiguation".to_owned(), disambiguation.to_json());
        }
        Value::Object(map)
    }
}

// ---------------------------------------------------------------------------
// Normalização e aliases
// ---------------------------------------------------------------------------

/// Aliases de módulo (`MODULE_ALIASES` do Node).
pub const MODULE_ALIASES: &[(&str, &str)] = &[
    ("design", "design"),
    ("design studio", "design"),
    ("criativo", "creative_studio"),
    ("creative studio", "creative_studio"),
    ("estudio criativo", "creative_studio"),
    ("backend", "backend_studio"),
    ("backend studio", "backend_studio"),
    ("qualidade", "quality"),
    ("quality studio", "quality"),
    ("app", "app_builder"),
    ("apps", "app_builder"),
    ("app builder", "app_builder"),
    ("construtor de apps", "app_builder"),
    ("agentes", "agents"),
    ("agent center", "agents"),
    ("fluxos", "workflows"),
    ("workflows", "workflows"),
    ("automacoes", "workflows"),
    ("conhecimento", "knowledge"),
    ("segundo cerebro", "knowledge"),
    ("chat", "chat"),
    ("conversa", "chat"),
    ("aprovacoes", "approvals"),
    ("aprovacao", "approvals"),
    ("uso", "usage"),
    ("custos", "usage"),
    ("seguranca", "security"),
    ("configuracoes", "settings"),
    ("ajustes", "settings"),
    ("inicio", "overview"),
    ("painel", "overview"),
    ("assistente", "chat"),
    ("modo studio", "studios_hub"),
    ("studio", "studios_hub"),
    ("hub de estudios", "studios_hub"),
];

/// Normaliza a fala (`normalizeUtterance` do Node).
pub fn normalize_utterance(text: &str) -> String {
    let lowered = text.to_lowercase();
    let folded = lowered
        .chars()
        .filter(|character| !('\u{0300}'..='\u{036f}').contains(character))
        .map(fold_accent)
        .collect::<String>();
    let mut cleaned = String::with_capacity(folded.len());
    let mut in_punctuation = false;
    for character in folded.chars() {
        if matches!(character, '!' | '?' | '.' | ',' | ';' | ':') {
            if !in_punctuation {
                cleaned.push(' ');
                in_punctuation = true;
            }
        } else {
            cleaned.push(character);
            in_punctuation = false;
        }
    }
    crate::control_plane::domains::text::collapse_whitespace(&cleaned)
        .trim()
        .to_owned()
}

/// Dobra acentos latinos comuns (equivalente ao NFD + remoção de marcas).
pub(crate) fn fold_accent(character: char) -> char {
    match character {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

/// Resolve um módulo por alias (`resolveModuleId`).
pub fn resolve_module_id(raw: &str) -> Option<String> {
    let key = normalize_utterance(raw);
    if key.is_empty() {
        return None;
    }
    let lookup = |key: &str| {
        MODULE_ALIASES
            .iter()
            .find(|(alias, _)| *alias == key)
            .map(|(_, id)| (*id).to_owned())
    };
    if let Some(id) = lookup(&key) {
        return Some(id);
    }
    let direct = key.split_whitespace().collect::<Vec<_>>().join("_");
    if let Some(id) = lookup(&direct) {
        return Some(id);
    }
    lookup(&format!("{key} studio"))
}

/// Papel canônico do agente (`resolveAgentRole`), só se existir no catálogo.
fn resolve_agent_role(raw: &str, agents: &[AgentRef]) -> String {
    let key = normalize_utterance(raw)
        .trim_start_matches('@')
        .trim()
        .to_owned();
    if key.is_empty() {
        return String::new();
    }
    agents
        .iter()
        .find(|agent| {
            normalize_utterance(&agent.role) == key
                || normalize_utterance(&agent.proper_name) == key
                || normalize_utterance(&agent.name) == key
                || normalize_utterance(&agent.handle).trim_start_matches('@') == key
        })
        .map(|agent| agent.role.clone())
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Tabela de comandos
// ---------------------------------------------------------------------------

const SLOT_MODULE: CommandSlot = CommandSlot {
    name: "module",
    description: "Nome do módulo",
    required: true,
};
const SLOT_PROMPT_VISUAL: CommandSlot = CommandSlot {
    name: "prompt",
    description: "Descrição visual",
    required: false,
};
const SLOT_PROMPT_VIDEO: CommandSlot = CommandSlot {
    name: "prompt",
    description: "Descrição do vídeo",
    required: false,
};
const SLOT_PROMPT_SHEET: CommandSlot = CommandSlot {
    name: "prompt",
    description: "Título/tema da planilha",
    required: false,
};
const SLOT_FG: CommandSlot = CommandSlot {
    name: "fg",
    description: "Cor de frente",
    required: false,
};
const SLOT_BG: CommandSlot = CommandSlot {
    name: "bg",
    description: "Cor de fundo",
    required: false,
};
const SLOT_NAME: CommandSlot = CommandSlot {
    name: "name",
    description: "Nome da variante",
    required: true,
};
const SLOT_APP_PROMPT: CommandSlot = CommandSlot {
    name: "prompt",
    description: "Tema do app",
    required: false,
};
const SLOT_APP: CommandSlot = CommandSlot {
    name: "app",
    description: "Nome/id do app",
    required: false,
};
const SLOT_SUBJECT: CommandSlot = CommandSlot {
    name: "subject",
    description: "Especialidade do agente",
    required: true,
};
const SLOT_AGENT: CommandSlot = CommandSlot {
    name: "agent",
    description: "Nome do agente",
    required: true,
};
const SLOT_WORKFLOW_PROMPT: CommandSlot = CommandSlot {
    name: "prompt",
    description: "Descrição do fluxo",
    required: false,
};
const SLOT_ACTION: CommandSlot = CommandSlot {
    name: "action",
    description: "Ativar ou desativar",
    required: true,
};
const SLOT_ID: CommandSlot = CommandSlot {
    name: "id",
    description: "Fluxo",
    required: false,
};
const SLOT_CONTENT: CommandSlot = CommandSlot {
    name: "content",
    description: "Conteúdo",
    required: false,
};
const SLOT_QUERY: CommandSlot = CommandSlot {
    name: "query",
    description: "Termo buscado",
    required: false,
};
const SLOT_MEMORY_ID: CommandSlot = CommandSlot {
    name: "id",
    description: "Memória",
    required: false,
};
const SLOT_PLAY_QUERY: CommandSlot = CommandSlot {
    name: "query",
    description: "Faixa ou estilo",
    required: false,
};
const SLOT_VOICE: CommandSlot = CommandSlot {
    name: "voice",
    description: "Nome da voz",
    required: true,
};
const SLOT_VALUE: CommandSlot = CommandSlot {
    name: "value",
    description: "Fato a lembrar",
    required: true,
};
const SLOT_FOCUS: CommandSlot = CommandSlot {
    name: "focus",
    description: "Foco da análise",
    required: false,
};
const SLOT_MINUTES: CommandSlot = CommandSlot {
    name: "minutes",
    description: "Duração",
    required: true,
};

// ---- buildArgs ----

fn raw_or_group<'a>(groups: &'a Groups, raw: &'a str, name: &str) -> &'a str {
    groups
        .get(name)
        .map(String::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or(raw)
}

fn prompt_args(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "prompt": raw_or_group(groups, raw, "prompt").trim() })
}

fn args_nav_open(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let module_id = resolve_module_id(groups.get("module").map(String::as_str).unwrap_or(""))
        .unwrap_or_default();
    json!({ "module_id": module_id })
}

fn args_creative_sheet(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let title = slice_utf16(raw_or_group(groups, raw, "prompt"), 120);
    let title = if title.is_empty() {
        "Planilha".to_owned()
    } else {
        title
    };
    json!({ "title": title, "columns": ["Item"], "rows": [] })
}

fn args_design_tokens(_groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "token_set_id": "brand_default" })
}

fn args_design_contrast(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let non_empty = |name: &str, fallback: &str| {
        groups
            .get(name)
            .filter(|value| !value.is_empty())
            .cloned()
            .unwrap_or_else(|| fallback.to_owned())
    };
    json!({
        "foreground": non_empty("fg", "#ffffff"),
        "background": non_empty("bg", "#000000"),
    })
}

fn args_design_variant(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let name = groups
        .get("name")
        .filter(|value| !value.is_empty())
        .cloned()
        .unwrap_or_else(|| "Variante".to_owned());
    json!({ "base_id": "brand_default", "name": name })
}

fn args_app_build(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let app = groups
        .get("app")
        .filter(|value| !value.is_empty())
        .cloned()
        .unwrap_or_else(|| "latest".to_owned());
    json!({ "app_id": app })
}

fn args_agents_create(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let subject = groups
        .get("subject")
        .cloned()
        .unwrap_or_else(|| "custom".to_owned())
        .trim()
        .to_owned();
    let slug = {
        let mut slug = normalize_utterance(&subject)
            .chars()
            .map(|character| {
                if character.is_ascii_alphanumeric() {
                    character
                } else {
                    '_'
                }
            })
            .collect::<String>();
        while slug.starts_with('_') {
            slug.remove(0);
        }
        while slug.ends_with('_') {
            slug.pop();
        }
        // Colapsa runs de `_` (o replace global do Node troca cada run).
        let mut collapsed = String::new();
        let mut last_underscore = false;
        for character in slug.chars() {
            if character == '_' {
                if !last_underscore {
                    collapsed.push('_');
                }
                last_underscore = true;
            } else {
                collapsed.push(character);
                last_underscore = false;
            }
        }
        if collapsed.is_empty() {
            "custom".to_owned()
        } else {
            collapsed
        }
    };
    json!({
        "role": slice_utf16(&format!("assist_{slug}"), 60),
        "name": slice_utf16(&format!("Agente de {subject}"), 120),
        "proper_name": slice_utf16(&subject, 60),
        "handle": format!("@{}", slice_utf16(&slug, 40)),
        "mission": format!("Ajuda com {subject}."),
        "category": "custom",
    })
}

fn args_agent_role(groups: &Groups, _raw: &str, ctx: &ArgsContext<'_>) -> Value {
    json!({
        "role": resolve_agent_role(groups.get("agent").map(String::as_str).unwrap_or(""), ctx.agents)
    })
}

fn args_workflows_create(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "prompt": raw_or_group(groups, raw, "prompt").trim() })
}

fn args_workflows_toggle(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let id = groups
        .get("id")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("latest");
    let action = groups.get("action").map(String::as_str).unwrap_or("");
    json!({
        "id": id,
        "enabled": matches!(action, "ativa" | "ativar" | "liga" | "ligar"),
    })
}

fn args_workflows_run(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let id = groups
        .get("id")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("latest");
    json!({ "id": id })
}

fn args_knowledge_save(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let content = raw_or_group(groups, raw, "content");
    let title = slice_utf16(content, 80);
    json!({
        "title": if title.is_empty() { "Memória do assistente".to_owned() } else { title },
        "content": content.trim(),
        "tags": ["assistant"],
        "source": "voice",
    })
}

fn args_knowledge_search(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "query": raw_or_group(groups, raw, "query").trim() })
}

fn args_knowledge_forget(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let id = groups
        .get("id")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("latest");
    json!({ "memory_id": id })
}

/// Regex do prefixo falado de mídia (compilado uma vez, cache imutável).
fn media_opener() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(?:toca|tocar|coloca|colocar|poe|por|inicia|iniciar)\s+(?:uma\s+|um\s+)?")
            .ok()
    })
    .as_ref()
}

fn args_media_play(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let spoken = media_opener()
        .map(|regex| regex.replace(raw, "").into_owned())
        .unwrap_or_else(|| raw.to_owned());
    let spoken = spoken.trim();
    let query = groups
        .get("query")
        .map(String::as_str)
        .filter(|value| !value.is_empty())
        .or(if spoken.is_empty() {
            None
        } else {
            Some(spoken)
        })
        .unwrap_or("lofi")
        .trim();
    json!({ "query": if query.is_empty() { "lofi" } else { query } })
}

fn args_media_voice(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let voice = groups
        .get("voice")
        .filter(|value| !value.is_empty())
        .cloned()
        .unwrap_or_else(|| "Calmon".to_owned());
    json!({ "voice": voice.trim() })
}

fn args_live_mute(_groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "session_id": "latest", "muted": true })
}

fn args_live_discreet(_groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "session_id": "latest", "mode": "discreet" })
}

fn args_memory_remember(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "key": "preferencia", "value": groups.get("value").cloned().unwrap_or_default() })
}

fn args_memory_forget(_groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "key": "preferencia" })
}

fn args_context_look(groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let focus = groups
        .get("focus")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty());
    match focus {
        // `focus: undefined` é omitido no JSON do Node.
        Some(focus) => json!({ "focus": focus }),
        None => json!({}),
    }
}

fn js_number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_991.0 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

fn args_proactivity_snooze(groups: &Groups, raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    let value = groups
        .get("minutes")
        .and_then(|minutes| minutes.parse::<f64>().ok())
        .filter(|value| value.is_finite())
        .unwrap_or(30.0);
    let text = if raw.is_empty() {
        groups.get("minutes").cloned().unwrap_or_default()
    } else {
        raw.to_owned()
    }
    .to_lowercase();
    let minutes = if text.contains("hora") {
        value * 60.0
    } else {
        value
    };
    json!({ "minutes": js_number(minutes) })
}

fn args_governance_kill(_groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "active": true, "reason": "Comando de voz do usuário" })
}

fn args_stop_all(_groups: &Groups, _raw: &str, _ctx: &ArgsContext<'_>) -> Value {
    json!({ "active": true, "reason": "Parar tudo" })
}

const NO_SLOTS: &[CommandSlot] = &[];

/// Tabela completa, na ordem do Node.
pub static COMMANDS: &[CommandDefinition] = &[
    // Navegação
    CommandDefinition {
        id: "nav.open",
        title: "Abrir módulo",
        description: "Abre um módulo do Studio pelo nome.",
        capability_id: "studio.navigation.open",
        examples: &[
            "Abre o Design Studio",
            "Mostra o Backend Studio",
            "Vai para Agentes",
        ],
        patterns: &[
            r"^(?:abre|abrir|mostra|mostrar|vai para|navega para|entra no|entra na)\s+(?:o\s+|a\s+|os\s+|as\s+)?(?P<module>[a-z0-9 ]{2,40})$",
        ],
        slots: &[SLOT_MODULE],
        build_args: Some(args_nav_open),
        universal: false,
    },
    CommandDefinition {
        id: "nav.close",
        title: "Fechar módulo",
        description: "Fecha o módulo ativo.",
        capability_id: "studio.navigation.close",
        examples: &["Fecha o módulo", "Fecha o Studio"],
        patterns: &[
            r"^(?:fecha|fechar|encerra|encerrar)\s+(?:o\s+|a\s+)?(?:modulo|studio|tela|isso)$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "nav.back",
        title: "Voltar",
        description: "Volta ao módulo anterior.",
        capability_id: "studio.navigation.back",
        examples: &["Volta", "Voltar para o assistente"],
        patterns: &[r"^(?:volta|voltar)(?:\s+(?:para|ao|a)\s+.+)?$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "nav.list",
        title: "Listar módulos",
        description: "Lista os módulos disponíveis.",
        capability_id: "studio.navigation.list",
        examples: &["Quais módulos existem?", "Lista os estúdios"],
        patterns: &[
            r"^(?:quais|lista|listar|mostra|mostrar)\s+(?:os\s+)?(?:modulos|estudios|studios)(?:\s+existem)?$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    // Criativo
    CommandDefinition {
        id: "creative.image",
        title: "Gerar imagem",
        description: "Cria uma imagem a partir de uma descrição.",
        capability_id: "studio.creative.generate_image",
        examples: &[
            "Gera uma capa 16:9 sobre produtividade",
            "Cria uma arte de lançamento",
        ],
        patterns: &[
            r"^(?:gera|gerar|cria|criar|faz|fazer|desenha|desenhar|ilustra|ilustrar)\s+(?:uma\s+|um\s+)?(?:imagem|foto|arte|capa|banner|logo|ilustracao|poster)\s*(?P<prompt>.*)$",
        ],
        slots: &[SLOT_PROMPT_VISUAL],
        build_args: Some(prompt_args),
        universal: false,
    },
    CommandDefinition {
        id: "creative.video",
        title: "Gerar vídeo",
        description: "Cria um vídeo a partir de uma descrição.",
        capability_id: "studio.creative.generate_video",
        examples: &[
            "Gera um vídeo de 15 segundos sobre o mar",
            "Cria uma animação do produto",
        ],
        patterns: &[
            r"^(?:gera|gerar|cria|criar|faz|fazer|produz|produzir)\s+(?:um\s+|uma\s+)?(?:video|animacao|clipe)\s*(?P<prompt>.*)$",
        ],
        slots: &[SLOT_PROMPT_VIDEO],
        build_args: Some(prompt_args),
        universal: false,
    },
    CommandDefinition {
        id: "creative.slides",
        title: "Gerar slides",
        description: "Cria uma apresentação (slides) a partir de uma descrição.",
        capability_id: "studio.creative.generate_slides",
        examples: &[
            "Gera slides sobre produtividade",
            "Cria uma apresentação do produto",
        ],
        patterns: &[
            r"^(?:gera|gerar|cria|criar|faz|fazer)\s+(?:um\s+|uma\s+)?(?:slides|apresentacao|deck)\s*(?P<prompt>.*)$",
        ],
        slots: &[SLOT_PROMPT_VISUAL],
        build_args: Some(prompt_args),
        universal: false,
    },
    CommandDefinition {
        id: "creative.spreadsheet",
        title: "Criar planilha",
        description: "Transforma dados em planilha.",
        capability_id: "studio.creative.create_spreadsheet",
        examples: &["Cria uma planilha de despesas"],
        patterns: &[
            r"^(?:cria|criar|gera|gerar|faz|fazer)\s+(?:uma\s+|um\s+)?(?:planilha|tabela)\s*(?P<prompt>.*)$",
        ],
        slots: &[SLOT_PROMPT_SHEET],
        build_args: Some(args_creative_sheet),
        universal: false,
    },
    // Design
    CommandDefinition {
        id: "design.tokens",
        title: "Aplicar tokens",
        description: "Aplica a identidade visual da marca.",
        capability_id: "studio.design.apply_tokens",
        examples: &["Aplica os tokens da marca", "Aplica a identidade visual"],
        patterns: &[
            r"^(?:aplica|aplicar|usa|usar)\s+(?:o\s+|a\s+|os\s+|as\s+)?(?:tokens|identidade visual|marca)(?:\s+.*)?$",
        ],
        slots: NO_SLOTS,
        build_args: Some(args_design_tokens),
        universal: false,
    },
    CommandDefinition {
        id: "design.contrast",
        title: "Verificar contraste",
        description: "Checa contraste WCAG entre duas cores.",
        capability_id: "studio.design.check_contrast",
        examples: &["Verifica o contraste entre #fff e #000"],
        patterns: &[
            r"^(?:verifica|verificar|checa|checar|confere|conferir)\s+(?:o\s+)?contraste(?:\s+entre)?(?:\s+(?P<fg>#[0-9a-f]{3,8}))?(?:\s+(?:e|com)\s+(?P<bg>#[0-9a-f]{3,8}))?$",
        ],
        slots: &[SLOT_FG, SLOT_BG],
        build_args: Some(args_design_contrast),
        universal: false,
    },
    CommandDefinition {
        id: "design.variant",
        title: "Criar variante",
        description: "Cria uma variante de tokens.",
        capability_id: "studio.design.create_variant",
        examples: &["Cria a variante escura"],
        patterns: &[r"^(?:cria|criar|gera|gerar)\s+(?:a\s+|uma\s+)?variante\s+(?P<name>.+)$"],
        slots: &[SLOT_NAME],
        build_args: Some(args_design_variant),
        universal: false,
    },
    // App Builder
    CommandDefinition {
        id: "app.create",
        title: "Criar app",
        description: "Gera blueprint e telas de um aplicativo.",
        capability_id: "studio.app_builder.create_blueprint",
        examples: &["Cria um app de despesas", "Cria um aplicativo de tarefas"],
        patterns: &[
            r"^(?:cria|criar|gera|gerar|monta|montar)\s+(?:um\s+|uma\s+)?(?:app|aplicativo)\s*(?P<prompt>.*)$",
        ],
        slots: &[SLOT_APP_PROMPT],
        build_args: Some(prompt_args),
        universal: false,
    },
    CommandDefinition {
        id: "app.build",
        title: "Gerar pacote do app",
        description: "Empacota o app para build.",
        capability_id: "studio.app_builder.build_apk",
        examples: &["Gera o APK do app", "Gera o pacote do aplicativo"],
        patterns: &[
            r"^(?:gera|gerar|builda|buildar|empacota|empacotar)\s+(?:o\s+)?(?:apk|pacote|build)\s*(?:do\s+)?(?:app|aplicativo)?(?:\s+(?P<app>.*))?$",
        ],
        slots: &[SLOT_APP],
        build_args: Some(args_app_build),
        universal: false,
    },
    // Agentes
    CommandDefinition {
        id: "agents.list",
        title: "Listar agentes",
        description: "Lista os agentes instalados.",
        capability_id: "studio.agents.list",
        examples: &["Lista os agentes", "Quais agentes eu tenho?"],
        patterns: &[
            r"^(?:lista|listar|mostra|mostrar|quais)\s+(?:os\s+|sao os\s+)?agentes(?:\s+.*)?$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "agents.create",
        title: "Criar agente",
        description: "Cria um agente em modo somente leitura.",
        capability_id: "studio.agents.create",
        examples: &["Cria um agente de contratos"],
        patterns: &[
            r"^(?:cria|criar|monta|montar)\s+(?:um\s+|uma\s+)?agente\s+(?:de\s+|para\s+|chamado\s+)?(?P<subject>.+)$",
        ],
        slots: &[SLOT_SUBJECT],
        build_args: Some(args_agents_create),
        universal: false,
    },
    CommandDefinition {
        id: "agents.pause",
        title: "Pausar agente",
        description: "Pausa um agente pelo nome.",
        capability_id: "studio.agents.pause",
        examples: &["Pausa a Kira", "Pausa o agente Atlas"],
        patterns: &[
            r"^(?:pausa|pausar|para|parar|desativa|desativar)\s+(?:o\s+|a\s+)?(?:agente\s+)?(?P<agent>@?[a-z0-9_ -]{2,60})$",
        ],
        slots: &[SLOT_AGENT],
        build_args: Some(args_agent_role),
        universal: false,
    },
    CommandDefinition {
        id: "agents.resume",
        title: "Retomar agente",
        description: "Retoma um agente pausado.",
        capability_id: "studio.agents.resume",
        examples: &["Retoma a Kira", "Ativa o agente Atlas"],
        patterns: &[
            r"^(?:retoma|retomar|ativa|ativar|religa|religar)\s+(?:o\s+|a\s+)?(?:agente\s+)?(?P<agent>@?[a-z0-9_ -]{2,60})$",
        ],
        slots: &[SLOT_AGENT],
        build_args: Some(args_agent_role),
        universal: false,
    },
    // Workflows
    CommandDefinition {
        id: "workflows.create",
        title: "Criar rotina",
        description: "Cria um fluxo a partir de uma descrição.",
        capability_id: "studio.workflows.create",
        examples: &[
            "Cria uma rotina todo dia às 8",
            "Cria um fluxo para revisar pull requests",
        ],
        patterns: &[
            r"^(?:cria|criar|monta|montar|agenda|agendar)\s+(?:uma\s+|um\s+)?(?:rotina|fluxo|workflow|automacao)\s*(?P<prompt>.*)$",
        ],
        slots: &[SLOT_WORKFLOW_PROMPT],
        build_args: Some(args_workflows_create),
        universal: false,
    },
    CommandDefinition {
        id: "workflows.toggle",
        title: "Ativar/desativar rotina",
        description: "Liga ou desliga um fluxo.",
        capability_id: "studio.workflows.toggle",
        examples: &["Desativa esse fluxo", "Ativa a rotina de estudos"],
        patterns: &[
            r"^(?P<action>ativa|ativar|desativa|desativar|liga|ligar|desliga|desligar)\s+(?:o\s+|a\s+|esse\s+|essa\s+|este\s+|esta\s+)?(?:fluxo|rotina|workflow|automacao)\s*(?P<id>.*)$",
        ],
        slots: &[SLOT_ACTION],
        build_args: Some(args_workflows_toggle),
        universal: false,
    },
    CommandDefinition {
        id: "workflows.run",
        title: "Rodar rotina agora",
        description: "Executa um fluxo imediatamente.",
        capability_id: "studio.workflows.run_now",
        examples: &["Roda a rotina agora", "Executa esse fluxo"],
        patterns: &[
            r"^(?:roda|rodar|executa|executar)\s+(?:o\s+|a\s+|esse\s+|essa\s+|este\s+|esta\s+)?(?:fluxo|rotina|workflow|automacao)\s*(?P<id>.*)$",
        ],
        slots: &[SLOT_ID],
        build_args: Some(args_workflows_run),
        universal: false,
    },
    // Conhecimento
    CommandDefinition {
        id: "knowledge.save",
        title: "Salvar no conhecimento",
        description: "Guarda um conhecimento no Segundo Cérebro.",
        capability_id: "studio.knowledge.save_memory",
        examples: &["Salva isso no cérebro", "Guarda essa informação"],
        patterns: &[
            r"^(?:salva|salvar|guarda|guardar|memoriza|memorizar)\s+(?:isso|isto|essa informacao|esse fato)?\s*(?:no|na|em)?\s*(?:cerebro|conhecimento|memoria)?\s*(?P<content>.*)$",
        ],
        slots: &[SLOT_CONTENT],
        build_args: Some(args_knowledge_save),
        universal: false,
    },
    CommandDefinition {
        id: "knowledge.search",
        title: "Buscar no conhecimento",
        description: "Busca no conhecimento salvo.",
        capability_id: "studio.knowledge.search",
        examples: &["Busca nos meus documentos sobre LGPD"],
        patterns: &[
            r"^(?:busca|buscar|procura|procurar|pesquisa|pesquisar)\s+(?:no|na|nos|nas)?\s*(?:meus|minhas|os|as)?\s*(?:cerebro|conhecimento|documentos|memoria)\s*(?:sobre\s+)?(?P<query>.*)$",
        ],
        slots: &[SLOT_QUERY],
        build_args: Some(args_knowledge_search),
        universal: false,
    },
    CommandDefinition {
        id: "knowledge.forget",
        title: "Esquecer memória",
        description: "Remove um conhecimento salvo.",
        capability_id: "studio.knowledge.forget",
        examples: &["Esquece esse fato", "Apaga essa memória"],
        patterns: &[
            r"^(?:esquece|esquecer|apaga|apagar|remove|remover)\s+(?:esse|essa|isso|este|esta)?\s*(?:fato|memoria|informacao|conhecimento)?\s*(?P<id>.*)$",
        ],
        slots: &[SLOT_MEMORY_ID],
        build_args: Some(args_knowledge_forget),
        universal: false,
    },
    // Mídia
    CommandDefinition {
        id: "media.play",
        title: "Tocar música",
        description: "Inicia reprodução de música.",
        capability_id: "studio.media.play",
        examples: &["Toca lofi", "Coloca uma playlist de foco"],
        patterns: &[
            r"^(?:toca|tocar|coloca|colocar|poe|por|inicia|iniciar)\s+(?:uma\s+|um\s+)?(?:musica|playlist|lofi|som|audio)\s*(?P<query>.*)$",
        ],
        slots: &[SLOT_PLAY_QUERY],
        build_args: Some(args_media_play),
        universal: false,
    },
    CommandDefinition {
        id: "media.pause",
        title: "Pausar música",
        description: "Pausa a reprodução.",
        capability_id: "studio.media.pause",
        examples: &["Pausa a música", "Para o áudio"],
        patterns: &[r"^(?:pausa|pausar|para|parar)\s+(?:a\s+|o\s+)?(?:musica|audio|som|playback)$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "media.voice",
        title: "Trocar voz",
        description: "Define a voz do assistente.",
        capability_id: "studio.media.set_voice",
        examples: &["Usa a voz da Clara", "Troca a voz para Calmon"],
        patterns: &[
            r"^(?:usa|usar|troca|trocar|muda|mudar|coloca|colocar)\s+(?:a\s+|o\s+)?voz\s+(?:para\s+|da\s+|do\s+)?(?P<voice>[a-z0-9 _-]{2,40})$",
        ],
        slots: &[SLOT_VOICE],
        build_args: Some(args_media_voice),
        universal: false,
    },
    CommandDefinition {
        id: "media.read_cards",
        title: "Ler cartões",
        description: "Lê os cartões visíveis em voz alta.",
        capability_id: "studio.media.read_cards",
        examples: &["Lê os cartões", "Lê o que está na tela"],
        patterns: &[
            r"^(?:le|ler|lê)\s+(?:os\s+|as\s+)?(?:cartoes|cards|resultados)$",
            r"^(?:le|ler|lê)\s+o\s+que\s+(?:esta|ta)\s+(?:na\s+)?tela$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    // Live
    CommandDefinition {
        id: "live.open",
        title: "Abrir Modo Live",
        description: "Inicia sessão de voz em tempo real.",
        capability_id: "live.open",
        examples: &["Abre o modo live", "Ativa o modo mãos-livres"],
        patterns: &[
            r"^(?:abre|abrir|ativa|ativar|entra|entrar)\s+(?:o\s+|no\s+)?(?:modo\s+)?(?:live|ao vivo|maos livres|maos-livres)$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "live.close",
        title: "Encerrar Modo Live",
        description: "Fecha a sessão de voz.",
        capability_id: "live.close",
        examples: &["Fecha o modo live", "Sai do ao vivo"],
        patterns: &[
            r"^(?:fecha|fechar|encerra|encerrar|sai|sair)\s+(?:o\s+|do\s+)?(?:modo\s+)?(?:live|ao vivo)$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "live.mute",
        title: "Mutar microfone",
        description: "Muta ou desmuta o microfone.",
        capability_id: "live.mute",
        examples: &["Muta o microfone", "Silencia o microfone"],
        patterns: &[r"^(?:muta|mutar|silencia|silenciar)\s+(?:o\s+)?(?:microfone|mic)$"],
        slots: NO_SLOTS,
        build_args: Some(args_live_mute),
        universal: false,
    },
    CommandDefinition {
        id: "live.discreet",
        title: "Modo discrição",
        description: "Coloca o assistente em modo discreto.",
        capability_id: "live.set_mode",
        examples: &["Modo discrição", "Fica discreto"],
        patterns: &[
            r"^(?:modo\s+)?(?:discricao|discreto|silencio)$",
            r"^fica\s+discreto$",
        ],
        slots: NO_SLOTS,
        build_args: Some(args_live_discreet),
        universal: false,
    },
    // Memória
    CommandDefinition {
        id: "memory.remember",
        title: "Lembrar fato",
        description: "Guarda uma preferência/fato da sessão.",
        capability_id: "memory.write",
        examples: &["Lembra que prefiro respostas curtas"],
        patterns: &[r"^lembra(?:-se)?\s+que\s+(?P<value>.+)$"],
        slots: &[SLOT_VALUE],
        build_args: Some(args_memory_remember),
        universal: false,
    },
    CommandDefinition {
        id: "memory.read",
        title: "Ler memória",
        description: "Mostra o que foi lembrado na sessão.",
        capability_id: "memory.read",
        examples: &["O que eu pedi antes?", "O que você lembra?"],
        patterns: &[r"^(?:o que|oq)\s+(?:eu\s+|voce\s+)?(?:pedi|falei|disse|lembra)(?:\s+.*)?$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "memory.forget",
        title: "Esquecer sessão",
        description: "Esquece o fato lembrado na sessão.",
        capability_id: "memory.forget",
        examples: &["Esquece isso"],
        patterns: &[r"^esquece\s+(?:isso|isto)$"],
        slots: NO_SLOTS,
        build_args: Some(args_memory_forget),
        universal: false,
    },
    // Contexto
    CommandDefinition {
        id: "context.look",
        title: "Olhar a tela",
        description: "Pede contexto do que está na tela.",
        capability_id: "context.describe",
        examples: &["Olha isso e me diz o que está errado", "Explica essa tela"],
        patterns: &[
            r"^(?:olha|olhar|analisa|analisar|explica|explicar)\s+(?:isso|isto|a tela|essa tela|o documento)(?:\s+(?P<focus>.*))?$",
        ],
        slots: &[SLOT_FOCUS],
        build_args: Some(args_context_look),
        universal: false,
    },
    // Proatividade
    CommandDefinition {
        id: "proactivity.snooze",
        title: "Silenciar sugestões",
        description: "Pausa sugestões por N minutos.",
        capability_id: "proactivity.snooze",
        examples: &["Fica quieto por 1 hora", "Silencia por 30 minutos"],
        patterns: &[
            r"^(?:fica|ficar|silencio|silenciar)\s+quieto(?:\s+por)?\s+(?P<minutes>\d+)\s*(?:minuto|minutos|min|hora|horas|h)?$",
            r"^(?:silencio|silenciar|pausa|pausar)\s+(?:as\s+)?sugestoes(?:\s+por)?\s+(?P<minutes>\d+)\s*(?:minuto|minutos|min|hora|horas|h)?$",
            r"^(?:silencio|silenciar)\s+(?:por\s+)?(?P<minutes>\d+)\s*(?:minuto|minutos|min|hora|horas|h)?$",
        ],
        slots: &[SLOT_MINUTES],
        build_args: Some(args_proactivity_snooze),
        universal: false,
    },
    CommandDefinition {
        id: "proactivity.status",
        title: "Status da proatividade",
        description: "Mostra se sugestões estão permitidas.",
        capability_id: "proactivity.status",
        examples: &["Posso ser interrompido?", "Status da proatividade"],
        patterns: &[
            r"^(?:status|como esta)\s+(?:da\s+)?proatividade$",
            r"^posso\s+ser\s+interrompido$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    // Métricas
    CommandDefinition {
        id: "metrics.cost",
        title: "Consultar custo",
        description: "Mostra custo e tokens da sessão.",
        capability_id: "cost.read",
        examples: &["Quanto custou essa sessão?"],
        patterns: &[
            r"^(?:quanto|quanto custou|qual o custo)(?:\s+custou)?(?:\s+(?:essa|a)\s+sessao)?$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "metrics.latency",
        title: "Consultar latência",
        description: "Mostra latência p50/p95.",
        capability_id: "metrics.read",
        examples: &["Mostra a latência", "Como está a performance?"],
        patterns: &[r"^(?:mostra|mostrar|qual|como esta)\s+(?:a\s+)?(?:latencia|performance)$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    // Governança
    CommandDefinition {
        id: "governance.approvals",
        title: "Aprovações pendentes",
        description: "Lista o que aguarda aprovação.",
        capability_id: "studio.governance.pending_approvals",
        examples: &["O que está pendente?", "Mostra as aprovações"],
        patterns: &[
            r"^(?:o que|oq)\s+(?:esta|ta)\s+pendente$",
            r"^(?:mostra|mostrar|lista|listar)\s+(?:as\s+)?aprovacoes(?:\s+pendentes)?$",
        ],
        slots: NO_SLOTS,
        build_args: None,
        universal: false,
    },
    CommandDefinition {
        id: "governance.kill",
        title: "Parar tudo",
        description: "Ativa o kill switch imediatamente.",
        capability_id: "studio.system.kill_switch",
        examples: &["Para tudo", "Kill switch"],
        patterns: &[r"^(?:para|parar)\s+tudo$", r"^kill\s*switch$"],
        slots: NO_SLOTS,
        build_args: Some(args_governance_kill),
        universal: false,
    },
    // Universais
    CommandDefinition {
        id: "universal.undo",
        title: "Desfazer",
        description: "Desfaz a última ação reversível.",
        capability_id: "studio.system.undo",
        examples: &["Desfaz", "Desfaz isso"],
        patterns: &[r"^(?:desfaz|desfazer|desfaz isso|desfazer isso|undo)$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: true,
    },
    CommandDefinition {
        id: "universal.cancel",
        title: "Cancelar",
        description: "Cancela a operação em andamento.",
        capability_id: "",
        examples: &["Cancela", "Cancelar"],
        patterns: &[r"^(?:cancela|cancelar|aborta|abortar)$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: true,
    },
    CommandDefinition {
        id: "universal.stop_all",
        title: "Interromper tudo",
        description: "Interrompe qualquer execução em andamento.",
        capability_id: "studio.system.kill_switch",
        examples: &["Interrompe tudo"],
        patterns: &[r"^(?:interrompe|interromper)\s+tudo$"],
        slots: NO_SLOTS,
        build_args: Some(args_stop_all),
        universal: true,
    },
    CommandDefinition {
        id: "universal.repeat",
        title: "Repetir",
        description: "Repete a última resposta.",
        capability_id: "",
        examples: &["Repete", "Repete isso"],
        patterns: &[r"^(?:repete|repetir|repete isso|repetir isso)$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: true,
    },
    CommandDefinition {
        id: "universal.help",
        title: "Ajuda",
        description: "Lista os comandos disponíveis.",
        capability_id: "",
        examples: &["Ajuda", "O que você pode fazer?"],
        patterns: &[r"^(?:ajuda|help|o que voce pode fazer|quais comandos)$"],
        slots: NO_SLOTS,
        build_args: None,
        universal: true,
    },
];

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

struct CompiledCommand {
    command: &'static CommandDefinition,
    patterns: Vec<Regex>,
}

/// Padrões compilados uma única vez (cache imutável).
fn engine() -> &'static [CompiledCommand] {
    static ENGINE: OnceLock<Vec<CompiledCommand>> = OnceLock::new();
    ENGINE.get_or_init(|| {
        COMMANDS
            .iter()
            .map(|command| CompiledCommand {
                command,
                patterns: command
                    .patterns
                    .iter()
                    .filter_map(|pattern| Regex::new(&js_pattern_to_rust(pattern)).ok())
                    .collect(),
            })
            .collect()
    })
}

/// Converte grupos nomeados do JS (`(?<nome>`) para o Rust (`(?P<nome>`).
fn js_pattern_to_rust(pattern: &str) -> String {
    pattern.replace("(?<", "(?P<")
}

/// Lista de comandos (`listCommands`).
pub fn list_commands() -> &'static [CommandDefinition] {
    COMMANDS
}

/// Comando pelo id (`getCommand`).
pub fn get_command(id: &str) -> Option<&'static CommandDefinition> {
    COMMANDS.iter().find(|command| command.id == id)
}

/// Extrai os grupos nomeados trimados (`extractGroups`).
fn extract_groups(regex: &Regex, captures: &regex::Captures<'_>) -> Groups {
    let mut groups = Groups::new();
    for name in regex.capture_names().flatten() {
        let value = captures
            .name(name)
            .map(|matched| matched.as_str().trim().to_owned())
            .unwrap_or_default();
        groups.insert(name.to_owned(), value);
    }
    groups
}

/// Confiança de um casamento (`scoreMatch`).
fn score_match(matched: &str, raw_norm: &str, groups: &Groups) -> f64 {
    let raw_len = raw_norm.encode_utf16().count() as f64;
    let matched_len = matched.encode_utf16().count() as f64;
    let coverage = if raw_len > 0.0 {
        (matched_len / raw_len).min(1.0)
    } else {
        0.0
    };
    let required = groups.values().filter(|value| !value.is_empty()).count();
    let mut confidence = 0.55 + 0.35 * coverage + (required as f64 * 0.03).min(0.08);
    if matched == raw_norm {
        confidence = confidence.max(0.93);
    }
    let rounded = (confidence * 100.0).round() / 100.0;
    rounded.min(0.99)
}

/// Casa a fala contra a tabela, ordena por confiança e desambigua.
pub fn match_commands(text: &str, ctx: &ArgsContext<'_>) -> Vec<CommandMatch> {
    let raw = text.trim();
    let raw_norm = normalize_utterance(raw);
    if raw_norm.is_empty() {
        return Vec::new();
    }

    let mut matches: Vec<CommandMatch> = Vec::new();
    for compiled in engine() {
        for pattern in &compiled.patterns {
            let Some(captures) = pattern.captures(&raw_norm) else {
                continue;
            };
            let matched_text = captures
                .get(0)
                .map(|matched| matched.as_str().to_owned())
                .unwrap_or_default();
            let groups = extract_groups(pattern, &captures);
            let confidence = score_match(&matched_text, &raw_norm, &groups);
            let mut args = json!({});
            if let Some(build) = compiled.command.build_args {
                args = build(&groups, raw, ctx);
            }
            let id = compiled.command.id;
            // Pausar/retomar exige agente existente no catálogo.
            if (id == "agents.pause" || id == "agents.resume") && !truthy_field(&args, "role") {
                continue;
            }
            // "Esquece isso" é a memória da sessão, não o conhecimento.
            if id == "knowledge.forget"
                && matches!(
                    raw_norm.as_str(),
                    "esquece isso" | "esquece isto" | "esquecer isso" | "esquecer isto"
                )
            {
                continue;
            }
            matches.push(CommandMatch {
                command: compiled.command,
                confidence,
                args,
                matched_text,
                needs_disambiguation: false,
                disambiguation: None,
            });
            break;
        }
    }

    sort_matches(&mut matches);

    // Desambiguação de módulo inválido/ambíguo.
    if let Some(top) = matches.first_mut() {
        if top.command.id == "nav.open" && !truthy_field(&top.args, "module_id") {
            top.needs_disambiguation = true;
            top.confidence = top.confidence.min(0.55);
            top.disambiguation = Some(Disambiguation {
                question_pt: "Qual módulo você quer abrir?".to_owned(),
                options: vec![
                    "Design Studio".to_owned(),
                    "Creative Studio".to_owned(),
                    "Backend Studio".to_owned(),
                    "Agentes".to_owned(),
                    "Workflows".to_owned(),
                    "Conhecimento".to_owned(),
                ],
            });
            sort_matches(&mut matches);
        }
    }

    // Dois comandos diferentes com confiança próxima.
    if matches.len() >= 2 {
        let top_capability = matches[0].command.capability_id;
        let second_capability = matches[1].command.capability_id;
        if top_capability != second_capability
            && matches[0].confidence - matches[1].confidence < 0.05
        {
            let options = vec![
                matches[0].command.title.to_owned(),
                matches[1].command.title.to_owned(),
            ];
            matches[0].needs_disambiguation = true;
            matches[0].disambiguation = Some(Disambiguation {
                question_pt: "Você quis dizer:".to_owned(),
                options,
            });
        }
    }

    matches
}

/// Ordena por confiança desc e comprimento do texto casado desc (estável).
fn sort_matches(matches: &mut [CommandMatch]) {
    matches.sort_by(|left, right| {
        right
            .confidence
            .partial_cmp(&left.confidence)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                right
                    .matched_text
                    .encode_utf16()
                    .count()
                    .cmp(&left.matched_text.encode_utf16().count())
            })
    });
}

/// `true` quando o campo do JSON é truthy no sentido do JS.
fn truthy_field(value: &Value, key: &str) -> bool {
    match value.get(key) {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|number| number != 0.0).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
    }
}

/// Melhor comando (`matchCommand`).
pub fn match_command(text: &str, ctx: &ArgsContext<'_>) -> Option<CommandMatch> {
    match_commands(text, ctx).into_iter().next()
}

/// Help agrupado por prefixo do id (`commandHelp`).
pub fn command_help() -> Vec<Value> {
    let mut groups: Vec<(&'static str, Vec<&'static CommandDefinition>)> = Vec::new();
    for command in COMMANDS {
        let group = command.id.split('.').next().unwrap_or(command.id);
        match groups.iter_mut().find(|(known, _)| *known == group) {
            Some((_, commands)) => commands.push(command),
            None => groups.push((group, vec![command])),
        }
    }
    groups
        .into_iter()
        .map(|(group, commands)| {
            json!({
                "group": group,
                "commands": commands
                    .into_iter()
                    .map(|command| json!({
                        "id": command.id,
                        "title": command.title,
                        "description": command.description,
                        "examples": command.examples,
                        "universal": command.universal,
                    }))
                    .collect::<Vec<_>>(),
            })
        })
        .collect()
}

/// Referências "latest" resolvidas pelo estado externo (`resolveLatestRefs`).
#[derive(Debug, Clone, Copy, Default)]
pub struct LatestRefs<'a> {
    /// Ids das sessões Live abertas (a última vence).
    pub live_sessions: &'a [String],
    /// Primeiro fluxo salvo.
    pub first_workflow_id: Option<&'a str>,
    /// Primeira memória do conhecimento.
    pub first_knowledge_id: Option<&'a str>,
    /// Blueprint do primeiro app.
    pub first_app_blueprint_id: Option<&'a str>,
}

impl LatestRefs<'_> {
    fn live_session(&self) -> &str {
        self.live_sessions.last().map(String::as_str).unwrap_or("")
    }

    fn workflow(&self) -> &str {
        self.first_workflow_id.unwrap_or("")
    }

    fn knowledge(&self) -> &str {
        self.first_knowledge_id.unwrap_or("")
    }

    fn app(&self) -> &str {
        self.first_app_blueprint_id.unwrap_or("")
    }
}

/// Troca `"latest"` pelos ids atuais (`resolveLatestRefs`).
pub fn resolve_latest_refs(args: &Value, refs: &LatestRefs<'_>) -> Value {
    let Some(object) = args.as_object() else {
        return args.clone();
    };
    let mut resolved = object.clone();
    let replacements = [
        ("session_id", refs.live_session()),
        ("id", refs.workflow()),
        ("memory_id", refs.knowledge()),
        ("app_id", refs.app()),
    ];
    for (key, value) in replacements {
        if resolved.get(key).and_then(Value::as_str) == Some("latest") {
            resolved.insert(key.to_owned(), json!(value));
        }
    }
    Value::Object(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    const GOLDEN: &str = include_str!("../../tests/golden/commands.golden.json");

    #[derive(Deserialize)]
    struct Golden {
        help: Value,
        cases: Vec<GoldenCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenCase {
        text: String,
        agents: Vec<GoldenAgent>,
        matches: Vec<Value>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenAgent {
        role: String,
        name: String,
        proper_name: String,
        handle: String,
    }

    /// Mesma projeção do gerador do golden (sem o objeto `command`).
    fn summary(command_match: &CommandMatch) -> Value {
        let mut map = Map::new();
        map.insert("commandId".to_owned(), json!(command_match.command.id));
        map.insert("confidence".to_owned(), json!(command_match.confidence));
        map.insert("args".to_owned(), command_match.args.clone());
        map.insert("matchedText".to_owned(), json!(command_match.matched_text));
        map.insert(
            "needsDisambiguation".to_owned(),
            json!(command_match.needs_disambiguation),
        );
        map.insert(
            "disambiguation".to_owned(),
            command_match
                .disambiguation
                .as_ref()
                .map(Disambiguation::to_json)
                .unwrap_or(Value::Null),
        );
        Value::Object(map)
    }

    #[test]
    fn paridade_com_o_motor_do_node() {
        let golden: Golden = serde_json::from_str(GOLDEN).expect("golden de comandos válido");
        assert_eq!(Value::Array(command_help()), golden.help, "help");
        assert_eq!(golden.cases.len(), 57);
        for case in golden.cases {
            let agents = case
                .agents
                .iter()
                .map(|agent| AgentRef {
                    role: agent.role.clone(),
                    name: agent.name.clone(),
                    proper_name: agent.proper_name.clone(),
                    handle: agent.handle.clone(),
                })
                .collect::<Vec<_>>();
            let ctx = ArgsContext { agents: &agents };
            let matches = match_commands(&case.text, &ctx)
                .iter()
                .map(summary)
                .collect::<Vec<_>>();
            assert_eq!(matches, case.matches, "texto: {:?}", case.text);
        }
    }

    #[test]
    fn normalizacao_remove_acentos_pontuacao_e_espacos() {
        assert_eq!(normalize_utterance("  Olá, TUDO bem?!  "), "ola tudo bem");
        assert_eq!(
            normalize_utterance("Ação; configuração: pronta."),
            "acao configuracao pronta"
        );
        assert_eq!(normalize_utterance(""), "");
    }

    #[test]
    fn resolve_modulo_por_alias_e_prefixo() {
        assert_eq!(
            resolve_module_id("Design Studio").as_deref(),
            Some("design")
        );
        assert_eq!(resolve_module_id("agentes").as_deref(), Some("agents"));
        assert_eq!(resolve_module_id("painel").as_deref(), Some("overview"));
        assert_eq!(resolve_module_id("design"), Some("design".to_owned()));
        assert_eq!(resolve_module_id("inexistente"), None);
        assert_eq!(resolve_module_id(""), None);
    }

    #[test]
    fn projecao_do_comando_espelha_o_json_do_node() {
        let command = get_command("nav.open").expect("nav.open");
        let mut expected = Map::new();
        expected.insert("id".to_owned(), json!("nav.open"));
        expected.insert("title".to_owned(), json!("Abrir módulo"));
        expected.insert(
            "description".to_owned(),
            json!("Abre um módulo do Studio pelo nome."),
        );
        expected.insert("capabilityId".to_owned(), json!("studio.navigation.open"));
        expected.insert(
            "examples".to_owned(),
            json!([
                "Abre o Design Studio",
                "Mostra o Backend Studio",
                "Vai para Agentes"
            ]),
        );
        expected.insert("patterns".to_owned(), json!([{}]));
        expected.insert(
            "slots".to_owned(),
            json!([{ "name": "module", "description": "Nome do módulo", "required": true }]),
        );
        assert_eq!(command.to_json(), Value::Object(expected));
    }

    #[test]
    fn refs_latest_sao_resolvidos_do_estado() {
        let args = json!({
            "session_id": "latest",
            "id": "latest",
            "memory_id": "latest",
            "app_id": "latest",
            "outro": "latest",
        });
        let sessions = vec!["live_1".to_owned(), "live_2".to_owned()];
        let refs = LatestRefs {
            live_sessions: &sessions,
            first_workflow_id: Some("wf_1"),
            first_knowledge_id: Some("mem_1"),
            first_app_blueprint_id: Some("app_1"),
        };
        assert_eq!(
            resolve_latest_refs(&args, &refs),
            json!({
                "session_id": "live_2",
                "id": "wf_1",
                "memory_id": "mem_1",
                "app_id": "app_1",
                "outro": "latest",
            })
        );
        assert_eq!(
            resolve_latest_refs(&json!({ "id": "latest" }), &LatestRefs::default()),
            json!({ "id": "" })
        );
    }
}
