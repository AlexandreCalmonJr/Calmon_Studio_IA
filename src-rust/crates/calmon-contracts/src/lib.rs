//! DTOs compartilhados entre o Express (fonte de verdade atual) e o Axum.
//!
//! Cada tipo aqui espelha exatamente o JSON de uma rota `/api/v1/*`: os nomes
//! dos campos e a ordem de declaração preservam o contrato observável.

use serde::{Deserialize, Serialize};

/// Resposta de `GET /api/v1/system/update-check` (server/routes/systemRouter.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateCheckResponse {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub channel: String,
    pub status: String,
}

impl UpdateCheckResponse {
    /// Estado atual do contrato: sem consulta remota, canal estável e sempre `ok`.
    pub fn stable(version: impl Into<String>) -> Self {
        let version = version.into();
        Self {
            current_version: version.clone(),
            latest_version: version,
            update_available: false,
            channel: "stable".to_owned(),
            status: "ok".to_owned(),
        }
    }
}

/// Resposta de `GET /api/v1/system/health` (server/routes/systemRouter.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub components: HealthComponents,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HealthComponents {
    pub security_core: String,
    pub approval_engine: String,
    pub model_runtime: String,
    pub inference_queue: InferenceQueue,
    pub kill_switch: KillSwitch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InferenceQueue {
    pub active: u64,
    pub waiting: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KillSwitch {
    pub global_killed: bool,
}

impl HealthResponse {
    /// Espelha o handler Express: o kill-switch degrada o status e contém o security_core.
    pub fn from_kill_switch(global_killed: bool) -> Self {
        Self {
            status: if global_killed { "degraded" } else { "healthy" }.to_owned(),
            components: HealthComponents {
                security_core: if global_killed { "contained" } else { "active" }.to_owned(),
                approval_engine: "ready".to_owned(),
                model_runtime: "online".to_owned(),
                inference_queue: InferenceQueue {
                    active: 0,
                    waiting: 0,
                },
                kill_switch: KillSwitch { global_killed },
            },
        }
    }
}

/// Resposta de `GET /api/v1/system/sidecar` (server/routes/systemRouter.ts).
///
/// O Axum não fala com o supervisor Python nesta fase: o proxy do Express
/// injeta o estado atual no header interno `X-Calmon-Sidecar-Status` e o Node
/// continua sendo a fonte da verdade.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SidecarStatusResponse {
    pub state: String,
    pub url: String,
    pub pid: Option<i64>,
    pub restarts: u64,
    #[serde(rename = "lastError")]
    pub last_error: Option<String>,
}

/// Resposta de `GET /api/v1/system/onboarding`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OnboardingResponse {
    pub completed: bool,
}

/// Item da resposta de `GET /api/v1/skills` (server/routes/skillsRouter.ts).
///
/// A ordem dos campos espelha a construção do objeto no Express (seed, create,
/// import-ecc e packs usam a mesma ordem), o que mantém o JSON serializado
/// idêntico byte a byte. `extra` preserva chaves adicionais que o Node venha a
/// incluir (a lista é `Array<any>` no Express) sem descartar dados no caminho
/// Node → header → Axum.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkillRecord {
    pub id: String,
    pub name: String,
    pub version: String,
    pub origin: String,
    pub license: String,
    pub description: String,
    pub domain: String,
    pub allowed_tools: Vec<String>,
    pub required_permissions: Vec<String>,
    pub assigned_agents: Vec<String>,
    pub content_hash: String,
    pub is_approved: bool,
    pub is_revoked: bool,
    pub instructions: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

/// Resposta de `GET /api/v1/skills/ponytail` (server/routes/skillsRouter.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PonytailState {
    pub level: String,
    pub active: bool,
    pub description: String,
}

/// Pasta do domínio `notebooks` (`assistant_folders` no SQLite).
///
/// A ordem dos campos é a do `SELECT`/`res.json` do Express, o que mantém o
/// JSON serializado idêntico byte a byte.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantFolder {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub color_hex: String,
    pub icon: String,
    pub description: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Fonte de uma pasta (`assistant_folder_sources`).
