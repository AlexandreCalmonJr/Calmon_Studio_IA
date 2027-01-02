//! Motor do Maestro (`server/maestro/maestroEngine.ts`).
//!
//! Cadeia portada (Node → Rust):
//!
//! - `routeMaestroCommand` → [`route_maestro_command`];
//! - `selectCascadeTier` → [`select_cascade_tier`];
//! - `parseAutomationRule` → [`parse_automation_rule`];
//! - `extractScheduledHourMinute` → [`extract_scheduled_hour_minute`];
//! - `shouldCronRuleFireNow` → [`should_cron_rule_fire_now`];
//! - `evaluateQuickMathOrConversion` → [`evaluate_quick_math_or_conversion`];
//! - `adaptMaestroPlanOnFailure` → [`adapt_maestro_plan_on_failure`];
//! - `buildProfessorLesson` → [`build_professor_lesson`];
//! - `reflectBeforeDelivery` → [`reflect_before_delivery`];
//! - `shouldAgentTriggerWebFallback` → [`should_agent_trigger_web_fallback`];
//! - `buildExcelGenUiDashboard` → reexportado de
//!   `calmon_storage::build_excel_gen_ui_dashboard` (já portado em
//!   `calmon-storage/src/maestro.rs` e usado pela rota `/maestro/excel-dashboard`);
//! - `ENRICHED_AGENT_PLAYBOOKS` → [`enriched_agent_playbooks`], lendo o mesmo
//!   contrato JSON do storage (`maestro_playbooks.json`);
//! - `HEALTH_INFO_DISCLAIMER_PT` → [`HEALTH_INFO_DISCLAIMER_PT`].
//!
//! Tudo é puro e determinístico: sem `serverState`, sem SQLite e sem relógio
//! global. Onde o Node usa `new Date()`, o instante entra injetado por
//! [`CronClock`] (`now_ms` + deslocamento de fuso em minutos).
//!
//! # Diferenças declaradas
//!
//! - A decomposição NFD é a tabela de acentos latinos de
//!   `calmon_storage::normalize_token` (mesma aproximação já declarada em
//!   `commands.rs` e `orchestration.rs`); o `trim()` é o do ECMAScript.
//! - `\b`/`\w`/`\d` do Rust são Unicode; os do JS são ASCII. O texto é dobrado
//!   para ASCII antes das regras, então a diferença só aparece em entradas com
//!   escritas não latinas (ex.: ideogramas, dígitos árabes).
//! - [`should_cron_rule_fire_now`]: os getters locais do `Date` do Node exigem
//!   o fuso do ambiente; aqui ele é injetado como deslocamento fixo em minutos
//!   (horário de verão não é modelado). `new Date(lastRunAtIso)` aceita apenas
//!   ISO-8601 em UTC (`...Z`, via `clock::parse_iso_ms`); strings fora desse
//!   formato contam como "minuto diferente" (o mesmo efeito de uma data
//!   inválida no Node), enquanto o Node as interpretaria como hora local.
//! - [`build_excel_gen_ui_dashboard`] devolve [`serde_json::Value`] (a
//!   assinatura do porte no storage) no lugar da interface tipada
//!   `ExcelGenUiDashboard` do TypeScript.
//! - `Number.prototype.toFixed` usa `calmon_storage::js_to_fixed`, que
//!   reproduz o arredondamento do ECMAScript para valores finitos comuns; o
//!   ramo `|x| >= 1e21` do spec (saída exponencial) não é coberto, mas nenhum
//!   cálculo deste motor chega a essa faixa.
//! - `encodeURIComponent` é reproduzido byte a byte (conjunto não escapado do
//!   ECMAScript + percent-encoding UTF-8 em hexadecimal maiúsculo).

use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use calmon_storage::{js_to_fixed, normalize_token};

use crate::control_plane::clock::{format_iso_ms, parse_iso_ms};
use crate::control_plane::domains::text::is_js_whitespace;
use crate::control_plane::hash::format_f64_js;

/// Compila um padrão estático uma única vez por ponto de chamada e testa.
///
/// Cada expansão tem o próprio `OnceLock`, então padrões diferentes nunca
/// compartilham cache (mesma técnica de `orchestration.rs`).
macro_rules! regex_matches {
    ($pattern:expr, $text:expr) => {{
        static RE: OnceLock<Option<Regex>> = OnceLock::new();
        RE.get_or_init(|| Regex::new($pattern).ok())
            .as_ref()
            .map(|regex| regex.is_match(&$text))
            .unwrap_or(false)
    }};
}

/// `String.prototype.trim()` do ECMAScript.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `Number(text.replace(',', '.'))` para os literais aceitos por este motor.
fn parse_js_number(text: &str) -> f64 {
    text.replace(',', ".").parse::<f64>().unwrap_or(f64::NAN)
}

/// `Number.isInteger(value)`.
fn is_js_integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0
}

/// `Number.isInteger(res) ? res : Number(res.toFixed(digits))` (percentual e
/// raiz quadrada, onde o Node reconverte a string).
fn js_integer_or_fixed_number(value: f64, digits: usize) -> String {
    if is_js_integer(value) {
        format_f64_js(value)
    } else {
        format_f64_js(parse_js_number(&js_to_fixed(value, digits)))
    }
}

/// `Number.isInteger(res) ? res : res.toFixed(digits)` (expressão aritmética,
/// onde o Node mantém a string com as casas fixas).
fn js_integer_or_fixed_text(value: f64, digits: usize) -> String {
    if is_js_integer(value) {
        format_f64_js(value)
    } else {
        js_to_fixed(value, digits)
    }
}

/// `encodeURIComponent` do ECMAScript.
fn encode_uri_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        let character = byte as char;
        if character.is_ascii_alphanumeric()
            || matches!(
                character,
                '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')'
            )
        {
            out.push(character);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Tipos de rota
// ---------------------------------------------------------------------------

/// Especialidade do Maestro (`MaestroSpecialistDomain`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaestroSpecialistDomain {
    /// Núcleo do Maestro.
    Maestro,
    /// Dados & planilhas.
    DadosExcel,
    /// Economia & finanças.
    Economia,
    /// Ciência & pesquisa.
    Ciencia,
    /// Saúde & bem-estar.
    Saude,
    /// Modo professor.
    Professor,
    /// Engenharia de código.
    Coding,
    /// Arquitetura de software.
    Arquitetura,
    /// Segurança & privacidade.
    Seguranca,
    /// Design & UI/UX.
    Design,
    /// Documentos & slides.
    Documentos,
    /// Pesquisa web & notícias.
    Pesquisa,
    /// Mídia, voz e vídeo.
    Midia,
    /// TI & sistema operacional.
    TiSistema,
    /// Rotinas da Alexa.
    AlexaRotinas,
    /// Produtividade & agenda.
    Produtividade,
    /// Mensageria & social.
    SocialMensageria,
    /// Casa inteligente (IoT).
    IotCasa,
    /// Negócios.
    Negocios,
}

/// Tipo de ação decidida pela rota (`actionKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaestroActionKind {
    /// Conversa normal.
    Chat,
    /// Leitura de notícias em voz.
    NoticiasVoz,
    /// Indicadores econômicos.
    Economia,
    /// Pesquisa científica.
    Ciencia,
    /// Saúde & bem-estar.
    Saude,
    /// Aula guiada.
    Professor,
    /// Reprodução de mídia.
    AlexaMidia,
    /// Abrir aplicativo.
    AlexaApp,
    /// Controle de volume.
    AlexaVolume,
    /// Cálculo rápido.
    AlexaCalculo,
    /// Lista/lembretes.
    AlexaLista,
    /// Timer/pomodoro.
    AlexaTimer,
    /// Rotina encadeada (modo aula/dev).
    RotinaEncadeada,
    /// Clima & tempo.
    Clima,
    /// Casa inteligente.
    IotCasa,
    /// Geração de mídia.
    GerarMidia,
    /// Criação de workspace.
    CriarWorkspace,
    /// Rascunho de automação.
    AutomacaoRascunho,
    /// Dashboard de planilha.
    ExcelDashboard,
    /// Ação administrativa de TI.
    TiSistema,
}

/// Rotina encadeada oferecida pela rota (`routineId`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaestroRoutineId {
    /// Modo aula.
    ModoAula,
    /// Modo dev.
    ModoDev,
}

/// Desambiguação oferecida ao usuário (`disambiguation`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaestroDisambiguation {
    /// Pergunta em pt-BR.
    pub question_pt: String,
    /// Opções de resposta.
    pub options: Vec<String>,
}

