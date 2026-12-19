//! Geração de artefatos estruturados do chat (`server/studios/artifactEngine.ts`).
//!
//! Porte de `generateStructuredArtifact` (e do pôster SVG Obsidian) para o
//! backend Rust. O provedor é OpenAI-compatible e injetado ([`OpenAiClient`]):
//! não existe cliente Gemini global nem leitura de `GEMINI_API_KEY` aqui.
//!
//! # Cadeia portada
//!
//! 1. Normalização da entrada: `topic`/`assistantName` com o `||` + `trim()` do
//!    Node, id `art_{Date.now().toString(36)}` e `created_at` ISO-8601 UTC.
//! 2. Uma chamada ao modelo por artefato (timeout de 10 s), com prompts
//!    idênticos aos do Node para `pptx`, `pdf` e `png`.
//! 3. Interpretação da resposta JSON: para `pptx`/`pdf`, só aceita quando há
//!    pelo menos 2 slides/seções; senão cai no template estruturado local.
//!    Para `png`, o título do modelo (quando presente) substitui o do pôster e
//!    as tags viram as linhas do desenho.
//! 4. Montagem do [`StructuredArtifactPayload`] com os mesmos campos e o mesmo
//!    `kind` do Node; o PNG carrega `svg_markup` + `palette`.
//! 5. Mesa Redonda ([`run_roundtable_deliberation`]): mesma sessão do Node
//!    (`id`, `topic`, `participants`, `turns`, `verdict`, `action_items`,
//!    `model_used`, `created_at`), com o mesmo prompt, o mesmo casamento de
//!    turnos por `agent_role`/índice e os mesmos defaults por departamento.
//!
//! # Diferenças declaradas
//!
//! - **Provedor e modelo**: o Node usa o cliente Gemini com
//!   `responseSchema` e o modelo fixo `gemini-3.1-flash-lite`; aqui o modelo é
//!   injetado pelo chamador e o schema esperado vai no prompt com
//!   `response_format: {"type":"json_object"}`. `model_used` do payload é o
//!   modelo injetado quando a IA respondeu (o Node grava o nome do Gemini).
//! - **Ausência de IA**: no Node, sem `GEMINI_API_KEY` o cliente é nulo e a
//!   função devolve o template local. Aqui o cliente é obrigatório; falha,
//!   timeout ou JSON inválido da chamada caem no mesmo template local, como o
//!   `catch` do Node.
//! - **Timeout**: os 10 s são preservados, mas o future é cancelado no
//!   timeout (o `Drop` do stream fecha a conexão); o Node só rejeita a
//!   promise, deixando a requisição original seguir.
//! - **Renderização binária**: o Node também não gera binário nesta função —
//!   ele devolve o payload estruturado e, no PNG, apenas o SVG. A
//   materialização em PPTX/PDF/PNG (`pptxgenjs`/`jspdf`/`qrcode`, conversão
//   SVG→PNG) fica no grupo de binários do ADR-017 e não é reimplementada aqui.
// - **Normalização do JSON**: slides/seções viram structs tipadas com
//   defaults; itens que não são objetos viram defaults e campos fora do
//   schema são ignorados (o Node repassava o objeto cru). O `||` do JS é
//   reproduzido apenas para strings não vazias.
// - **Cortes**: `slice` do JS conta unidades UTF-16; um par substituto
//   cortado ao meio é descartado inteiro (o Node deixaria um surrogate solto).
// - **Mesa Redonda**: `runRoundtableDeliberation` foi portada nesta fatia. O
//   estado em memória do Node (`serverState.activeRoundtable`
//   e broadcast realtime) continua no Express; a rota `POST /office/roundtable`
//   (`routes/workflows.rs`) emite os mesmos eventos pela ponte e
//!   persiste o veredito em `brain_memories`.
// - A integração com a rota de chat (`routes/chat.rs`) não foi alterada nesta
//   fatia: o artefato é devolvido como payload e o salvamento continua a cargo
//   de [`super::durable_runs::save_artifact`].

use std::time::Duration;

use calmon_services::provider::{ChatMessage, ChatRequest, OpenAiClient, StreamEvent};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::clock::{base36, format_iso_ms, system_now_ms};
use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};

/// Tempo máximo de cada chamada ao modelo (`withTimeout(..., 10000)`).
pub const ARTIFACT_MODEL_TIMEOUT: Duration = Duration::from_secs(10);

/// Tema padrão quando o pedido chega vazio (`'Projeto Estratégico'`).
pub const DEFAULT_TOPIC: &str = "Projeto Estratégico";

/// Nome padrão do assistente (`'Calmon IA'`).
pub const DEFAULT_ASSISTANT: &str = "Calmon IA";

/// Instrução de sistema comum às três chamadas.
///
/// O Node não envia instrução de sistema (o Gemini recebe só `contents`); ela
/// existe aqui para reforçar o modo JSON do protocolo OpenAI-compatible.
const SYSTEM_INSTRUCTION: &str = "Você é o estruturador de artefatos do Calmon Studio. Responda em português do Brasil e devolva SOMENTE um objeto JSON válido, sem markdown, sem comentários e sem texto fora do JSON.";

/// Tipo de artefato gerado (`kind` do payload do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArtifactKind {
    /// Apresentação de slides.
    Pptx,
    /// Relatório diagramado.
    Pdf,
    /// Pôster visual (SVG no payload).
    Png,
}

impl ArtifactKind {
    /// Rótulo usado no payload e na entrada do Node (`pptx`, `pdf`, `png`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pptx => "pptx",
            Self::Pdf => "pdf",
            Self::Png => "png",
        }
    }

    /// Converte o rótulo recebido do cliente; `None` para formato inválido.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "pptx" => Some(Self::Pptx),
            "pdf" => Some(Self::Pdf),
            "png" => Some(Self::Png),
            _ => None,
        }
    }
}

/// Item de slide (`SlideArtifactItem` do Node).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SlideArtifactItem {
    /// Título do slide (default vazio).
    #[serde(default)]
    pub title: String,
    /// Subtítulo curto, omitido quando ausente.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    /// Bullets práticos (só strings do JSON original são mantidas).
    #[serde(default)]
    pub bullets: Vec<String>,
    /// Notas do apresentador; no JSON do Node a chave é `speakerNotes`.
    #[serde(
        rename = "speakerNotes",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub speaker_notes: Option<String>,
    /// Cor de destaque opcional.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
}

/// Seção do relatório PDF (`PdfArtifactSection` do Node).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfArtifactSection {
    /// Título da seção (default vazio).
    #[serde(default)]
    pub heading: String,
    /// Parágrafo denso (default vazio).
    #[serde(default)]
    pub body: String,
    /// Destaques objetivos, omitidos quando ausentes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlights: Option<Vec<String>>,
}

/// Payload estruturado do artefato (`StructuredArtifactPayload` do Node).
///
/// Os campos opcionais seguem o `?:` do TypeScript: são omitidos na
/// serialização quando ausentes, como `JSON.stringify` faz com `undefined`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StructuredArtifactPayload {
    /// Id curto no formato `art_{base36(ms)}`.
    pub id: String,
    /// Tipo do artefato.
    pub kind: ArtifactKind,
    /// Título final (do modelo ou do template local).
    pub title: String,
    /// Subtítulo final.
    pub subtitle: String,
    /// Autor (nome do assistente).
    pub author: String,
    /// Instante de criação ISO-8601 UTC (`new Date().toISOString()`).
    pub created_at: String,
    /// Slides (só em `pptx`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slides: Option<Vec<SlideArtifactItem>>,
    /// Seções (só em `pdf`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sections: Option<Vec<PdfArtifactSection>>,
    /// SVG do pôster (só em `png`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub svg_markup: Option<String>,
    /// Paleta fixa do pôster Obsidian (só em `png`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<Vec<String>>,
    /// Modelo usado (`gemini-3.1-flash-lite` no Node; aqui o injetado) ou o
    /// rótulo do template local.
    pub model_used: String,
}

/// Entrada de [`generate_structured_artifact`].
#[derive(Debug, Clone)]
pub struct StructuredArtifactInput {
    /// Tipo do artefato.
    pub kind: ArtifactKind,
    /// Tema pedido pelo usuário.
    pub topic: String,
    /// Contexto extra anexado ao prompt (texto da resposta, por exemplo).
    pub context: Option<String>,
    /// Nome do assistente que assina o artefato.
    pub assistant_name: Option<String>,
    /// Relógio injetável em milissegundos (default: relógio do sistema).
    pub now_ms: Option<i64>,
    /// Id explícito (default: `art_{base36(now_ms)}`).
    pub id: Option<String>,
}