///
/// O Express converte `selected` (INTEGER 0/1) para booleano no `map`, então o
/// DTO também expõe `bool` na mesma posição do objeto original.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantFolderSource {
    pub id: String,
    pub folder_id: String,
    pub user_id: String,
    pub title: String,
    pub source_type: String,
    pub content: String,
    pub selected: bool,
    pub created_at: String,
}

/// Entrega gerada por uma pasta (`assistant_folder_deliverables`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantFolderDeliverable {
    pub id: String,
    pub folder_id: String,
    pub user_id: String,
    pub kind: String,
    pub title: String,
    pub content: String,
    pub created_at: String,
}

/// Envelope mínimo `{detail, code}` usado por handlers que respondem fora do
/// wrapper padrão da API (ex.: erros das rotas `notebooks` e o 401 de auth).
///
/// Campos declarados nesta ordem para reproduzir o objeto literal do Express.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetailCodeError {
    pub detail: String,
    pub code: String,
}

/// Envelope de `GET /api/v1/notebooks/folders`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookFoldersResponse {
    pub folders: Vec<AssistantFolder>,
}

/// Envelope de `GET /api/v1/notebooks/folders/:id/sources`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookSourcesResponse {
    pub sources: Vec<AssistantFolderSource>,
}

/// Envelope de `GET /api/v1/notebooks/folders/:id/deliverables`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookDeliverablesResponse {
    pub deliverables: Vec<AssistantFolderDeliverable>,
}

/// Citação do ranking híbrido de `POST /api/v1/notebooks/folders/:id/query`.
///
/// O `NotebookEngine` monta o objeto em camelCase nesta ordem exata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FolderCitationHit {
    #[serde(rename = "citationIndex")]
    pub citation_index: u32,
    #[serde(rename = "sourceId")]
    pub source_id: String,
    #[serde(rename = "sourceTitle")]
    pub source_title: String,
    #[serde(rename = "sourceType")]
    pub source_type: String,
    pub excerpt: String,
    #[serde(rename = "rrfScore")]
    pub rrf_score: f64,
}

/// Resposta de `POST /api/v1/notebooks/folders/:id/query`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotebookQueryResponse {
    pub answer: String,
    pub citations: Vec<FolderCitationHit>,
}

/// Resposta de `GET /api/v1/spreadsheets` (server/routes/mediaRouter.ts).
///
/// `presets` é a constante estática `SPREADSHEET_PRESETS` e `items` são os
/// `spreadsheetStore` do Node, ambos serializados pelo proxy em headers
/// internos. Os elementos ficam como [`serde_json::Value`] (o DTO da planilha é
/// grande e aninhado; o Node continua sendo o dono dele até a Fase 5) e o Axum
/// apenas ordena `items` por `createdAt` decrescente, como o handler Express.
/// A feature `preserve_order` do serde_json mantém a ordem de chaves recebida,
/// o que preserva o JSON byte a byte.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpreadsheetsResponse {
    pub presets: Vec<serde_json::Value>,
    pub items: Vec<serde_json::Value>,
}

/// Resposta de `GET /api/v1/workflows` (server/routes/workflowsRouter.ts).
///
/// `workflows` e `runs` vêm do estado do Node por headers internos (o Axum
/// aplica o mesmo corte de leitura do Express: 20 execuções) e `templates` é a
/// constante estática do domínio, portada para o Axum. Os elementos ficam como
/// [`serde_json::Value`] porque o fluxo é `any` no Express; a feature
/// `preserve_order` mantém as chaves na ordem recebida.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkflowsResponse {
    pub workflows: Vec<serde_json::Value>,
    pub runs: Vec<serde_json::Value>,
    pub templates: Vec<serde_json::Value>,
}

/// Resposta de `GET /api/v1/office/state` (server/routes/workflowsRouter.ts).
///
/// `active_roundtable` é `RoundtableSession | null` no Express (daí
/// [`serde_json::Value`], que carrega o objeto exatamente como o Node o montou);
/// `recent_roundtables` recebe o mesmo corte de 6 do handler Express.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OfficeStateResponse {
    pub statuses: Vec<serde_json::Value>,
    pub active_roundtable: serde_json::Value,
    pub recent_roundtables: Vec<serde_json::Value>,
}