/// Decisão de rota do Maestro (`MaestroRouteDecision`).
///
/// Serializa com os mesmos nomes do Node (camelCase) e omite os campos
/// opcionais ausentes (no Node são `undefined`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaestroRouteDecision {
    /// Especialidade escolhida.
    pub domain: MaestroSpecialistDomain,
    /// Rótulo em pt-BR exibido no chat.
    pub specialist_label_pt: String,
    /// Agentes citados explicitamente pelo texto.
    pub explicit_agents: Vec<String>,
    /// Recomenda buscar a web.
    pub web_fallback_recommended: bool,
    /// Exige aprovação humana antes de agir.
    pub requires_approval: bool,
    /// A ação pode ser desfeita.
    pub reversible: bool,
    /// Aviso informativo não-clínico (saúde).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub health_disclaimer: Option<String>,
    /// Tipo de ação.
    pub action_kind: MaestroActionKind,
    /// Prévia dry-run de ações que exigem autorização.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run_preview_pt: Option<String>,
    /// Duração do timer em minutos (`1..=180`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timer_minutes: Option<i64>,
    /// Rotina encadeada pedida.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_id: Option<MaestroRoutineId>,
    /// Desambiguação pendente.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disambiguation: Option<MaestroDisambiguation>,
}

/// Base de toda decisão: defaults iguais aos do objeto inicial do Node
/// (`webFallbackRecommended: false`, `requiresApproval: false`,
/// `reversible: true`, opcionais ausentes).
fn base_decision(
    domain: MaestroSpecialistDomain,
    specialist_label_pt: &str,
    explicit_agents: Vec<String>,
    action_kind: MaestroActionKind,
) -> MaestroRouteDecision {
    MaestroRouteDecision {
        domain,
        specialist_label_pt: specialist_label_pt.to_owned(),
        explicit_agents,
        web_fallback_recommended: false,
        requires_approval: false,
        reversible: true,
        health_disclaimer: None,
        action_kind,
        dry_run_preview_pt: None,
        timer_minutes: None,
        routine_id: None,
        disambiguation: None,
    }
}

/// `HEALTH_INFO_DISCLAIMER_PT`: aviso informativo não-clínico do domínio saúde.
pub const HEALTH_INFO_DISCLAIMER_PT: &str = "Conteúdo informativo de bem-estar; consulte um profissional de saúde qualificado para decisões clínicas.";

/// `routeMaestroCommand(prompt)`: decide especialista, ação, aprovação e
/// desambiguação a partir do texto do usuário.
///
/// Reproduz a ordem exata das regras do Node: a primeira que casar vence.
pub fn route_maestro_command(prompt: &str) -> MaestroRouteDecision {
    let raw = js_trim(prompt);
    let norm = normalize_token(raw);

    let mut explicit_agents: Vec<String> = Vec::new();
    if regex_matches!(r"\barquitetura\b", norm) {
        explicit_agents.push("arquitetura".to_owned());
    }
    if regex_matches!(
        r"\b(coding|codigo|codigos|programa|programacao|programar)\b",
        norm
    ) {
        explicit_agents.push("coding".to_owned());
    }
    if regex_matches!(r"\bseguranca\b", norm) {
        explicit_agents.push("seguranca".to_owned());
    }
    // Antes usávamos `includes('ui')`, que casava com "pesquise"/"arquitetura".
    // Agora só conta como pedido de design quando a palavra aparece isolada.
    if regex_matches!(r"\b(design|designer|ui|ux|interface|usabilidade)\b", norm) {
        explicit_agents.push("design".to_owned());
    }
    if regex_matches!(r"\b(documento|documentos|slide|slides|pdf)\b", norm) {
        explicit_agents.push("documentos".to_owned());
    }

    if regex_matches!(r"\brelatorio\b", norm)
        && !regex_matches!(r"\b(1o|2o|3o|4o|trimestre|mes|hoje|anual|202\d)\b", norm)
    {
        let mut decision = base_decision(
            MaestroSpecialistDomain::DadosExcel,
            "Maestro Calmon",
            explicit_agents,
            MaestroActionKind::Chat,
        );
        decision.disambiguation = Some(MaestroDisambiguation {
            question_pt: "De qual período você prefere gerar o relatório?".to_owned(),
            options: vec![
                "Gerar relatório do 3º trimestre".to_owned(),
                "Gerar relatório do 4º trimestre".to_owned(),
                "Gerar relatório do mês atual".to_owned(),
            ],
        });
        return decision;
    }

    if regex_matches!(r"\b(dashboard|planilha|excel|xlsx|csv)\b", norm) {
        return base_decision(
            MaestroSpecialistDomain::DadosExcel,
            "Dados & Planilhas",
            explicit_agents,
            MaestroActionKind::ExcelDashboard,
        );
    }

    if regex_matches!(r"\b(cria|criar|agendar|automacao|rotina)\b", norm)
        && regex_matches!(r"\b(todo dia|quando|se |às )\b", norm)
    {
        let mut decision = base_decision(
            MaestroSpecialistDomain::AlexaRotinas,
            "Automações",
            explicit_agents,
            MaestroActionKind::AutomacaoRascunho,
        );
        decision.requires_approval = true;
        decision.reversible = false;
        decision.dry_run_preview_pt = Some(format!(
            "Prévia da automação: \"{raw}\". Nenhuma ação será executada sem sua autorização."
        ));
        return decision;
    }

    if regex_matches!(
        r"\b(me ensine|ensinar|professor|materia|matematica|portugues|quiz|aula sobre)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Professor,
            "Modo Professor",
            explicit_agents,
            MaestroActionKind::Professor,
        );
        decision.web_fallback_recommended = true;
        return decision;
    }

    if regex_matches!(r"\b(noticias|noticia|manchetes|jornal)\b", norm) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Pesquisa,
            "Notícias & Pesquisa",
            explicit_agents,
            MaestroActionKind::NoticiasVoz,
        );
        decision.web_fallback_recommended = true;
        return decision;
    }

    if regex_matches!(
        r"\b(dolar|selic|ipca|inflacao|economia|ibge|ptax|cotacao)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Economia,
            "Economia",
            explicit_agents,
            MaestroActionKind::Economia,
        );
        decision.web_fallback_recommended = true;
        return decision;
    }

    if regex_matches!(
        r"\b(artigos?|cientific\w*|ciencias?|arxiv|pubmed|openalex|estudo sobre)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Ciencia,
            "Ciência",
            explicit_agents,
            MaestroActionKind::Ciencia,
        );
        decision.web_fallback_recommended = true;
        return decision;
    }

    if regex_matches!(
        r"\b(saude|nutricao|alimentacao|alimento|sono|dormir|dorme|descanso|hidratacao|desidratacao|dieta|emagrec\w*|sintomas|exercicio|bem-estar|calorias|ingredientes)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Saude,
            "Saúde & Bem-Estar",
            explicit_agents,
            MaestroActionKind::Saude,
        );
        decision.web_fallback_recommended = true;
        decision.health_disclaimer = Some(HEALTH_INFO_DISCLAIMER_PT.to_owned());
        return decision;
    }

    if regex_matches!(r"\b(volume|abaixar|aumentar|silenciar)\b", norm) {
        return base_decision(
            MaestroSpecialistDomain::AlexaRotinas,
            "Controle de Áudio",
            explicit_agents,
            MaestroActionKind::AlexaVolume,
        );
    }

    if regex_matches!(
        r"\b(abrir|abre)\s+(?:(?:o|a|os|as)\s+)?(spotify|calculadora|bloco de notas|notepad|explorador|explorer|vscode|visual studio code|google|navegador)\b",
        norm
    ) {
        return base_decision(
            MaestroSpecialistDomain::AlexaRotinas,
            "Controle do Sistema",
            explicit_agents,
            MaestroActionKind::AlexaApp,
        );
    }

    if regex_matches!(
        r"\b(spotify|youtube|musica|tocar|toca|passar de musica|pausa|pausar|continuar|retomar|proxima faixa|faixa seguinte|faixa anterior|pular faixa|voltar faixa|play pause)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Midia,
            "Mídia & Música",
            explicit_agents,
            MaestroActionKind::AlexaMidia,
        );
        decision.web_fallback_recommended = true;
        return decision;
    }

    if regex_matches!(
        r"\b(instalar|driver|windows update|bloquear|desbloquear|winget)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::TiSistema,
            "Técnico de TI",
            explicit_agents,
            MaestroActionKind::TiSistema,
        );
        decision.requires_approval = true;
        decision.reversible = false;
        decision.dry_run_preview_pt = Some(format!(
            "Ação administrativa solicitada: \"{raw}\". Aguardando autorização explícita."
        ));
        return decision;
    }

    if regex_matches!(
        r"\b(lembrete|lembre|lembra|lista de compras|adicionar (?:na|a) lista|anotar|me lembra)\b",
        norm
    ) {
        return base_decision(
            MaestroSpecialistDomain::Produtividade,
            "Agenda & Listas",
            explicit_agents,
            MaestroActionKind::AlexaLista,
        );
    }

    if regex_matches!(r"\b(quanto e|calcule|converter|converta)\b", norm)
        || regex_matches!(r"\d+\s*(km|kg|c)\s*(em|para)\s*(milhas|lb|f)\b", norm)
    {
        return base_decision(
            MaestroSpecialistDomain::AlexaRotinas,
            "Cálculos & Conversões",
            explicit_agents,
            MaestroActionKind::AlexaCalculo,
        );
    }

    if regex_matches!(
        r"\b(clima|tempo|temperatura|previsao do tempo|vai chover)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Pesquisa,
            "Clima & Tempo",
            explicit_agents,
            MaestroActionKind::Clima,
        );
        decision.web_fallback_recommended = true;
        return decision;
    }

    if regex_matches!(
        r"\b(home assistant|acende|acender|apaga|apagar|luz|lampada|tomada|ar condicionado)\b",
        norm
    ) {
        return base_decision(
            MaestroSpecialistDomain::IotCasa,
            "Casa Inteligente (IoT)",
            explicit_agents,
            MaestroActionKind::IotCasa,
        );
    }

    if regex_matches!(r"\b(modo aula|modo dev)\b", norm) {
        let routine_id = if norm.contains("modo aula") {
            MaestroRoutineId::ModoAula
        } else {
            MaestroRoutineId::ModoDev
        };
        let (domain, label, agents) = match routine_id {
            MaestroRoutineId::ModoAula => (
                MaestroSpecialistDomain::Professor,
                "Rotina Modo Aula",
                vec!["professor".to_owned()],
            ),
            MaestroRoutineId::ModoDev => (
                MaestroSpecialistDomain::Coding,
                "Rotina Modo Dev",
                vec!["arquitetura".to_owned(), "coding".to_owned()],
            ),
        };
        let mut decision = base_decision(domain, label, agents, MaestroActionKind::RotinaEncadeada);
        decision.routine_id = Some(routine_id);
        return decision;
    }

    if regex_matches!(
        r"\b(timers?|temporizador(?:es)?|alarmes?|pomodoros?|cronometros?)\b",
        norm
    ) {
        let mut decision = base_decision(
            MaestroSpecialistDomain::Produtividade,
            "Timer & Foco",
            explicit_agents,
            MaestroActionKind::AlexaTimer,
        );
        decision.timer_minutes = Some(parse_timer_minutes(&norm));
        return decision;
    }

    if regex_matches!(
        r"\b(gera|gerar|gere|cria|criar|crie|desenhe|desenhar|pinte)\b",
        norm
    ) && regex_matches!(
        r"\b(imagem|imagens|foto|fotos|ilustracao|video|arte|desenho)\b",
        norm
    ) {
        return base_decision(
            MaestroSpecialistDomain::Midia,
            "Estúdio de Mídia",
            vec!["midia".to_owned()],
            MaestroActionKind::GerarMidia,
        );
    }

    if regex_matches!(r"\b(cria|criar)\b", norm)
        && regex_matches!(r"\b(workspace|projeto|pasta)\b", norm)
    {
        let agents = if explicit_agents.is_empty() {
            vec!["arquitetura".to_owned(), "coding".to_owned()]
        } else {
            explicit_agents
        };
        return base_decision(
            MaestroSpecialistDomain::Arquitetura,
            "Arquitetura & Workspaces",
            agents,
            MaestroActionKind::CriarWorkspace,
        );
    }

    if regex_matches!(r"\b(abrir|abre)\b", norm) {
        return base_decision(
            MaestroSpecialistDomain::AlexaRotinas,
            "Controle do Sistema",
            explicit_agents,
            MaestroActionKind::AlexaApp,
        );
    }

    let domain = if explicit_agents.iter().any(|agent| agent == "coding") {
        MaestroSpecialistDomain::Coding
    } else {
        MaestroSpecialistDomain::Maestro
    };
    base_decision(
        domain,
        "Maestro Calmon",
        explicit_agents,
        MaestroActionKind::Chat,
    )
}