impl StructuredArtifactInput {
    /// Entrada mínima: tipo + tema.
    pub fn new(kind: ArtifactKind, topic: impl Into<String>) -> Self {
        Self {
            kind,
            topic: topic.into(),
            context: None,
            assistant_name: None,
            now_ms: None,
            id: None,
        }
    }

    /// Define o contexto extra do prompt.
    pub fn context(mut self, context: impl Into<String>) -> Self {
        self.context = Some(context.into());
        self
    }

    /// Define o nome do assistente.
    pub fn assistant_name(mut self, name: impl Into<String>) -> Self {
        self.assistant_name = Some(name.into());
        self
    }

    /// Fixa o relógio (testes e chamadores determinísticos).
    pub fn now_ms(mut self, now_ms: i64) -> Self {
        self.now_ms = Some(now_ms);
        self
    }

    /// Fixa o id (testes e chamadores determinísticos).
    pub fn id(mut self, id: impl Into<String>) -> Self {
        self.id = Some(id.into());
        self
    }
}

/// Gera o artefato estruturado do chat (contraparte de `generateStructuredArtifact`).
///
/// Tenta o modelo injetado uma vez (timeout de [`ARTIFACT_MODEL_TIMEOUT`]); se
/// a chamada falhar, estourar o tempo ou devolver JSON inválido/incompleto,
/// devolve o template estruturado local correspondente, como o Node faz no
/// `catch`/validação. Só devolve `Err` para configuração inválida (modelo
/// vazio), nunca por falha do provedor.
pub async fn generate_structured_artifact(
    client: &OpenAiClient,
    model: &str,
    input: StructuredArtifactInput,
) -> Result<StructuredArtifactPayload, String> {
    let model = model.trim();
    if model.is_empty() {
        return Err("modelo vazio: informe o modelo do provedor".to_owned());
    }

    // `(input.topic || 'Projeto Estratégico').trim()`: o `||` só troca a
    // string vazia; whitespace puro é truthy e o trim o esvazia depois.
    let topic = normalize_topic(&input.topic);
    let assistant_name = normalize_assistant(input.assistant_name.as_deref());
    let context = input
        .context
        .as_deref()
        .filter(|context| !context.is_empty());

    let now_ms = input.now_ms.unwrap_or_else(system_now_ms);
    let created_at = format_iso_ms(now_ms);
    let id = input
        .id
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| format!("art_{}", base36(now_ms.max(0) as u128)));

    match input.kind {
        ArtifactKind::Pptx => {
            if let Some(text) = ask_model(client, model, &pptx_prompt(&topic, context)).await {
                if let Some(payload) =
                    interpret_pptx(&text, &topic, &assistant_name, &id, &created_at, model)
                {
                    return Ok(payload);
                }
            }
            Ok(fallback_pptx(&topic, &assistant_name, &id, &created_at))
        }
        ArtifactKind::Pdf => {
            if let Some(text) = ask_model(client, model, &pdf_prompt(&topic, context)).await {
                if let Some(payload) =
                    interpret_pdf(&text, &topic, &assistant_name, &id, &created_at, model)
                {
                    return Ok(payload);
                }
            }
            Ok(fallback_pdf(&topic, &assistant_name, &id, &created_at))
        }
        ArtifactKind::Png => {
            let mut visual = default_png_visual(&topic, &assistant_name);
            if let Some(text) = ask_model(client, model, &png_prompt(&topic)).await {
                if let Some(from_model) = interpret_png(&text) {
                    visual.title = from_model.title;
                    visual.subtitle = from_model
                        .subtitle
                        .unwrap_or_else(|| visual.subtitle.clone());
                    if !from_model.tags.is_empty() {
                        visual.tags = from_model.tags;
                    }
                    visual.model_used = model.to_owned();
                }
            }
            Ok(png_payload(&visual, &assistant_name, &id, &created_at))
        }
    }
}

/// Template determinístico do artefato, sem chamar o modelo.
///
/// É o caminho do Node quando a IA não está disponível (cliente Gemini nulo):
/// `pptx`/`pdf` caem nos mesmos templates locais de [`generate_structured_artifact`]
/// e `png` no pôster padrão Obsidian. A rota de exportação das apresentações usa
/// esta função quando o processo não tem runtime de IA injetado.
pub fn generate_structured_artifact_fallback(
    input: StructuredArtifactInput,
) -> StructuredArtifactPayload {
    let topic = normalize_topic(&input.topic);
    let assistant_name = normalize_assistant(input.assistant_name.as_deref());
    let now_ms = input.now_ms.unwrap_or_else(system_now_ms);
    let created_at = format_iso_ms(now_ms);
    let id = input
        .id
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| format!("art_{}", base36(now_ms.max(0) as u128)));

    match input.kind {
        ArtifactKind::Pptx => fallback_pptx(&topic, &assistant_name, &id, &created_at),
        ArtifactKind::Pdf => fallback_pdf(&topic, &assistant_name, &id, &created_at),
        ArtifactKind::Png => png_payload(
            &default_png_visual(&topic, &assistant_name),
            &assistant_name,
            &id,
            &created_at,
        ),
    }
}

/// Estado visual padrão do pôster (antes de qualquer sobrescrita do modelo).
fn default_png_visual(topic: &str, assistant_name: &str) -> PngVisual {
    PngVisual {
        title: topic.to_owned(),
        subtitle: format!("Composição visual criada por {assistant_name} + Vega"),
        tags: default_png_tags(),
        model_used: "estúdio-vetorial-obsidian".to_owned(),
    }
}

/// Payload final do pôster com o SVG desenhado a partir do estado visual.
fn png_payload(
    visual: &PngVisual,
    assistant_name: &str,
    id: &str,
    created_at: &str,
) -> StructuredArtifactPayload {
    StructuredArtifactPayload {
        id: id.to_owned(),
        kind: ArtifactKind::Png,
        title: visual.title.clone(),
        subtitle: visual.subtitle.clone(),
        author: assistant_name.to_owned(),
        created_at: created_at.to_owned(),
        slides: None,
        sections: None,
        svg_markup: Some(build_obsidian_svg_poster(
            &visual.title,
            &visual.subtitle,
            &visual.tags,
        )),
        palette: Some(vec![
            "#0B0D12".to_owned(),
            "#12161F".to_owned(),
            "#F97316".to_owned(),
            "#FB923C".to_owned(),
            "#F3F4F6".to_owned(),
        ]),
        model_used: visual.model_used.clone(),
    }
}

/// `(raw || fallback).trim()` com o `trim` do JS.
fn normalize_or_trim(raw: &str, fallback: &str) -> String {
    js_trim(if raw.is_empty() { fallback } else { raw })
}

/// `(value || 'Projeto Estratégico').trim()` com o `trim` do JS.
fn normalize_topic(raw: &str) -> String {
    normalize_or_trim(raw, DEFAULT_TOPIC)
}

/// `(assistantName || 'Calmon IA').trim()` com o `trim` do JS.
fn normalize_assistant(raw: Option<&str>) -> String {
    js_trim(
        raw.filter(|name| !name.is_empty())
            .unwrap_or(DEFAULT_ASSISTANT),
    )
}

/// `String.prototype.trim`: remove o whitespace do JS nas pontas.
fn js_trim(text: &str) -> String {
    text.trim_matches(is_js_whitespace).to_owned()
}

/// Prompt do `pptx`, idêntico ao do Node (o schema esperado é acrescentado
/// porque o protocolo OpenAI-compatible não tem `responseSchema`).
fn pptx_prompt(topic: &str, context: Option<&str>) -> String {
    let extra = context
        .map(|context| format!("Contexto extra: {context}"))
        .unwrap_or_default();
    format!(
        "Crie uma apresentação PowerPoint executiva em português sobre: \"{topic}\". {extra} Gere exatamente 5 slides objetivos com título, subtítulo curto, 3-4 bullets práticos e notas do apresentador.\n\nFormato JSON esperado: {{\"title\": string, \"subtitle\": string, \"slides\": [{{\"title\": string, \"subtitle\": string, \"bullets\": string[], \"speakerNotes\": string}}]}}"
    )
}

/// Prompt do `pdf`, idêntico ao do Node (com o schema esperado em texto).
fn pdf_prompt(topic: &str, context: Option<&str>) -> String {
    let extra = context
        .map(|context| format!("Contexto extra: {context}"))
        .unwrap_or_default();
    format!(
        "Crie um relatório executivo bem diagramado em português para exportar em PDF sobre: \"{topic}\". {extra} Gere 4 seções detalhadas com título, parágrafo denso e 3 destaques objetivos cada.\n\nFormato JSON esperado: {{\"title\": string, \"subtitle\": string, \"sections\": [{{\"heading\": string, \"body\": string, \"highlights\": string[]}}]}}"
    )
}