/// Erro literal `{error, code}` usado por handlers do Express fora do wrapper.
///
/// O mediaRouter responde 404 com `{ error }` e o wrapper da API acrescenta o
/// `code` ao final; a ordem dos campos reproduz o objeto resultante.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorCodeBody {
    pub error: String,
    pub code: String,
}

/// Contadores de `GET /api/v1/brain/memories` (ordem do literal do Express).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrainMemoryCounts {
    pub total: usize,
    pub private: usize,
    pub agent: usize,
    pub household: usize,
    pub pinned: usize,
}

/// Resposta de `GET /api/v1/brain/memories` (server/routes/knowledgeRouter.ts).
///
/// `memories` são os `BrainSearchHit` (`{memory, score}`) já filtrados e
/// ordenados; ficam como [`serde_json::Value`] porque cada memória é
/// `BrainMemoryItem` com campos opcionais preservados do snapshot do Node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrainMemoriesResponse {
    pub memories: Vec<serde_json::Value>,
    pub counts: BrainMemoryCounts,
    pub auto_distill_enabled: bool,
}

/// Resposta de `GET /api/v1/assistants/federation`.
///
/// O estado de assistentes/mensagens/transferências vive só na memória do Node
/// nesta fase: o proxy o injeta em headers internos e o Axum apenas hidrata o
/// peer principal (`assistant_name` do perfil + `last_seen_at` do relógio).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FederationResponse {
    pub peers: Vec<serde_json::Value>,
    pub messages: Vec<serde_json::Value>,
    pub shared_assets: Vec<serde_json::Value>,
    pub household_memories_count: usize,
}

/// Item de `POST /api/v1/knowledge/search` (ordem do literal do Express).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KnowledgeSearchHit {
    pub doc_name: String,
    pub category: String,
    pub score: f64,
    pub snippet: String,
}

/// Resposta de `PUT /api/v1/brain/settings`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrainSettingsResponse {
    pub auto_distill_enabled: bool,
}

/// Bloco `desktop_ai` de `GET /api/v1/sync/delta`.
///
/// Os booleanos vêm de `serverState.providerConnectivity` e o modelo padrão de
/// `serverState.hybridConfig.default_model` (fallback `gemini-2.5-flash`),
/// injetados pelo proxy em headers internos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncDesktopAi {
    pub ollama_connected: bool,
    pub gemini_connected: bool,
    pub default_model: String,
}

/// Bloco `counts` de `GET /api/v1/sync/delta` (tamanho de cada coleção).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncCounts {
    pub agents: usize,
    pub sessions: usize,
    pub skills: usize,
    pub media: usize,
}

/// Sessão de chat sincronizada (`GET /api/v1/sync/delta`).
///
/// `messages` é o branch ativo vindo do SQLite (`getChatSessionMessagesRelational`,
/// 40 por sessão) ou, quando vazio, o fallback de `serverState.chatSessions`;
/// fica como [`serde_json::Value`] porque o fallback carrega o objeto do Node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncSession {
    pub session_id: String,
    pub title: String,
    pub first_prompt: String,
    pub last_activity: String,
    pub messages_count: i64,
    pub messages: Vec<serde_json::Value>,
}

/// Resposta de `GET /api/v1/sync/delta` (server/routes/syncRouter.ts).
///
/// Ordem dos campos idêntica ao literal do Express. `agents`, `skills` e
/// `media` são projeções das listas do Node (o Axum copia só os campos que o
/// handler copia) e `paired_devices` é a contagem de dispositivos pareados.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncDeltaResponse {
    pub sync_cursor: String,
    pub owner_user_id: String,
    pub desktop_ai: SyncDesktopAi,
    pub counts: SyncCounts,
    pub agents: Vec<serde_json::Value>,
    pub sessions: Vec<SyncSession>,
    pub skills: Vec<serde_json::Value>,
    pub media: Vec<serde_json::Value>,
    pub paired_devices: usize,
    pub sqlite_ready: bool,
}

/// `POST /api/v1/models/detect-provider` (server/routes/modelsRouter.ts).
///
/// `provider` é `null` quando o prefixo da chave não identifica um provedor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetectProviderResponse {
    pub provider: Option<String>,
    pub detected: bool,
}