/// `Math.max(1, Math.min(180, Number(minMatch[1])))` do ramo timer; sem
/// casamento, 25 minutos.
fn parse_timer_minutes(norm: &str) -> i64 {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| Regex::new(r"(\d{1,3})\s*(?:min|minuto|minutos|m\b)").ok());
    match regex.as_ref().and_then(|regex| regex.captures(norm)) {
        Some(captures) => captures
            .get(1)
            .and_then(|matched| matched.as_str().parse::<i64>().ok())
            .map(|value| value.clamp(1, 180))
            .unwrap_or(25),
        None => 25,
    }
}

// ---------------------------------------------------------------------------
// Cascade tier
// ---------------------------------------------------------------------------

/// Camada de execução escolhida (`selectCascadeTier`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CascadeTier {
    /// Resposta local rápida.
    LocalFast,
    /// Especialista híbrido.
    HybridSpecialist,
    /// Raciocínio em nuvem.
    CloudReasoning,
}

/// `selectCascadeTier(prompt)`: camada conforme a rota decidida.
pub fn select_cascade_tier(prompt: &str) -> CascadeTier {
    let decision = route_maestro_command(prompt);
    if matches!(
        decision.action_kind,
        MaestroActionKind::AlexaCalculo
            | MaestroActionKind::AlexaVolume
            | MaestroActionKind::AlexaApp
            | MaestroActionKind::AlexaLista
    ) {
        return CascadeTier::LocalFast;
    }
    if matches!(
        decision.domain,
        MaestroSpecialistDomain::Economia
            | MaestroSpecialistDomain::Ciencia
            | MaestroSpecialistDomain::Saude
            | MaestroSpecialistDomain::DadosExcel
            | MaestroSpecialistDomain::Professor
    ) {
        return CascadeTier::HybridSpecialist;
    }
    CascadeTier::CloudReasoning
}

// ---------------------------------------------------------------------------
// Automação
// ---------------------------------------------------------------------------

/// Gatilho de uma automação (`ParsedAutomationRule['triggerType']`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutomationTriggerType {
    /// Comando de voz.
    Voz,
    /// Agendamento cron.
    Cron,
    /// Webhook HTTP.
    Webhook,
    /// Evento de sistema.
    Sistema,
}

impl AutomationTriggerType {
    /// Nome minúsculo usado no Node (`triggerType`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Voz => "voz",
            Self::Cron => "cron",
            Self::Webhook => "webhook",
            Self::Sistema => "sistema",
        }
    }

    /// `triggerType.toUpperCase()` da prévia dry-run.
    pub fn upper(self) -> &'static str {
        match self {
            Self::Voz => "VOZ",
            Self::Cron => "CRON",
            Self::Webhook => "WEBHOOK",
            Self::Sistema => "SISTEMA",
        }
    }
}

/// Regra de automação interpretada (`ParsedAutomationRule`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedAutomationRule {
    /// Gatilho detectado.
    pub trigger_type: AutomationTriggerType,
    /// Descrição em pt-BR do gatilho.
    pub trigger_spec_pt: String,
    /// Condição em pt-BR.
    pub condition_pt: String,
    /// Ação (texto original do usuário).
    pub action_pt: String,
    /// Prévia dry-run.
    pub dry_run_preview_pt: String,
}