/// Prompt do `png`, idêntico ao do Node (com o schema esperado em texto).
fn png_prompt(topic: &str) -> String {
    format!(
        "Crie um título impactante (máx 44 caracteres), um subtítulo (máx 90 caracteres) e 3 tópicos curtos (máx 24 caracteres cada) em português para um poster/banner visual sobre: \"{topic}\".\n\nFormato JSON esperado: {{\"title\": string, \"subtitle\": string, \"tags\": string[]}}"
    )
}

/// Uma chamada de completion em modo JSON, com o timeout do Node.
///
/// Devolve `None` em qualquer falha (conexão, HTTP, stream ou timeout), o que
/// equivale ao `catch` do Node em volta de `withTimeout`.
async fn ask_model(client: &OpenAiClient, model: &str, prompt: &str) -> Option<String> {
    let mut request = ChatRequest::new(vec![
        ChatMessage::system(SYSTEM_INSTRUCTION),
        ChatMessage::user(prompt),
    ])
    .model(model);
    request.response_format = Some(json!({ "type": "json_object" }));

    let read = async {
        let mut stream = client.stream_chat(request).await.ok()?;
        let mut text = String::new();
        while let Some(event) = stream.recv().await {
            match event {
                StreamEvent::TextDelta(delta) => text.push_str(&delta),
                StreamEvent::Completed(_) => break,
                StreamEvent::Failed(_) => return None,
                StreamEvent::Started { .. }
                | StreamEvent::ReasoningDelta(_)
                | StreamEvent::ToolCallDelta(_) => {}
            }
        }
        Some(text)
    };
    tokio::time::timeout(ARTIFACT_MODEL_TIMEOUT, read)
        .await
        .ok()
        .flatten()
}

/// `JSON.parse((text || '{}').trim())` do Node.
///
/// Texto vazio vira `{}` (por causa do `|| '{}'`); JSON inválido devolve
/// `None`, como o `throw` capturado pelo `catch`.
fn parse_model_json(text: &str) -> Option<Value> {
    let trimmed = js_trim(text);
    let source = if trimmed.is_empty() { "{}" } else { &trimmed };
    serde_json::from_str(source).ok()
}

/// `value || fallback` quando `value` é string não vazia.
fn js_fallback_str(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(Value::String(text)) if !text.is_empty() => text.clone(),
        _ => fallback.to_owned(),
    }
}

/// `if (value)` para o caso de uso do Node: string não vazia.
fn js_truthy_str(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) if !text.is_empty() => Some(text.clone()),
        _ => None,
    }
}

/// Strings de um array JSON, ignorando itens de outro tipo.
fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// String opcional: só `Some` quando a chave existe como string.
fn optional_string(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

/// Um slide do JSON do modelo.
fn slide_item(item: &Value) -> SlideArtifactItem {
    SlideArtifactItem {
        title: item
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        subtitle: optional_string(item.get("subtitle")),
        bullets: string_array(item.get("bullets")),
        speaker_notes: optional_string(item.get("speakerNotes")),
        accent: optional_string(item.get("accent")),
    }
}

/// Uma seção do JSON do modelo.
fn pdf_section(item: &Value) -> PdfArtifactSection {
    PdfArtifactSection {
        heading: item
            .get("heading")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        body: item
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        highlights: item
            .get("highlights")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            }),
    }
}

/// Interpreta a resposta do `pptx`: `None` quando não passa na validação do
/// Node (`Array.isArray(slides) && slides.length >= 2`).
fn interpret_pptx(
    text: &str,
    topic: &str,
    assistant_name: &str,
    id: &str,
    created_at: &str,
    model_used: &str,
) -> Option<StructuredArtifactPayload> {
    let parsed = parse_model_json(text)?;
    let slides = parsed.get("slides").and_then(Value::as_array)?;
    if slides.len() < 2 {
        return None;
    }
    Some(StructuredArtifactPayload {
        id: id.to_owned(),
        kind: ArtifactKind::Pptx,
        title: js_fallback_str(parsed.get("title"), topic),
        subtitle: js_fallback_str(
            parsed.get("subtitle"),
            &format!("Apresentação estruturada por {assistant_name}"),
        ),
        author: assistant_name.to_owned(),
        created_at: created_at.to_owned(),
        slides: Some(slides.iter().map(slide_item).collect()),
        sections: None,
        svg_markup: None,
        palette: None,
        model_used: model_used.to_owned(),
    })
}

/// Interpreta a resposta do `pdf`: `None` quando não passa na validação do
/// Node (`Array.isArray(sections) && sections.length >= 2`).
fn interpret_pdf(
    text: &str,
    topic: &str,
    assistant_name: &str,
    id: &str,
    created_at: &str,
    model_used: &str,
) -> Option<StructuredArtifactPayload> {
    let parsed = parse_model_json(text)?;
    let sections = parsed.get("sections").and_then(Value::as_array)?;
    if sections.len() < 2 {
        return None;
    }
    Some(StructuredArtifactPayload {
        id: id.to_owned(),
        kind: ArtifactKind::Pdf,
        title: js_fallback_str(parsed.get("title"), topic),
        subtitle: js_fallback_str(
            parsed.get("subtitle"),
            &format!("Relatório diagramado por {assistant_name}"),
        ),
        author: assistant_name.to_owned(),
        created_at: created_at.to_owned(),
        slides: None,
        sections: Some(sections.iter().map(pdf_section).collect()),
        svg_markup: None,
        palette: None,
        model_used: model_used.to_owned(),
    })
}

/// Campos visuais que o modelo pode sobrescrever no pôster.
#[derive(Debug, Clone, PartialEq, Eq)]
struct PngVisualFromModel {
    title: String,
    subtitle: Option<String>,
    tags: Vec<String>,
}

/// Interpreta a resposta do `png`: só vale quando `parsed.title` é truthy
/// (string não vazia), como o `if (parsed.title)` do Node.
fn interpret_png(text: &str) -> Option<PngVisualFromModel> {
    let parsed = parse_model_json(text)?;
    let title = js_truthy_str(parsed.get("title"))?;
    let tags = string_array(parsed.get("tags"));
    Some(PngVisualFromModel {
        title,
        subtitle: optional_string(parsed.get("subtitle")).filter(|subtitle| !subtitle.is_empty()),
        tags,
    })
}

/// Estado visual do pôster antes do desenho.
#[derive(Debug, Clone)]
struct PngVisual {
    title: String,
    subtitle: String,
    tags: Vec<String>,
    model_used: String,
}

/// Tags padrão do pôster quando o modelo não respondeu.
fn default_png_tags() -> Vec<String> {
    vec![
        "Identidade Obsidian & Laranja".to_owned(),
        "Alta definição 1200×675".to_owned(),
        "Pronto para download .PNG".to_owned(),
    ]
}

/// Template local do `pptx` (usado sem IA, em falha ou JSON incompleto).
fn fallback_pptx(
    topic: &str,
    assistant_name: &str,
    id: &str,
    created_at: &str,
) -> StructuredArtifactPayload {
    let slide = |title: &str, subtitle: &str, bullets: [&str; 3], notes: &str| SlideArtifactItem {
        title: title.to_owned(),
        subtitle: Some(subtitle.to_owned()),
        bullets: bullets.iter().map(|bullet| (*bullet).to_owned()).collect(),
        speaker_notes: Some(notes.to_owned()),
        accent: None,
    };
    StructuredArtifactPayload {
        id: id.to_owned(),
        kind: ArtifactKind::Pptx,
        title: topic.to_owned(),
        subtitle: format!("Apresentação executiva gerada por {assistant_name} + Dante"),
        author: assistant_name.to_owned(),
        created_at: created_at.to_owned(),
        slides: Some(vec![
            slide(
                topic,
                "Visão Geral & Contexto Estratégico",
                [
                    "Objetivo central e resultados esperados no curto e médio prazo",
                    "Alinhamento entre pessoas, processos e automação inteligente",
                    "Indicadores claros para acompanhamento semanal",
                ],
                "Abra contextualizando o propósito central da apresentação e os ganhos imediatos.",
            ),
            slide(
                "Diagnóstico & Oportunidades",
                "Cenário atual mapeado pelos especialistas",
                [
                    "Pontos fortes já consolidados na operação atual",
                    "Gargalos repetitivos elegíveis para automação via fluxos",
                    "Oportunidades de ganho rápido com baixo risco operacional",
                ],
                "Destaque os gargalos prioritários que motivam a proposta.",
            ),
            slide(
                "Arquitetura & Plano de Ação",
                "Execução faseada em marcos verificáveis",
                [
                    "Fase 1: Fundação, governança e métricas de linha de base",
                    "Fase 2: Automação de rotinas críticas e integração de contexto",
                    "Fase 3: Escala assistida com revisões periódicas de qualidade",
                ],
                "Mostre como cada entrega é validada antes de avançar para o próximo ciclo.",
            ),
            slide(
                "Segurança, Qualidade & Governança",
                "Proteção de dados e critérios de aprovação",
                [
                    "Isolamento de credenciais e dados sensíveis em cofre protegido",
                    "Aprovação humana obrigatória para ações de alto impacto",
                    "Auditoria contínua e histórico versionado de alterações",
                ],
                "Reforce a confiabilidade e a transparência das decisões.",
            ),
            slide(
                "Próximos Passos Imediatos",
                "Checklist para os próximos 7 dias",
                [
                    "Validar responsáveis e prioridades da primeira entrega",
                    "Ativar rotina proativa no Flow Architect para acompanhamento",
                    "Revisar resultados na próxima Mesa Redonda da equipe",
                ],
                "Encerre convidando o público para alinhar o primeiro marco.",
            ),
        ]),
        sections: None,
        svg_markup: None,
        palette: None,
        model_used: "estruturador-local".to_owned(),
    }
}