/// Item de `GET /api/v1/models/huggingface/curated`.
///
/// Mesma ordem de campos de `CuratedHfModel` (`hybridAiEngine.ts`) e do objeto
/// montado por `enrichHfModel`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CuratedHfModel {
    pub id: String,
    pub model_tag: String,
    pub display_name: String,
    pub description: String,
    pub downloads: i64,
    pub likes: i64,
    pub tag: String,
    pub required_vram_gb: JsNumber,
    pub fit_tier: String,
    pub fit_label: String,
    pub fit_reason: String,
}

/// Valor do mapa de `GET /api/v1/models/agent-recommendations`.
///
/// O Express monta `{ [agent_role]: { model, reason, execution_mode } }`; a
/// ordem `model, reason, execution_mode` é a do literal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentRecommendationSummary {
    pub model: String,
    pub reason: String,
    pub execution_mode: String,
}

/// Item de `GET /api/v1/models/vault` (metadados do cofre, sem a chave cifrada).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderVaultKeyItem {
    pub key_id: String,
    pub label: String,
    pub provider: String,
    pub provider_name: String,
    pub masked_key: String,
    pub base_url: String,
    pub default_model: String,
    pub preferred_model: String,
    pub is_active: bool,
    pub is_default: bool,
    pub owner_user_id: String,
    pub last_tested_at: Option<String>,
    pub last_test_status: Option<String>,
    pub last_test_message: Option<String>,
}

/// Resposta de `GET /api/v1/models/vault`: `{ keys: [...] }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderVaultKeysResponse {
    pub keys: Vec<ProviderVaultKeyItem>,
}

/// Número serializado como o `JSON.stringify` do JS: 20.0 vira `20`, não `20.0`.
///
/// O `serde_json` usa a representação do `ryu`, que mantém o `.0`; o contrato
/// observável do Express não mantém.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JsNumber(pub f64);

impl Serialize for JsNumber {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let value = self.0;
        let number = if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 {
            serde_json::Number::from(value as i64)
        } else {
            serde_json::Number::from_f64(value).unwrap_or_else(|| serde_json::Number::from(0))
        };
        number.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for JsNumber {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = serde_json::Value::deserialize(deserializer)?;
        value
            .as_f64()
            .map(JsNumber)
            .ok_or_else(|| serde::de::Error::custom("JsNumber espera um número"))
    }
}

#[cfg(test)]
mod tests {
    use super::{
        HealthResponse, OnboardingResponse, PonytailState, SidecarStatusResponse, SkillRecord,
        UpdateCheckResponse,
    };