/// `parseAutomationRule(prompt)`: classifica gatilho e condição e monta a
/// prévia dry-run.
pub fn parse_automation_rule(prompt: &str) -> ParsedAutomationRule {
    let raw = js_trim(prompt);
    let norm = normalize_token(raw);

    let trigger_type = if norm.contains("webhook") {
        AutomationTriggerType::Webhook
    } else if regex_matches!(r"\b(todo dia|às |as \d|cron|horario|toda )\b", norm) {
        AutomationTriggerType::Cron
    } else if regex_matches!(r"\b(sistema|bateria|wifi|rede|abrir)\b", norm) {
        AutomationTriggerType::Sistema
    } else {
        AutomationTriggerType::Voz
    };

    let trigger_spec_pt = match trigger_type {
        AutomationTriggerType::Cron => "Agendamento por horário (Cron)",
        AutomationTriggerType::Webhook => "Webhook HTTP assinado",
        AutomationTriggerType::Sistema => "Evento de Sistema",
        AutomationTriggerType::Voz => "Comando de Voz",
    };

    ParsedAutomationRule {
        trigger_type,
        trigger_spec_pt: trigger_spec_pt.to_owned(),
        condition_pt: if norm.contains("se ") {
            "Condição personalizada detectada".to_owned()
        } else {
            "Sempre que disparar".to_owned()
        },
        action_pt: raw.to_owned(),
        dry_run_preview_pt: format!(
            "Quando [{}] → Executar: \"{raw}\". Aguardando autorização.",
            trigger_type.upper()
        ),
    }
}

/// Hora/minuto agendados em uma regra de texto.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledHourMinute {
    /// Hora local (`0..=23`).
    pub hour: u32,
    /// Minuto local (`0..=59`).
    pub minute: u32,
}

/// `extractScheduledHourMinute(ruleText)`: primeiro horário no formato
/// `8h30`, `07:05` ou `18h`; `None` quando ausente ou fora da faixa.
pub fn extract_scheduled_hour_minute(rule_text: &str) -> Option<ScheduledHourMinute> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| Regex::new(r"(?i)\b(\d{1,2})(?:[:h](\d{2})?|h)\b").ok());
    let captures = regex.as_ref()?.captures(rule_text)?;
    let hour: u32 = captures.get(1)?.as_str().parse().ok()?;
    let minute: u32 = captures
        .get(2)
        .and_then(|matched| matched.as_str().parse().ok())
        .unwrap_or(0);
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(ScheduledHourMinute { hour, minute })
}

/// Relógio local injetado para avaliar regras cron.
///
/// O Node usa os getters locais de `Date`; aqui o instante e o fuso entram por
/// parâmetro para a função continuar pura e determinística.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CronClock {
    /// Instante atual em milissegundos desde a epoch.
    pub now_ms: i64,
    /// Deslocamento local em minutos a leste de UTC (ex.: `-180` em UTC-3).
    pub timezone_offset_minutes: i32,
}

impl CronClock {
    /// Relógio local com o fuso informado.
    pub fn new(now_ms: i64, timezone_offset_minutes: i32) -> Self {
        Self {
            now_ms,
            timezone_offset_minutes,
        }
    }

    /// Relógio em UTC.
    pub fn utc(now_ms: i64) -> Self {
        Self::new(now_ms, 0)
    }
}

/// Campos locais que os getters do `Date` devolveriam (`getMonth` é 0-based no
/// Node, mas aqui só há comparação de igualdade, então o mês é 1-based).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LocalDateParts {
    year: i64,
    month: u32,
    day: u32,
    hours: u32,
    minutes: u32,
}

/// Componentes locais de um instante sob um deslocamento fixo de fuso.
fn local_date_parts(ms: i64, timezone_offset_minutes: i32) -> LocalDateParts {
    let shifted = ms.saturating_add(i64::from(timezone_offset_minutes) * 60_000);
    let iso = format_iso_ms(shifted);
    let part = |start: usize, end: usize| -> u32 {
        iso.get(start..end)
            .and_then(|slice| slice.parse().ok())
            .unwrap_or(0)
    };
    LocalDateParts {
        year: i64::from(part(0, 4)),
        month: part(5, 7),
        day: part(8, 10),
        hours: part(11, 13),
        minutes: part(14, 16),
    }
}

/// `shouldCronRuleFireNow(ruleText, lastRunAtIso, now)`.
///
/// Verdadeiro quando o horário da regra casa com o minuto local de [`CronClock`]
/// e a última execução não foi no mesmo minuto. `lastRunAtIso` aceita ISO-8601
/// em UTC; string inválida/fora do formato se comporta como data inválida do
/// Node (nunca bloqueia).
pub fn should_cron_rule_fire_now(
    rule_text: &str,
    last_run_at_iso: Option<&str>,
    now: CronClock,
) -> bool {
    let Some(scheduled) = extract_scheduled_hour_minute(rule_text) else {
        return false;
    };
    let now_parts = local_date_parts(now.now_ms, now.timezone_offset_minutes);
    if now_parts.hours != scheduled.hour || now_parts.minutes != scheduled.minute {
        return false;
    }
    if let Some(last_iso) = last_run_at_iso.filter(|value| !value.is_empty()) {
        if let Some(last_ms) = parse_iso_ms(last_iso) {
            let last = local_date_parts(last_ms, now.timezone_offset_minutes);
            if last.year == now_parts.year
                && last.month == now_parts.month
                && last.day == now_parts.day
                && last.hours == now_parts.hours
                && last.minutes == now_parts.minutes
            {
                return false;
            }
        }
    }
    true
}

// ---------------------------------------------------------------------------
// Plano adaptado em falha
// ---------------------------------------------------------------------------

/// Estratégia de fallback (`fallbackStrategy`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FallbackStrategy {
    /// Cache semântica local.
    SemanticCache,
    /// Busca web complementar.
    WebSearch,
}

/// Plano adaptado após falha (`{ fallbackStrategy, notePt }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaestroFailureAdaptation {
    /// Estratégia escolhida.
    pub fallback_strategy: FallbackStrategy,
    /// Nota em pt-BR explicando a troca.
    pub note_pt: String,
}

/// `adaptMaestroPlanOnFailure(primarySource, errorReason)`: falha de rede/cache
/// cai na cache semântica; qualquer outra cai na busca web.
pub fn adapt_maestro_plan_on_failure(
    primary_source: &str,
    error_reason: &str,
) -> MaestroFailureAdaptation {
    if regex_matches!(r"(?i)timeout|network|fetch|offline", error_reason) {
        return MaestroFailureAdaptation {
            fallback_strategy: FallbackStrategy::SemanticCache,
            note_pt: format!(
                "Fonte \"{primary_source}\" indisponível no momento; alternando para o cache semântico local."
            ),
        };
    }
    MaestroFailureAdaptation {
        fallback_strategy: FallbackStrategy::WebSearch,
        note_pt: format!("Fonte \"{primary_source}\" falhou; acionando busca web complementar."),
    }
}

// ---------------------------------------------------------------------------
// Reflexo antes da entrega
// ---------------------------------------------------------------------------

/// Resultado de [`reflect_before_delivery`] (`{ valid, refinedText }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaestroReflection {
    /// A resposta pode ser entregue.
    pub valid: bool,
    /// Texto refinado (com o aviso de saúde quando cabível).
    pub refined_text: String,
}

/// `reflectBeforeDelivery(domain, answerText)`: valida a resposta e garante o
/// aviso não-clínico em saúde.
pub fn reflect_before_delivery(
    domain: MaestroSpecialistDomain,
    answer_text: &str,
) -> MaestroReflection {
    let clean = js_trim(answer_text);
    if clean.is_empty() {
        return MaestroReflection {
            valid: false,
            refined_text: "Não foi possível gerar uma resposta completa com segurança.".to_owned(),
        };
    }
    if domain == MaestroSpecialistDomain::Saude && !clean.contains("profissional de saúde") {
        return MaestroReflection {
            valid: true,
            refined_text: format!("{clean}\n\n{HEALTH_INFO_DISCLAIMER_PT}"),
        };
    }
    MaestroReflection {
        valid: true,
        refined_text: clean.to_owned(),
    }
}

// ---------------------------------------------------------------------------
// Matemática e conversões rápidas
// ---------------------------------------------------------------------------

/// `evaluateQuickMathOrConversion(prompt)`: resolve porcentagem, raiz
/// quadrada, km→milhas, °C→°F ou uma expressão simples; `None` quando nada
/// casa (ou o resultado não é finito).
pub fn evaluate_quick_math_or_conversion(prompt: &str) -> Option<String> {
    let raw = js_trim(prompt);
    let norm = normalize_token(raw);

    if let Some(answer) = evaluate_percent(&norm) {
        return Some(answer);
    }
    if let Some(answer) = evaluate_square_root(&norm) {
        return Some(answer);
    }
    if let Some(answer) = evaluate_km_to_miles(&norm) {
        return Some(answer);
    }
    if let Some(answer) = evaluate_celsius_to_fahrenheit(&norm) {
        return Some(answer);
    }
    if let Some(answer) = evaluate_simple_expression(&norm) {
        return Some(answer);
    }
    None
}