/// Template local do `pdf` (usado sem IA, em falha ou JSON incompleto).
fn fallback_pdf(
    topic: &str,
    assistant_name: &str,
    id: &str,
    created_at: &str,
) -> StructuredArtifactPayload {
    let section = |heading: &str, body: String, highlights: [&str; 3]| PdfArtifactSection {
        heading: heading.to_owned(),
        body,
        highlights: Some(
            highlights
                .iter()
                .map(|highlight| (*highlight).to_owned())
                .collect(),
        ),
    };
    StructuredArtifactPayload {
        id: id.to_owned(),
        kind: ArtifactKind::Pdf,
        title: topic.to_owned(),
        subtitle: format!("Relatório Técnico & Executivo · {assistant_name}"),
        author: assistant_name.to_owned(),
        created_at: created_at.to_owned(),
        slides: None,
        sections: Some(vec![
            section(
                "1. Resumo Executivo",
                format!(
                    "Este documento consolida a análise estruturada sobre \"{topic}\", reunindo recomendações práticas, critérios de qualidade e próximos passos verificáveis para execução segura."
                ),
                [
                    "Escopo delimitado com critérios claros de sucesso",
                    "Compatível com fluxos automatizados e memória compartilhada",
                    "Pronto para revisão e distribuição em formato PDF",
                ],
            ),
            section(
                "2. Análise & Pontos Críticos",
                "A avaliação combinou perspectivas de estratégia, arquitetura, experiência do usuário e segurança preventiva para reduzir retrabalho e acelerar entregas de alto valor.".to_owned(),
                [
                    "Priorização de tarefas de maior retorno imediato",
                    "Mitigação antecipada de riscos de privacidade e dados",
                    "Padronização visual e documentação viva no Segundo Cérebro",
                ],
            ),
            section(
                "3. Plano Recomendado de Implementação",
                "Recomenda-se executar em ciclos curtos com validação visual e métricas objetivas ao final de cada marco, mantendo checkpoints reversíveis e governança clara.".to_owned(),
                [
                    "Semana 1: Validação de requisitos e configuração inicial",
                    "Semana 2: Integração das fontes e testes automatizados",
                    "Semana 3: Operação assistida e medição de resultados",
                ],
            ),
        ]),
        svg_markup: None,
        palette: None,
        model_used: "diagramador-local".to_owned(),
    }
}

/// Escapa texto para XML na mesma ordem do `escapeXml` do Node (`&` primeiro).
fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Pôster vetorial Obsidian/Laranja (`buildObsidianSvgPoster` do Node).
///
/// Título cortado em 56 unidades UTF-16, subtítulo em 110 e cada tag em 26,
/// no máximo 3 tags; o escape XML vem depois do corte, como no Node.
fn build_obsidian_svg_poster(title: &str, subtitle: &str, tags: &[String]) -> String {
    let safe_title = escape_xml(&slice_utf16(title, 56));
    let safe_sub = escape_xml(&slice_utf16(subtitle, 110));
    let safe_tags: Vec<String> = tags
        .iter()
        .take(3)
        .map(|tag| escape_xml(&slice_utf16(tag, 26)))
        .collect();

    let tags_svg: String = safe_tags
        .iter()
        .enumerate()
        .map(|(index, tag)| {
            format!(
                "\n    <g transform=\"translate(0, {})\">\n      <rect x=\"0\" y=\"0\" width=\"8\" height=\"28\" rx=\"4\" fill=\"#F97316\" />\n      <text x=\"24\" y=\"21\" fill=\"#E5E7EB\" font-family=\"DM Sans, Arial, sans-serif\" font-size=\"20\" font-weight=\"500\">{tag}</text>\n    </g>",
                index * 54
            )
        })
        .collect();

    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0B0D12" />
      <stop offset="55%" stop-color="#12161F" />
      <stop offset="100%" stop-color="#1B1410" />
    </linearGradient>
    <radialGradient id="glow" cx="78%" cy="32%" r="48%">
      <stop offset="0%" stop-color="#F97316" stop-opacity="0.34" />
      <stop offset="60%" stop-color="#FB923C" stop-opacity="0.08" />
      <stop offset="100%" stop-color="#0B0D12" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#F97316" />
      <stop offset="100%" stop-color="#FB923C" />
    </linearGradient>
  </defs>
  <rect width="1200" height="675" fill="url(#bg)" />
  <rect width="1200" height="675" fill="url(#glow)" />
  <g stroke="rgba(255,255,255,0.05)" stroke-width="1">
    <line x1="0" y1="135" x2="1200" y2="135" />
    <line x1="0" y1="270" x2="1200" y2="270" />
    <line x1="0" y1="405" x2="1200" y2="405" />
    <line x1="0" y1="540" x2="1200" y2="540" />
    <line x1="240" y1="0" x2="240" y2="675" />
    <line x1="480" y1="0" x2="480" y2="675" />
    <line x1="720" y1="0" x2="720" y2="675" />
    <line x1="960" y1="0" x2="960" y2="675" />
  </g>
  <!-- Geometric Obsidian Emblem -->
  <g transform="translate(930, 320)">
    <polygon points="0,-145 126,-72 126,72 0,145 -126,72 -126,-72" fill="#12161F" stroke="#F97316" stroke-width="2.5" opacity="0.95" />
    <polygon points="0,-98 85,-49 85,49 0,98 -85,49 -85,-49" fill="none" stroke="#FB923C" stroke-width="1.5" opacity="0.65" />
    <circle cx="0" cy="0" r="34" fill="url(#accent)" opacity="0.9" />
    <circle cx="0" cy="0" r="14" fill="#0B0D12" />
  </g>
  <rect x="76" y="88" width="76" height="5" rx="2.5" fill="url(#accent)" />
  <text x="76" y="138" fill="#FB923C" font-family="Plus Jakarta Sans, Arial, sans-serif" font-size="18" font-weight="600" letter-spacing="2">ARTEFATO VISUAL · ESTÚDIO OBSIDIAN</text>
  <text x="76" y="232" fill="#F3F4F6" font-family="Plus Jakarta Sans, Arial, sans-serif" font-size="46" font-weight="700">{safe_title}</text>
  <text x="76" y="286" fill="#9CA3AF" font-family="DM Sans, Arial, sans-serif" font-size="22">{safe_sub}</text>
  <g transform="translate(76, 420)">
    {tags_svg}
  </g>
  <line x1="76" y1="612" x2="1124" y2="612" stroke="rgba(255,255,255,0.1)" stroke-width="1" />
  <text x="76" y="644" fill="#6B7280" font-family="JetBrains Mono, monospace" font-size="14">EXPORTAÇÃO NATIVA PNG · 1200×675 PX</text>
</svg>"##
    )
}

// ---------------------------------------------------------------------------
// Mesa Redonda (`runRoundtableDeliberation`)
// ---------------------------------------------------------------------------

/// Tema padrão da Mesa Redonda (`'Estratégia do Projeto'`).
pub const DEFAULT_ROUNDTABLE_TOPIC: &str = "Estratégia do Projeto";

/// Papéis pedidos quando o corpo não traz `participant_roles`.
pub const DEFAULT_ROUNDTABLE_ROLES: [&str; 4] = [
    "software_architect",
    "sentinel_security",
    "ux_ui_designer",
    "research_analyst",
];

/// Status da sessão (`RoundtableSession['status']`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoundtableStatus {
    /// Deliberação em andamento (o Node nunca devolve este valor hoje).
    Running,
    /// Deliberação concluída.
    Completed,
}