    #[test]
    fn serializa_no_formato_do_express() {
        let json = serde_json::to_value(UpdateCheckResponse::stable("3.9.0")).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "current_version": "3.9.0",
                "latest_version": "3.9.0",
                "update_available": false,
                "channel": "stable",
                "status": "ok",
            })
        );
    }

    #[test]
    fn health_saudavel_serializa_como_o_express() {
        let json = serde_json::to_value(HealthResponse::from_kill_switch(false)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "status": "healthy",
                "components": {
                    "security_core": "active",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": false },
                },
            })
        );
    }

    #[test]
    fn sidecar_serializa_na_mesma_ordem_do_express() {
        let status = SidecarStatusResponse {
            state: "unavailable".to_owned(),
            url: "http://127.0.0.1:8001".to_owned(),
            pid: None,
            restarts: 0,
            last_error: Some("supervisor não iniciado".to_owned()),
        };

        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            r#"{"state":"unavailable","url":"http://127.0.0.1:8001","pid":null,"restarts":0,"lastError":"supervisor não iniciado"}"#
        );
    }

    #[test]
    fn sidecar_serializa_supervisor_ativo() {
        let status: SidecarStatusResponse = serde_json::from_str(
            r#"{"state":"running","url":"http://127.0.0.1:8001","pid":4321,"restarts":2,"lastError":null}"#,
        )
        .unwrap();

        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            r#"{"state":"running","url":"http://127.0.0.1:8001","pid":4321,"restarts":2,"lastError":null}"#
        );
    }

    #[test]
    fn onboarding_serializa_como_o_express() {
        assert_eq!(
            serde_json::to_string(&OnboardingResponse { completed: true }).unwrap(),
            r#"{"completed":true}"#
        );
        assert_eq!(
            serde_json::to_string(&OnboardingResponse { completed: false }).unwrap(),
            r#"{"completed":false}"#
        );
    }

    #[test]
    fn health_com_kill_switch_serializa_degradado() {
        let json = serde_json::to_value(HealthResponse::from_kill_switch(true)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "status": "degraded",
                "components": {
                    "security_core": "contained",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": true },
                },
            })
        );
    }

    const SKILL_RAW: &str = r#"{"id":"skill_antiphishing","name":"Detector de Links & Golpes","version":"1.3.0","origin":"builtin","license":"MIT","description":"Analisa links suspeitos.","domain":"security","allowed_tools":["threat_scanner","pdf_inspector"],"required_permissions":["security:read"],"assigned_agents":["sentinel_security"],"content_hash":"sha256:7d31a0c9f1","is_approved":true,"is_revoked":false,"instructions":"Classifique links.","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z"}"#;

    #[test]
    fn skill_record_serializa_byte_a_byte_como_o_express() {
        let record: SkillRecord = serde_json::from_str(SKILL_RAW).unwrap();
        assert_eq!(serde_json::to_string(&record).unwrap(), SKILL_RAW);
    }

    #[test]
    fn skill_record_preserva_campos_extras_no_fim() {
        let raw = SKILL_RAW.replace(
            r#""updated_at":"2026-01-01T00:00:00.000Z""#,
            r#""updated_at":"2026-01-01T00:00:00.000Z","future_field":42"#,
        );
        let record: SkillRecord = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            record.extra.get("future_field"),
            Some(&serde_json::json!(42))
        );
        assert_eq!(serde_json::to_string(&record).unwrap(), raw);
    }

    #[test]
    fn ponytail_state_serializa_byte_a_byte_como_o_express() {
        let raw = r#"{"level":"senior","active":true,"description":"Validação de contexto, integridade de patch e revisão de segurança antes de alterações críticas."}"#;
        let state: PonytailState = serde_json::from_str(raw).unwrap();
        assert_eq!(serde_json::to_string(&state).unwrap(), raw);
    }

    #[test]
    fn folder_serializa_byte_a_byte_como_o_express() {
        let raw = r##"{"id":"fld_abc123","user_id":"admin","name":"Aula de História","color_hex":"#38bdf8","icon":"folder","description":"Resumos","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-02T00:00:00.000Z"}"##;
        let folder: super::AssistantFolder = serde_json::from_str(raw).unwrap();
        assert_eq!(serde_json::to_string(&folder).unwrap(), raw);
        assert_eq!(
            serde_json::to_string(&super::NotebookFoldersResponse {
                folders: vec![folder]
            })
            .unwrap(),
            format!(r#"{{"folders":[{raw}]}}"#)
        );
    }

    #[test]
    fn source_converte_selected_para_booleano_como_o_express() {
        let raw = r#"{"id":"src_abc123","folder_id":"fld_abc123","user_id":"admin","title":"Capítulo 1","source_type":"texto","content":"Conteúdo","selected":true,"created_at":"2026-01-01T00:00:00.000Z"}"#;
        let source: super::AssistantFolderSource = serde_json::from_str(raw).unwrap();
        assert!(source.selected);
        assert_eq!(serde_json::to_string(&source).unwrap(), raw);
        assert_eq!(
            serde_json::to_string(&super::NotebookSourcesResponse {
                sources: vec![source]
            })
            .unwrap(),
            format!(r#"{{"sources":[{raw}]}}"#)
        );
    }

    #[test]
    fn deliverable_serializa_byte_a_byte_como_o_express() {
        let raw = r#"{"id":"del_abc123","folder_id":"fld_abc123","user_id":"admin","kind":"plano_aula","title":"Plano","content":"Conteúdo","created_at":"2026-01-01T00:00:00.000Z"}"#;
        let deliverable: super::AssistantFolderDeliverable = serde_json::from_str(raw).unwrap();
        assert_eq!(serde_json::to_string(&deliverable).unwrap(), raw);
        assert_eq!(
            serde_json::to_string(&super::NotebookDeliverablesResponse {
                deliverables: vec![deliverable]
            })
            .unwrap(),
            format!(r#"{{"deliverables":[{raw}]}}"#)
        );
    }

    #[test]
    fn query_response_usa_camel_case_na_ordem_do_engine() {
        let raw = r#"{"answer":"Resposta","citations":[{"citationIndex":1,"sourceId":"src_abc123","sourceTitle":"Capítulo 1","sourceType":"texto","excerpt":"Trecho","rrfScore":0.01639}]}"#;
        let response: super::NotebookQueryResponse = serde_json::from_str(raw).unwrap();
        assert_eq!(response.citations[0].citation_index, 1);
        assert_eq!(serde_json::to_string(&response).unwrap(), raw);
    }

    #[test]
    fn spreadsheets_response_preserva_ordem_de_chaves_do_node() {
        // Chaves fora de ordem alfabética provam que `preserve_order` mantém a
        // ordem recebida do proxy (o Express serializa o objeto como foi criado).
        let presets_raw = r#"[{"id":"financeiro_mensal","title":"Controle Financeiro Mensal","sheetNames":["Receitas","Despesas"],"category":"financas"}]"#;
        let items_raw = r#"[{"id":"xls_1","title":"Planilha","createdAt":"2026-01-01T00:00:00.000Z","sheets":[{"name":"Aba","rows":[{"b":2,"a":1}]}]}]"#;
        let presets: Vec<serde_json::Value> = serde_json::from_str(presets_raw).unwrap();
        let items: Vec<serde_json::Value> = serde_json::from_str(items_raw).unwrap();
        let response = super::SpreadsheetsResponse { presets, items };
        assert_eq!(
            serde_json::to_string(&response).unwrap(),
            format!(r#"{{"presets":{presets_raw},"items":{items_raw}}}"#)
        );
    }

    #[test]
    fn workflows_response_serializa_byte_a_byte_com_o_express() {
        let workflows_raw = r#"[{"id":"wf_daily_english_clara","title":"Monitor de Estudos · Clara (08:00)","nodes":[{"id":"node-trigger","type":"trigger"},{"id":"node-agent-1","type":"agent","agentRole":"english_tutor"}],"connections":[{"from":"node-trigger","to":"node-agent-1"}],"schedule_enabled":true,"last_run_at":null,"last_run_status":"success","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z"}]"#;
        let runs_raw = r#"[{"id":"run_seed_01","workflow_id":"wf_daily_english_clara","workflow_title":"Aula Diária de Inglês · Clara (08:00)","status":"success","steps":[{"node_id":"node-trigger","title":"Agendamento Cron","status":"success","output":"Gatilho 0 8 * * * disparado no horário.","duration_ms":14}],"summary":"Rotina executada com 3/3 etapas concluídas.","started_at":"2026-01-01T00:00:00.000Z","finished_at":"2026-01-01T00:00:01.000Z"}]"#;
        let templates_raw = r#"[{"id":"tpl-morning-briefing","name":"Resumo Matinal do Dia","category":"Dia a Dia","description":"Todo dia às 07h30 reúne prioridades.","schedule_cron":"30 7 * * 1-5","schedule_label":"Seg-Sex às 07:30","prompt_seed":"Todo dia útil às 7h30 quero um resumo matinal"}]"#;
        let response = super::WorkflowsResponse {
            workflows: serde_json::from_str(workflows_raw).unwrap(),
            runs: serde_json::from_str(runs_raw).unwrap(),
            templates: serde_json::from_str(templates_raw).unwrap(),
        };

        assert_eq!(
            serde_json::to_string(&response).unwrap(),
            format!(
                r#"{{"workflows":{workflows_raw},"runs":{runs_raw},"templates":{templates_raw}}}"#
            )
        );
    }

    #[test]
    fn office_state_serializa_byte_a_byte_com_o_express() {
        let statuses_raw = r#"[{"agent_role":"software_architect","agent_name":"Atlas","zone":"roundtable","activity":"Na Mesa Redonda: Arquitetura","mood":"debating","updated_at":"2026-01-01T00:00:00.000Z"}]"#;
        let active_raw = r#"{"id":"rt_abc","topic":"Arquitetura","participants":[{"role":"software_architect","proper_name":"Atlas"}],"turns":[{"agent_role":"software_architect","stance":"Defender cache local"}],"verdict":"Cache local com invalidação.","action_items":["Medir p95"]}"#;
        let recent_raw = r#"[{"id":"rt_old","topic":"Tema anterior","verdict":"Concluído."}]"#;
        let response = super::OfficeStateResponse {
            statuses: serde_json::from_str(statuses_raw).unwrap(),
            active_roundtable: serde_json::from_str(active_raw).unwrap(),
            recent_roundtables: serde_json::from_str(recent_raw).unwrap(),
        };

        assert_eq!(
            serde_json::to_string(&response).unwrap(),
            format!(
                r#"{{"statuses":{statuses_raw},"active_roundtable":{active_raw},"recent_roundtables":{recent_raw}}}"#
            )
        );
    }

    #[test]
    fn office_state_sem_mesa_ativa_serializa_null() {
        let response = super::OfficeStateResponse {
            statuses: Vec::new(),
            active_roundtable: serde_json::Value::Null,
            recent_roundtables: Vec::new(),
        };

        assert_eq!(
            serde_json::to_string(&response).unwrap(),
            r#"{"statuses":[],"active_roundtable":null,"recent_roundtables":[]}"#
        );
    }

    #[test]
    fn error_code_body_serializa_na_ordem_do_wrapper_do_express() {
        let body = super::ErrorCodeBody {
            error: "Tarefa de vídeo não encontrada.".to_owned(),
            code: "not_found".to_owned(),
        };
        assert_eq!(
            serde_json::to_string(&body).unwrap(),
            r#"{"error":"Tarefa de vídeo não encontrada.","code":"not_found"}"#
        );
    }

    #[test]
    fn brain_memories_response_serializa_na_ordem_do_express() {
        let raw = r#"{"memories":[{"memory":{"id":"mem_1","title":"Nota","layer":"household"},"score":0.88}],"counts":{"total":1,"private":0,"agent":0,"household":1,"pinned":0},"auto_distill_enabled":true}"#;
        let response: super::BrainMemoriesResponse = serde_json::from_str(raw).unwrap();
        assert_eq!(response.counts.household, 1);
        assert_eq!(serde_json::to_string(&response).unwrap(), raw);
    }

    #[test]
    fn federation_response_serializa_na_ordem_do_express() {
        let raw = r#"{"peers":[{"id":"peer-principal","assistant_name":"Calmon IA","last_seen_at":"2026-01-01T00:00:00.000Z"}],"messages":[],"shared_assets":[],"household_memories_count":2}"#;
        let response: super::FederationResponse = serde_json::from_str(raw).unwrap();
        assert_eq!(response.peers.len(), 1);
        assert_eq!(serde_json::to_string(&response).unwrap(), raw);
    }

    #[test]
    fn knowledge_search_hit_e_settings_serializam_como_o_express() {
        let hit = super::KnowledgeSearchHit {
            doc_name: "arquitetura.md".to_owned(),
            category: "projeto".to_owned(),
            score: 0.94,
            snippet: "Trecho".to_owned(),
        };
        assert_eq!(
            serde_json::to_string(&hit).unwrap(),
            r#"{"doc_name":"arquitetura.md","category":"projeto","score":0.94,"snippet":"Trecho"}"#
        );
        assert_eq!(
            serde_json::to_string(&super::BrainSettingsResponse {
                auto_distill_enabled: false
            })
            .unwrap(),
            r#"{"auto_distill_enabled":false}"#
        );
    }

    #[test]
    fn sync_delta_response_serializa_na_ordem_do_express() {
        let response = super::SyncDeltaResponse {
            sync_cursor: "2026-01-01T00:00:00.000Z".to_owned(),
            owner_user_id: "admin".to_owned(),
            desktop_ai: super::SyncDesktopAi {
                ollama_connected: true,
                gemini_connected: false,
                default_model: "gemini-2.5-flash".to_owned(),
            },
            counts: super::SyncCounts {
                agents: 1,
                sessions: 1,
                skills: 0,
                media: 0,
            },
            agents: vec![serde_json::json!({"role":"calmon_master","name":"Maestro"})],
            sessions: vec![super::SyncSession {
                session_id: "sess_1".to_owned(),
                title: "Conversa".to_owned(),
                first_prompt: "Oi".to_owned(),
                last_activity: "2026-01-01T00:00:00.000Z".to_owned(),
                messages_count: 2,
                messages: vec![serde_json::json!({"id":"m1","role":"user"})],
            }],
            skills: Vec::new(),
            media: Vec::new(),
            paired_devices: 0,
            sqlite_ready: true,
        };

        assert_eq!(
            serde_json::to_string(&response).unwrap(),
            concat!(
                r#"{"sync_cursor":"2026-01-01T00:00:00.000Z","owner_user_id":"admin","#,
                r#""desktop_ai":{"ollama_connected":true,"gemini_connected":false,"default_model":"gemini-2.5-flash"},"#,
                r#""counts":{"agents":1,"sessions":1,"skills":0,"media":0},"#,
                r#""agents":[{"role":"calmon_master","name":"Maestro"}],"#,
                r#""sessions":[{"session_id":"sess_1","title":"Conversa","first_prompt":"Oi","last_activity":"2026-01-01T00:00:00.000Z","messages_count":2,"messages":[{"id":"m1","role":"user"}]}],"#,
                r#""skills":[],"media":[],"paired_devices":0,"sqlite_ready":true}"#,
            )
        );
    }

    #[test]
    fn detect_provider_serializa_null_quando_nada_e_detectado() {
        assert_eq!(
            serde_json::to_string(&super::DetectProviderResponse {
                provider: None,
                detected: false,
            })
            .unwrap(),
            r#"{"provider":null,"detected":false}"#
        );
        assert_eq!(
            serde_json::to_string(&super::DetectProviderResponse {
                provider: Some("anthropic".to_owned()),
                detected: true,
            })
            .unwrap(),
            r#"{"provider":"anthropic","detected":true}"#
        );
    }

    #[test]
    fn curated_hf_serializa_como_o_enrich_do_engine() {
        let raw = r#"{"id":"Qwen/Qwen2.5-32B-Instruct","model_tag":"qwen2.5:32b","display_name":"Qwen 2.5 32B Instruct","description":"d","downloads":430000,"likes":1940,"tag":"heavy","required_vram_gb":20,"fit_tier":"gpu_smooth","fit_label":"Roda Liso em GPU","fit_reason":"r"}"#;
        let item: super::CuratedHfModel = serde_json::from_str(raw).unwrap();

        // 20.0 precisa sair `20`, como o JSON.stringify do JS.
        assert_eq!(serde_json::to_string(&item).unwrap(), raw);
        assert_eq!(serde_json::to_string(&super::JsNumber(5.4)).unwrap(), "5.4");
        assert_eq!(serde_json::to_string(&super::JsNumber(20.0)).unwrap(), "20");
    }

    #[test]
    fn agent_recommendation_summary_serializa_na_ordem_do_literal() {
        let summary = super::AgentRecommendationSummary {
            model: "qwen2.5-coder:7b".to_owned(),
            reason: "razão".to_owned(),
            execution_mode: "LOCAL".to_owned(),
        };
        assert_eq!(
            serde_json::to_string(&summary).unwrap(),
            r#"{"model":"qwen2.5-coder:7b","reason":"razão","execution_mode":"LOCAL"}"#
        );
    }

    #[test]
    fn provider_vault_keys_response_serializa_na_ordem_do_express() {
        let raw = r#"{"keys":[{"key_id":"session_openai","label":"OpenAI","provider":"openai","provider_name":"OpenAI (GPT)","masked_key":"sk-***","base_url":"https://api.openai.com/v1","default_model":"gpt-4o-mini","preferred_model":"gpt-4o-mini","is_active":true,"is_default":true,"owner_user_id":"admin","last_tested_at":null,"last_test_status":null,"last_test_message":null}]}"#;
        let response: super::ProviderVaultKeysResponse = serde_json::from_str(raw).unwrap();

        assert_eq!(response.keys[0].preferred_model, "gpt-4o-mini");
        assert_eq!(serde_json::to_string(&response).unwrap(), raw);
    }
}