/// `(\d+(?:[.,]\d+)?)\s*(?:%|por\s+cento)\s*(?:de|of)\s*(-?\d+(?:[.,]\d+)?)`.
fn evaluate_percent(norm: &str) -> Option<String> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| {
        Regex::new(r"(?i)(\d+(?:[.,]\d+)?)\s*(?:%|por\s+cento)\s*(?:de|of)\s*(-?\d+(?:[.,]\d+)?)")
            .ok()
    });
    let captures = regex.as_ref()?.captures(norm)?;
    let percent = parse_js_number(captures.get(1)?.as_str());
    let base = parse_js_number(captures.get(2)?.as_str());
    let result = (percent / 100.0) * base;
    if !result.is_finite() {
        return None;
    }
    Some(format!(
        "{}% de {} é {}.",
        format_f64_js(percent),
        format_f64_js(base),
        js_integer_or_fixed_number(result, 2)
    ))
}

/// `raiz\s+quadrada\s+de\s+(\d+(?:[.,]\d+)?)`.
fn evaluate_square_root(norm: &str) -> Option<String> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| Regex::new(r"(?i)raiz\s+quadrada\s+de\s+(\d+(?:[.,]\d+)?)").ok());
    let captures = regex.as_ref()?.captures(norm)?;
    let value = parse_js_number(captures.get(1)?.as_str());
    if !(value >= 0.0) {
        return None;
    }
    let result = value.sqrt();
    Some(format!(
        "A raiz quadrada de {} é {}.",
        format_f64_js(value),
        js_integer_or_fixed_number(result, 2)
    ))
}

/// `(\d+(?:[.,]\d+)?)\s*km\s*(?:em|para)\s*milhas?`.
fn evaluate_km_to_miles(norm: &str) -> Option<String> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex =
        RE.get_or_init(|| Regex::new(r"(?i)(\d+(?:[.,]\d+)?)\s*km\s*(?:em|para)\s*milhas?").ok());
    let captures = regex.as_ref()?.captures(norm)?;
    let km = parse_js_number(captures.get(1)?.as_str());
    Some(format!(
        "{} km equivalem a {} milhas.",
        format_f64_js(km),
        js_to_fixed(km * 0.621371, 2)
    ))
}

/// `(-?\d+(?:[.,]\d+)?)\s*(?:c|graus?)\s*(?:em|para)\s*f`.
fn evaluate_celsius_to_fahrenheit(norm: &str) -> Option<String> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| {
        Regex::new(r"(?i)(-?\d+(?:[.,]\d+)?)\s*(?:c|graus?)\s*(?:em|para)\s*f").ok()
    });
    let captures = regex.as_ref()?.captures(norm)?;
    let celsius = parse_js_number(captures.get(1)?.as_str());
    Some(format!(
        "{} °C equivalem a {} °F.",
        format_f64_js(celsius),
        js_to_fixed((celsius * 9.0) / 5.0 + 32.0, 1)
    ))
}

/// `(\d+(?:[.,]\d+)?)\s*([+\-*/x×])\s*(\d+(?:[.,]\d+)?)`.
fn evaluate_simple_expression(norm: &str) -> Option<String> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex =
        RE.get_or_init(|| Regex::new(r"(\d+(?:[.,]\d+)?)\s*([+\-*/x×])\s*(\d+(?:[.,]\d+)?)").ok());
    let captures = regex.as_ref()?.captures(norm)?;
    let left = parse_js_number(captures.get(1)?.as_str());
    let operator = captures.get(2)?.as_str();
    let right = parse_js_number(captures.get(3)?.as_str());
    let result = match operator {
        "+" => left + right,
        "-" => left - right,
        "/" => {
            if right != 0.0 {
                left / right
            } else {
                f64::NAN
            }
        }
        _ => left * right,
    };
    if !result.is_finite() {
        return None;
    }
    Some(format!(
        "Resultado: {}.",
        js_integer_or_fixed_text(result, 2)
    ))
}

// ---------------------------------------------------------------------------
// Modo professor
// ---------------------------------------------------------------------------

/// Ponto de série de gráfico (`{ label, value }`), com números serializados
/// como o `JSON.stringify` (inteiros sem `.0`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChartPoint {
    /// Rótulo exibido.
    pub label: String,
    /// Valor numérico.
    #[serde(serialize_with = "serialize_js_number")]
    pub value: f64,
}

/// Serializa um `f64` como número do JS: inteiros exatos viram inteiros JSON.
fn serialize_js_number<S: serde::Serializer>(
    value: &f64,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::Serialize;
    if is_js_integer(*value) && value.abs() < 9_007_199_254_740_992.0 {
        (*value as i64).serialize(serializer)
    } else {
        value.serialize(serializer)
    }
}

/// Quiz adaptativo da aula (`ProfessorLessonPayload['quiz']`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfessorQuiz {
    /// Pergunta em pt-BR.
    pub question_pt: String,
    /// Alternativas.
    pub options: Vec<String>,
    /// Índice da correta.
    pub correct_index: usize,
    /// Explicação da resposta.
    pub explanation_pt: String,
    /// Dica de reforço.
    pub reinforcement_hint_pt: String,
}

/// Payload da aula guiada (`ProfessorLessonPayload`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfessorLessonPayload {
    /// Tema limpo do pedido.
    pub topic: String,
    /// Matéria em pt-BR.
    pub subject_pt: String,
    /// Passos de scaffolding.
    pub scaffolding_steps: Vec<String>,
    /// Título do gráfico.
    pub chart_title: String,
    /// Série do gráfico.
    pub chart_series: Vec<ChartPoint>,
    /// Diagrama SVG do fluxo didático.
    pub diagram_svg: String,
    /// URL de busca no YouTube.
    pub youtube_search_url: String,
    /// Endpoint oEmbed do YouTube.
    pub youtube_oembed_endpoint: String,
    /// Título do vídeo recomendado.
    pub youtube_title: String,
    /// Quiz de fixação.
    pub quiz: ProfessorQuiz,
}

/// Prefixo falado removido do tema:
/// `^(calmon,?\s*)?(me\s+ensine(\s+sobre)?|ensinar|aula\s+sobre|professor)\s*`.
fn professor_topic_prefix() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(calmon,?\s*)?(me\s+ensine(\s+sobre)?|ensinar|aula\s+sobre|professor)\s*")
            .ok()
    })
    .as_ref()
}