/// Participante da Mesa Redonda.
///
/// O campo `mission` não está na interface do Node, mas o objeto real o carrega
/// e ele vai no JSON da sessão; aqui ele só é omitido quando ausente.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoundtableParticipant {
    /// Papel do agente (`software_architect`...).
    pub role: String,
    /// Nome do especialista.
    pub name: String,
    /// Nome próprio (`Atlas`, `Kira`...).
    pub proper_name: String,
    /// Departamento (`category` do catálogo, default `engineering`).
    pub department: String,
    /// Missão curta do agente, quando existe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mission: Option<String>,
}

/// Turno de um participante (`RoundtableTurn` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoundtableTurn {
    /// Id do turno (`{sessão}_t{n}`, 1-based).
    pub id: String,
    /// Papel do agente.
    pub agent_role: String,
    /// Nome do especialista.
    pub agent_name: String,
    /// Nome próprio.
    pub agent_proper_name: String,
    /// Departamento.
    pub department: String,
    /// Posição do agente.
    pub stance: String,
    /// Ponto-chave.
    pub key_point: String,
    /// Recomendação concreta.
    pub recommendation: String,
    /// Instante de criação ISO-8601 UTC.
    pub created_at: String,
}

/// Sessão completa da Mesa Redonda (`RoundtableSession` do Node).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoundtableSession {
    /// Id no formato `rt_{base36(ms)}`.
    pub id: String,
    /// Tema normalizado.
    pub topic: String,
    /// Nome do assistente que conduz.
    pub assistant_name: String,
    /// Status da sessão.
    pub status: RoundtableStatus,
    /// Participantes que deliberaram.
    pub participants: Vec<RoundtableParticipant>,
    /// Um turno por participante.
    pub turns: Vec<RoundtableTurn>,
    /// Veredito consolidado.
    pub verdict: String,
    /// Próximos passos objetivos.
    pub action_items: Vec<String>,
    /// Modelo usado ou `conselho-hibrido` no template local.
    pub model_used: String,
    /// Instante de criação ISO-8601 UTC.
    pub created_at: String,
}

/// Entrada de [`run_roundtable_deliberation`].
#[derive(Debug, Clone)]
pub struct RoundtableInput {
    /// Tema da mesa.
    pub topic: String,
    /// Participantes já resolvidos pelo chamador (catálogo de agentes).
    pub participants: Vec<RoundtableParticipant>,
    /// Nome do assistente que conduz.
    pub assistant_name: Option<String>,
    /// Relógio injetável em milissegundos (default: relógio do sistema).
    pub now_ms: Option<i64>,
    /// Id explícito (default: `rt_{base36(now_ms)}`).
    pub id: Option<String>,
}

impl RoundtableInput {
    /// Entrada mínima: tema + participantes.
    pub fn new(topic: impl Into<String>, participants: Vec<RoundtableParticipant>) -> Self {
        Self {
            topic: topic.into(),
            participants,
            assistant_name: None,
            now_ms: None,
            id: None,
        }
    }

    /// Define o nome do assistente.
    pub fn assistant_name(mut self, name: impl Into<String>) -> Self {
        self.assistant_name = Some(name.into());
        self
    }

    /// Fixa o relógio (testes e chamadores determinísticos).
    pub fn now_ms(mut self, now_ms: i64) -> Self {
        self.now_ms = Some(now_ms);
        self
    }

    /// Fixa o id (testes e chamadores determinísticos).
    pub fn id(mut self, id: impl Into<String>) -> Self {
        self.id = Some(id.into());
        self
    }
}

/// Executa a Mesa Redonda (contraparte de `runRoundtableDeliberation`).
///
/// Tenta o modelo injetado uma vez (timeout de [`ARTIFACT_MODEL_TIMEOUT`]); se a
/// chamada falhar, estourar o tempo ou o JSON não trazer turnos e veredito, cai
/// no conselho híbrido local, como o Node. Só devolve `Err` para configuração
/// inválida (modelo vazio).
pub async fn run_roundtable_deliberation(
    client: &OpenAiClient,
    model: &str,
    input: RoundtableInput,
) -> Result<RoundtableSession, String> {
    let model = model.trim();
    if model.is_empty() {
        return Err("modelo vazio: informe o modelo do provedor".to_owned());
    }
    let topic = normalize_or_trim(&input.topic, DEFAULT_ROUNDTABLE_TOPIC);
    let assistant_name = normalize_assistant(input.assistant_name.as_deref());
    let now_ms = input.now_ms.unwrap_or_else(system_now_ms);
    let created_at = format_iso_ms(now_ms);
    let id = input
        .id
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| format!("rt_{}", base36(now_ms.max(0) as u128)));

    let context = RoundtableContext {
        topic: &topic,
        assistant_name: &assistant_name,
        participants: &input.participants,
        id: &id,
        created_at: &created_at,
        model_used: model,
    };

    if let Some(text) = ask_model(client, model, &context.prompt()).await {
        if let Some(session) = context.interpret(&text) {
            return Ok(session);
        }
    }
    Ok(context.fallback())
}

/// Dados já normalizados de uma deliberação.
struct RoundtableContext<'a> {
    topic: &'a str,
    assistant_name: &'a str,
    participants: &'a [RoundtableParticipant],
    id: &'a str,
    created_at: &'a str,
    model_used: &'a str,
}