/// `buildProfessorLesson(prompt)`: monta aula com scaffolding, gráfico,
/// diagrama, vídeo do YouTube e quiz adaptativo (matemática, português ou
/// estudo guiado).
pub fn build_professor_lesson(prompt: &str) -> ProfessorLessonPayload {
    let clean = js_trim(if prompt.is_empty() {
        "Tema Geral"
    } else {
        prompt
    });
    let norm = normalize_token(clean);

    let is_math = regex_matches!(
        r"\b(matematica|equacao|funcao|porcentagem|juros|geometria)\b",
        norm
    );
    let is_portuguese = regex_matches!(
        r"\b(portugues|gramatica|crase|redacao|ortografia|verbo)\b",
        norm
    );

    let subject_pt = if is_math {
        "Matemática"
    } else if is_portuguese {
        "Língua Portuguesa"
    } else {
        "Estudo Guiado"
    };

    let without_prefix = professor_topic_prefix()
        .map(|regex| regex.replace(clean, "").into_owned())
        .unwrap_or_else(|| clean.to_owned());
    let topic_trimmed = js_trim(&without_prefix);
    let topic = if topic_trimmed.is_empty() {
        subject_pt.to_owned()
    } else {
        topic_trimmed.to_owned()
    };

    let chart_series = if is_math {
        vec![
            ChartPoint {
                label: "x = 1".to_owned(),
                value: 2.0,
            },
            ChartPoint {
                label: "x = 2".to_owned(),
                value: 4.0,
            },
            ChartPoint {
                label: "x = 3".to_owned(),
                value: 6.0,
            },
            ChartPoint {
                label: "x = 4".to_owned(),
                value: 8.0,
            },
        ]
    } else {
        vec![
            ChartPoint {
                label: "Conceito".to_owned(),
                value: 30.0,
            },
            ChartPoint {
                label: "Exemplos".to_owned(),
                value: 65.0,
            },
            ChartPoint {
                label: "Prática".to_owned(),
                value: 90.0,
            },
            ChartPoint {
                label: "Domínio".to_owned(),
                value: 100.0,
            },
        ]
    };

    let quiz = if is_math {
        ProfessorQuiz {
            question_pt: "Em uma função linear f(x) = 2x, qual é o valor de f(4)?".to_owned(),
            options: vec!["6".to_owned(), "8".to_owned(), "10".to_owned()],
            correct_index: 1,
            explanation_pt: "Substituindo x por 4, temos f(4) = 2 × 4 = 8.".to_owned(),
            reinforcement_hint_pt:
                "Dica de reforço: sempre multiplique o coeficiente (2) pelo valor de x (4)."
                    .to_owned(),
        }
    } else if is_portuguese {
        ProfessorQuiz {
            question_pt: "Quando usamos a crase (\"à\") antes de uma palavra?".to_owned(),
            options: vec![
                "Antes de qualquer verbo no infinitivo".to_owned(),
                "Na fusão da preposição \"a\" com o artigo definido feminino \"a\"".to_owned(),
                "Antes de substantivos masculinos no plural".to_owned(),
            ],
            correct_index: 1,
            explanation_pt: "A crase ocorre na contração da preposição \"a\" com o artigo feminino \"a(s)\"."
                .to_owned(),
            reinforcement_hint_pt:
                "Dica de reforço: troque a palavra feminina por uma masculina; se virar \"ao\", há crase."
                    .to_owned(),
        }
    } else {
        ProfessorQuiz {
            question_pt: format!(
                "Qual é a melhor forma de consolidar o aprendizado sobre \"{topic}\"?"
            ),
            options: vec![
                "Apenas decorar a definição sem exemplos".to_owned(),
                "Entender o conceito passo a passo e praticar com exercícios".to_owned(),
                "Pular a base e ir direto para a prova".to_owned(),
            ],
            correct_index: 1,
            explanation_pt:
                "O método passo a passo com prática ativa fixa o raciocínio com segurança."
                    .to_owned(),
            reinforcement_hint_pt:
                "Dica de reforço: comece pelo conceito base e teste com 1 exemplo prático."
                    .to_owned(),
        }
    };

    ProfessorLessonPayload {
        scaffolding_steps: vec![
            format!(
                "1. Ideia central: vamos começar entendendo o porquê de \"{topic}\" antes das fórmulas ou regras."
            ),
            "2. Exemplo guiado: observe no gráfico ao lado como os valores evoluem passo a passo."
                .to_owned(),
            "3. Fixação ativa: responda ao quiz rápido abaixo para verificar se o conceito ficou claro."
                .to_owned(),
        ],
        chart_title: format!("Visualização Didática — {subject_pt}"),
        chart_series,
        diagram_svg: r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 90" width="100%" height="84"><rect width="320" height="90" rx="10" fill="#0f172a"/><rect x="14" y="22" width="84" height="44" rx="8" fill="#1e293b" stroke="#38bdf8"/><text x="56" y="48" text-anchor="middle" fill="#e2e8f0" font-size="11" font-family="sans-serif">1. Conceito</text><path d="M98 44 H118" stroke="#34d399" stroke-width="2"/><rect x="118" y="22" width="84" height="44" rx="8" fill="#1e293b" stroke="#34d399"/><text x="160" y="48" text-anchor="middle" fill="#e2e8f0" font-size="11" font-family="sans-serif">2. Exemplo</text><path d="M202 44 H222" stroke="#34d399" stroke-width="2"/><rect x="222" y="22" width="84" height="44" rx="8" fill="#1e293b" stroke="#a78bfa"/><text x="264" y="48" text-anchor="middle" fill="#e2e8f0" font-size="11" font-family="sans-serif">3. Prática</text></svg>"##.to_owned(),
        youtube_search_url: format!(
            "https://www.youtube.com/results?search_query={}",
            encode_uri_component(&format!("aula {topic} resumo didático"))
        ),
        youtube_oembed_endpoint: format!(
            "https://www.youtube.com/oembed?url={}&format=json",
            encode_uri_component("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        ),
        youtube_title: format!("Videoaula recomendada: {topic}"),
        quiz,
        topic,
        subject_pt: subject_pt.to_owned(),
    }
}

// ---------------------------------------------------------------------------
// Playbooks e dashboard (reuso do storage)
// ---------------------------------------------------------------------------

/// Playbook enriquecido de um especialista (`AgentPlaybookSpec`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPlaybookSpec {
    /// Identificador estável.
    pub id: String,
    /// Nome em pt-BR.
    pub name_pt: String,
    /// Especialidade.
    pub domain: MaestroSpecialistDomain,
    /// Metodologia em pt-BR.
    pub methodology_pt: String,
    /// Ferramentas usadas.
    pub tools: Vec<String>,
    /// Critérios de validação em pt-BR.
    pub validation_criteria_pt: String,
    /// Busca web automática quando falta evidência local.
    pub auto_web_fallback: bool,
}

/// `ENRICHED_AGENT_PLAYBOOKS`: lê o contrato JSON já mantido pelo storage
/// (`maestro_playbooks.json`, gerado do próprio TS por
/// `scripts/contract/maestro-playbooks.ts`).
pub fn enriched_agent_playbooks() -> Vec<AgentPlaybookSpec> {
    match calmon_storage::maestro_playbooks() {
        Value::Array(items) => items
            .iter()
            .filter_map(|item| serde_json::from_value(item.clone()).ok())
            .collect(),
        _ => Vec::new(),
    }
}

/// `buildExcelGenUiDashboard(title, rows, labelKey, valueKey)` do Node.
///
/// Reexporta o porte já existente em `calmon-storage` (mesma função usada pela
/// rota `/maestro/excel-dashboard`); devolve [`serde_json::Value`] no lugar da
/// interface tipada do TypeScript.
pub use calmon_storage::build_excel_gen_ui_dashboard;

/// `shouldAgentTriggerWebFallback({ hasLocalEvidence, requiresFreshData })`:
/// busca a web quando falta evidência local ou quando o dado precisa ser atual.
pub fn should_agent_trigger_web_fallback(
    has_local_evidence: bool,
    requires_fresh_data: bool,
) -> bool {
    !has_local_evidence || requires_fresh_data
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn route(prompt: &str) -> MaestroRouteDecision {
        route_maestro_command(prompt)
    }

    // ── Rota ────────────────────────────────────────────────────────────────

    #[test]
    fn rota_cobre_cada_action_kind() {
        let cases: &[(&str, MaestroActionKind)] = &[
            ("oi, tudo bem?", MaestroActionKind::Chat),
            ("quais as notícias de hoje?", MaestroActionKind::NoticiasVoz),
            ("qual a cotação do dólar?", MaestroActionKind::Economia),
            (
                "me traga artigos científicos do arXiv",
                MaestroActionKind::Ciencia,
            ),
            ("dicas de nutrição e sono", MaestroActionKind::Saude),
            ("me ensine matemática", MaestroActionKind::Professor),
            ("toca uma música no Spotify", MaestroActionKind::AlexaMidia),
            ("pausa a música", MaestroActionKind::AlexaMidia),
            ("próxima faixa", MaestroActionKind::AlexaMidia),
            ("volta para a faixa anterior", MaestroActionKind::AlexaMidia),
            ("abre o Spotify", MaestroActionKind::AlexaApp),
            ("abre o bloco de notas", MaestroActionKind::AlexaApp),
            ("aumenta o volume", MaestroActionKind::AlexaVolume),
            ("calcule 12 + 30", MaestroActionKind::AlexaCalculo),
            ("me lembra de comprar pão", MaestroActionKind::AlexaLista),
            ("timer de 10 minutos", MaestroActionKind::AlexaTimer),
            ("modo aula", MaestroActionKind::RotinaEncadeada),
            ("vai chover hoje?", MaestroActionKind::Clima),
            ("acende a luz da sala", MaestroActionKind::IotCasa),
            ("gere uma imagem de um gato", MaestroActionKind::GerarMidia),
            ("cria um workspace novo", MaestroActionKind::CriarWorkspace),
            (
                "criar automação todo dia às 8",
                MaestroActionKind::AutomacaoRascunho,
            ),
            (
                "monta um dashboard em excel",
                MaestroActionKind::ExcelDashboard,
            ),
            (
                "instalar driver da impressora",
                MaestroActionKind::TiSistema,
            ),
        ];
        for (prompt, expected) in cases {
            assert_eq!(route(prompt).action_kind, *expected, "{prompt}");
        }
    }

    #[test]
    fn rota_desambigua_relatorio_sem_periodo() {
        let ambiguous = route("preciso de um relatório");
        assert_eq!(ambiguous.domain, MaestroSpecialistDomain::DadosExcel);
        assert_eq!(ambiguous.specialist_label_pt, "Maestro Calmon");
        assert_eq!(ambiguous.action_kind, MaestroActionKind::Chat);
        let disambiguation = ambiguous.disambiguation.expect("desambiguação presente");
        assert_eq!(
            disambiguation.question_pt,
            "De qual período você prefere gerar o relatório?"
        );
        assert_eq!(disambiguation.options.len(), 3);
        assert_eq!(disambiguation.options[0], "Gerar relatório do 3º trimestre");

        // Com período explícito a rota não pergunta nada.
        let periodic = route("preciso de um relatório do 3o trimestre");
        assert_eq!(periodic.disambiguation, None);
        assert_eq!(periodic.action_kind, MaestroActionKind::Chat);
    }

    #[test]
    fn rota_catalogo_explicito_e_dominios() {
        let coding = route("programa em python");
        assert_eq!(coding.explicit_agents, vec!["coding".to_owned()]);
        assert_eq!(coding.domain, MaestroSpecialistDomain::Coding);

        let design = route("melhore a interface do app");
        assert_eq!(design.explicit_agents, vec!["design".to_owned()]);
        assert_eq!(design.domain, MaestroSpecialistDomain::Maestro);

        // O ramo de mídia impõe o agente de mídia.
        let media = route("gere uma imagem");
        assert_eq!(media.explicit_agents, vec!["midia".to_owned()]);
        assert_eq!(media.domain, MaestroSpecialistDomain::Midia);

        // Workspace sem agente citado usa a dupla de arquitetura.
        let workspace = route("cria um projeto novo");
        assert_eq!(
            workspace.explicit_agents,
            vec!["arquitetura".to_owned(), "coding".to_owned()]
        );
        assert_eq!(workspace.domain, MaestroSpecialistDomain::Arquitetura);
    }

    #[test]
    fn rota_rotinas_timer_e_aprovacoes() {
        let dev = route("modo dev");
        assert_eq!(dev.routine_id, Some(MaestroRoutineId::ModoDev));
        assert_eq!(dev.domain, MaestroSpecialistDomain::Coding);
        assert_eq!(
            dev.explicit_agents,
            vec!["arquitetura".to_owned(), "coding".to_owned()]
        );

        let aula = route("modo aula");
        assert_eq!(aula.routine_id, Some(MaestroRoutineId::ModoAula));
        assert_eq!(aula.explicit_agents, vec!["professor".to_owned()]);
        assert_eq!(aula.domain, MaestroSpecialistDomain::Professor);

        assert_eq!(route("timer").timer_minutes, Some(25));
        assert_eq!(route("temporizador de 3 minutos").timer_minutes, Some(3));
        assert_eq!(
            route("iniciar pomodoros de 10 minutos").action_kind,
            MaestroActionKind::AlexaTimer
        );
        assert_eq!(route("timer de 500 minutos").timer_minutes, Some(180));
        assert_eq!(route("timer de 0 min").timer_minutes, Some(1));

        let ti = route("instalar driver da impressora");
        assert!(ti.requires_approval);
        assert!(!ti.reversible);
        assert!(ti
            .dry_run_preview_pt
            .as_deref()
            .unwrap_or("")
            .contains("Aguardando autorização explícita."));

        let automation = route("criar automação todo dia às 8");
        assert!(automation.requires_approval);
        assert!(!automation.reversible);
        assert!(automation
            .dry_run_preview_pt
            .as_deref()
            .unwrap_or("")
            .starts_with("Prévia da automação: \"criar automação todo dia às 8\"."));
    }

    #[test]
    fn rota_saude_inclui_o_aviso_nao_clinico() {
        let health = route("quero dicas de alimentação");
        assert_eq!(health.domain, MaestroSpecialistDomain::Saude);
        assert_eq!(
            health.health_disclaimer.as_deref(),
            Some(HEALTH_INFO_DISCLAIMER_PT)
        );
        assert!(health.web_fallback_recommended);
        assert_eq!(route("oi").health_disclaimer, None);
    }

    #[test]
    fn decisao_serializa_no_contrato_do_node() {
        let value = serde_json::to_value(route("criar automação todo dia")).unwrap();
        assert_eq!(value["actionKind"], json!("automacao_rascunho"));
        assert_eq!(value["specialistLabelPt"], json!("Automações"));
        assert_eq!(value["explicitAgents"], json!([]));
        assert_eq!(value["webFallbackRecommended"], json!(false));
        assert_eq!(value["requiresApproval"], json!(true));
        assert_eq!(value["reversible"], json!(false));
        assert!(value.get("healthDisclaimer").is_none());
        assert!(value.get("timerMinutes").is_none());
        assert!(value.get("routineId").is_none());
        assert!(value.get("disambiguation").is_none());

        let timer = serde_json::to_value(route("timer de 3 min")).unwrap();
        assert_eq!(timer["timerMinutes"], json!(3));
        assert_eq!(timer["actionKind"], json!("alexa_timer"));

        let routine = serde_json::to_value(route("modo dev")).unwrap();
        assert_eq!(routine["routineId"], json!("modo_dev"));
        assert_eq!(routine["domain"], json!("coding"));
    }

    // ── Cascade ─────────────────────────────────────────────────────────────

    #[test]
    fn cascade_escolhe_a_camada_pela_rota() {
        assert_eq!(select_cascade_tier("calcule 2 + 2"), CascadeTier::LocalFast);
        assert_eq!(
            select_cascade_tier("aumenta o volume"),
            CascadeTier::LocalFast
        );
        assert_eq!(
            select_cascade_tier("qual a selic?"),
            CascadeTier::HybridSpecialist
        );
        assert_eq!(
            select_cascade_tier("me ensine matemática"),
            CascadeTier::HybridSpecialist
        );
        assert_eq!(
            select_cascade_tier("conte uma piada"),
            CascadeTier::CloudReasoning
        );
        assert_eq!(
            select_cascade_tier("acende a luz"),
            CascadeTier::CloudReasoning
        );
    }

    // ── Automação ───────────────────────────────────────────────────────────

    #[test]
    fn parser_de_automacao_detecta_gatilhos() {
        let cron = parse_automation_rule("criar automação todo dia às 8");
        assert_eq!(cron.trigger_type, AutomationTriggerType::Cron);
        assert_eq!(cron.trigger_spec_pt, "Agendamento por horário (Cron)");
        assert_eq!(cron.condition_pt, "Sempre que disparar");
        assert_eq!(cron.action_pt, "criar automação todo dia às 8");
        assert_eq!(
            cron.dry_run_preview_pt,
            "Quando [CRON] → Executar: \"criar automação todo dia às 8\". Aguardando autorização."
        );

        let webhook = parse_automation_rule("quando o webhook chegar");
        assert_eq!(webhook.trigger_type, AutomationTriggerType::Webhook);
        assert_eq!(webhook.trigger_spec_pt, "Webhook HTTP assinado");

        let sistema = parse_automation_rule("se a bateria ficar baixa");
        assert_eq!(sistema.trigger_type, AutomationTriggerType::Sistema);
        assert_eq!(sistema.condition_pt, "Condição personalizada detectada");
        assert_eq!(sistema.trigger_spec_pt, "Evento de Sistema");

        let voz = parse_automation_rule("toca uma música");
        assert_eq!(voz.trigger_type, AutomationTriggerType::Voz);
        assert_eq!(voz.trigger_spec_pt, "Comando de Voz");

        // "toda " agendado vence o "abrir" de sistema.
        let toda = parse_automation_rule("toda segunda abrir o navegador");
        assert_eq!(toda.trigger_type, AutomationTriggerType::Cron);
    }

    #[test]
    fn hora_agendada_extrai_e_valida() {
        assert_eq!(
            extract_scheduled_hour_minute("todo dia às 8h30"),
            Some(ScheduledHourMinute {
                hour: 8,
                minute: 30
            })
        );
        assert_eq!(
            extract_scheduled_hour_minute("às 07:05"),
            Some(ScheduledHourMinute { hour: 7, minute: 5 })
        );
        assert_eq!(
            extract_scheduled_hour_minute("reunião às 18h"),
            Some(ScheduledHourMinute {
                hour: 18,
                minute: 0
            })
        );
        assert_eq!(extract_scheduled_hour_minute("às 25:00"), None);
        assert_eq!(extract_scheduled_hour_minute("às 12:99"), None);
        assert_eq!(extract_scheduled_hour_minute("sem horário"), None);
    }

    const OFFSET_MINUTES: i32 = -180;

    fn local_clock(local_iso: &str) -> CronClock {
        let local_ms = parse_iso_ms(local_iso).expect("ISO local válido");
        CronClock::new(
            local_ms - i64::from(OFFSET_MINUTES) * 60_000,
            OFFSET_MINUTES,
        )
    }

    #[test]
    fn regra_cron_dispara_no_minuto_certo() {
        let clock = local_clock("2026-01-02T08:30:00.000Z");
        assert!(should_cron_rule_fire_now("todo dia às 8h30", None, clock));
        assert!(!should_cron_rule_fire_now(
            "todo dia às 8h30",
            None,
            local_clock("2026-01-02T08:31:00.000Z")
        ));
        // Já rodou neste minuto (11:30Z = 08:30 local em UTC-3).
        assert!(!should_cron_rule_fire_now(
            "8h30",
            Some("2026-01-02T11:30:00.000Z"),
            clock
        ));
        // Rodou no dia anterior: dispara de novo.
        assert!(should_cron_rule_fire_now(
            "8h30",
            Some("2026-01-01T11:30:00.000Z"),
            clock
        ));
        // Data inválida nunca bloqueia, como o NaN do Date no Node.
        assert!(should_cron_rule_fire_now("8h30", Some("lixo"), clock));
        // Sem horário na regra não dispara.
        assert!(!should_cron_rule_fire_now("sem hora", None, clock));
    }

    // ── Matemática ──────────────────────────────────────────────────────────

    #[test]
    fn calculo_rapido_cobre_porcentagem_raiz_conversao_e_expressao() {
        assert_eq!(
            evaluate_quick_math_or_conversion("quanto é 20% de 50").as_deref(),
            Some("20% de 50 é 10.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("15 por cento de 200").as_deref(),
            Some("15% de 200 é 30.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("12,5% de 80").as_deref(),
            Some("12.5% de 80 é 10.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("raiz quadrada de 16").as_deref(),
            Some("A raiz quadrada de 16 é 4.")
        );
        // Number("1.50") volta a 1.5 (diferente da expressão, que mantém 2 casas).
        assert_eq!(
            evaluate_quick_math_or_conversion("raiz quadrada de 2,25").as_deref(),
            Some("A raiz quadrada de 2.25 é 1.5.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("10 km em milhas").as_deref(),
            Some("10 km equivalem a 6.21 milhas.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("100 c para f").as_deref(),
            Some("100 °C equivalem a 212.0 °F.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("2 + 3").as_deref(),
            Some("Resultado: 5.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("10 / 4").as_deref(),
            Some("Resultado: 2.50.")
        );
        assert_eq!(
            evaluate_quick_math_or_conversion("2,5 + 1,5").as_deref(),
            Some("Resultado: 4.")
        );
        assert_eq!(evaluate_quick_math_or_conversion("1 / 0"), None);
        assert_eq!(evaluate_quick_math_or_conversion("sem conta"), None);
    }

    // ── Professor ───────────────────────────────────────────────────────────

    #[test]
    fn professor_monta_licao_de_matematica_portugues_e_geral() {
        let math = build_professor_lesson("me ensine matemática");
        assert_eq!(math.subject_pt, "Matemática");
        assert_eq!(math.topic, "matemática");
        assert_eq!(math.chart_series[0].label, "x = 1");
        assert_eq!(math.chart_series[0].value, 2.0);
        assert_eq!(math.quiz.correct_index, 1);
        assert_eq!(math.quiz.options[1], "8");
        assert_eq!(math.chart_title, "Visualização Didática — Matemática");

        let portuguese = build_professor_lesson("aula sobre crase");
        assert_eq!(portuguese.subject_pt, "Língua Portuguesa");
        assert_eq!(portuguese.topic, "crase");
        assert_eq!(portuguese.quiz.options.len(), 3);

        let general = build_professor_lesson("explique fotossíntese");
        assert_eq!(general.subject_pt, "Estudo Guiado");
        assert_eq!(general.topic, "explique fotossíntese");
        assert!(general
            .quiz
            .question_pt
            .contains("\"explique fotossíntese\""));
        assert_eq!(general.chart_series[3].value, 100.0);

        let empty = build_professor_lesson("");
        assert_eq!(empty.topic, "Tema Geral");
        assert_eq!(empty.subject_pt, "Estudo Guiado");
    }

    #[test]
    fn professor_codifica_urls_como_o_js() {
        let lesson = build_professor_lesson("me ensine função quadrática");
        assert_eq!(
            lesson.youtube_search_url,
            "https://www.youtube.com/results?search_query=aula%20fun%C3%A7%C3%A3o%20quadr%C3%A1tica%20resumo%20did%C3%A1tico"
        );
        assert_eq!(
            lesson.youtube_oembed_endpoint,
            "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json"
        );
        assert_eq!(
            lesson.youtube_title,
            "Videoaula recomendada: função quadrática"
        );
        assert!(lesson
            .diagram_svg
            .starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\""));
    }

    // ── Falha, reflexo e web fallback ────────────────────────────────────────

    #[test]
    fn plano_adaptado_em_falha_escolhe_estrategia() {
        let network = adapt_maestro_plan_on_failure("BCB", "timeout ao consultar");
        assert_eq!(network.fallback_strategy, FallbackStrategy::SemanticCache);
        assert_eq!(
            network.note_pt,
            "Fonte \"BCB\" indisponível no momento; alternando para o cache semântico local."
        );

        let offline = adapt_maestro_plan_on_failure("OpenAlex", "OFFLINE");
        assert_eq!(offline.fallback_strategy, FallbackStrategy::SemanticCache);

        let server_error = adapt_maestro_plan_on_failure("OpenAlex", "HTTP 500");
        assert_eq!(server_error.fallback_strategy, FallbackStrategy::WebSearch);
        assert_eq!(
            server_error.note_pt,
            "Fonte \"OpenAlex\" falhou; acionando busca web complementar."
        );
    }

    #[test]
    fn reflexo_antes_da_entrega_valida_e_acrescenta_aviso() {
        let empty = reflect_before_delivery(MaestroSpecialistDomain::Saude, "   ");
        assert!(!empty.valid);
        assert_eq!(
            empty.refined_text,
            "Não foi possível gerar uma resposta completa com segurança."
        );

        let health = reflect_before_delivery(MaestroSpecialistDomain::Saude, "Beba água.");
        assert!(health.valid);
        assert_eq!(
            health.refined_text,
            format!("Beba água.\n\n{HEALTH_INFO_DISCLAIMER_PT}")
        );

        let already = reflect_before_delivery(
            MaestroSpecialistDomain::Saude,
            "Consulte um profissional de saúde.",
        );
        assert_eq!(already.refined_text, "Consulte um profissional de saúde.");

        let other = reflect_before_delivery(MaestroSpecialistDomain::Maestro, "  oi  ");
        assert!(other.valid);
        assert_eq!(other.refined_text, "oi");
    }

    #[test]
    fn web_fallback_por_evidencia() {
        assert!(!should_agent_trigger_web_fallback(true, false));
        assert!(should_agent_trigger_web_fallback(false, false));
        assert!(should_agent_trigger_web_fallback(true, true));
        assert!(should_agent_trigger_web_fallback(false, true));
    }

    // ── Reuso do storage ────────────────────────────────────────────────────

    #[test]
    fn dashboard_reusa_o_porte_do_storage() {
        let dashboard = build_excel_gen_ui_dashboard(
            "Vendas",
            &[
                json!({"produto": "A", "total": 10}),
                json!({"produto": "B", "total": "2.5"}),
            ],
            "produto",
            "total",
        );
        assert_eq!(dashboard["rowCount"], json!(2));
        assert_eq!(
            dashboard["kpis"][0],
            json!({"label":"Total","value":"12.50"})
        );
        assert_eq!(
            dashboard["kpis"][3],
            json!({"label":"Registros","value":"2"})
        );
    }

    #[test]
    fn playbooks_reusam_o_contrato_do_storage() {
        let playbooks = enriched_agent_playbooks();
        assert_eq!(playbooks.len(), 18);
        assert_eq!(playbooks[0].id, "maestro_core");
        assert_eq!(playbooks[0].domain, MaestroSpecialistDomain::Maestro);
        assert!(playbooks[0].auto_web_fallback);
        assert!(playbooks
            .iter()
            .any(|playbook| playbook.domain == MaestroSpecialistDomain::IotCasa));
        assert!(playbooks
            .iter()
            .any(|playbook| playbook.domain == MaestroSpecialistDomain::DadosExcel));
    }
}