impl RoundtableContext<'_> {
    /// Prompt idêntico ao do Node (schema esperado acrescentado em texto).
    fn prompt(&self) -> String {
        let roster = self
            .participants
            .iter()
            .map(|participant| {
                format!(
                    "- {} ({}, role={}, depto={})",
                    participant.proper_name,
                    participant.name,
                    participant.role,
                    participant.department
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "Simule uma Mesa Redonda técnica e prática em português conduzida por {assistant} sobre o tema: \"{topic}\".\nParticipantes:\n{roster}\n\nPara cada participante, entregue 1 contribuição curta e incisiva com posição (stance), ponto-chave (key_point) e recomendação concreta (recommendation). No final, entregue o veredito consolidado de {assistant} (verdict) e 3 próximos passos objetivos (action_items).\n\nFormato JSON esperado: {{\"turns\": [{{\"agent_role\": string, \"stance\": string, \"key_point\": string, \"recommendation\": string}}], \"verdict\": string, \"action_items\": string[]}}",
            assistant = self.assistant_name,
            topic = self.topic,
        )
    }

    /// Turno de um participante a partir do JSON do modelo (com defaults).
    fn turn_from_model(
        &self,
        index: usize,
        participant: &RoundtableParticipant,
        model_turns: &[Value],
    ) -> RoundtableTurn {
        // `parsed.turns.find(t => t.agent_role === p.role) || parsed.turns[idx] || {}`
        let matched = model_turns
            .iter()
            .find(|turn| {
                turn.get("agent_role").and_then(Value::as_str) == Some(participant.role.as_str())
            })
            .or_else(|| model_turns.get(index));
        RoundtableTurn {
            id: format!("{}_t{}", self.id, index + 1),
            agent_role: participant.role.clone(),
            agent_name: participant.name.clone(),
            agent_proper_name: participant.proper_name.clone(),
            department: participant.department.clone(),
            stance: js_fallback_str(
                matched.and_then(|turn| turn.get("stance")),
                "Alinhado com ressalvas técnicas",
            ),
            key_point: js_fallback_str(
                matched.and_then(|turn| turn.get("key_point")),
                &format!(
                    "Avaliação do impacto de \"{}\" sob a ótica de {}.",
                    self.topic, participant.name
                ),
            ),
            recommendation: js_fallback_str(
                matched.and_then(|turn| turn.get("recommendation")),
                "Executar em fases com validação mensurável.",
            ),
            created_at: self.created_at.to_owned(),
        }
    }

    /// Interpreta a resposta do modelo: exige turnos e veredito, como o Node.
    fn interpret(&self, text: &str) -> Option<RoundtableSession> {
        let parsed = parse_model_json(text)?;
        let model_turns = parsed.get("turns").and_then(Value::as_array)?;
        if model_turns.is_empty() {
            return None;
        }
        let verdict = js_truthy_str(parsed.get("verdict"))?;
        Some(RoundtableSession {
            id: self.id.to_owned(),
            topic: self.topic.to_owned(),
            assistant_name: self.assistant_name.to_owned(),
            status: RoundtableStatus::Completed,
            participants: self.participants.to_vec(),
            turns: self
                .participants
                .iter()
                .enumerate()
                .map(|(index, participant)| self.turn_from_model(index, participant, model_turns))
                .collect(),
            verdict,
            action_items: string_array(parsed.get("action_items")),
            model_used: self.model_used.to_owned(),
            created_at: self.created_at.to_owned(),
        })
    }

    /// Conselho híbrido local: heurística por departamento/papel do Node.
    fn fallback(&self) -> RoundtableSession {
        let turns = self
            .participants
            .iter()
            .enumerate()
            .map(|(index, participant)| {
                let is_security = participant.department == "security"
                    || participant.role.contains("security");
                let is_design = participant.department == "design"
                    || participant.role.contains("design");
                let is_data =
                    participant.department == "data" || participant.role.contains("research");
                let (stance, key_point, recommendation) = if is_security {
                    (
                        "Segurança & privacidade primeiro".to_owned(),
                        format!(
                            "Garantir que \"{}\" proteja dados sensíveis com execução local quando houver segredos.",
                            self.topic
                        ),
                        "Aplicar política de aprovação humana antes de ações críticas.".to_owned(),
                    )
                } else if is_design {
                    (
                        "Clareza visual e simplicidade".to_owned(),
                        format!(
                            "Reduzir atrito na jornada de \"{}\" com entregas visuais diretas e fáceis de revisar.",
                            self.topic
                        ),
                        "Entregar protótipo/preview imediato no Painel de Artefatos.".to_owned(),
                    )
                } else if is_data {
                    (
                        "Decisão guiada por fontes e evidências".to_owned(),
                        "Cruzar referências atualizadas e salvar o aprendizado consolidado no Segundo Cérebro."
                            .to_owned(),
                        "Anexar citações e métricas claras no resumo final.".to_owned(),
                    )
                } else {
                    (
                        "Arquitetura escalável e pragmática".to_owned(),
                        format!(
                            "Dividir \"{}\" em etapas desacopladas com validação automática em cada entrega.",
                            self.topic
                        ),
                        "Iniciar pelo núcleo funcional e expandir por módulos testáveis.".to_owned(),
                    )
                };
                RoundtableTurn {
                    id: format!("{}_t{}", self.id, index + 1),
                    agent_role: participant.role.clone(),
                    agent_name: participant.name.clone(),
                    agent_proper_name: participant.proper_name.clone(),
                    department: participant.department.clone(),
                    stance,
                    key_point,
                    recommendation,
                    created_at: self.created_at.to_owned(),
                }
            })
            .collect();
        RoundtableSession {
            id: self.id.to_owned(),
            topic: self.topic.to_owned(),
            assistant_name: self.assistant_name.to_owned(),
            status: RoundtableStatus::Completed,
            participants: self.participants.to_vec(),
            turns,
            verdict: format!(
                "{} consolidou o consenso da Mesa Redonda sobre \"{}\": combinar execução híbrida segura (priorizando privacidade), experiência simples para revisão rápida e registro automático das decisões no Segundo Cérebro.",
                self.assistant_name, self.topic
            ),
            action_items: vec![
                format!(
                    "Definir o primeiro entregável prático sobre \"{}\" (PDF, Slides ou Fluxo)",
                    self.topic
                ),
                "Manter dados sensíveis protegidos sob validação da Kira (Segurança)".to_owned(),
                "Automatizar o acompanhamento recorrente via Flow Architect".to_owned(),
            ],
            model_used: "conselho-hibrido".to_owned(),
            created_at: self.created_at.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T0: i64 = 1_700_000_000_000;

    // ---- normalização de entrada ----

    #[test]
    fn tema_vazio_usa_default_e_whitespace_vira_vazio_como_o_js() {
        assert_eq!(normalize_topic(""), "Projeto Estratégico");
        assert_eq!(normalize_topic("  Tema  "), "Tema");
        // `'   ' || default` é truthy no JS: o trim depois esvazia.
        assert_eq!(normalize_topic("   "), "");
    }

    #[test]
    fn nome_do_assistente_segue_o_ou_do_js() {
        assert_eq!(normalize_assistant(None), "Calmon IA");
        assert_eq!(normalize_assistant(Some("")), "Calmon IA");
        assert_eq!(normalize_assistant(Some(" Aurora ")), "Aurora");
        assert_eq!(normalize_assistant(Some("  ")), "");
    }

    #[test]
    fn tipo_do_artefato_aceita_os_tres_rotulos() {
        assert_eq!(ArtifactKind::parse("PPTX"), Some(ArtifactKind::Pptx));
        assert_eq!(ArtifactKind::parse(" pdf "), Some(ArtifactKind::Pdf));
        assert_eq!(ArtifactKind::parse("png"), Some(ArtifactKind::Png));
        assert_eq!(ArtifactKind::parse("docx"), None);
        assert_eq!(ArtifactKind::Pptx.as_str(), "pptx");
    }

    // ---- escape e SVG ----

    #[test]
    fn escape_xml_na_mesma_ordem_do_node() {
        assert_eq!(
            escape_xml("A&B <x> \"y\" 'z'"),
            "A&amp;B &lt;x&gt; &quot;y&quot; &apos;z&apos;"
        );
        // O & criado pelo escape de < não é escapado de novo.
        assert_eq!(escape_xml("<a>"), "&lt;a&gt;");
        assert_eq!(escape_xml(""), "");
    }

    #[test]
    fn svg_corta_por_utf16_limita_tags_e_escapa() {
        // 40 emojis = 80 unidades UTF-16; o corte de 56 mantém 28 emojis.
        let title = "🎯".repeat(40);
        let subtitle = "s".repeat(120);
        let tags = vec![
            "a".repeat(30),
            "b<".to_owned(),
            "c".to_owned(),
            "quarta".to_owned(),
        ];
        let svg = build_obsidian_svg_poster(&title, &subtitle, &tags);

        assert!(svg.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\""));
        assert!(svg.ends_with("</svg>"));
        assert_eq!(svg.matches("🎯").count(), 28);
        assert!(svg.contains(&"s".repeat(110)));
        assert!(!svg.contains(&"s".repeat(111)));
        // Três grupos de tag, no passo de 54 px; a quarta é ignorada.
        assert!(svg.contains("translate(0, 0)"));
        assert!(svg.contains("translate(0, 54)"));
        assert!(svg.contains("translate(0, 108)"));
        assert!(!svg.contains("translate(0, 162)"));
        assert!(!svg.contains("quarta"));
        // Corte de 26 antes do escape; a tag "b<" virou "b&lt;".
        assert!(svg.contains(&format!(">{}<", "a".repeat(26))));
        assert!(svg.contains("b&lt;"));
    }

    // ---- parsing e fallback do JSON ----

    #[test]
    fn json_vazio_ou_invalido_nao_produz_payload() {
        // `(text || '{}')` parseia para um objeto vazio, sem slides.
        assert!(interpret_pptx("", "Tema", "Calmon", "art_1", "agora", "m").is_none());
        assert!(interpret_pptx("não é json", "Tema", "Calmon", "art_1", "agora", "m").is_none());
        assert!(interpret_pptx("[1,2]", "Tema", "Calmon", "art_1", "agora", "m").is_none());
        assert!(interpret_pdf("{}", "Tema", "Calmon", "art_1", "agora", "m").is_none());
    }

    #[test]
    fn slides_insuficientes_caem_no_fallback() {
        let one_slide = json!({ "slides": [{ "title": "único" }] }).to_string();
        assert!(interpret_pptx(&one_slide, "Tema", "Calmon", "art_1", "agora", "m").is_none());
        let two_sections = json!({ "sections": [{ "heading": "a" }, { "heading": "b" }] });
        assert!(interpret_pdf(
            &two_sections.to_string(),
            "Tema",
            "Calmon",
            "art_1",
            "agora",
            "m"
        )
        .is_some());
    }

    #[test]
    fn slides_validos_viram_payload_normalizado() {
        let text = json!({
            "title": "Plano Aurora",
            "slides": [
                {
                    "title": "S1",
                    "subtitle": "sub1",
                    "bullets": ["a", 2, "b"],
                    "speakerNotes": "nota",
                    "accent": "#F97316",
                    "extra": "ignorado"
                },
                { "title": "S2", "bullets": [] },
                null
            ]
        })
        .to_string();
        let payload = interpret_pptx(
            &text,
            "Tema",
            "Aurora",
            "art_x",
            "2026-01-01T00:00:00.000Z",
            "modelo-x",
        )
        .expect("payload");
        assert_eq!(payload.kind, ArtifactKind::Pptx);
        assert_eq!(payload.title, "Plano Aurora");
        assert_eq!(payload.subtitle, "Apresentação estruturada por Aurora");
        assert_eq!(payload.id, "art_x");
        assert_eq!(payload.created_at, "2026-01-01T00:00:00.000Z");
        assert_eq!(payload.model_used, "modelo-x");
        assert!(payload.sections.is_none());
        let slides = payload.slides.expect("slides");
        assert_eq!(slides.len(), 3);
        assert_eq!(slides[0].bullets, vec!["a".to_owned(), "b".to_owned()]);
        assert_eq!(slides[0].speaker_notes.as_deref(), Some("nota"));
        assert_eq!(slides[0].accent.as_deref(), Some("#F97316"));
        assert_eq!(slides[1].subtitle, None);
        // Item nulo vira default: o Node repassaria `null`.
        assert_eq!(slides[2], SlideArtifactItem::default());
        // O JSON serializado omite o que é `None` e mantém speakerNotes.
        let wire = serde_json::to_value(&slides[0]).expect("serializa");
        assert_eq!(wire["speakerNotes"], "nota");
        assert!(wire.get("accent").is_some());
        let wire_s2 = serde_json::to_value(&slides[1]).expect("serializa");
        assert!(wire_s2.get("subtitle").is_none());
        assert!(wire_s2.get("speakerNotes").is_none());
    }

    #[test]
    fn secoes_validas_viram_payload() {
        let text = json!({
            "sections": [
                { "heading": "um", "body": "corpo", "highlights": ["x", 1] },
                { "heading": "dois", "body": "corpo2" }
            ]
        })
        .to_string();
        let payload =
            interpret_pdf(&text, "Tema", "Calmon", "art_1", "agora", "m").expect("payload");
        assert_eq!(payload.kind, ArtifactKind::Pdf);
        assert_eq!(payload.title, "Tema");
        assert_eq!(payload.subtitle, "Relatório diagramado por Calmon");
        assert!(payload.slides.is_none());
        let sections = payload.sections.expect("seções");
        assert_eq!(
            sections[0].highlights.as_deref(),
            Some(&["x".to_owned()][..])
        );
        assert_eq!(sections[1].highlights, None);
    }

    #[test]
    fn png_so_aceita_titulo_nao_vazio() {
        assert!(interpret_png("{}").is_none());
        assert!(interpret_png("{\"title\": \"\"}").is_none());
        assert!(interpret_png("lixo").is_none());
        let parsed = interpret_png(
            &json!({ "title": "Futuro", "subtitle": "curto", "tags": ["um", 2, "dois"] })
                .to_string(),
        )
        .expect("visual");
        assert_eq!(parsed.title, "Futuro");
        assert_eq!(parsed.subtitle.as_deref(), Some("curto"));
        assert_eq!(parsed.tags, vec!["um".to_owned(), "dois".to_owned()]);
    }

    #[test]
    fn templates_locais_tem_o_formato_do_node() {
        let pptx = fallback_pptx("Tema", "Calmon IA", "art_1", "agora");
        assert_eq!(pptx.model_used, "estruturador-local");
        assert_eq!(pptx.slides.as_ref().map(Vec::len), Some(5));
        assert_eq!(
            pptx.subtitle,
            "Apresentação executiva gerada por Calmon IA + Dante"
        );
        assert_eq!(pptx.slides.expect("slides")[0].title, "Tema");

        let pdf = fallback_pdf("Tema", "Calmon IA", "art_2", "agora");
        assert_eq!(pdf.model_used, "diagramador-local");
        assert_eq!(pdf.sections.as_ref().map(Vec::len), Some(3));
        assert!(pdf.sections.expect("seções")[0].body.contains("\"Tema\""));
        assert_eq!(pdf.subtitle, "Relatório Técnico & Executivo · Calmon IA");
    }

    // ---- Mesa Redonda ----

    fn participant(role: &str, department: &str) -> RoundtableParticipant {
        RoundtableParticipant {
            role: role.to_owned(),
            name: format!("Nome {role}"),
            proper_name: format!("Próprio {role}"),
            department: department.to_owned(),
            mission: Some("missão".to_owned()),
        }
    }

    #[test]
    fn mesa_normaliza_tema_e_assistente_como_o_node() {
        let context = RoundtableContext {
            topic: "Tema",
            assistant_name: "Calmon IA",
            participants: &[],
            id: "rt_x",
            created_at: "agora",
            model_used: "m",
        };
        assert_eq!(
            normalize_or_trim("", DEFAULT_ROUNDTABLE_TOPIC),
            "Estratégia do Projeto"
        );
        assert_eq!(
            normalize_or_trim("  Tema  ", DEFAULT_ROUNDTABLE_TOPIC),
            "Tema"
        );
        assert!(context.prompt().contains("conduzida por Calmon IA"));
    }

    #[test]
    fn mesa_fallback_usa_heuristica_de_departamento_e_papel() {
        let participants = vec![
            participant("sentinel_security", "security"),
            participant("ux_ui_designer", "design"),
            participant("research_analyst", "data"),
            participant("software_architect", "dev"),
            // O papel manda quando o departamento não é o especializado.
            participant("security_auditor", "dev"),
            participant("research_lead", "dev"),
        ];
        let context = RoundtableContext {
            topic: "Tema",
            assistant_name: "Calmon IA",
            participants: &participants,
            id: "rt_x",
            created_at: "agora",
            model_used: "m",
        };
        let session = context.fallback();

        assert_eq!(session.status, RoundtableStatus::Completed);
        assert_eq!(session.model_used, "conselho-hibrido");
        assert_eq!(session.turns.len(), 6);
        assert_eq!(session.turns[0].stance, "Segurança & privacidade primeiro");
        assert_eq!(session.turns[1].stance, "Clareza visual e simplicidade");
        assert_eq!(
            session.turns[2].stance,
            "Decisão guiada por fontes e evidências"
        );
        assert_eq!(
            session.turns[3].stance,
            "Arquitetura escalável e pragmática"
        );
        assert_eq!(session.turns[4].stance, "Segurança & privacidade primeiro");
        assert_eq!(
            session.turns[5].stance,
            "Decisão guiada por fontes e evidências"
        );
        assert_eq!(session.turns[0].id, "rt_x_t1");
        // Os ramos de segurança, design e engenharia interpolam o tema; o de
        // dados é fixo, como no Node.
        assert!(session.turns[0].key_point.contains("\"Tema\""));
        assert!(session.turns[1].key_point.contains("\"Tema\""));
        assert!(!session.turns[2].key_point.contains("\"Tema\""));
        assert!(session.turns[3].key_point.contains("\"Tema\""));
        assert_eq!(session.action_items.len(), 3);
        assert!(session
            .verdict
            .starts_with("Calmon IA consolidou o consenso"));
    }

    #[test]
    fn mesa_interpreta_turnos_por_papel_e_indice_com_defaults() {
        let participants = vec![
            participant("software_architect", "dev"),
            participant("sentinel_security", "security"),
            participant("ux_ui_designer", "design"),
        ];
        let context = RoundtableContext {
            topic: "Tema",
            assistant_name: "Calmon IA",
            participants: &participants,
            id: "rt_x",
            created_at: "agora",
            model_used: "modelo-x",
        };
        let text = json!({
            "turns": [
                { "agent_role": "sentinel_security", "stance": "S", "key_point": "K", "recommendation": "R" },
                { "stance": "Só índice" }
            ],
            "verdict": "Veredito do modelo.",
            "action_items": ["um", 2, "dois"]
        })
        .to_string();
        let session = context.interpret(&text).expect("sessão");

        assert_eq!(session.verdict, "Veredito do modelo.");
        assert_eq!(session.model_used, "modelo-x");
        assert_eq!(
            session.action_items,
            vec!["um".to_owned(), "dois".to_owned()]
        );
        // O 1º participante não aparece no JSON: usa o turno do índice 0.
        assert_eq!(session.turns[0].stance, "S");
        // O 2º casa pelo papel.
        assert_eq!(session.turns[1].stance, "S");
        // O 3º não casa e não existe no índice: defaults do Node.
        assert_eq!(session.turns[2].stance, "Alinhado com ressalvas técnicas");
        assert_eq!(
            session.turns[2].recommendation,
            "Executar em fases com validação mensurável."
        );
        assert_eq!(
            session.turns[2].key_point,
            "Avaliação do impacto de \"Tema\" sob a ótica de Nome ux_ui_designer."
        );
    }

    #[test]
    fn mesa_json_invalido_ou_sem_veredito_nao_interpreta() {
        let participants = vec![participant("role", "dev")];
        let context = RoundtableContext {
            topic: "Tema",
            assistant_name: "Calmon IA",
            participants: &participants,
            id: "rt_x",
            created_at: "agora",
            model_used: "m",
        };
        assert!(context.interpret("lixo").is_none());
        assert!(context.interpret("{}").is_none());
        assert!(context
            .interpret(&json!({ "turns": [{ "stance": "S" }] }).to_string())
            .is_none());
        assert!(context
            .interpret(&json!({ "turns": [], "verdict": "V" }).to_string())
            .is_none());
    }

    #[test]
    fn id_e_data_seguem_o_formato_do_node() {
        assert_eq!(format_iso_ms(T0), "2023-11-14T22:13:20.000Z");
        assert_eq!(base36(T0 as u128), "loyw3v28");
        assert_eq!(format!("art_{}", base36(T0 as u128)), "art_loyw3v28");
    }

    // ---- caminho completo contra um provedor SSE falso ----

    use axum::body::{Body, Bytes};
    use axum::extract::State as AxumState;
    use axum::http::StatusCode;
    use axum::response::Response;
    use axum::routing::post;
    use axum::Router;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    #[derive(Clone)]
    struct FakeProvider {
        scripts: Arc<Mutex<VecDeque<String>>>,
        captured: Arc<Mutex<Vec<Value>>>,
    }

    async fn provider_handler(AxumState(fake): AxumState<FakeProvider>, body: Bytes) -> Response {
        fake.captured
            .lock()
            .map(|mut captured| captured.push(serde_json::from_slice(&body).unwrap_or(Value::Null)))
            .ok();
        let script = fake
            .scripts
            .lock()
            .ok()
            .and_then(|mut scripts| scripts.pop_front())
            .unwrap_or_default();
        Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap_or_default()
    }

    async fn spawn_fake(
        scripts: Vec<String>,
    ) -> (String, tokio::task::JoinHandle<()>, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: Arc::new(Mutex::new(scripts.into())),
            captured: Arc::new(Mutex::new(Vec::new())),
        };
        let captured = fake.captured.clone();
        let app = Router::new()
            .route("/v1/chat/completions", post(provider_handler))
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task, captured)
    }

    fn sse(payload: Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }

    fn text_round(text: &str) -> String {
        // Dois deltas para provar que o texto é acumulado entre eventos.
        let mid = text
            .char_indices()
            .nth(text.chars().count() / 2)
            .map(|(index, _)| index)
            .unwrap_or(0);
        let (first, second) = text.split_at(mid);
        [
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": first } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": second } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }

    async fn client(base_url: String) -> OpenAiClient {
        OpenAiClient::builder(base_url, "test")
            .build()
            .expect("cliente")
    }

    #[tokio::test]
    async fn pptx_usa_a_resposta_json_do_modelo() {
        let slides = json!({
            "title": "Plano Aurora",
            "subtitle": "curto",
            "slides": [
                { "title": "S1", "subtitle": "sub1", "bullets": ["a", "b"], "speakerNotes": "nota" },
                { "title": "S2", "bullets": ["c"] }
            ]
        });
        let (base_url, server, captured) = spawn_fake(vec![text_round(&slides.to_string())]).await;
        let payload = generate_structured_artifact(
            &client(base_url).await,
            "modelo-teste",
            StructuredArtifactInput::new(ArtifactKind::Pptx, "Tema").now_ms(T0),
        )
        .await
        .expect("artefato");
        server.abort();

        assert_eq!(payload.id, "art_loyw3v28");
        assert_eq!(payload.created_at, "2023-11-14T22:13:20.000Z");
        assert_eq!(payload.title, "Plano Aurora");
        assert_eq!(payload.author, "Calmon IA");
        assert_eq!(payload.model_used, "modelo-teste");
        let slides = payload.slides.expect("slides");
        assert_eq!(slides.len(), 2);
        assert_eq!(slides[0].speaker_notes.as_deref(), Some("nota"));
        assert_eq!(slides[1].subtitle, None);

        let requests = captured.lock().expect("captura").clone();
        let sent = requests.first().expect("pedido ao provedor");
        assert_eq!(sent["stream"], true);
        assert_eq!(sent["response_format"], json!({ "type": "json_object" }));
        assert_eq!(sent["messages"][0]["role"], "system");
        let prompt = sent["messages"][1]["content"].as_str().expect("prompt");
        assert!(prompt.starts_with("Crie uma apresentação PowerPoint executiva"));
        assert!(prompt.contains("\"Tema\""));
    }

    #[tokio::test]
    async fn json_invalido_do_modelo_cai_no_template_local() {
        let (base_url, server, _captured) = spawn_fake(vec![text_round("isto não é json")]).await;
        let payload = generate_structured_artifact(
            &client(base_url).await,
            "modelo-teste",
            StructuredArtifactInput::new(ArtifactKind::Pptx, "Tema").now_ms(T0),
        )
        .await
        .expect("artefato");
        server.abort();

        assert_eq!(payload.model_used, "estruturador-local");
        assert_eq!(payload.title, "Tema");
        assert_eq!(payload.slides.as_ref().map(Vec::len), Some(5));
    }

    #[tokio::test]
    async fn pdf_com_uma_secao_cai_no_template_local() {
        let text = json!({ "sections": [{ "heading": "única" }] }).to_string();
        let (base_url, server, _captured) = spawn_fake(vec![text_round(&text)]).await;
        let payload = generate_structured_artifact(
            &client(base_url).await,
            "modelo-teste",
            StructuredArtifactInput::new(ArtifactKind::Pdf, "Tema").now_ms(T0),
        )
        .await
        .expect("artefato");
        server.abort();

        assert_eq!(payload.model_used, "diagramador-local");
        assert_eq!(payload.sections.as_ref().map(Vec::len), Some(3));
    }

    #[tokio::test]
    async fn png_monta_svg_com_o_titulo_do_modelo() {
        let text = json!({
            "title": "Futuro Laranja",
            "subtitle": "Visão 2026",
            "tags": ["um", "dois"]
        })
        .to_string();
        let (base_url, server, captured) = spawn_fake(vec![text_round(&text)]).await;
        let payload = generate_structured_artifact(
            &client(base_url).await,
            "modelo-teste",
            StructuredArtifactInput::new(ArtifactKind::Png, "Tema").now_ms(T0),
        )
        .await
        .expect("artefato");
        server.abort();

        assert_eq!(payload.kind, ArtifactKind::Png);
        assert_eq!(payload.title, "Futuro Laranja");
        assert_eq!(payload.subtitle, "Visão 2026");
        assert_eq!(payload.model_used, "modelo-teste");
        assert_eq!(payload.palette.as_ref().map(Vec::len), Some(5));
        let svg = payload.svg_markup.expect("svg");
        assert!(svg.contains("Futuro Laranja"));
        assert!(svg.contains("Visão 2026"));
        assert!(svg.contains("translate(0, 54)"));
        assert!(!svg.contains("translate(0, 108)"));

        let requests = captured.lock().expect("captura").clone();
        let sent = requests.first().expect("pedido");
        let prompt = sent["messages"][1]["content"].as_str().expect("prompt");
        assert!(prompt.starts_with("Crie um título impactante"));
    }

    #[tokio::test]
    async fn png_sem_titulo_do_modelo_mantem_o_template_visual() {
        let (base_url, server, _captured) =
            spawn_fake(vec![text_round("{ \"subtitle\": \"sem título\" }")]).await;
        let payload = generate_structured_artifact(
            &client(base_url).await,
            "modelo-teste",
            StructuredArtifactInput::new(ArtifactKind::Png, "Tema").now_ms(T0),
        )
        .await
        .expect("artefato");
        server.abort();

        assert_eq!(payload.title, "Tema");
        assert_eq!(payload.model_used, "estúdio-vetorial-obsidian");
        let svg = payload.svg_markup.expect("svg");
        assert!(svg.contains("Composição visual criada por Calmon IA + Vega"));
        // A tag é cortada em 26 unidades UTF-16 antes do escape.
        assert!(svg.contains("Identidade Obsidian &amp; Lara"));
    }

    #[tokio::test]
    async fn stream_vazio_do_provedor_cai_no_template_local() {
        // Corpo vazio: o stream termina em `Failed(StreamInterrupted)`.
        let (base_url, server, _captured) = spawn_fake(vec![String::new()]).await;
        let payload = generate_structured_artifact(
            &client(base_url).await,
            "modelo-teste",
            StructuredArtifactInput::new(ArtifactKind::Pdf, "Tema").now_ms(T0),
        )
        .await
        .expect("artefato");
        server.abort();

        assert_eq!(payload.model_used, "diagramador-local");
        assert_eq!(payload.sections.as_ref().map(Vec::len), Some(3));
    }

    #[tokio::test]
    async fn modelo_vazio_falha_antes_de_rede() {
        let server = TcpListener::bind("127.0.0.1:0").await.expect("porta");
        let address = server.local_addr().expect("endereço");
        let client = OpenAiClient::builder(format!("http://{address}/v1"), "test")
            .build()
            .expect("cliente");
        let error = generate_structured_artifact(
            &client,
            "  ",
            StructuredArtifactInput::new(ArtifactKind::Pptx, "Tema"),
        )
        .await
        .unwrap_err();
        assert!(error.contains("modelo vazio"));
    }
}
