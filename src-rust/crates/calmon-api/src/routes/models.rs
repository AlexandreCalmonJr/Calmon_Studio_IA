// Domínio `models` (server/routes/modelsRouter.ts) — Lote Q da Fase 4.
// ## Enumeração das 26 rotas
// | # | Rota | Auth | Estado / banco / rede | Situação |
// |---|---|---|---|---|
// | 1 | `GET /models` | sessão | cofre (payload da sessão) + probe Ollama local + estado via header | **migrada** |
// | 2 | `GET /models/hardware` | sessão | estado via header/persistido + worker Python (`/hardware/scan`) | **migrada** (probe do Ollama adiado) |
// | 3 | `POST /models/detect-provider` | sessão | função pura (prefixo da chave) | **migrada** |
// | 4 | `PUT /models/hardware` | sessão | grava `app_state_snapshots['hardware_profile']` | **migrada sob flag** (`models`, lease) |
// | 5 | `PUT /models/providers` | sessão + admin | muta conectividade/config híbrida do Node | adiada (estado do Node) |
// | 6 | `POST /models/recommendations/apply` | sessão | muta `agentsList`/`agentVersions` + advisor | adiada (estado do Node + multi-namespace) |
// | 7 | `POST /models/arena` | sessão | IA (runtime OpenAI-compatible) + cofre/cookie/env | **migrada** (provedor injetado) |
// | 8 | `GET /models/hybrid-config` | sessão | header `X-Calmon-Hybrid-Config` + cofre/cookie/env | **migrada** (estado pelo header) |
// | 9 | `POST /models/hybrid-config` | sessão | grava cofre (cifra) + cookie; devolve a config mutada | **migrada sob flag** (`models`, lease) |
// | 10 | `POST /models/hybrid-config/test` | sessão | probes HTTP de provedores/Ollama | **migrada** |
// | 11 | `GET /models/huggingface/curated` | sessão | `huggingface_connected` + perfil ativo (headers) ou snapshots `integration_connectors`/`hardware_profile` do SQLite | **migrada** |
// | 12 | `GET /models/huggingface/search` | sessão | rede Hugging Face (API pública, timeout/limite) | migrada |
// | 13 | `POST /models/huggingface/install` | sessão + admin/developer | SSE + Ollama `/api/pull` | migrada (stream de progresso; sem homologação) |
// | 14 | `GET /models/agent-recommendations` | sessão | advisor (probe Ollama) via header interno | **migrada** |
// | 15 | `GET /settings/provider-keys` | sessão | cofre + cookie selado + env; cotas do Node | **migrada** (cotas zeradas) |
// | 16 | `PUT /settings/provider-keys/:provider` | sessão | cifra chave, grava cofre, sela cookie; probe do modelo no Axum; limite diário no Node | **migrada sob flag** (`models`, lease) |
// | 17 | `POST /settings/provider-keys/:provider/test` | sessão | probe HTTP + grava resultado no cofre | **migrada** |
// | 18 | `POST /settings/provider-keys/health` | sessão | probes HTTP + grava cofre | **migrada** |
// | 19 | `POST /settings/provider-keys/:provider/default` | sessão | grava cofre + sela cookie | **migrada sob flag** (`models`, lease) |
// | 20 | `DELETE /settings/provider-keys/:provider` | sessão | apaga cofre + sela cookie | **migrada sob flag** (`models`, lease) |
// | 21 | `GET /models/vault` | sessão | `SELECT` de METADADOS em `provider_vault_keys` | **migrada** |
// | 22 | `POST /models/vault` | sessão | cifra chave, grava cofre, sela cookie | **migrada sob flag** (`models`, lease) |
// | 23 | `DELETE /models/vault/:keyId` | sessão | apaga cofre + sela cookie | **migrada sob flag** (`models`, lease) |
// | 24 | `POST /models/vault/:keyId/default` | sessão | grava cofre + sela cookie | **migrada sob flag** (`models`, lease) |
// | 25 | `POST /models/vault/:keyId/test` | sessão | decifra chave + probe HTTP + evidência do modelo padrão | **migrada** |
// | 26 | `GET /models/vault/:keyId/capabilities` | sessão | evidências por conexão/modelo, isoladas por proprietário | **migrada** |
// | 27 | `POST /models/calmon-ia/provision` | sessão + admin | cria modelo no Ollama (rede) | adiada (rede/download) |
// ## Fronteira
// A criptografia do cofre foi portada em `calmon-storage/src/vault_crypto.rs`
// (paridade com o Node provada por `contract:vault-crypto`). As rotas que
// cifram/decifram/selam usam `vault.rs` sob o lease do domínio `models`
// (`CALMON_RUST_WRITES=models`, lease/epoch do `DomainWriter`) ou apenas leem
// metadados pelo `ModelsRepository` READ-ONLY. Continuam no Express as rotas
// que dependem de `serverState` mutável, probes HTTP, IA nativa, SSE ou do PIN
// da Sentinela (1, 5, 6, 26). A rota 21 só faz `SELECT` de metadados (a
// coluna `encrypted_api_key` nem é lida).
// ## Estado via headers internos (o Node segue fonte da verdade)
// - `GET /models/huggingface/curated`: `X-Calmon-Hf-Connected` (`0|1`) e, se
//   conectado, `X-Calmon-Hardware-Profile` (JSON do perfil ativo, teto 2 KB).
// - `GET /models/agent-recommendations`: `X-Calmon-Agent-Recommendations`
//   (JSON de `[{agent_role, recommended_model, reason, execution_mode}]`,
//   teto 12 KB) — o advisor roda no proxy porque faz probe do Ollama.
// - `GET|POST /models/hybrid-config`: `X-Calmon-Hybrid-Config` (JSON do
//   `serverState.hybridConfig`, teto 2 KB). O `POST` devolve a configuração
//   mutada no corpo; o proxy recarrega o `serverState` depois do 2xx.
// Header ausente → 503 (o proxy cai no Express); inválido/acima do teto → 400.
// O estado grande é OMITIDO, nunca truncado.
// ## Hardware (`GET|PUT /models/hardware`)
// `hardwareProfiles`, `activeHardwareProfileId` e `providerConnectivity` são
// memória do processo Node (`docs/referencia/backend-map/01-node.md`: "Memória
// apenas"): não existe namespace no SQLite. Para a rota funcionar sem o Node,
// o Axum resolve o estado nesta ordem:
// 1. header interno `X-Calmon-Hardware-State`
//    (`{profiles, active_profile_id, provider_connectivity, ollama_probe}`),
//    que o proxy pode preencher a partir do `serverState`;
// 2. namespace `app_state_snapshots['hardware_profile']`, gravado pelo `PUT`;
// 3. defaults do boot do Express: `DEFAULT_HARDWARE_PROFILES` (sem a detecção
//    da máquina real, que depende de `os.cpus`/`nvidia-smi` do Node) e
//    conectividade `true/true/isGeminiApiConfigured()`.
// O `GET` chama o worker Python `POST /hardware/scan` e anexa
// `worker_hardware` ao advisor (sem worker, devolve o advisor puro, como o
// `null` do Node). O `hardware_scan` tipado usa o timeout longo do worker
// (30 s), não os 900 ms do Node; falha de rede vira `None` nos dois. O probe do
// Ollama (`/api/tags`) continua no Express porque `calmon-api` não tem cliente
// HTTP de rede: sem `ollama_probe` no estado, a resposta usa o fallback do Node
// `{reachable:false, latencyMs:0, models:[]}`.
// As recomendações são o porte fiel de `computeAgentRecommendations`
// (`hardwareAdvisor.ts`) sobre `agents_list` do SQLite (o Node usa o
// `serverState.agentsList` hidratado da mesma fonte; sem o namespace a lista
// sai vazia).
// O `PUT` reproduz a normalização do Express (trims, `ram_gb` 4–256,
// `vram_gb` 0–96, URL legada do Ollama) e grava o namespace sob o lease
// `models`; o Node não reinicia o Ollama nessa rota. Sem writer responde 503.
// ## Probes e cotas
// As sondas HTTP dos provedores migraram com o cliente `reqwest` do processo
// (`provider_probe.rs`): `POST /settings/provider-keys/:provider/test`,
// `POST /settings/provider-keys/health`, `POST /models/vault/:keyId/test` e
// `POST /models/hybrid-config/test` fazem as MESMAS chamadas do Node
// (`GET {base}/models`, completion mínima do modelo default, `/health` do
// Kokoro/worker, `/api/tags` do Ollama) e reproduzem as mensagens.
// O resultado do teste é gravado no cofre (`recordProviderVaultTestResult`)
// quando o processo tem o lease `models`; sem writer a resposta é a mesma,
// mas o último teste não persiste (diferença declarada).
// As cotas (`tokenQuotaManager`) continuam memória do processo Node: o
// payload de settings sai com `tokens_used_today=0`, `daily_token_limit=0`,
// `rate_limited_until=null` e `gemini_health=null` ("não configurado"), e o
// `daily_token_limit` do `PUT` não é aplicado aqui.
// ## Arena (`POST /models/arena`)
// O corpo é lido como o Express (`String(body?.prompt || '').trim()`, modelos
// com default `gemini-4-hydrogen`/`gemini-3.1-flash-lite`, coerção de
// `String(...)`); prompt vazio → **400** `{detail}`. Cada lado roda em paralelo
// (`Promise.all`/`tokio::join!`):
// - a credencial é resolvida na MESMA ordem do Node: provedor inferido do
//   modelo (cofre ativo → cookie selado → env), chave salva cujo
//   `default_model`/`enabled_models` casa com o modelo pedido (o balanceio por
//   tokens do Node é memória do processo: aqui vale a primeira na ordem do
//   cofre), default do cofre → default do cookie → primeira chave de env;
// - quando o Node usaria o provedor externo resolvido, o lado chama a base URL
//   OpenAI-compatible dele (`{base}/chat/completions`); a Anthropic nativa do
//   Node não é portada e cai no runtime;
// - sem credencial externa, o runtime OpenAI-compatible injetado substitui
//   Gemini/Ollama: modelo pedido quando concreto, `runtime.model` para
//   `gemini-*`/`auto`/vazio. Gemini, Ollama nativo e a busca web
//   (`enable_web_search`) do Node seguem no Express.
// A resposta é o mesmo `{left, right}` dos dois retornos do `runSide`, com os
// campos literais do Node: sucesso `{model_requested, model_used,
// execution_mode, provider, latency_ms, text, reasoning, routing_note?,
// sources}`; falha `{model_requested, model_used, execution_mode, provider,
// latency_ms: 0, text: '', error}` com `execution_mode`/`provider` inferidos do
// modelo (`gemini-*`/provedor externo → `ONLINE`). Sem runtime e sem
// credencial externa, os dois lados saem com o erro de "Nenhum provedor de IA
// disponível" (o Node responde 200, nunca 503, porque o `runSide` captura). Não
// há votação/pontuação no servidor: a escolha do vencedor é do frontend. A rota
// só lê o cofre, então não exige writer.
// ## Escrita sob flag
// `CALMON_RUST_WRITES=models` liga as escritas do cofre: `POST /models/vault`,
// `DELETE /models/vault/:keyId`, `POST /models/vault/:keyId/default`, `PUT|
// DELETE /settings/provider-keys/:provider`, `POST
// /settings/provider-keys/:provider/default`, `POST /models/hybrid-config` e
// `PUT /models/hardware` (namespace `hardware_profile`):
// lease → epoch → conexão gravável → `BEGIN IMMEDIATE`, com a mesma validação
// de provedor/URL, a mesma máscara, o mesmo envelope selado no cookie e a
// mesma auditoria do Express. Sem a chave mestre
// (`KEYVAULT_MASTER_KEY`/`JWT_SECRET`) a rota responde 503; o Node cairia num
// seed efêmero.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::control_plane::assistant_loop::AssistantRuntime;
use crate::error::ApiError;
use crate::provider_probe::{
    fetch_ollama_local_models, now_iso as probe_now_iso, probe_client,
    probe_provider_model_support, probe_provider_streaming_support,
    probe_provider_structured_output_support, probe_provider_tools_support,
    probe_provider_vision_support, test_external_provider_connection,
    test_gemini_server_connection, url_host, OllamaLocalModel, OllamaProbe as OllamaTagsProbe,
    ProviderTestResult, GEMINI_BASE_URL,
};
use crate::state::AppState;
use crate::writer::DomainWriteError;
use axum::body::Bytes;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Extension, Json, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::Router;
use calmon_contracts::{
    AgentRecommendationSummary, CuratedHfModel, DetectProviderResponse, JsNumber,
    ProviderVaultKeyItem, ProviderVaultKeysResponse,
};
use calmon_services::provider::OpenAiClient;
use calmon_services::python_worker::{PythonWorker, PythonWorkerConfig};
use calmon_storage::{
    build_secure_vault_cookie_header, decrypt_provider_secret, encrypt_provider_secret,
    external_provider, external_provider_name, infer_external_provider_from_model,
    is_gemini_model_id, js_slice_range, js_string, js_trim, js_truthy, mask_api_key,
    normalize_js_numbers, normalize_provider_id, seal_vault_cookie_envelope,
    unseal_vault_cookie_envelope, validate_provider_base_url, vault_key_from_env, CookieVaultEntry,
    CookieVaultEnvelope, EncryptedVaultRecord, ModelsRepository, Param, ProviderVaultKeyRecord,
    ReadOnlyDb, StorageError, UpsertProviderVaultKeyInput, VaultRepoError, VaultRepository,
    EXTERNAL_PROVIDER_IDS, VAULT_COOKIE_MAX_AGE_SECONDS, VAULT_COOKIE_NAME,
};
use futures_util::stream;
use reqwest::redirect::Policy;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::Row;
use std::convert::Infallible;
use std::time::Instant;
use tokio::sync::mpsc;
use url::Url;
// `serverState.providerConnectivity.huggingface_connected` (`0|1`).
pub const HF_CONNECTED_HEADER: &str = "x-calmon-hf-connected";
// Perfil de hardware ativo serializado pelo proxy.
pub const HARDWARE_PROFILE_HEADER: &str = "x-calmon-hardware-profile";
// Recomendações do advisor (projeção compacta) serializadas pelo proxy.
pub const AGENT_RECOMMENDATIONS_HEADER: &str = "x-calmon-agent-recommendations";
// Teto do perfil de hardware (um objeto pequeno de 9 campos).
pub const MAX_HARDWARE_PROFILE_HEADER_BYTES: usize = 2_048;
// Teto das recomendações compactas (31 agentes × ~300 B).
pub const MAX_AGENT_RECOMMENDATIONS_HEADER_BYTES: usize = 12_288;
// Estado de hardware do `serverState` (perfis, perfil ativo, conectividade e
// resultado do probe do Ollama) serializado pelo proxy.
pub const HARDWARE_STATE_HEADER: &str = "x-calmon-hardware-state";
// Teto do estado de hardware (perfis + conectividade + probe do Ollama).
pub const MAX_HARDWARE_STATE_HEADER_BYTES: usize = 16_384;
// Namespace de `app_state_snapshots` gravado por `PUT /models/hardware`.
pub const HARDWARE_PROFILE_NAMESPACE: &str = "hardware_profile";
// Namespace do catálogo de agentes (mesma fonte do `serverState.agentsList`).
const AGENTS_LIST_NAMESPACE: &str = "agents_list";
// URL local padrão do Ollama (`normalizeOllamaProfileUrl`).
const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
/// Política conservadora de custo: uma conexão marcada como padrão é uma
/// escolha explícita do usuário. Outras conexões só entram no automático se
/// o modelo declarar explicitamente o sufixo gratuito do OpenRouter, ou se o
/// usuário habilitar CALMON_ALLOW_PAID_AUTO_ROUTING=1.
fn auto_cloud_candidate_allowed(record: &EncryptedVaultRecord, model: &str) -> bool {
    if record.is_default || model.to_ascii_lowercase().ends_with(":free") {
        return true;
    }
    std::env::var("CALMON_ALLOW_PAID_AUTO_ROUTING")
        .map(|value| matches!(value.trim(), "1" | "true" | "yes"))
        .unwrap_or(false)
}

/// Domínio de trabalho usado para escolher o modelo mais adequado ao papel.
fn agent_model_domain(agent_role: Option<&str>) -> &'static str {
    let role = agent_role.unwrap_or_default().to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|needle| role.contains(needle));
    if has(&[
        "math",
        "matem",
        "fisica",
        "quimica",
        "science",
        "ciencia",
        "scientist",
    ]) {
        "math"
    } else if has(&[
        "security",
        "sentinel",
        "cyber",
        "audit",
        "privacy",
        "soc_",
        "incident",
        "threat",
        "identity_access",
    ]) {
        "security"
    } else if has(&[
        "research", "analyst", "finance", "business", "econom", "invest", "mercado", "advisor",
        "planilha",
    ]) {
        "research"
    } else if has(&[
        "design",
        "ux",
        "imag",
        "slide",
        "presentation",
        "creative",
        "video",
        "conteudo",
        "content",
        "brand",
        "marca",
    ]) {
        "design"
    } else if has(&[
        "english", "tutor", "study", "enem", "pdf", "document", "contract", "contrato", "chef",
        "nutri", "coach", "career", "carreira", "travel", "viagem",
    ]) {
        "study"
    } else if has(&[
        "code",
        "coder",
        "coding",
        "developer",
        "backend",
        "frontend",
        "software",
        "program",
        "devops",
        "qa_",
        "test",
        "app",
        "automation",
        "network",
        "infra",
        "data_engineer",
        "cloud",
    ]) {
        "coding"
    } else {
        "general"
    }
}

/// Descarta modelos de embedding, visão, áudio, classificação e moderação que
/// aparecem no catálogo do provedor mas não atendem chat com texto.
fn is_chat_capable_model(model: &str) -> bool {
    let name = model.to_ascii_lowercase();
    const NON_CHAT: &[&str] = &[
        "embed",
        "nvclip",
        "gliner",
        "video-detector",
        "safety-guard",
        "nemoguard",
        "topic-control",
        "nemoretriever",
        "riva-translate",
        "decider",
        "calibration",
        "cosmos-reason",
        "decision-",
        "arctic",
        "moderation",
        "whisper",
        "rerank",
        "transcribe",
        "parakeet",
        "deplot",
        "neva",
        "diffusion",
        "sdxl",
        "flux",
        "tts",
    ];
    !NON_CHAT.iter().any(|needle| name.contains(needle))
}

/// Ranking explícito das famílias de modelos do catálogo por domínio do agente.
fn model_family_score(name: &str, domain: &str) -> i32 {
    let table: &[(&str, i32)] = match domain {
        "security" => &[
            ("kimi", 36),
            ("qwen", 28),
            ("ultra", 26),
            ("glm", 18),
            ("nano-omni", 16),
            ("step-5", 15),
            ("lightning", 12),
            ("minimax", 10),
            ("inkling-2-small", 9),
            ("gemma-3-12b", 7),
            ("super-vl", 6),
            ("inkling-2-mini", 6),
            ("bolt", 5),
            ("gemma-3-4b", 4),
            ("starcoder", 3),
            ("laguna", 2),
        ],
        "research" => &[
            ("kimi", 34),
            ("qwen", 28),
            ("ultra", 26),
            ("glm", 18),
            ("step-5", 16),
            ("nano-omni", 14),
            ("lightning", 12),
            ("minimax", 10),
            ("inkling-2-small", 9),
            ("gemma-3-12b", 7),
            ("super-vl", 6),
            ("inkling-2-mini", 6),
            ("bolt", 5),
            ("gemma-3-4b", 4),
            ("starcoder", 3),
            ("laguna", 2),
        ],
        "math" => &[
            ("qwen", 34),
            ("kimi", 30),
            ("ultra", 26),
            ("glm", 18),
            ("nano-omni", 15),
            ("step-5", 13),
            ("lightning", 12),
            ("minimax", 10),
            ("gemma-3-12b", 8),
            ("inkling-2-small", 8),
            ("super-vl", 5),
            ("inkling-2-mini", 6),
            ("bolt", 5),
            ("gemma-3-4b", 5),
            ("starcoder", 4),
            ("laguna", 2),
        ],
        "coding" => &[
            ("qwen", 36),
            ("laguna", 30),
            ("kimi", 22),
            ("ultra", 20),
            ("glm", 17),
            ("step-5", 14),
            ("lightning", 13),
            ("starcoder", 12),
            ("minimax", 10),
            ("inkling-2-small", 9),
            ("gemma-3-12b", 8),
            ("inkling-2-mini", 7),
            ("bolt", 6),
            ("nano-omni", 6),
            ("super-vl", 5),
            ("gemma-3-4b", 4),
        ],
        "design" => &[
            ("gemma-3-12b", 28),
            ("super-vl", 26),
            ("minimax", 18),
            ("glm", 17),
            ("step-5", 14),
            ("lightning", 13),
            ("qwen", 11),
            ("gemma-3-4b", 11),
            ("kimi", 10),
            ("inkling-2-small", 8),
            ("inkling-2-mini", 8),
            ("bolt", 7),
            ("ultra", 7),
            ("nano-omni", 6),
            ("laguna", 4),
            ("starcoder", 2),
        ],
        "study" => &[
            ("gemma-3-12b", 28),
            ("gemma-3-4b", 22),
            ("minimax", 18),
            ("lightning", 17),
            ("bolt", 13),
            ("glm", 13),
            ("step-5", 11),
            ("kimi", 10),
            ("qwen", 10),
            ("ultra", 8),
            ("inkling-2-small", 8),
            ("inkling-2-mini", 8),
            ("nano-omni", 7),
            ("super-vl", 5),
            ("laguna", 3),
            ("starcoder", 2),
        ],
        _ => &[
            ("kimi", 30),
            ("qwen", 28),
            ("ultra", 24),
            ("glm", 20),
            ("step-5", 17),
            ("minimax", 15),
            ("lightning", 14),
            ("bolt", 9),
            ("gemma-3-12b", 9),
            ("inkling-2-small", 9),
            ("nano-omni", 8),
            ("inkling-2-mini", 8),
            ("super-vl", 6),
            ("gemma-3-4b", 5),
            ("laguna", 4),
            ("starcoder", 3),
        ],
    };
    table
        .iter()
        .find(|(needle, _)| name.contains(needle))
        .map(|(_, score)| *score)
        .unwrap_or(0)
}

/// Pontuação heurística por função. Não representa benchmark nem certifica
/// capacidades do modelo; apenas ordena modelos já habilitados/detectados.
fn automatic_model_score(model: &str, agent_role: Option<&str>) -> i32 {
    let domain = agent_model_domain(agent_role);
    let name = model.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
    let mut value = model_family_score(&name, domain);
    if value == 0 {
        value = match domain {
            "coding" => {
                let mut score = 0;
                if has(&["coder", "code", "codestral", "devstral"]) {
                    score += 12;
                }
                if has(&["reason", "thinking", "deepseek-r1", "qwen3"]) {
                    score += 3;
                }
                score
            }
            "security" | "research" | "math" => {
                let mut score = 0;
                if has(&[
                    "reason",
                    "thinking",
                    "pro",
                    "opus",
                    "sonnet",
                    "deepseek-r1",
                    "qwen3",
                ]) {
                    score += 10;
                }
                if has(&["coder", "code"]) {
                    score -= 2;
                }
                score
            }
            "design" => {
                let mut score = 0;
                if has(&["vision", "multimodal", "omni", "pro", "flash"]) {
                    score += 9;
                }
                score
            }
            _ => {
                let mut score = 0;
                if has(&["pro", "reason", "thinking", "sonnet", "opus"]) {
                    score += 7;
                }
                if has(&["flash", "fast", "mini", "lite", "haiku"]) {
                    score += 2;
                }
                score
            }
        };
    }
    if has(&["preview", "experimental", "deprecated"]) {
        value -= 3;
    }
    if has(&["free"]) {
        value -= 1;
    }
    value
}

/// Retorna true somente quando um probe real confirmou geração de texto para
/// a conexão e o modelo exatos. Capacidades não testadas permanecem desconhecidas.
fn has_verified_text_generation(evidence: &Value, key_id: &str, model: &str) -> bool {
    evidence
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|entry| {
            entry.get("key_id").and_then(Value::as_str) == Some(key_id)
                && entry
                    .get("model")
                    .and_then(Value::as_str)
                    .map(|candidate| candidate.eq_ignore_ascii_case(model))
                    .unwrap_or(false)
                && entry
                    .get("evidence")
                    .and_then(|value| value.get("capabilities"))
                    .and_then(|value| value.get("text_generation"))
                    .and_then(Value::as_str)
                    == Some("supported")
        })
}

fn has_explicit_capability_verdict(
    evidence: &Value,
    key_id: &str,
    model: &str,
    capability: &str,
    verdict: &str,
) -> bool {
    evidence
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|entry| {
            entry.get("key_id").and_then(Value::as_str) == Some(key_id)
                && entry
                    .get("model")
                    .and_then(Value::as_str)
                    .map(|candidate| candidate.eq_ignore_ascii_case(model))
                    .unwrap_or(false)
                && entry
                    .get("evidence")
                    .and_then(|value| value.get("capabilities"))
                    .and_then(|value| value.get(capability))
                    .and_then(Value::as_str)
                    == Some(verdict)
        })
}

/// Seleciona os modelos utilizáveis da conexão em ordem de adequação ao papel.
/// O primeiro é o melhor modelo para o agente; os seguintes viram fallback.
fn automatic_models_for_agent(
    record: &EncryptedVaultRecord,
    agent_role: Option<&str>,
    capability_evidence: &Value,
) -> Vec<String> {
    let allow_paid = record.is_default
        || std::env::var("CALMON_ALLOW_PAID_AUTO_ROUTING")
            .map(|value| matches!(value.trim(), "1" | "true" | "yes"))
            .unwrap_or(false);
    let mut candidates = if record.enabled_models.is_empty() {
        record.detected_models.clone()
    } else {
        record.enabled_models.clone()
    };
    candidates.retain(|model| {
        let clean = model.trim();
        !clean.is_empty()
            && (allow_paid || clean.to_ascii_lowercase().ends_with(":free"))
            && is_chat_capable_model(clean)
            // O loop de chat usa ferramentas; não roteia automaticamente para
            // um modelo cuja conexão já comprovou que não aceita function calling.
            && !has_explicit_capability_verdict(
                capability_evidence, &record.key_id, clean, "tools", "unsupported",
            )
            && !has_explicit_capability_verdict(
                capability_evidence, &record.key_id, clean, "text_generation", "unsupported",
            )
    });
    let default_model = record.default_model.trim();
    if !default_model.is_empty()
        && !candidates
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(default_model))
        && (allow_paid || default_model.to_ascii_lowercase().ends_with(":free"))
        && is_chat_capable_model(default_model)
        && !has_explicit_capability_verdict(
            capability_evidence,
            &record.key_id,
            default_model,
            "tools",
            "unsupported",
        )
        && !has_explicit_capability_verdict(
            capability_evidence,
            &record.key_id,
            default_model,
            "text_generation",
            "unsupported",
        )
    {
        candidates.push(default_model.to_owned());
    }
    let is_default_model =
        |model: &str| !default_model.is_empty() && model.eq_ignore_ascii_case(default_model);
    candidates.sort_by(|left, right| {
        automatic_model_score(right, agent_role)
            .cmp(&automatic_model_score(left, agent_role))
            .then_with(|| {
                has_verified_text_generation(capability_evidence, &record.key_id, right).cmp(
                    &has_verified_text_generation(capability_evidence, &record.key_id, left),
                )
            })
            .then_with(|| is_default_model(right).cmp(&is_default_model(left)))
            .then_with(|| left.cmp(right))
    });
    candidates
}

/// Grava evidência de que os modelos retornaram 404 no chat e não estão
/// liberados nesta conta, para o roteamento automático não repetir a tentativa.
pub(crate) async fn record_unavailable_chat_models(
    state: &AppState,
    owner_user_id: &str,
    models: &[String],
) {
    let mut wanted: Vec<String> = Vec::new();
    for model in models {
        let clean = model.trim();
        if !clean.is_empty() && !wanted.iter().any(|known| known.eq_ignore_ascii_case(clean)) {
            wanted.push(clean.to_owned());
        }
    }
    if wanted.is_empty() {
        return;
    }
    let owner = owner_user_id.trim().to_owned();
    if owner.is_empty() {
        return;
    }
    let checked_at = probe_now_iso();
    let _ = run_models_write(state, move |repo| {
        let records = repo
            .list_all_encrypted_provider_vault_records(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        for model in &wanted {
            let Some(record) = records
                .iter()
                .filter(|record| record.is_active)
                .find(|record| {
                    record.default_model.trim().eq_ignore_ascii_case(model)
                        || record
                            .detected_models
                            .iter()
                            .any(|candidate| candidate.trim().eq_ignore_ascii_case(model))
                        || record
                            .enabled_models
                            .iter()
                            .any(|candidate| candidate.trim().eq_ignore_ascii_case(model))
                })
            else {
                continue;
            };
            let Some(provider_id) = normalize_provider_id(&record.provider) else {
                continue;
            };
            let endpoint_host = url::Url::parse(&record.base_url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned));
            let evidence = serde_json::json!({
                "schema_version": 1,
                "capabilities": {
                    "text_generation": "unsupported",
                    "streaming": Value::Null,
                    "tools": Value::Null,
                    "structured_output": Value::Null,
                    "vision": Value::Null,
                    "audio": Value::Null,
                },
                "probe": {
                    "kind": "chat_completion_before_stream",
                    "status_code": 404,
                    "error": "modelo não disponível nesta conta",
                },
                "provider_protocol": "openai_compatible",
                "endpoint_host": endpoint_host,
                "checked_at": checked_at,
                "evidence_source": "live_chat_fallback",
            });
            repo.record_provider_model_capability_evidence(
                &owner,
                &record.key_id,
                provider_id,
                model,
                &evidence,
            )
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        }
        Ok(())
    })
    .await;
}

/// Resolve o runtime de chat entre as conexões ativas do cofre do usuário.
pub(crate) async fn resolve_chat_runtime(
    state: &AppState,
    owner_user_id: &str,
    requested_model: Option<&str>,
    agent_role: Option<&str>,
    require_local: bool,
) -> Option<std::sync::Arc<AssistantRuntime>> {
    let requested = requested_model
        .map(str::trim)
        .filter(|model| !model.is_empty());
    // Runtime injetado explicitamente no estado (testes e execução programática)
    // vence a resolução pelo cofre quando o modelo pedido é automático ou igual
    // ao runtime injetado. Sem injeção, o cofre por usuário decide.
    let automatic = requested.is_none_or(|model| {
        matches!(
            model.to_ascii_lowercase().as_str(),
            "auto" | "auto_hybrid" | "online" | "gemini"
        )
    });
    if let Some(runtime) = state.assistant_loop.clone() {
        if automatic
            || !require_local
                && requested.is_some_and(|model| model.eq_ignore_ascii_case(&runtime.model))
        {
            return Some(runtime);
        }
    }
    // Em Air-Gapped, a origem local é comprovada pelo probe de /api/tags e
    // pela URL loopback. Nunca confiar apenas no sufixo do nome do modelo.
    let ollama_base = std::env::var("OLLAMA_BASE_URL")
        .ok()
        .or_else(|| std::env::var("OLLAMA_OPENAI_BASE_URL").ok())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_owned());
    let ollama_url = url::Url::parse(&ollama_base).ok()?;
    let host = ollama_url.host_str()?;
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1");
    if require_local {
        if !loopback || !matches!(ollama_url.scheme(), "http" | "https") {
            return None;
        }
        let probe_client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(2))
            .timeout(std::time::Duration::from_secs(7))
            .build()
            .ok()?;
        let probe_base = ollama_base
            .trim_end_matches('/')
            .strip_suffix("/v1")
            .unwrap_or(ollama_base.trim_end_matches('/'));
        let probe =
            crate::provider_probe::fetch_ollama_local_models(&probe_client, probe_base).await;
        if !probe.reachable || probe.models.is_empty() {
            return None;
        }
        let explicit_local = requested.filter(|wanted| {
            !matches!(
                wanted.to_ascii_lowercase().as_str(),
                "auto" | "auto_hybrid" | "online" | "gemini"
            )
        });
        let selected = if let Some(wanted) = explicit_local {
            probe
                .models
                .iter()
                .find(|candidate| candidate.name.eq_ignore_ascii_case(wanted))?
        } else {
            probe.models.first()?
        };
        let model = selected.name.clone();
        let base = if ollama_base.trim_end_matches('/').ends_with("/v1") {
            ollama_base.trim_end_matches('/').to_owned()
        } else {
            format!("{}/v1", ollama_base.trim_end_matches('/'))
        };
        let client = OpenAiClient::builder(base, "ollama".to_owned())
            .build()
            .ok()?;
        return Some(std::sync::Arc::new(AssistantRuntime {
            client,
            model,
            max_steps: crate::control_plane::assistant_loop::DEFAULT_MAX_STEPS,
            fallback_clients: Vec::new(),
            is_local: true,
        }));
    }
    // Tags locais explícitos também são resolvidos apenas no Ollama loopback.
    // Se o Ollama não estiver acessível ou não tiver o modelo, cai para o cofre
    // de nuvem em vez de devolver um runtime local que falharia na rede.
    if let Some(model) = requested.filter(|model| model.contains(':') && !model.contains('/')) {
        let base = std::env::var("OLLAMA_OPENAI_BASE_URL")
            .ok()
            .or_else(|| std::env::var("OLLAMA_BASE_URL").ok())
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:11434/v1".to_owned());
        if let Ok(parsed) = url::Url::parse(&base) {
            if matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "::1")) {
                let probe_base = base
                    .trim_end_matches('/')
                    .strip_suffix("/v1")
                    .unwrap_or(base.trim_end_matches('/'))
                    .to_owned();
                let model_available = match reqwest::Client::builder()
                    .connect_timeout(std::time::Duration::from_secs(2))
                    .timeout(std::time::Duration::from_secs(7))
                    .build()
                {
                    Ok(probe_client) => {
                        let probe = crate::provider_probe::fetch_ollama_local_models(
                            &probe_client,
                            &probe_base,
                        )
                        .await;
                        probe.reachable
                            && probe
                                .models
                                .iter()
                                .any(|candidate| candidate.name.eq_ignore_ascii_case(model))
                    }
                    Err(_) => false,
                };
                if model_available {
                    let base = if base.trim_end_matches('/').ends_with("/v1") {
                        base.trim_end_matches('/').to_owned()
                    } else {
                        format!("{}/v1", base.trim_end_matches('/'))
                    };
                    let client = OpenAiClient::builder(base, "ollama".to_owned())
                        .build()
                        .ok()?;
                    return Some(std::sync::Arc::new(AssistantRuntime {
                        client,
                        model: model.to_owned(),
                        max_steps: crate::control_plane::assistant_loop::DEFAULT_MAX_STEPS,
                        fallback_clients: Vec::new(),
                        is_local: true,
                    }));
                }
            }
        }
    }

    let owner = owner_user_id.to_owned();
    let path = state.storage.as_deref()?.path().to_path_buf();
    let key = vault_key().ok();
    let (records, capability_evidence) = tokio::task::spawn_blocking(move || {
        let repo = ModelsRepository::read_only(path).ok()?;
        let records = repo
            .list_active_encrypted_provider_vault_records(&owner)
            .ok()?;
        // Evidência é consultiva: registro ausente/corrompido nunca pode
        // indisponibilizar credenciais válidas nem bloquear o chat.
        let evidence = repo
            .list_provider_model_capability_evidence(&owner)
            .unwrap_or_else(|_| serde_json::json!({ "schema_version": 1, "models": [] }));
        Some((records, evidence))
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default();

    // Um modelo explicitamente escolhido só usa uma conexão que o anunciou
    // ou o tem como modelo padrão. Em automático, todas as conexões ativas
    // participam da pontuação por papel; a conexão padrão desempata.
    let explicit = requested.filter(|model| {
        !matches!(model.to_ascii_lowercase().as_str(), "auto" | "auto_hybrid" | "online" | "gemini")
            && !calmon_storage::is_gemini_model_id(model)
            // Tag local indisponível no Ollama não é modelo de nuvem: deixa o
            // cofre escolher o modelo padrão/automático da conexão.
            && !(model.contains(':') && !model.contains('/'))
    });
    let mut vault_candidates = Vec::new();
    for record in &records {
        let Some(provider) = normalize_provider_id(&record.provider) else {
            continue;
        };
        if !external_provider(provider).is_some_and(|meta| meta.protocol == "openai_compatible") {
            continue;
        }
        let Some(key) = key.as_ref() else {
            continue;
        };
        let Some(credential) = credential_from_record(provider, record, key) else {
            continue;
        };
        let models: Vec<String> = if let Some(model) = explicit {
            vec![model.to_owned()]
        } else {
            automatic_models_for_agent(record, agent_role, &capability_evidence)
        };
        for model in models {
            if model.trim().is_empty() {
                continue;
            }
            if explicit.is_none() && !auto_cloud_candidate_allowed(record, &model) {
                continue;
            }
            let listed = record
                .enabled_models
                .iter()
                .chain(record.detected_models.iter())
                .any(|candidate| candidate.eq_ignore_ascii_case(&model));
            let default_match = record.default_model.eq_ignore_ascii_case(&model);
            let score = if explicit.is_some() {
                if listed {
                    1_000
                } else if default_match {
                    900
                } else if record.is_default {
                    10
                } else {
                    continue;
                }
            } else {
                automatic_model_score(&model, agent_role) * 10
                    + if has_verified_text_generation(&capability_evidence, &record.key_id, &model)
                    {
                        3
                    } else {
                        0
                    }
                    + if has_explicit_capability_verdict(
                        &capability_evidence,
                        &record.key_id,
                        &model,
                        "tools",
                        "supported",
                    ) {
                        2
                    } else {
                        0
                    }
                    + if listed { 1 } else { 0 }
                    + if default_match { 1 } else { 0 }
            };
            vault_candidates.push((
                score,
                record.is_default,
                record.key_id.clone(),
                credential.clone(),
                model,
            ));
        }
    }
    vault_candidates.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| right.1.cmp(&left.1))
            .then_with(|| left.2.cmp(&right.2))
            .then_with(|| left.4.cmp(&right.4))
    });
    // Constrói somente clientes elegíveis pela política de custo acima.
    // No modo automático, até dois backups são mantidos; escolha manual não
    // troca de provedor/modelo sem uma nova escolha explícita do usuário.
    let mut resolved_clients = Vec::new();
    for (_, _, _, credential, model) in vault_candidates.into_iter().take(6) {
        if let Ok(client) = OpenAiClient::builder(credential.base_url, credential.api_key).build() {
            resolved_clients.push((client, model));
        }
    }

    let (client, model, fallback_clients) =
        if let Some((client, model)) = resolved_clients.first().cloned() {
            let fallbacks = if explicit.is_none() {
                resolved_clients.into_iter().skip(1).take(5).collect()
            } else {
                Vec::new()
            };
            (client, model, fallbacks)
        } else {
            let credential = EXTERNAL_PROVIDER_IDS.iter().find_map(|provider| {
                external_provider(provider).filter(|meta| meta.protocol == "openai_compatible")?;
                get_env_provider_credential(provider).map(|credential| ResolvedCredential {
                    provider: (*provider).to_owned(),
                    api_key: credential.api_key,
                    base_url: credential.base_url,
                    model: credential.model,
                })
            })?;
            let model = explicit
                .map(str::to_owned)
                .unwrap_or_else(|| credential.model.clone());
            let client = OpenAiClient::builder(credential.base_url, credential.api_key)
                .build()
                .ok()?;
            (client, model, Vec::new())
        };

    Some(std::sync::Arc::new(AssistantRuntime {
        client,
        model,
        max_steps: crate::control_plane::assistant_loop::DEFAULT_MAX_STEPS,
        fallback_clients,
        is_local: false,
    }))
}

pub fn router(state: AppState) -> Router<AppState> {
    // Leituras do cofre sempre; escritas só com o lease do domínio `models`
    // (CALMON_RUST_WRITES=models), como no Express sob flag.
    let mut vault_routes = Router::new()
        .route("/api/v1/models/vault", get(list_vault_keys))
        .route(
            "/api/v1/settings/provider-keys",
            get(list_session_provider_keys),
        )
        .route("/api/v1/models/hybrid-config", get(get_hybrid_config))
        .route(
            "/api/v1/settings/provider-keys/{provider}/test",
            post(test_session_provider_key),
        )
        .route(
            "/api/v1/settings/provider-keys/health",
            post(provider_keys_health),
        )
        .route(
            "/api/v1/models/hybrid-config/test",
            post(test_hybrid_config),
        )
        .route("/api/v1/models/vault/{keyId}/test", post(test_vault_key))
        .route(
            "/api/v1/models/vault/{keyId}/capabilities",
            get(vault_key_capabilities),
        );
    if state.models_writer.is_some() {
        vault_routes = vault_routes
            .route("/api/v1/models/vault", post(create_vault_key))
            .route("/api/v1/models/vault/{keyId}", delete(delete_vault_key))
            .route(
                "/api/v1/models/vault/{keyId}/default",
                post(set_vault_key_default),
            )
            .route(
                "/api/v1/settings/provider-keys/{provider}",
                put(save_session_provider_key).delete(delete_session_provider_key),
            )
            .route(
                "/api/v1/settings/provider-keys/{provider}/default",
                post(set_session_provider_default),
            )
            .route("/api/v1/models/hybrid-config", post(save_hybrid_config));
    }
    let session_routes = Router::new()
        .route("/api/v1/models", get(models_inventory))
        .route("/api/v1/models/detect-provider", post(detect_provider))
        .route("/api/v1/models/arena", post(arena))
        // GET sempre; PUT responde 503 sem o lease `models` (o handler checa o
        // writer), em vez de sumir a rota.
        .route(
            "/api/v1/models/hardware",
            get(hardware_advisor).put(save_hardware_profile),
        )
        .route(
            "/api/v1/models/huggingface/curated",
            get(curated_huggingface),
        )
        .route("/api/v1/models/huggingface/search", get(search_huggingface))
        .route(
            "/api/v1/models/huggingface/install",
            post(install_huggingface),
        )
        .route(
            "/api/v1/models/agent-recommendations",
            get(agent_recommendations),
        )
        .merge(vault_routes)
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
// Erro local do domínio: o parser de corpo do Express responde 400
// `{error, detail, code:"invalid_json", status}` antes do handler.
enum ModelsError {
    Api(ApiError),
    InvalidJson,
    /// Rotas do cofre respondem só `{detail}` em validações (sem code).
    Detail(StatusCode, String),
    /// Rotas do cofre de modelos respondem `{status:"error", detail}`.
    StatusError(StatusCode, String),
}
impl From<ApiError> for ModelsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl IntoResponse for ModelsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::InvalidJson => (
                axum::http::StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Bad Request",
                    "detail": "JSON inválido no corpo da requisição.",
                    "code": "invalid_json",
                    "status": 400,
                })),
            )
                .into_response(),
            Self::Detail(status, detail) => (
                status,
                Json(serde_json::json!({ "detail": detail, "code": api_fallback_code(status) })),
            )
                .into_response(),
            Self::StatusError(status, detail) => (
                status,
                Json(serde_json::json!({
                    "status": "error",
                    "detail": detail,
                    "code": api_fallback_code(status),
                })),
            )
                .into_response(),
        }
    }
}
// `code` que o wrapper do `/api` do Express acrescenta quando o handler não
// define um (`server.ts:155-168`).
fn api_fallback_code(status: StatusCode) -> &'static str {
    match status.as_u16() {
        401 => "unauthorized",
        403 => "forbidden",
        404 => "not_found",
        429 => "rate_limited",
        500..=599 => "internal_error",
        _ => "api_error",
    }
}
// `POST /api/v1/models/detect-provider` (função pura do prefixo da chave).
async fn detect_provider(
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<DetectProviderResponse>, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    // `String(req.body?.api_key || '').trim().toLowerCase()`.
    let raw = match body.get("api_key") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    };
    let key = raw.trim().to_lowercase();
    let provider = if key.starts_with("sk-ant-") {
        Some("anthropic")
    } else if key.starts_with("sk-or-") {
        Some("openrouter")
    } else if key.starts_with("gsk_") {
        Some("groq")
    } else if key.starts_with("xai-") || key.starts_with("xai_") {
        Some("xai")
    } else if key.starts_with("nvapi-") {
        Some("nvidia")
    } else if key.starts_with("sk-") {
        Some("openai")
    } else {
        None
    };
    Ok(Json(DetectProviderResponse {
        provider: provider.map(str::to_owned),
        detected: provider.is_some(),
    }))
}

// Busca pública de modelos GGUF no Hub; nenhum token é necessário para
// repositórios públicos. A URL é fixa (não aceita destino do cliente).
#[derive(Debug, Deserialize)]
struct HfSearchQuery {
    q: String,
    limit: Option<usize>,
}

fn map_hf_search_result(item: Value) -> Option<Value> {
    let id = item.get("id").and_then(Value::as_str)?.trim();
    if id.is_empty() || id.len() > 300 || id.starts_with('/') || id.contains("..") {
        return None;
    }
    let downloads = item.get("downloads").cloned().unwrap_or(Value::Null);
    let likes = item.get("likes").cloned().unwrap_or(Value::Null);
    let pipeline_tag = item.get("pipeline_tag").cloned().unwrap_or(Value::Null);
    let tags = item
        .get("tags")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Some(json!({
        "id": id,
        "modelId": id,
        "model_tag": format!("hf.co/{id}"),
        "display_name": id,
        "name": id,
        "downloads": downloads,
        "likes": likes,
        "pipeline_tag": pipeline_tag,
        "tags": tags
    }))
}

async fn search_huggingface(
    Query(query): Query<HfSearchQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let query_text = query.q.trim();
    if query_text.is_empty() {
        return Err(ApiError::bad_request(
            "invalid_hf_query",
            "Informe um termo para buscar modelos no Hugging Face.",
        ));
    }
    if query_text.len() > 200 {
        return Err(ApiError::bad_request(
            "invalid_hf_query",
            "A busca do Hugging Face aceita até 200 bytes.",
        ));
    }
    let limit = query.limit.unwrap_or(10).clamp(1, 30);
    let mut url = Url::parse("https://huggingface.co/api/models")
        .map_err(|_| ApiError::internal("URL fixa do Hugging Face inválida."))?;
    url.query_pairs_mut()
        .append_pair("search", query_text)
        .append_pair("limit", &limit.to_string())
        .append_pair("sort", "downloads")
        .append_pair("direction", "-1")
        .append_pair("filter", "gguf");

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(8))
        .redirect(Policy::none())
        .build()
        .map_err(|_| ApiError::internal("Não foi possível preparar o cliente do Hugging Face."))?;
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| {
            ApiError::service_unavailable(
                "Hugging Face indisponível ou sem resposta dentro do prazo.",
            )
        })?;
    if !response.status().is_success() {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "huggingface_search_failed",
            format!(
                "Hugging Face respondeu HTTP {}.",
                response.status().as_u16()
            ),
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > 2 * 1024 * 1024)
    {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "huggingface_response_too_large",
            "A resposta do Hugging Face excede o limite permitido.",
        ));
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "huggingface_response_read_failed",
            "Falha ao ler a resposta do Hugging Face.",
        )
    })? {
        if bytes.len().saturating_add(chunk.len()) > 2 * 1024 * 1024 {
            return Err(ApiError::new(
                StatusCode::BAD_GATEWAY,
                "huggingface_response_too_large",
                "A resposta do Hugging Face excede o limite permitido.",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "invalid_huggingface_response",
            "Hugging Face retornou JSON inválido.",
        )
    })?;
    let items = payload
        .as_array()
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                "invalid_huggingface_response",
                "Hugging Face retornou um formato inesperado.",
            )
        })?
        .iter()
        .filter_map(|item| map_hf_search_result(item.clone()))
        .take(limit)
        .collect();
    Ok(Json(items))
}

fn normalize_hf_model_tag(raw: &str) -> Option<String> {
    let value = raw.trim();
    let candidate = if value.starts_with("hf.co/") {
        value.to_owned()
    } else {
        format!("hf.co/{value}")
    };
    if candidate.len() > 320 || candidate.contains("..") {
        return None;
    }
    let rest = candidate.strip_prefix("hf.co/")?;
    let mut parts = rest.split('/');
    let owner = parts.next()?;
    let model = parts.next()?;
    if parts.next().is_some() || owner.is_empty() || model.is_empty() {
        return None;
    }
    let valid_owner = owner
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
    let valid_model = model
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b':'));
    (valid_owner && valid_model).then_some(candidate)
}

async fn install_huggingface(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>>, ModelsError> {
    if !matches!(session.role, Role::Admin | Role::Developer) {
        return Err(ModelsError::Api(ApiError::forbidden(
            "A instalação de modelos exige perfil admin ou developer.",
        )));
    }
    let payload: Value = serde_json::from_slice(&body).map_err(|_| {
        ModelsError::Api(ApiError::bad_request(
            "invalid_hf_install_payload",
            "O corpo da instalação precisa ser JSON válido.",
        ))
    })?;
    let raw_tag = payload
        .get("model_tag")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            ModelsError::Api(ApiError::bad_request(
                "invalid_hf_model_tag",
                "model_tag é obrigatório.",
            ))
        })?;
    let model_tag = normalize_hf_model_tag(raw_tag).ok_or_else(|| {
        ModelsError::Api(ApiError::bad_request(
            "invalid_hf_model_tag",
            "Informe uma referência Hugging Face no formato owner/repository ou hf.co/owner/repository.",
        ))
    })?;
    let display_name = payload
        .get("display_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 200)
        .unwrap_or(model_tag.as_str())
        .to_owned();

    let ollama_base = active_ollama_url(&state, &headers).await?;
    let mut ollama_url = Url::parse(&ollama_base).map_err(|_| {
        ModelsError::Api(ApiError::service_unavailable(
            "URL do Ollama configurada é inválida.",
        ))
    })?;
    if !matches!(ollama_url.scheme(), "http" | "https")
        || !ollama_url.username().is_empty()
        || ollama_url.password().is_some()
        || ollama_url.query().is_some()
        || ollama_url.fragment().is_some()
    {
        return Err(ModelsError::Api(ApiError::service_unavailable(
            "URL do Ollama configurada não é válida para instalação.",
        )));
    }
    ollama_url.set_path("/api/pull");
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(60 * 60))
        .redirect(Policy::none())
        .build()
        .map_err(|_| {
            ModelsError::Api(ApiError::internal(
                "Não foi possível preparar o cliente Ollama.",
            ))
        })?;
    let upstream = client
        .post(ollama_url)
        .json(&json!({ "model": model_tag, "stream": true }))
        .send()
        .await
        .map_err(|_| {
            ModelsError::Api(ApiError::service_unavailable(
                "Não foi possível conectar ao Ollama para instalar o modelo.",
            ))
        })?;
    if !upstream.status().is_success() {
        return Err(ModelsError::Api(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "ollama_pull_failed",
            format!(
                "Ollama respondeu HTTP {} ao iniciar a instalação.",
                upstream.status().as_u16()
            ),
        )));
    }

    let (sender, receiver) = mpsc::channel::<Event>(16);
    tokio::spawn(async move {
        let mut response = upstream;
        let mut pending = Vec::<u8>::new();
        let mut completed = false;
        while let Ok(Some(chunk)) = response.chunk().await {
            pending.extend_from_slice(&chunk);
            while let Some(newline) = pending.iter().position(|byte| *byte == b'\n') {
                let mut line = pending.drain(..=newline).collect::<Vec<_>>();
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                if line.is_empty() {
                    continue;
                }
                let event: Value = match serde_json::from_slice(&line) {
                    Ok(value) => value,
                    Err(_) => {
                        let _ = sender.send(Event::default().data(json!({
                            "status": "error",
                            "message": "Ollama retornou um evento de progresso inválido."
                        }).to_string())).await;
                        return;
                    }
                };
                if let Some(error) = event.get("error").and_then(Value::as_str) {
                    let _ = sender
                        .send(
                            Event::default().data(
                                json!({
                                    "status": "error",
                                    "message": error
                                })
                                .to_string(),
                            ),
                        )
                        .await;
                    return;
                }
                let status = event
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("working");
                let progress = match (
                    event.get("completed").and_then(Value::as_f64),
                    event.get("total").and_then(Value::as_f64),
                ) {
                    (Some(done), Some(total)) if total > 0.0 => {
                        Some((done / total * 100.0).clamp(0.0, 100.0))
                    }
                    _ => None,
                };
                let message = if status == "success" {
                    format!("{display_name}: instalação concluída.")
                } else {
                    format!("{display_name}: {status}")
                };
                let outgoing = json!({
                    "status": if status == "success" { "success" } else { "progress" },
                    "message": message,
                    "progress": progress
                });
                if sender
                    .send(Event::default().data(outgoing.to_string()))
                    .await
                    .is_err()
                {
                    return;
                }
                if status == "success" {
                    completed = true;
                }
            }
        }
        if !completed {
            let _ = sender.send(Event::default().data(json!({
                "status": "error",
                "message": format!("{display_name}: a conexão com Ollama terminou antes da confirmação de sucesso.")
            }).to_string())).await;
        }
    });
    let events = stream::unfold(receiver, |mut receiver| async move {
        receiver
            .recv()
            .await
            .map(|event| (Ok::<Event, Infallible>(event), receiver))
    });
    Ok(Sse::new(events).keep_alive(KeepAlive::default()))
}

// `GET /api/v1/models/huggingface/curated`: headers do proxy quando presentes;
// sem o proxy, lê os snapshots `integration_connectors` e `hardware_profile`
// (ou os perfis padrão) do SQLite.
async fn curated_huggingface(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<CuratedHfModel>>, ApiError> {
    if headers.contains_key(HF_CONNECTED_HEADER) {
        let connected = flag_header(&headers, HF_CONNECTED_HEADER, "invalid_hf_connected_header")?;
        if !connected {
            // O Express devolve `[]` antes de olhar o hardware.
            return Ok(Json(Vec::new()));
        }
        let raw = state_header(
            &headers,
            HARDWARE_PROFILE_HEADER,
            MAX_HARDWARE_PROFILE_HEADER_BYTES,
            "invalid_hardware_profile_header",
        )?;
        let profile: Value = serde_json::from_str(raw).map_err(|_| {
            ApiError::bad_request(
                "invalid_hardware_profile_header",
                format!("Header {HARDWARE_PROFILE_HEADER} deve ser um objeto JSON."),
            )
        })?;
        if !profile.is_object() {
            return Err(ApiError::bad_request(
                "invalid_hardware_profile_header",
                format!("Header {HARDWARE_PROFILE_HEADER} deve ser um objeto JSON."),
            ));
        }
        return Ok(Json(curated_huggingface_for_hardware(
            &HardwareProfile::from_json(&profile),
        )));
    }
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para models.")
    })?;
    let connectors = read_state_snapshot(storage, "integration_connectors").await?;
    let connected = connectors
        .as_ref()
        .and_then(Value::as_array)
        .map(|items| {
            items.iter().any(|connector| {
                connector.get("id").and_then(Value::as_str) == Some("huggingface")
                    && connector.get("connected").and_then(Value::as_bool) == Some(true)
            })
        })
        .unwrap_or(false);
    if !connected {
        return Ok(Json(Vec::new()));
    }
    let persisted = read_state_snapshot(storage, HARDWARE_PROFILE_NAMESPACE).await?;
    let mut hardware = match persisted {
        Some(value) => HardwareState::from_json(&value),
        None => HardwareState {
            profiles: default_hardware_profiles(),
            active_profile_id: "nb-engenharia".to_owned(),
            connectivity: default_provider_connectivity(),
            ollama_probe: OllamaProbe::default(),
        },
    };
    if hardware.profiles.is_empty() {
        hardware.profiles = default_hardware_profiles();
    }
    let active = effective_hardware_profile(&hardware);
    Ok(Json(curated_huggingface_for_hardware(
        &HardwareProfile::from_json(active),
    )))
}
// Snapshot JSON de `app_state_snapshots` para o fallback sem proxy.
async fn read_state_snapshot(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Option<Value>, ApiError> {
    let row = storage
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
            &[Param::Text(namespace.to_owned())],
        )
        .await
        .map_err(storage_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let raw: String = row
        .try_get("payload_json")
        .map_err(|err| ApiError::internal(format!("Falha ao ler {namespace} do SQLite: {err}")))?;
    Ok(serde_json::from_str(&raw).ok())
}
// `GET /api/v1/models/agent-recommendations`.
async fn agent_recommendations(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let raw = state_header(
        &headers,
        AGENT_RECOMMENDATIONS_HEADER,
        MAX_AGENT_RECOMMENDATIONS_HEADER_BYTES,
        "invalid_agent_recommendations_header",
    )?;
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_agent_recommendations_header",
            format!("Header {AGENT_RECOMMENDATIONS_HEADER} deve ser um array JSON."),
        )
    })?;
    let items = parsed.as_array().ok_or_else(|| {
        ApiError::bad_request(
            "invalid_agent_recommendations_header",
            format!("Header {AGENT_RECOMMENDATIONS_HEADER} deve ser um array JSON."),
        )
    })?;
    // `map[rec.agent_role] = {...}`: a ordem de inserção é a do array e uma
    // chave repetida mantém a posição original com o último valor (JS).
    let mut map = Map::new();
    for item in items {
        let object = item.as_object().ok_or_else(recommendation_error)?;
        let text = |key: &str| {
            object
                .get(key)
                .and_then(Value::as_str)
                .ok_or_else(recommendation_error)
        };
        let summary = AgentRecommendationSummary {
            model: text("recommended_model")?.to_owned(),
            reason: text("reason")?.to_owned(),
            execution_mode: text("execution_mode")?.to_owned(),
        };
        map.insert(
            text("agent_role")?.to_owned(),
            serde_json::to_value(summary).expect("summary serializa"),
        );
    }
    Ok(Json(Value::Object(map)))
}
fn recommendation_error() -> ApiError {
    ApiError::bad_request(
        "invalid_agent_recommendations_header",
        format!(
            "Header {AGENT_RECOMMENDATIONS_HEADER} deve conter \
             {{agent_role, recommended_model, reason, execution_mode}} em cada item."
        ),
    )
}
// ---------------------------------------------------------------------------
// Hardware (GET|PUT /models/hardware).
// `hardwareProfiles`, `activeHardwareProfileId` e `providerConnectivity` são
// memória do processo Node (nada é persistido no SQLite). O estado chega pelo
// header interno `X-Calmon-Hardware-State` quando o proxy o envia; senão o
// `PUT` grava o namespace `hardware_profile`, que o `GET` lê de volta. Sem
// nenhum dos dois valem os defaults do boot do Express. O probe do Ollama fica
// no Express (`fetchOllamaLocalModels`): o header pode trazê-lo pronto.
// ---------------------------------------------------------------------------
// Probe do Ollama (`fetchOllamaLocalModels`) no subconjunto do advisor.
#[derive(Debug, Clone, Default)]
struct OllamaProbe {
    reachable: bool,
    latency_ms: f64,
    installed: Vec<String>,
}
impl OllamaProbe {
    fn from_json(value: Option<&Value>) -> Self {
        let Some(object) = value.and_then(Value::as_object) else {
            return Self::default();
        };
        Self {
            reachable: object.get("reachable").map(js_truthy).unwrap_or(false),
            latency_ms: js_number(object.get("latencyMs")).unwrap_or(0.0),
            installed: object
                .get("models")
                .and_then(Value::as_array)
                .map(|models| {
                    models
                        .iter()
                        .filter_map(|model| model.get("name"))
                        .filter(|name| js_truthy(name))
                        .map(js_string)
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}
// Estado de hardware resolvido (header do proxy, namespace ou defaults).
#[derive(Debug, Clone)]
struct HardwareState {
    profiles: Vec<Value>,
    active_profile_id: String,
    connectivity: Map<String, Value>,
    ollama_probe: OllamaProbe,
}
impl HardwareState {
    fn from_json(value: &Value) -> Self {
        Self {
            profiles: value
                .get("profiles")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            active_profile_id: value
                .get("active_profile_id")
                .map(js_string)
                .unwrap_or_default(),
            connectivity: value
                .get("provider_connectivity")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_else(default_provider_connectivity),
            ollama_probe: OllamaProbe::from_json(value.get("ollama_probe")),
        }
    }
}
// `serverState.providerConnectivity` no boot do Express.
fn default_provider_connectivity() -> Map<String, Value> {
    let mut connectivity = Map::new();
    connectivity.insert("ollama_connected".to_owned(), Value::Bool(true));
    connectivity.insert("huggingface_connected".to_owned(), Value::Bool(true));
    connectivity.insert(
        "gemini_connected".to_owned(),
        Value::Bool(is_gemini_api_configured()),
    );
    connectivity
}
// `DEFAULT_HARDWARE_PROFILES` de `hardwareAdvisor.ts` (primeiro ativo).
///
// A detecção da máquina real (`detectRealMachineHardwareProfile`) depende de
// `os.cpus`/`nvidia-smi` do processo Node e não é portada.
fn default_hardware_profiles() -> Vec<Value> {
    vec![
        hardware_profile_json(
            "nb-engenharia",
            "Notebook Principal (Engenharia)",
            "Administrador",
            "Intel Core i7 / Ryzen 7 (16 threads)",
            32.0,
            "NVIDIA RTX 4060 Laptop",
            8.0,
            DEFAULT_OLLAMA_URL,
            true,
        ),
        hardware_profile_json(
            "nb-pessoal",
            "Notebook Pessoal & Estudos (Casa)",
            "Perfil Pessoal",
            "Intel Core i5 / Apple M2 (8 núcleos)",
            16.0,
            "GPU Integrada (Compartilhada)",
            2.0,
            DEFAULT_OLLAMA_URL,
            false,
        ),
    ]
}
// Objeto `NotebookHardwareProfile` na ordem dos campos do Node.
#[allow(clippy::too_many_arguments)]
fn hardware_profile_json(
    id: &str,
    label: &str,
    owner: &str,
    cpu: &str,
    ram_gb: f64,
    gpu_name: &str,
    vram_gb: f64,
    ollama_url: &str,
    is_active: bool,
) -> Value {
    serde_json::json!({
        "id": id,
        "label": label,
        "owner": owner,
        "cpu": cpu,
        "ram_gb": JsNumber(ram_gb),
        "gpu_name": gpu_name,
        "vram_gb": JsNumber(vram_gb),
        "ollama_url": ollama_url,
        "is_active": is_active,
    })
}
// `X-Calmon-Hardware-State` como objeto (ausente → `None`, inválido → 400).
fn hardware_state_header(headers: &HeaderMap) -> Result<Option<Value>, ModelsError> {
    let Some(value) = headers.get(HARDWARE_STATE_HEADER) else {
        return Ok(None);
    };
    let invalid = |detail: String| {
        ModelsError::Api(ApiError::bad_request(
            "invalid_hardware_state_header",
            detail,
        ))
    };
    let raw = value.to_str().map_err(|_| {
        invalid(format!(
            "Header {HARDWARE_STATE_HEADER} inválido (não ASCII)."
        ))
    })?;
    if raw.len() > MAX_HARDWARE_STATE_HEADER_BYTES {
        return Err(invalid(format!(
            "Header {HARDWARE_STATE_HEADER} excede {MAX_HARDWARE_STATE_HEADER_BYTES} bytes."
        )));
    }
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        invalid(format!(
            "Header {HARDWARE_STATE_HEADER} deve ser um objeto JSON."
        ))
    })?;
    if !parsed.is_object() {
        return Err(invalid(format!(
            "Header {HARDWARE_STATE_HEADER} deve ser um objeto JSON."
        )));
    }
    Ok(Some(parsed))
}
// Caminho do SQLite ou 503 (as rotas de hardware leem/escrevem `app_state_snapshots`).
fn hardware_storage(state: &AppState) -> Result<std::sync::Arc<ReadOnlyDb>, ModelsError> {
    state.storage.clone().ok_or_else(|| {
        ModelsError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para models.",
        ))
    })
}
// `loadStateNamespace`: lê um namespace já parseado (`None` ausente ou JSON
// inválido).
async fn read_app_state(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Option<Value>, ModelsError> {
    let row = storage
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
            &[Param::Text(namespace.to_owned())],
        )
        .await
        .map_err(|err| ModelsError::Api(storage_error(err)))?;
    let Some(row) = row else {
        return Ok(None);
    };
    let raw: String = row.try_get("payload_json").map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Falha ao ler o estado de hardware no SQLite: {err}"
        )))
    })?;
    Ok(serde_json::from_str(&raw).ok())
}
// `callPythonWorkerRoute('/hardware/scan')`: `None` quando o worker está offline.
async fn scan_worker_hardware(state: &AppState) -> Option<Value> {
    let config = match state.python_worker.as_deref() {
        Some(config) => config.clone(),
        None => PythonWorkerConfig::from_env(),
    };
    PythonWorker::new(config)
        .hardware_scan(&serde_json::json!({}))
        .await
}
// Estado atual: header do proxy → namespace persistido → defaults do Express.
fn resolve_hardware_state(
    header_state: Option<&Value>,
    persisted: Option<&Value>,
    headers: &HeaderMap,
) -> Result<HardwareState, ModelsError> {
    if let Some(value) = header_state.or(persisted) {
        let mut hardware = HardwareState::from_json(value);
        if hardware.profiles.is_empty() {
            hardware.profiles = default_hardware_profiles();
        }
        return Ok(hardware);
    }
    // Fallback do proxy atual: só o perfil ativo em `X-Calmon-Hardware-Profile`.
    let mut profiles = default_hardware_profiles();
    if let Some(value) = headers.get(HARDWARE_PROFILE_HEADER) {
        let raw = value.to_str().map_err(|_| {
            ModelsError::Api(ApiError::bad_request(
                "invalid_hardware_profile_header",
                format!("Header {HARDWARE_PROFILE_HEADER} inválido (não ASCII)."),
            ))
        })?;
        let parsed: Value = serde_json::from_str(raw).map_err(|_| {
            ModelsError::Api(ApiError::bad_request(
                "invalid_hardware_profile_header",
                format!("Header {HARDWARE_PROFILE_HEADER} deve ser um objeto JSON."),
            ))
        })?;
        if !parsed.is_object() {
            return Err(ModelsError::Api(ApiError::bad_request(
                "invalid_hardware_profile_header",
                format!("Header {HARDWARE_PROFILE_HEADER} deve ser um objeto JSON."),
            )));
        }
        profiles = vec![parsed];
    }
    let active_profile_id = profiles
        .first()
        .and_then(|profile| profile.get("id"))
        .filter(|id| js_truthy(id))
        .map(js_string)
        .unwrap_or_else(|| "local_machine_real".to_owned());
    Ok(HardwareState {
        profiles,
        active_profile_id,
        connectivity: default_provider_connectivity(),
        ollama_probe: OllamaProbe::default(),
    })
}
// `GET /api/v1/models/hardware`.
async fn hardware_advisor(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ModelsError> {
    let header_state = hardware_state_header(&headers)?;
    let storage = hardware_storage(&state)?;
    // `Promise.all([advisor, worker])`: o scan roda junto da leitura do estado.
    let (worker_hardware, persisted, agents) = tokio::join!(
        scan_worker_hardware(&state),
        read_app_state(&storage, HARDWARE_PROFILE_NAMESPACE),
        read_app_state(&storage, AGENTS_LIST_NAMESPACE),
    );
    let persisted = persisted?;
    let agents = agents?;
    let hardware = resolve_hardware_state(header_state.as_ref(), persisted.as_ref(), &headers)?;
    let agents = agents
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default();
    let mut payload = build_hardware_advisor_payload(&hardware, &agents);
    if let Some(worker_hardware) = worker_hardware {
        if let Some(object) = payload.as_object_mut() {
            object.insert("worker_hardware".to_owned(), worker_hardware);
        }
    }
    Ok(Json(payload))
}
// `PUT /api/v1/models/hardware` (só com `CALMON_RUST_WRITES=models`).
async fn save_hardware_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let header_state = hardware_state_header(&headers)?;
    let storage = hardware_storage(&state)?;
    let agents = read_app_state(&storage, AGENTS_LIST_NAMESPACE).await?;
    drop(storage);
    // Estado lido, mutado e gravado sob o MESMO lease: dois PUTs concorrentes
    // não perdem atualização (o Express muta a memória de forma atômica).
    let hardware =
        run_models_write(&state, move |repo| {
            let persisted = read_app_state_sync(repo, HARDWARE_PROFILE_NAMESPACE)?;
            let mut hardware =
                resolve_hardware_state(header_state.as_ref(), persisted.as_ref(), &headers)?;
            // `incomingProfile && typeof incomingProfile === 'object'` (array conta).
            let incoming_profile = body
                .get("profile")
                .filter(|value| value.is_object() || value.is_array());
            let incoming_active = match body.get("active_profile_id") {
                Some(value) if js_truthy(value) => Some(js_string(value)),
                _ => None,
            };
            if let Some(raw) = incoming_profile {
                let normalized = normalize_hardware_profile(raw);
                let id = normalized.get("id").map(js_string).unwrap_or_default();
                match hardware.profiles.iter().position(|profile| {
                    profile.get("id").map(js_string).as_deref() == Some(id.as_str())
                }) {
                    Some(index) => hardware.profiles[index] = normalized,
                    None => hardware.profiles.push(normalized),
                }
                hardware.active_profile_id = id;
            } else if let Some(active) = incoming_active {
                if hardware.profiles.iter().any(|profile| {
                    profile.get("id").map(js_string).as_deref() == Some(active.as_str())
                }) {
                    hardware.active_profile_id = active;
                }
            }
            let to_persist = serde_json::json!({
                "profiles": hardware.profiles.clone(),
                "active_profile_id": hardware.active_profile_id.clone(),
                "provider_connectivity": Value::Object(hardware.connectivity.clone()),
            });
            save_app_state(repo, HARDWARE_PROFILE_NAMESPACE, &to_persist)?;
            Ok(hardware)
        })
        .await?;
    let agents = agents
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default();
    Ok(Json(build_hardware_advisor_payload(&hardware, &agents)))
}
// Lê um namespace pela conexão gravável do lease (sem `OptionalExtension`,
// que não é dependência direta do `calmon-api`).
fn read_app_state_sync(
    repo: &VaultRepository,
    namespace: &str,
) -> Result<Option<Value>, ModelsError> {
    let mut statement = repo
        .connection()
        .prepare("SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1")
        .map_err(|err| {
            ModelsError::Api(ApiError::internal(format!(
                "Falha ao ler o estado de hardware: {err}"
            )))
        })?;
    let mut rows = statement.query((namespace,)).map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Falha ao ler o estado de hardware: {err}"
        )))
    })?;
    let Some(row) = rows.next().map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Falha ao ler o estado de hardware: {err}"
        )))
    })?
    else {
        return Ok(None);
    };
    let raw: String = row.get(0).map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Falha ao ler o estado de hardware: {err}"
        )))
    })?;
    Ok(serde_json::from_str(&raw).ok())
}
// Grava um namespace em `app_state_snapshots` pela conexão do lease.
fn save_app_state(
    repo: &VaultRepository,
    namespace: &str,
    value: &Value,
) -> Result<(), ModelsError> {
    let mut normalized = value.clone();
    // `JSON.stringify` do JS: 16.0 vira `16`, como o `persistStateNamespace`.
    normalize_js_numbers(&mut normalized);
    let payload = serde_json::to_string(&normalized)
        .map_err(|err| ModelsError::Api(ApiError::internal(err.to_string())))?;
    let now = repo
        .now_iso()
        .map_err(|err| ModelsError::Api(storage_error(err)))?;
    repo.connection()
        .execute(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
             VALUES (?1, ?2, ?3) \
             ON CONFLICT(namespace) DO UPDATE SET \
               payload_json = excluded.payload_json, updated_at = excluded.updated_at",
            (namespace, payload, now),
        )
        .map_err(|err| {
            ModelsError::Api(ApiError::internal(format!(
                "Falha ao gravar o estado de hardware: {err}"
            )))
        })?;
    Ok(())
}
// `normalizeOllamaProfileUrl` (URL legada da LAN vira o Ollama local).
fn normalize_ollama_profile_url(value: Option<&Value>) -> String {
    let raw = match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    };
    let trimmed = js_trim(&raw).trim_end_matches('/').to_owned();
    if trimmed.is_empty() || trimmed == "http://192.168.1.24:11434" {
        return DEFAULT_OLLAMA_URL.to_owned();
    }
    trimmed
}
// `Date.now().toString(36)` do id default do perfil.
fn js_base36_timestamp() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);
    if millis == 0 {
        return "0".to_owned();
    }
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut value = millis;
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).expect("dígitos base36 são ASCII")
}
// `String(raw[field] || fallback)` do PUT.
fn profile_text(raw: &Value, field: &str, fallback: &str) -> String {
    match raw.get(field) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// Bloco `normalized` do `PUT /models/hardware` do Express.
fn normalize_hardware_profile(raw: &Value) -> Value {
    let id = profile_text(raw, "id", &format!("nb-{}", js_base36_timestamp()));
    let label = js_trim(&profile_text(raw, "label", "Meu Notebook")).to_owned();
    let owner = js_trim(&profile_text(raw, "owner", "Pessoal")).to_owned();
    let cpu = js_trim(&profile_text(raw, "cpu", "CPU Multi-Core")).to_owned();
    let ram_gb = js_number_or(raw.get("ram_gb"), 16.0).max(4.0).min(256.0);
    let gpu_name = js_trim(&profile_text(raw, "gpu_name", "GPU Integrada")).to_owned();
    let vram_gb = js_number_or(raw.get("vram_gb"), 0.0).max(0.0).min(96.0);
    let ollama_url = normalize_ollama_profile_url(raw.get("ollama_url"));
    serde_json::json!({
        "id": id,
        "label": label,
        "owner": owner,
        "cpu": cpu,
        "ram_gb": JsNumber(ram_gb),
        "gpu_name": gpu_name,
        "vram_gb": JsNumber(vram_gb),
        "ollama_url": ollama_url,
        "is_active": true,
    })
}
// `GET /api/v1/models/vault` (metadados do cofre, sem decifrar nada).
/// Retorna evidências de capacidade apenas da conexão pertencente à sessão.
async fn vault_key_capabilities(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(key_id): Path<String>,
) -> Result<Json<Value>, ModelsError> {
    let owner = session.username.clone();
    let evidence = run_models_read(&state, move |repo| {
        repo.list_provider_model_capability_evidence(&owner)
            .map_err(|error| ModelsError::Api(storage_error(error)))
    })
    .await?;
    let models = evidence
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|entry| entry.get("key_id").and_then(Value::as_str) == Some(key_id.as_str()))
        .cloned()
        .collect::<Vec<_>>();
    Ok(Json(serde_json::json!({
        "schema_version": evidence.get("schema_version").cloned().unwrap_or(Value::from(1)),
        "key_id": key_id,
        "models": models,
    })))
}

async fn list_vault_keys(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<ProviderVaultKeysResponse>, ApiError> {
    let path = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para models.")
        })?;
    // `getOwnerUserId(req)`: no Axum a sessão é a única fonte do dono.
    let owner = session.username;
    let rows = tokio::task::spawn_blocking(move || {
        let repo = ModelsRepository::read_only(path)?;
        repo.list_provider_vault_keys(&owner)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de models falhou: {err}")))?
    .map_err(storage_error)?;
    let keys = rows
        .into_iter()
        .map(|row| ProviderVaultKeyItem {
            key_id: row.key_id,
            label: row.label,
            provider_name: external_provider_name(&row.provider).to_owned(),
            provider: row.provider,
            masked_key: row.masked_key,
            base_url: row.base_url,
            default_model: row.default_model.clone(),
            preferred_model: row.default_model,
            is_active: row.is_active,
            is_default: row.is_default,
            owner_user_id: row.owner_user_id,
            last_tested_at: row.last_tested_at,
            last_test_status: row.last_test_status,
            last_test_message: row.last_test_message,
        })
        .collect();
    Ok(Json(ProviderVaultKeysResponse { keys }))
}
// ---------------------------------------------------------------------------
// Escrita do cofre (CALMON_RUST_WRITES=models): POST /models/vault e
// DELETE /models/vault/:keyId. O Node continua dono das rotas de settings,
// hybrid-config e testes de provedor (estado do Node/rede).
// ---------------------------------------------------------------------------
// `String(body?.[field] || '')` do Express.
fn body_string(body: &Value, field: &str) -> String {
    match body.get(field) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}
// `req.secure || req.headers['x-forwarded-proto'].includes('https')`.
fn is_https_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_ascii_lowercase().contains("https"))
        .unwrap_or(false)
}
// `syncVaultHttpOnlyCookie`: decifra os registros ativos do dono, monta o
// envelope (ordem de inserção do objeto JS), sela e devolve o `Set-Cookie`.
fn sync_vault_cookie(
    repo: &VaultRepository,
    owner_user_id: &str,
    key: &[u8; 32],
    is_https: bool,
) -> Result<String, VaultRepoError> {
    let records = repo.list_all_encrypted_provider_vault_records(owner_user_id)?;
    let mut entries = Map::new();
    for record in records {
        let Some(provider) = normalize_provider_id(&record.provider) else {
            continue;
        };
        // Registro cifrado com outra chave (rotação) é ignorado, como o
        // try/catch do Node.
        let Ok(plain_key) = decrypt_provider_secret(&record.encrypted_api_key, key) else {
            continue;
        };
        let meta = external_provider(provider);
        // Chaves de pesquisa são consumidas exclusivamente pelo serviço web
        // search e não entram no cookie legado de provedores LLM.
        if meta.is_some_and(|meta| meta.protocol == "web_search") {
            continue;
        }
        let entry = CookieVaultEntry {
            provider: provider.to_owned(),
            api_key: plain_key,
            base_url: if record.base_url.is_empty() {
                meta.map(|meta| meta.default_base_url)
                    .unwrap_or("")
                    .to_owned()
            } else {
                record.base_url
            },
            default_model: if record.default_model.is_empty() {
                meta.map(|meta| meta.default_model).unwrap_or("").to_owned()
            } else {
                record.default_model
            },
            is_default: record.is_default,
            label: Some(record.label),
        };
        entries.insert(provider.to_owned(), serde_json::to_value(entry)?);
    }
    if entries.is_empty() {
        return Ok(build_secure_vault_cookie_header("", is_https, 0));
    }
    let envelope = CookieVaultEnvelope {
        owner_user_id: owner_user_id.to_owned(),
        updated_at: repo.now_iso()?,
        entries,
    };
    let json = serde_json::to_string(&envelope)?;
    let sealed = seal_vault_cookie_envelope(&json, key)?;
    Ok(build_secure_vault_cookie_header(
        &sealed,
        is_https,
        VAULT_COOKIE_MAX_AGE_SECONDS,
    ))
}
fn vault_write_error(err: VaultRepoError) -> ModelsError {
    match err {
        VaultRepoError::MissingSecret => ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Informe a chave de API para salvar este provedor no cofre da sessão.".to_owned(),
        ),
        VaultRepoError::Crypto(err) => ModelsError::Api(ApiError::service_unavailable(format!(
            "Criptografia do cofre indisponível: {err}"
        ))),
        VaultRepoError::Storage(err) => ModelsError::Api(ApiError::internal(format!(
            "Falha ao gravar no cofre: {err}"
        ))),
        VaultRepoError::MissingRecord => ModelsError::Api(ApiError::internal(
            "Credencial não encontrada no cofre após a escrita.",
        )),
    }
}
fn json_with_cookie(status: StatusCode, payload: Value, cookie: &str) -> Response {
    let mut response = (status, Json(payload)).into_response();
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
    response
}
// `POST /api/v1/models/vault` (só com `CALMON_RUST_WRITES=models`).
async fn create_vault_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let writer = state.models_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de models não configurado (CALMON_RUST_WRITES=models).",
        )
    })?;
    let provider = normalize_provider_id(&body_string(&body, "provider")).ok_or_else(|| {
        ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Provedor inválido. Escolha um provedor cadastrado ou use custom para endpoint OpenAI-compatible.".to_owned(),
        )
    })?;
    let meta = external_provider(provider).expect("provedor normalizado tem metadados");
    let raw_key = js_trim(&body_string(&body, "api_key")).to_owned();
    if raw_key.is_empty() {
        return Err(ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Informe uma chave de API válida.".to_owned(),
        ));
    }
    let base_url = validate_provider_base_url(provider, &body_string(&body, "base_url"))
        .map_err(|detail| ModelsError::Detail(StatusCode::BAD_REQUEST, detail.to_owned()))?;
    // `String(body?.key_id || 'session_<provider>').trim().toLowerCase()
    //  .replace(/[^a-z0-9_-]/g, '_').slice(0, 48)` (fallback quando vazio).
    let raw_key_id = match body.get("key_id") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => format!("session_{provider}"),
    };
    let lowered = js_trim(&raw_key_id).to_lowercase();
    let sanitized: String = lowered
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || character == '-'
                || character == '_'
            {
                character
            } else {
                '_'
            }
        })
        .collect();
    let key_id = {
        let sliced = js_slice_range(&sanitized, 0, 48);
        if sliced.is_empty() {
            format!("session_{provider}")
        } else {
            sliced
        }
    };
    let default_model = {
        let raw = match body.get("default_model") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => meta.default_model.to_owned(),
        };
        js_trim(&raw).to_owned()
    };
    let label = {
        let raw = match body.get("label") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => meta.name.to_owned(),
        };
        // O Express não repõe o nome quando o corte deixa vazio (só o PUT de
        // settings faz isso): `String(label || meta.name).trim().slice(0, 64)`.
        js_slice_range(js_trim(&raw), 0, 64)
    };
    let is_active = !matches!(body.get("is_active"), Some(Value::Bool(false)));
    let is_default = body.get("is_default").map(js_truthy).unwrap_or(false);
    let key = vault_key_from_env().map_err(|_| {
        ApiError::service_unavailable(
            "Cofre sem segredo mestre: defina KEYVAULT_MASTER_KEY (ou JWT_SECRET) com 16+ caracteres.",
        )
    })?;
    let encrypted = encrypt_provider_secret(&raw_key, &key)
        .map_err(|err| ApiError::internal(err.to_string()))?;
    let masked = mask_api_key(&raw_key);
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let input = UpsertProviderVaultKeyInput {
        key_id,
        owner_user_id: owner.clone(),
        provider: provider.to_owned(),
        label,
        encrypted_api_key: Some(encrypted),
        masked_key: Some(masked),
        base_url,
        default_model: default_model.clone(),
        detected_models: None,
        enabled_models: None,
        is_active,
        is_default,
    };
    let owner_for_write = owner.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = VaultRepository::writable(db_path)?;
            let saved = repo.upsert_provider_vault_key(&input)?;
            let cookie = sync_vault_cookie(&repo, &owner_for_write, &key, is_https)?;
            Ok::<_, VaultRepoError>((saved, cookie))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de models falhou: {err}")))?;
    let (saved, cookie) = match outcome {
        Ok(value) => value,
        Err(DomainWriteError::Write(err)) => {
            return Err(ModelsError::Api(err.into_api_error("models")))
        }
        Err(DomainWriteError::Domain(err)) => return Err(vault_write_error(err)),
    };
    // `{...saved, provider_name, preferred_model}` na ordem do Express.
    let mut payload =
        serde_json::to_value(&saved).map_err(|err| ApiError::internal(err.to_string()))?;
    if let Some(map) = payload.as_object_mut() {
        map.insert(
            "provider_name".to_owned(),
            Value::String(meta.name.to_owned()),
        );
        map.insert("preferred_model".to_owned(), Value::String(default_model));
    }
    Ok(json_with_cookie(StatusCode::CREATED, payload, &cookie))
}
// `DELETE /api/v1/models/vault/:keyId` (só com `CALMON_RUST_WRITES=models`).
async fn delete_vault_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(key_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ModelsError> {
    let writer = state.models_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de models não configurado (CALMON_RUST_WRITES=models).",
        )
    })?;
    let key = vault_key_from_env().map_err(|_| {
        ApiError::service_unavailable(
            "Cofre sem segredo mestre: defina KEYVAULT_MASTER_KEY (ou JWT_SECRET) com 16+ caracteres.",
        )
    })?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let owner_for_write = owner.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = VaultRepository::writable(db_path)?;
            let deleted = repo.delete_provider_vault_key(&owner_for_write, &key_id)?;
            let cookie = sync_vault_cookie(&repo, &owner_for_write, &key, is_https)?;
            Ok::<_, VaultRepoError>((deleted, cookie))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de models falhou: {err}")))?;
    let (deleted, cookie) = match outcome {
        Ok(value) => value,
        Err(DomainWriteError::Write(err)) => {
            return Err(ModelsError::Api(err.into_api_error("models")))
        }
        Err(DomainWriteError::Domain(err)) => return Err(vault_write_error(err)),
    };
    Ok(json_with_cookie(
        StatusCode::OK,
        serde_json::json!({ "deleted": deleted }),
        &cookie,
    ))
}
// ---------------------------------------------------------------------------
// Cofre por provedor (`/settings/provider-keys`), defaults do cofre e
// configuração híbrida.
// O Node continua dono das cotas (`tokenQuotaManager`), do
// `serverState.hybridConfig` e dos probes HTTP. O Axum recebe a config atual
// pelo header `X-Calmon-Hybrid-Config` e devolve a nova no corpo (o proxy
// recarrega o estado depois do 2xx, como em `PUT /push/config`). Os probes de
// `/test` e `/health` ficam adiados: os caminhos determinísticos (provedor sem
// chave, nada configurado) respondem igual ao Node e o resto devolve 503
// documentado.
// ---------------------------------------------------------------------------
// `serverState.hybridConfig` serializado pelo proxy.
pub const HYBRID_CONFIG_HEADER: &str = "x-calmon-hybrid-config";
// Teto do objeto de configuração híbrida (mesmo do `sync`/`agents`).
pub const MAX_HYBRID_CONFIG_HEADER_BYTES: usize = 2_048;
// Snapshot de cota vazio: o uso de tokens é memória do processo Node.
const EMPTY_QUOTA: (i64, i64) = (0, 0);
// `isGeminiApiConfigured()`: `Boolean((process.env.GEMINI_API_KEY || '').trim())`.
fn is_gemini_api_configured() -> bool {
    std::env::var("GEMINI_API_KEY")
        .map(|value| !js_trim(&value).is_empty())
        .unwrap_or(false)
}
// Segredo mestre do cofre ou 503 (sem seed efêmero, diferença declarada).
fn vault_key() -> Result<[u8; 32], ApiError> {
    vault_key_from_env().map_err(|_| {
        ApiError::service_unavailable(
            "Cofre sem segredo mestre: defina KEYVAULT_MASTER_KEY (ou JWT_SECRET) com 16+ caracteres.",
        )
    })
}
// Caminho do SQLite compartilhado ou 503.
fn storage_path(state: &AppState) -> Result<std::path::PathBuf, ApiError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| ApiError::service_unavailable("Storage SQLite não configurado para models."))
}
// `decodeURIComponent` tolerante: `%XX` válido vira byte; `%` inválido fica
// literal (o Node lançaria e o Express responderia 500).
fn decode_uri_component(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
// `parseCookieHeader`: a última ocorrência do nome vence (objeto do Node).
fn cookie_value(raw: Option<&str>, name: &str) -> Option<String> {
    let raw = raw?;
    let mut found = None;
    for part in raw.split(';') {
        let Some(index) = part.find('=') else {
            continue;
        };
        if index == 0 {
            continue;
        }
        let key = part[..index].trim();
        if key != name {
            continue;
        }
        found = Some(decode_uri_component(part[index + 1..].trim()));
    }
    found
}
// `readVaultCookieEnvelope(req, owner)`: cookie selado do dono, se válido.
fn read_vault_cookie_envelope(
    headers: &HeaderMap,
    owner_user_id: &str,
    key: &[u8; 32],
) -> Option<Value> {
    let raw = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok());
    let cookie = cookie_value(raw, VAULT_COOKIE_NAME)?;
    unseal_vault_cookie_envelope(Some(&cookie), owner_user_id, key)
}
// Credencial de provedor vinda de variável de ambiente.
struct EnvCredential {
    api_key: String,
    base_url: String,
    model: String,
}
// `getEnvProviderCredential(provider)` do providerEngine.
fn get_env_provider_credential(provider: &str) -> Option<EnvCredential> {
    let meta = external_provider(provider)?;
    let api_key = std::env::var(meta.env_var).unwrap_or_default();
    let api_key = js_trim(&api_key).to_owned();
    if api_key.is_empty() {
        return None;
    }
    let custom_base = if provider == "custom" {
        std::env::var("CUSTOM_LLM_BASE_URL").unwrap_or_default()
    } else {
        meta.default_base_url.to_owned()
    };
    let base_url = validate_provider_base_url(provider, js_trim(&custom_base)).ok()?;
    let model = if provider == "custom" {
        let raw = std::env::var("CUSTOM_LLM_MODEL").unwrap_or_default();
        let trimmed = js_trim(&raw);
        if trimmed.is_empty() {
            meta.default_model.to_owned()
        } else {
            trimmed.to_owned()
        }
    } else {
        meta.default_model.to_owned()
    };
    Some(EnvCredential {
        api_key,
        base_url,
        model,
    })
}
// Credencial resolvida (`ResolvedExternalCredential` do Node).
#[derive(Clone)]
struct ResolvedCredential {
    provider: String,
    api_key: String,
    base_url: String,
    model: String,
}
// Entrada do cookie selado para o provedor (`cookieEnv?.entries?.[prov]`).
fn cookie_entry<'a>(cookie_env: Option<&'a Value>, provider: &str) -> Option<&'a Value> {
    cookie_env?.get("entries")?.get(provider)
}
// `cookieMatch?.apiKey` quando truthy.
fn cookie_api_key(cookie_env: Option<&Value>, provider: &str) -> Option<String> {
    let entry = cookie_entry(cookie_env, provider)?;
    let api_key = entry.get("apiKey")?;
    if !js_truthy(api_key) {
        return None;
    }
    Some(js_string(api_key))
}
// `String(value)` quando truthy (o `||` do JS pula vazio/0/false/null).
fn js_text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    }
}
// Registro do cofre decifrado em credencial utilizável.
fn credential_from_record(
    provider: &str,
    record: &EncryptedVaultRecord,
    key: &[u8; 32],
) -> Option<ResolvedCredential> {
    let meta = external_provider(provider)?;
    let api_key = decrypt_provider_secret(&record.encrypted_api_key, key).ok()?;
    Some(ResolvedCredential {
        provider: provider.to_owned(),
        api_key,
        base_url: if record.base_url.is_empty() {
            meta.default_base_url.to_owned()
        } else {
            record.base_url.clone()
        },
        model: if record.default_model.is_empty() {
            meta.default_model.to_owned()
        } else {
            record.default_model.clone()
        },
    })
}
/// Credencial de busca resolvida do cofre, limitada ao usuário autenticado.
#[derive(Clone)]
pub(crate) struct WebSearchCredential {
    pub key_id: String,
    pub provider: String,
    pub api_key: String,
    pub base_url: String,
    pub is_default: bool,
}

/// Lê e decifra apenas conexões ativas cujo protocolo é `web_search`.
/// Chaves de busca nunca entram no HybridRouter de modelos de linguagem.
pub(crate) async fn web_search_credentials(
    state: &AppState,
    owner_user_id: &str,
) -> Result<Vec<WebSearchCredential>, ApiError> {
    let path = storage_path(state)?;
    let owner = owner_user_id.to_owned();
    let key = vault_key().ok();
    tokio::task::spawn_blocking(move || {
        let Some(key) = key else {
            return Ok(Vec::new());
        };
        let repo = ModelsRepository::read_only(path).map_err(storage_error)?;
        let records = repo
            .list_active_encrypted_provider_vault_records(&owner)
            .map_err(storage_error)?;
        let mut credentials = Vec::new();
        for record in records {
            let Some(meta) = external_provider(&record.provider) else {
                continue;
            };
            if meta.protocol != "web_search" {
                continue;
            }
            let Ok(api_key) = decrypt_provider_secret(&record.encrypted_api_key, &key) else {
                continue;
            };
            if api_key.trim().is_empty() {
                continue;
            }
            let Ok(base_url) = validate_provider_base_url(&record.provider, &record.base_url)
            else {
                continue;
            };
            credentials.push(WebSearchCredential {
                key_id: record.key_id,
                provider: record.provider,
                api_key,
                base_url,
                is_default: record.is_default,
            });
        }
        Ok(credentials)
    })
    .await
    .map_err(|error| ApiError::internal(format!("Leitura do cofre de busca falhou: {error}")))?
}

// Entrada do cookie em credencial (`provider` explícito ou `entry.provider`).
fn credential_from_cookie(entry: &Value, provider: Option<&str>) -> Option<ResolvedCredential> {
    let api_key = entry.get("apiKey")?;
    if !js_truthy(api_key) {
        return None;
    }
    let provider = provider
        .map(str::to_owned)
        .or_else(|| entry.get("provider").map(js_string))
        .unwrap_or_default();
    let meta = external_provider(&provider);
    Some(ResolvedCredential {
        provider,
        api_key: js_string(api_key),
        base_url: js_text(entry.get("baseUrl"))
            .or_else(|| meta.map(|meta| meta.default_base_url.to_owned()))
            .unwrap_or_default(),
        model: js_text(entry.get("defaultModel"))
            .or_else(|| meta.map(|meta| meta.default_model.to_owned()))
            .unwrap_or_default(),
    })
}
// Primeiro elo de `resolveFromProvider(prov)`: cofre ativo → cookie → env.
fn resolve_provider_credential(
    provider: &str,
    db_record: Option<&EncryptedVaultRecord>,
    cookie_env: Option<&Value>,
    key: &[u8; 32],
) -> Option<ResolvedCredential> {
    if !external_provider(provider).is_some_and(|meta| meta.protocol == "openai_compatible") {
        return None;
    }
    if let Some(record) = db_record.filter(|record| record.is_active) {
        if let Some(credential) = credential_from_record(provider, record, key) {
            return Some(credential);
        }
    }
    if let Some(entry) = cookie_entry(cookie_env, provider) {
        if let Some(credential) = credential_from_cookie(entry, Some(provider)) {
            return Some(credential);
        }
    }
    get_env_provider_credential(provider).map(|env| ResolvedCredential {
        provider: provider.to_owned(),
        api_key: env.api_key,
        base_url: env.base_url,
        model: env.model,
    })
}
// Cauda de `resolveExternalCredentialForRequest` sem modelo pedido:
// default do cofre → default do cookie → primeira chave de ambiente.
fn resolve_default_credential(
    default_db: Option<&EncryptedVaultRecord>,
    cookie_env: Option<&Value>,
    key: &[u8; 32],
) -> Option<ResolvedCredential> {
    if let Some(record) = default_db {
        if let Some(provider) = normalize_provider_id(&record.provider) {
            if external_provider(provider).is_some_and(|meta| meta.protocol == "openai_compatible")
            {
                if let Some(credential) = credential_from_record(provider, record, key) {
                    return Some(credential);
                }
            }
        }
    }
    if let Some(entries) = cookie_env
        .and_then(|env| env.get("entries"))
        .and_then(Value::as_object)
    {
        for entry in entries.values() {
            if entry.get("isDefault").map(js_truthy).unwrap_or(false)
                && entry
                    .get("provider")
                    .and_then(Value::as_str)
                    .and_then(external_provider)
                    .is_some_and(|meta| meta.protocol == "openai_compatible")
            {
                if let Some(credential) = credential_from_cookie(entry, None) {
                    return Some(credential);
                }
            }
        }
    }
    EXTERNAL_PROVIDER_IDS.iter().find_map(|provider| {
        external_provider(provider).filter(|meta| meta.protocol == "openai_compatible")?;
        get_env_provider_credential(provider).map(|env| ResolvedCredential {
            provider: (*provider).to_owned(),
            api_key: env.api_key,
            base_url: env.base_url,
            model: env.model,
        })
    })
}
// `buildSessionProviderKeysPayload(req, store, owner)`.
///
// As cotas (`tokens_used_today`, `daily_token_limit`, `rate_limited_until`) são
// memória do processo Node: aqui sai o snapshot zerado ("não configurado") e
// `gemini_health` é `null` (o último health vive no `serverState`).
fn build_session_provider_keys_payload(
    owner_user_id: &str,
    db_keys: &[ProviderVaultKeyRecord],
    cookie_env: Option<&Value>,
) -> Value {
    let providers: Vec<Value> = EXTERNAL_PROVIDER_IDS
        .iter()
        .map(|provider_id| {
            let meta = external_provider(provider_id).expect("id do catálogo tem metadados");
            let db_match = db_keys
                .iter()
                .find(|record| normalize_provider_id(&record.provider) == Some(*provider_id));
            let cookie_match = cookie_entry(cookie_env, provider_id);
            let cookie_key = cookie_api_key(cookie_env, provider_id);
            let env_match = get_env_provider_credential(provider_id);
            let configured = db_match.is_some() || cookie_key.is_some() || env_match.is_some();
            let source = if db_match.is_some() {
                "http_only_cookie_and_vault"
            } else if cookie_key.is_some() {
                "http_only_cookie"
            } else if env_match.is_some() {
                "env"
            } else {
                "none"
            };
            let key_id = db_match
                .map(|record| record.key_id.clone())
                .unwrap_or_else(|| format!("session_{provider_id}"));
            let (tokens_used_today, daily_token_limit) = EMPTY_QUOTA;
            let masked_key = db_match
                .map(|record| record.masked_key.clone())
                .filter(|value| !value.is_empty())
                .or_else(|| {
                    cookie_key
                        .as_deref()
                        .map(mask_api_key)
                        .or_else(|| env_match.as_ref().map(|env| mask_api_key(&env.api_key)))
                })
                .unwrap_or_default();
            let base_url = db_match
                .map(|record| Value::String(record.base_url.clone()))
                .filter(js_truthy)
                .or_else(|| {
                    cookie_match
                        .and_then(|entry| entry.get("baseUrl"))
                        .filter(|value| js_truthy(value))
                        .cloned()
                })
                .or_else(|| env_match.as_ref().map(|env| Value::String(env.base_url.clone())))
                .unwrap_or_else(|| Value::String(meta.default_base_url.to_owned()));
            let default_model = db_match
                .map(|record| Value::String(record.default_model.clone()))
                .filter(js_truthy)
                .or_else(|| {
                    cookie_match
                        .and_then(|entry| entry.get("defaultModel"))
                        .filter(|value| js_truthy(value))
                        .cloned()
                })
                .or_else(|| {
                    env_match
                        .as_ref()
                        .map(|env| Value::String(env.model.clone()))
                })
                .unwrap_or_else(|| Value::String(meta.default_model.to_owned()));
            let is_active = db_match
                .map(|record| record.is_active)
                .unwrap_or(cookie_key.is_some() || env_match.is_some());
            let is_default = db_match.map(|record| record.is_default).unwrap_or_else(|| {
                cookie_match
                    .and_then(|entry| entry.get("isDefault"))
                    .map(js_truthy)
                    .unwrap_or(false)
            });
            let last_tested_at = db_match
                .and_then(|record| record.last_tested_at.clone())
                .map(Value::String)
                .unwrap_or(Value::Null);
            let last_test_status = db_match
                .and_then(|record| record.last_test_status.clone())
                .map(Value::String)
                .unwrap_or(Value::Null);
            let last_test_message = db_match
                .and_then(|record| record.last_test_message.clone())
                .map(Value::String)
                .unwrap_or(Value::Null);
            let last_latency_ms = db_match
                .and_then(|record| record.last_latency_ms)
                .map(Value::from)
                .unwrap_or(Value::Null);
            let last_status_code = db_match
                .and_then(|record| record.last_status_code)
                .map(Value::from)
                .unwrap_or(Value::Null);
            serde_json::json!({
                "provider": provider_id,
                "name": meta.name,
                "short_label": meta.short_label,
                "tier": meta.tier,
                "docs_hint": meta.docs_hint,
                "key_prefix_hint": meta.key_prefix_hint,
                "suggested_models": meta.suggested_models,
                "env_var": meta.env_var,
                "configured": configured,
                "source": source,
                "key_id": key_id,
                "tokens_used_today": tokens_used_today,
                "daily_token_limit": daily_token_limit,
                "rate_limited_until": Value::Null,
                "masked_key": masked_key,
                "base_url": base_url,
                "default_model": default_model,
                "detected_models": db_match.map(|record| record.detected_models.clone()).unwrap_or_default(),
                "enabled_models": db_match.map(|record| record.enabled_models.clone()).unwrap_or_default(),
                "is_active": is_active,
                "is_default": is_default,
                "last_tested_at": last_tested_at,
                "last_test_status": last_test_status,
                "last_test_message": last_test_message,
                "last_latency_ms": last_latency_ms,
                "last_status_code": last_status_code,
            })
        })
        .collect();
    serde_json::json!({
        "storage_security": {
            "http_only_cookie": true,
            "cookie_name": VAULT_COOKIE_NAME,
            "encryption": "AES-256-GCM",
            "plaintext_in_local_storage": false,
            "owner_user_id": owner_user_id,
        },
        "gemini_server_managed": is_gemini_api_configured(),
        "gemini_health": Value::Null,
        "providers": providers,
    })
}
// Executa uma leitura do domínio numa conexão READ-ONLY em tarefa bloqueante.
async fn run_models_read<T, F>(state: &AppState, op: F) -> Result<T, ModelsError>
where
    T: Send + 'static,
    F: FnOnce(&ModelsRepository) -> Result<T, ModelsError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = ModelsRepository::read_only(path)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        op(&repo)
    })
    .await
    .map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Tarefa de leitura de models falhou: {err}"
        )))
    })?
}
// Executa uma escrita do cofre sob o lease do domínio `models`.
async fn run_models_write<T, F>(state: &AppState, op: F) -> Result<T, ModelsError>
where
    T: Send + 'static,
    F: FnOnce(&VaultRepository) -> Result<T, ModelsError> + Send + 'static,
{
    let writer = state.models_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de models não configurado (CALMON_RUST_WRITES=models).",
        )
    })?;
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = VaultRepository::writable(db_path)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Tarefa de escrita de models falhou: {err}"
        )))
    })?;
    match outcome {
        Ok(value) => Ok(value),
        Err(DomainWriteError::Write(err)) => Err(ModelsError::Api(err.into_api_error("models"))),
        Err(DomainWriteError::Domain(err)) => Err(err),
    }
}
// `setDefaultProviderVaultKey(owner, keyIdOrProvider)` do vaultRepo:
// transação, limpa os demais defaults, ativa o alvo e audita.
fn set_default_provider_key(
    repo: &VaultRepository,
    owner_user_id: &str,
    key_id_or_provider: &str,
) -> Result<bool, ModelsError> {
    let Some(target) = repo
        .get_encrypted_provider_vault_record(owner_user_id, key_id_or_provider)
        .map_err(|err| ModelsError::Api(storage_error(err)))?
    else {
        return Ok(false);
    };
    let now = repo
        .now_iso()
        .map_err(|err| ModelsError::Api(storage_error(err)))?;
    let conn = repo.connection();
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|err| {
        ModelsError::Api(ApiError::internal(format!(
            "Falha ao abrir transação do cofre: {err}"
        )))
    })?;
    let outcome = (|| -> Result<(), ModelsError> {
        conn.execute(
            "UPDATE provider_vault_keys SET is_default = 0 WHERE owner_user_id = ?1",
            (owner_user_id,),
        )
        .map_err(|err| {
            ModelsError::Api(ApiError::internal(format!(
                "Falha ao limpar os defaults do cofre: {err}"
            )))
        })?;
        conn.execute(
            "UPDATE provider_vault_keys
             SET is_default = 1, is_active = 1, updated_at = ?1
             WHERE id = ?2 AND owner_user_id = ?3",
            (now.as_str(), target.key_id.as_str(), owner_user_id),
        )
        .map_err(|err| {
            ModelsError::Api(ApiError::internal(format!(
                "Falha ao definir o provedor padrão do cofre: {err}"
            )))
        })?;
        Ok(())
    })();
    match outcome {
        Ok(()) => {
            conn.execute_batch("COMMIT").map_err(|err| {
                ModelsError::Api(ApiError::internal(format!(
                    "Falha ao confirmar a transação do cofre: {err}"
                )))
            })?;
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(err);
        }
    }
    repo.append_audit_log(
        "vault.provider_key.default_set",
        Some(owner_user_id),
        &format!("{}:{}", target.provider, target.key_id),
        &format!(
            "Provedor {} definido como padrão de inferência na sessão.",
            target.provider
        ),
    )
    .map_err(|err| ModelsError::Api(storage_error(err)))?;
    Ok(true)
}
// `clearDefaultProviderVaultKey(owner)`: zera o default (sem auditoria).
fn clear_default_provider_key(
    repo: &VaultRepository,
    owner_user_id: &str,
) -> Result<(), ModelsError> {
    let now = repo
        .now_iso()
        .map_err(|err| ModelsError::Api(storage_error(err)))?;
    repo.connection()
        .execute(
            "UPDATE provider_vault_keys SET is_default = 0, updated_at = ?1 WHERE owner_user_id = ?2",
            (now.as_str(), owner_user_id),
        )
        .map_err(|err| {
            ModelsError::Api(ApiError::internal(format!(
                "Falha ao limpar o provedor padrão do cofre: {err}"
            )))
        })?;
    Ok(())
}
// Lê os metadados do cofre e monta o payload de settings + `Set-Cookie`.
fn payload_with_cookie(
    repo: &VaultRepository,
    owner_user_id: &str,
    key: &[u8; 32],
    is_https: bool,
    cookie_env: Option<&Value>,
) -> Result<(Value, String), ModelsError> {
    let cookie =
        sync_vault_cookie(repo, owner_user_id, key, is_https).map_err(vault_write_error)?;
    let records = repo
        .list_provider_vault_key_records(owner_user_id)
        .map_err(|err| ModelsError::Api(storage_error(err)))?;
    Ok((
        build_session_provider_keys_payload(owner_user_id, &records, cookie_env),
        cookie,
    ))
}
// `GET /api/v1/settings/provider-keys`.
async fn list_session_provider_keys(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, ModelsError> {
    let key = vault_key()?;
    let owner = session.username;
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let payload = run_models_read(&state, move |repo| {
        let records = repo
            .list_provider_vault_key_records(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        Ok(build_session_provider_keys_payload(
            &owner,
            &records,
            cookie_env.as_ref(),
        ))
    })
    .await?;
    Ok(Json(payload))
}
// Header `X-Calmon-Hybrid-Config` como objeto (ausente → 503, inválido → 400).
fn hybrid_config_from_headers(headers: &HeaderMap) -> Result<Map<String, Value>, ModelsError> {
    let raw = state_header(
        headers,
        HYBRID_CONFIG_HEADER,
        MAX_HYBRID_CONFIG_HEADER_BYTES,
        "invalid_hybrid_config_header",
    )
    .map_err(ModelsError::Api)?;
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ModelsError::Api(ApiError::bad_request(
            "invalid_hybrid_config_header",
            format!("Header {HYBRID_CONFIG_HEADER} deve ser um objeto JSON."),
        ))
    })?;
    match parsed {
        Value::Object(map) => Ok(map),
        Value::Null => Ok(Map::new()),
        _ => Err(ModelsError::Api(ApiError::bad_request(
            "invalid_hybrid_config_header",
            format!("Header {HYBRID_CONFIG_HEADER} deve ser um objeto JSON."),
        ))),
    }
}
// Namespace persistido da configuração híbrida (o Node mantinha em memória;
// o PUT do Rust grava aqui para a config sobreviver ao restart).
const HYBRID_CONFIG_NAMESPACE: &str = "hybrid_config";
const HYBRID_CONFIG_NAMESPACES: [&str; 2] = [HYBRID_CONFIG_NAMESPACE, "hybridConfig"];
// Configuração híbrida atual: header do proxy (quando presente) → namespace
// persistido no SQLite → defaults do boot do Express. Assim a rota funciona
// no backend Rust nativo, sem o proxy Node.
async fn load_hybrid_config_state(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Map<String, Value>, ModelsError> {
    if headers.contains_key(HYBRID_CONFIG_HEADER) {
        return hybrid_config_from_headers(headers);
    }
    if let Some(storage) = state.storage.clone() {
        for namespace in HYBRID_CONFIG_NAMESPACES {
            if let Some(Value::Object(map)) = read_app_state(&storage, namespace).await? {
                return Ok(map);
            }
        }
    }
    Ok(default_hybrid_config())
}
// `{...serverState.hybridConfig, provider_name, default_model, base_url, has_api_key}`.
fn hybrid_config_response(
    mut current: Map<String, Value>,
    default_external: Option<&ResolvedCredential>,
) -> Value {
    if let Some(credential) = default_external {
        current.insert(
            "provider_name".to_owned(),
            Value::String(credential.provider.clone()),
        );
        current.insert(
            "default_model".to_owned(),
            Value::String(credential.model.clone()),
        );
        current.insert(
            "base_url".to_owned(),
            Value::String(credential.base_url.clone()),
        );
    }
    current.insert(
        "has_api_key".to_owned(),
        Value::Bool(default_external.is_some() || is_gemini_api_configured()),
    );
    Value::Object(current)
}
// `GET /api/v1/models/hybrid-config`.
async fn get_hybrid_config(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, ModelsError> {
    let current = load_hybrid_config_state(&state, &headers).await?;
    let key = vault_key()?;
    let owner = session.username;
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let payload = run_models_read(&state, move |repo| {
        let default_db = repo
            .get_default_encrypted_provider_vault_record(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        let default_external =
            resolve_default_credential(default_db.as_ref(), cookie_env.as_ref(), &key);
        Ok(hybrid_config_response(current, default_external.as_ref()))
    })
    .await?;
    Ok(Json(payload))
}
// `POST /api/v1/models/hybrid-config` (só com `CALMON_RUST_WRITES=models`).
async fn save_hybrid_config(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let current = load_hybrid_config_state(&state, &headers).await?;
    let provider_id = normalize_provider_id(&body_string(&body, "provider_name"));
    let raw_key = js_trim(&body_string(&body, "api_key")).to_owned();
    let base_url = js_trim(&body_string(&body, "base_url")).to_owned();
    let default_model = js_trim(&body_string(&body, "default_model")).to_owned();
    let enabled = !matches!(body.get("enabled"), Some(Value::Bool(false)));
    let key = vault_key()?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let mut cookie: Option<String> = None;
    if let (Some(provider_id), false) = (provider_id, raw_key.is_empty()) {
        let meta = external_provider(provider_id).expect("provedor normalizado tem metadados");
        let normalized = validate_provider_base_url(provider_id, &base_url)
            .map_err(|detail| ModelsError::Detail(StatusCode::BAD_REQUEST, detail.to_owned()))?;
        let vault_model = if default_model.is_empty() {
            meta.default_model.to_owned()
        } else {
            default_model.clone()
        };
        let input = UpsertProviderVaultKeyInput {
            key_id: format!("session_{provider_id}"),
            owner_user_id: owner.clone(),
            provider: provider_id.to_owned(),
            label: meta.name.to_owned(),
            encrypted_api_key: Some(
                encrypt_provider_secret(&raw_key, &key)
                    .map_err(|err| ModelsError::Api(ApiError::internal(err.to_string())))?,
            ),
            masked_key: Some(mask_api_key(&raw_key)),
            base_url: normalized,
            default_model: vault_model,
            detected_models: None,
            enabled_models: None,
            is_active: enabled,
            is_default: enabled,
        };
        let owner_for_write = owner.clone();
        cookie = Some(
            run_models_write(&state, move |repo| {
                repo.upsert_provider_vault_key(&input)
                    .map_err(vault_write_error)?;
                sync_vault_cookie(repo, &owner_for_write, &key, is_https).map_err(vault_write_error)
            })
            .await?,
        );
    }
    // `has_api_key` é resolvido depois da gravação, como no Node.
    let default_external = run_models_read(&state, {
        let owner = owner.clone();
        let cookie_env = cookie_env.clone();
        move |repo| {
            let default_db = repo
                .get_default_encrypted_provider_vault_record(&owner)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            Ok(resolve_default_credential(
                default_db.as_ref(),
                cookie_env.as_ref(),
                &key,
            ))
        }
    })
    .await?;
    let mut next = current;
    let provider_name = match body.get("provider_name") {
        Some(value) if js_truthy(value) => Value::String(js_string(value)),
        _ => next.get("provider_name").cloned().unwrap_or(Value::Null),
    };
    next.insert("provider_name".to_owned(), provider_name);
    next.insert("enabled".to_owned(), Value::Bool(enabled));
    for (field, incoming) in [("base_url", &base_url), ("default_model", &default_model)] {
        if incoming.is_empty() {
            // `baseUrl || serverState.hybridConfig.base_url`: mantém o atual.
            if next.get(field).map(js_truthy).unwrap_or(false) {
                continue;
            }
        } else {
            next.insert(field.to_owned(), Value::String(incoming.clone()));
        }
    }
    let budget = match body.get("max_budget_usd") {
        Some(Value::Null) | None => next.get("max_budget_usd").cloned(),
        Some(value) => Some(match js_number(Some(value)) {
            Some(number) => serde_json::Number::from_f64(number)
                .map(Value::Number)
                .unwrap_or(Value::Null),
            // `Number(x)` NaN vira `null` no JSON.stringify.
            None => Value::Null,
        }),
    };
    match budget {
        Some(value) => {
            next.insert("max_budget_usd".to_owned(), value);
        }
        None => {
            next.remove("max_budget_usd");
        }
    }
    let payload = hybrid_config_response(next, default_external.as_ref());
    let to_persist = payload.clone();
    run_models_write(&state, move |repo| {
        save_app_state(repo, HYBRID_CONFIG_NAMESPACE, &to_persist)?;
        Ok(())
    })
    .await?;
    Ok(match cookie {
        Some(cookie) => json_with_cookie(StatusCode::OK, payload, &cookie),
        None => Json(payload).into_response(),
    })
}
// `POST /api/v1/models/hybrid-config/test`.
///
// Sonda o Ollama local, o provedor externo efetivo ou o Gemini do servidor,
// como o Node. As URLs externas vêm do cofre/cookie/ambiente; o Ollama usa o
// perfil de hardware ativo (namespace `hardware_profile` ou defaults).
async fn test_hybrid_config(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let current = load_hybrid_config_state(&state, &headers).await?;
    let provider_name = match body.get("provider_name") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => current
            .get("provider_name")
            .map(js_string)
            .unwrap_or_else(|| "undefined".to_owned()),
    }
    .to_lowercase();
    let client = probe_client().map_err(|err| {
        ApiError::internal(format!("Cliente HTTP das sondas indisponível: {err}"))
    })?;
    if provider_name.contains("ollama") {
        let base_url = match body.get("base_url") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => active_ollama_url(&state, &headers).await?,
        };
        let probe = fetch_ollama_local_models(&client, &base_url).await;
        return Ok(Json(ollama_probe_payload(&probe)));
    }
    if let Some(provider_id) =
        normalize_provider_id(&provider_name).filter(|provider| *provider != "gemini")
    {
        if external_provider(provider_id).is_some_and(|meta| meta.protocol == "web_search") {
            return Ok(Json(serde_json::json!({
                "success": false,
                "error": "Use POST /api/v1/web-search/test/:key_id para validar credenciais de pesquisa."
            })));
        }
        let key = vault_key()?;
        let owner = session.username.clone();
        let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
        let raw_key = js_trim(&body_string(&body, "api_key")).to_owned();
        let raw_url = js_trim(&body_string(&body, "base_url")).to_owned();
        let existing = run_models_read(&state, move |repo| {
            let db_record = repo
                .get_encrypted_provider_vault_record(&owner, provider_id)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            Ok(resolve_provider_credential(
                provider_id,
                db_record.as_ref(),
                cookie_env.as_ref(),
                &key,
            ))
        })
        .await?;
        let effective_key = if raw_key.is_empty() {
            existing
                .as_ref()
                .map(|credential| credential.api_key.clone())
                .unwrap_or_default()
        } else {
            raw_key
        };
        let effective_url = if raw_url.is_empty() {
            existing.map(|credential| credential.base_url)
        } else {
            Some(raw_url)
        };
        let result = test_external_provider_connection(
            &client,
            provider_id,
            &effective_key,
            effective_url.as_deref(),
            None,
        )
        .await;
        let mut payload = Map::new();
        payload.insert("success".to_owned(), Value::Bool(result.ok));
        payload.insert("latency_ms".to_owned(), Value::from(result.latency_ms));
        payload.insert(
            "models_detected".to_owned(),
            serde_json::to_value(&result.models_detected).expect("lista serializa"),
        );
        if result.ok {
            payload.insert("message".to_owned(), Value::String(result.message));
        } else {
            payload.insert("error".to_owned(), Value::String(result.message));
        }
        return Ok(Json(Value::Object(payload)));
    }
    let configured = is_gemini_api_configured();
    let mut payload = Map::new();
    payload.insert("success".to_owned(), Value::Bool(configured));
    payload.insert("latency_ms".to_owned(), Value::from(32));
    if configured {
        payload.insert(
            "message".to_owned(),
            Value::String(
                "Gemini Online pronto no servidor (credencial protegida no ambiente).".to_owned(),
            ),
        );
    } else {
        payload.insert(
            "error".to_owned(),
            Value::String("GEMINI_API_KEY não encontrada no ambiente do servidor.".to_owned()),
        );
    }
    Ok(Json(Value::Object(payload)))
}
// Payload do ramo Ollama do `/models/hybrid-config/test` (`undefined` some).
fn ollama_probe_payload(probe: &OllamaTagsProbe) -> Value {
    let mut payload = Map::new();
    payload.insert("success".to_owned(), Value::Bool(probe.reachable));
    payload.insert("latency_ms".to_owned(), Value::from(probe.latency_ms));
    if probe.reachable {
        payload.insert(
            "message".to_owned(),
            Value::String(format!(
                "Ollama conectado ({} modelos locais encontrados).",
                probe.models.len()
            )),
        );
    } else {
        payload.insert(
            "error".to_owned(),
            Value::String(format!(
                "Ollama local inacessível ({}).",
                probe.error.as_deref().unwrap_or("offline")
            )),
        );
    }
    Value::Object(payload)
}
// `getActiveHardwareProfile().ollama_url` no estado resolvido do processo.
async fn active_ollama_url(state: &AppState, headers: &HeaderMap) -> Result<String, ModelsError> {
    let Some(storage) = state.storage.clone() else {
        return Ok(DEFAULT_OLLAMA_URL.to_owned());
    };
    let header_state = hardware_state_header(headers)?;
    let persisted = read_app_state(&storage, HARDWARE_PROFILE_NAMESPACE).await?;
    let hardware = resolve_hardware_state(header_state.as_ref(), persisted.as_ref(), headers)?;
    let active = hardware
        .profiles
        .iter()
        .find(|profile| {
            profile.get("id").map(js_string).as_deref() == Some(hardware.active_profile_id.as_str())
        })
        .or_else(|| hardware.profiles.first());
    Ok(active
        .and_then(|profile| profile.get("ollama_url"))
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| DEFAULT_OLLAMA_URL.to_owned()))
}
// `PUT /api/v1/settings/provider-keys/:provider` (só sob flag).
async fn save_session_provider_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let provider_id = normalize_provider_id(&provider).ok_or_else(|| {
        ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Provedor externo não suportado. Use anthropic, openai, deepseek, groq, openrouter, xai ou custom."
                .to_owned(),
        )
    })?;
    let meta = external_provider(provider_id).expect("provedor normalizado tem metadados");
    let raw_key = js_trim(&body_string(&body, "api_key")).to_owned();
    let base_url = {
        let trimmed = js_trim(&body_string(&body, "base_url")).to_owned();
        if trimmed.is_empty() {
            meta.default_base_url.to_owned()
        } else {
            trimmed
        }
    };
    let default_model = {
        let trimmed = js_trim(&body_string(&body, "default_model")).to_owned();
        if trimmed.is_empty() {
            meta.default_model.to_owned()
        } else {
            trimmed
        }
    };
    let requested_default = body.get("is_default").map(js_truthy).unwrap_or(false);
    let label = {
        let raw = match body.get("label") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => meta.name.to_owned(),
        };
        let sliced = js_slice_range(js_trim(&raw), 0, 64);
        if sliced.is_empty() {
            meta.name.to_owned()
        } else {
            sliced
        }
    };
    let detected_models = body
        .get("detected_models")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| Value::String(js_trim(&js_list_item(item)).to_owned()))
                .collect::<Vec<_>>()
        });
    let enabled_models = body
        .get("enabled_models")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| Value::String(js_trim(&js_list_item(item)).to_owned()))
                .collect::<Vec<_>>()
        });
    let normalized_url = validate_provider_base_url(provider_id, &base_url)
        .map_err(|detail| ModelsError::Detail(StatusCode::BAD_REQUEST, detail.to_owned()))?;
    let key = vault_key()?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let key_id = format!("session_{provider_id}");
    // F2.2 do Node: smoke test curto do modelo default antes de salvar. Só
    // recusa quando o provedor declara explicitamente que o modelo não existe;
    // timeout/instabilidade viram aviso.
    let stored_model = {
        let owner = owner.clone();
        let key_id = key_id.clone();
        run_models_read(&state, move |repo| {
            Ok(repo
                .get_encrypted_provider_vault_record(&owner, &key_id)
                .map_err(|err| ModelsError::Api(storage_error(err)))?
                .map(|record| js_trim(&record.default_model).to_owned())
                .unwrap_or_default())
        })
        .await?
    };
    let mut model_probe_warning: Option<String> = None;
    let mut model_probe_evidence: Option<Value> = None;
    if meta.protocol == "openai_compatible"
        && !default_model.is_empty()
        && default_model != stored_model
    {
        let mut probe_key = raw_key.clone();
        if probe_key.is_empty() {
            let owner = owner.clone();
            let key_id = key_id.clone();
            let key_for_read = key;
            probe_key = run_models_read(&state, move |repo| {
                Ok(repo
                    .get_encrypted_provider_vault_record(&owner, &key_id)
                    .map_err(|err| ModelsError::Api(storage_error(err)))?
                    .map(|record| {
                        decrypt_provider_secret(&record.encrypted_api_key, &key_for_read)
                            .unwrap_or_default()
                    })
                    .unwrap_or_default())
            })
            .await?;
        }
        if !probe_key.is_empty() {
            let client = probe_client().map_err(|err| {
                ApiError::internal(format!("Cliente HTTP das sondas indisponível: {err}"))
            })?;
            let probe = probe_provider_model_support(
                &client,
                provider_id,
                &probe_key,
                Some(&normalized_url),
                &default_model,
                Some(5_000),
            )
            .await;
            if probe.verdict == "unsupported" {
                return Ok((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(serde_json::json!({
                        "detail": format!(
                            "O modelo \"{default_model}\" não está disponível em {}. Escolha outro modelo e salve novamente.",
                            meta.short_label
                        ),
                        "code": "model_not_supported",
                        "probe": probe.to_json(),
                    })),
                )
                    .into_response());
            }
            if probe.verdict == "supported" {
                model_probe_evidence = Some(serde_json::json!({
                    "schema_version": 1,
                    "capabilities": {
                        "text_generation": "supported",
                        "streaming": null,
                        "tools": null,
                        "structured_output": null,
                        "vision": null,
                        "audio": null
                    },
                    "probe": {
                        "kind": "minimal_chat_completion",
                        "status_code": probe.status_code,
                        "latency_ms": probe.latency_ms
                    },
                    "provider_protocol": meta.protocol,
                    "endpoint_host": url_host(&normalized_url),
                    "checked_at": probe_now_iso(),
                    "evidence_source": "live_provider_probe"
                }));
            }
            if probe.verdict == "unknown" {
                model_probe_warning = Some(format!(
                    "Não foi possível confirmar o modelo \"{default_model}\" agora ({}). A chave foi salva; valide novamente em Testar conexão.",
                    probe.message
                ));
            }
        }
    }
    let owner_for_write = owner.clone();
    let evidence_provider = provider_id.to_owned();
    let evidence_key_id = key_id.clone();
    let evidence_model = default_model.clone();
    let (mut payload, cookie) = run_models_write(&state, move |repo| {
        let existing = repo
            .get_encrypted_provider_vault_record(&owner_for_write, &key_id)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        if raw_key.is_empty() && existing.is_none() {
            return Err(ModelsError::Detail(
                StatusCode::BAD_REQUEST,
                format!("Informe a chave de API do provedor {}.", meta.short_label),
            ));
        }
        let (encrypted, masked) = if raw_key.is_empty() {
            (None, None)
        } else {
            (
                Some(
                    encrypt_provider_secret(&raw_key, &key)
                        .map_err(|err| ModelsError::Api(ApiError::internal(err.to_string())))?,
                ),
                Some(mask_api_key(&raw_key)),
            )
        };
        let effective_default = requested_default
            || existing
                .as_ref()
                .map(|record| record.is_default)
                .unwrap_or(false);
        let input = UpsertProviderVaultKeyInput {
            key_id: key_id.clone(),
            owner_user_id: owner_for_write.clone(),
            provider: provider_id.to_owned(),
            label,
            encrypted_api_key: encrypted,
            masked_key: masked,
            base_url: normalized_url,
            default_model,
            detected_models,
            enabled_models,
            is_active: true,
            is_default: effective_default,
        };
        repo.upsert_provider_vault_key(&input)
            .map_err(vault_write_error)?;
        if let Some(evidence) = model_probe_evidence.as_ref() {
            repo.record_provider_model_capability_evidence(
                &owner_for_write,
                &evidence_key_id,
                &evidence_provider,
                &evidence_model,
                evidence,
            )
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        }
        payload_with_cookie(repo, &owner_for_write, &key, is_https, cookie_env.as_ref())
    })
    .await?;
    if let Some(warning) = model_probe_warning {
        if let Some(map) = payload.as_object_mut() {
            map.insert("model_probe_warning".to_owned(), Value::String(warning));
        }
    }
    Ok(json_with_cookie(StatusCode::OK, payload, &cookie))
}
// Lista do Express: `String(m || '').trim()` por item.
fn js_list_item(value: &Value) -> String {
    if js_truthy(value) {
        js_string(value)
    } else {
        String::new()
    }
}
// `POST /api/v1/settings/provider-keys/:provider/test`.
///
// Sonda `{base}/models` de verdade (reqwest) e grava o resultado no cofre
// quando o processo tem o lease de escrita; sem writer a resposta sai igual,
// mas o último teste não é persistido (diferença declarada).
async fn test_session_provider_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ModelsError> {
    let Json(body) = body.map_err(|_| ModelsError::InvalidJson)?;
    let provider_id = normalize_provider_id(&provider).ok_or_else(|| {
        ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Provedor externo não suportado.".to_owned(),
        )
    })?;
    if external_provider(provider_id).is_some_and(|meta| meta.protocol == "web_search") {
        return Ok(Json(serde_json::json!({
            "success": false,
            "error": "Use POST /api/v1/web-search/test/:key_id para validar credenciais de pesquisa."
        })).into_response());
    }
    let raw_key = js_trim(&body_string(&body, "api_key")).to_owned();
    let base_url = js_trim(&body_string(&body, "base_url")).to_owned();
    let key = vault_key()?;
    let owner = session.username.clone();
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let (effective_key, effective_url) = run_models_read(&state, {
        let owner = owner.clone();
        let cookie_env = cookie_env.clone();
        move |repo| {
            let db_record = repo
                .get_encrypted_provider_vault_record(&owner, provider_id)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            let existing = resolve_provider_credential(
                provider_id,
                db_record.as_ref(),
                cookie_env.as_ref(),
                &key,
            );
            let effective_key = if raw_key.is_empty() {
                existing
                    .as_ref()
                    .map(|credential| credential.api_key.clone())
                    .unwrap_or_default()
            } else {
                raw_key.clone()
            };
            let effective_url = if base_url.is_empty() {
                existing
                    .as_ref()
                    .map(|credential| credential.base_url.clone())
            } else {
                Some(base_url.clone())
            };
            Ok((effective_key, effective_url))
        }
    })
    .await?;
    let client = probe_client().map_err(|err| {
        ApiError::internal(format!("Cliente HTTP das sondas indisponível: {err}"))
    })?;
    let result = test_external_provider_connection(
        &client,
        provider_id,
        &effective_key,
        effective_url.as_deref(),
        None,
    )
    .await;
    let state_payload = persist_probe_results(
        &state,
        &owner,
        vec![(provider_id.to_owned(), result.clone())],
        cookie_env,
    )
    .await?;
    let mut merged = match result.to_json() {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    merged.insert("state".to_owned(), state_payload);
    let status = if result.ok {
        StatusCode::OK
    } else {
        StatusCode::BAD_REQUEST
    };
    Ok((status, Json(Value::Object(merged))).into_response())
}
// Grava os resultados das sondas no cofre sob o lease `models` (quando ele
// existe) e devolve o payload de settings já atualizado, como o Node faz
// antes de responder.
async fn persist_probe_results(
    state: &AppState,
    owner: &str,
    results: Vec<(String, ProviderTestResult)>,
    cookie_env: Option<Value>,
) -> Result<Value, ModelsError> {
    let owner = owner.to_owned();
    if state.models_writer.is_some() && !results.is_empty() {
        return run_models_write(state, move |repo| {
            for (provider, result) in &results {
                let key_id = format!("session_{provider}");
                let exists = repo
                    .get_encrypted_provider_vault_record(&owner, &key_id)
                    .map_err(|err| ModelsError::Api(storage_error(err)))?
                    .is_some();
                if !exists {
                    continue;
                }
                repo.record_provider_vault_test_result(
                    &owner,
                    &key_id,
                    if result.ok { "ok" } else { "error" },
                    &result.message,
                    Some(result.latency_ms as f64),
                    Some(result.status_code as f64),
                    Some(&result.models_detected),
                )
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            }
            let records = repo
                .list_provider_vault_key_records(&owner)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            Ok(build_session_provider_keys_payload(
                &owner,
                &records,
                cookie_env.as_ref(),
            ))
        })
        .await;
    }
    run_models_read(state, move |repo| {
        let records = repo
            .list_provider_vault_key_records(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        Ok(build_session_provider_keys_payload(
            &owner,
            &records,
            cookie_env.as_ref(),
        ))
    })
    .await
}
// `POST /api/v1/settings/provider-keys/health`.
///
// Sonda em paralelo cada provedor configurado (e o Gemini quando a chave do
// servidor existe), grava os resultados no cofre sob lease e devolve o mesmo
// envelope do Node. Provedor configurado cujo segredo não decifra é sondado
// sem chave: o resultado é o 400 determinístico do Node, sem rede.
async fn provider_keys_health(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, ModelsError> {
    let key = vault_key()?;
    let owner = session.username.clone();
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let checked_at = probe_now_iso();
    let probes = run_models_read(&state, {
        let owner = owner.clone();
        let cookie_env = cookie_env.clone();
        move |repo| {
            let records = repo
                .list_provider_vault_key_records(&owner)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            let payload =
                build_session_provider_keys_payload(&owner, &records, cookie_env.as_ref());
            let mut probes = Vec::new();
            for item in payload
                .get("providers")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
            {
                if !item.get("configured").map(js_truthy).unwrap_or(false) {
                    continue;
                }
                let provider = item.get("provider").map(js_string).unwrap_or_default();
                let provider_id = normalize_provider_id(&provider);
                if provider_id
                    .and_then(external_provider)
                    .is_some_and(|meta| meta.protocol != "openai_compatible")
                {
                    continue;
                }
                let db_record = match provider_id {
                    Some(provider_id) => repo
                        .get_encrypted_provider_vault_record(&owner, provider_id)
                        .map_err(|err| ModelsError::Api(storage_error(err)))?,
                    None => None,
                };
                let credential = provider_id.and_then(|provider_id| {
                    resolve_provider_credential(
                        provider_id,
                        db_record.as_ref(),
                        cookie_env.as_ref(),
                        &key,
                    )
                });
                let api_key = credential
                    .as_ref()
                    .map(|credential| credential.api_key.clone())
                    .unwrap_or_default();
                let base_url = credential
                    .as_ref()
                    .map(|credential| credential.base_url.clone())
                    .or_else(|| item.get("base_url").map(js_string))
                    .unwrap_or_default();
                probes.push((provider, api_key, base_url));
            }
            Ok(probes)
        }
    })
    .await?;
    let client = probe_client().map_err(|err| {
        ApiError::internal(format!("Cliente HTTP das sondas indisponível: {err}"))
    })?;
    let external =
        futures_util::future::join_all(probes.into_iter().map(|(provider, api_key, base_url)| {
            let client = client.clone();
            async move {
                let result = test_external_provider_connection(
                    &client,
                    &provider,
                    &api_key,
                    Some(&base_url),
                    Some(6_500),
                )
                .await;
                (provider, result)
            }
        }))
        .await;
    let gemini_health = if is_gemini_api_configured() {
        let api_key = std::env::var("GEMINI_API_KEY").unwrap_or_default();
        test_gemini_server_connection(&client, &api_key, GEMINI_BASE_URL, 6_500).await
    } else {
        Value::Null
    };
    let results: Vec<Value> = external
        .iter()
        .map(|(provider, result)| {
            serde_json::json!({
                "provider": provider,
                "ok": result.ok,
                "status_code": result.status_code,
                "latency_ms": result.latency_ms,
                "endpoint_host": result.endpoint_host,
                "models_detected": result.models_detected,
                "message": result.message,
                "checked_at": probe_now_iso(),
            })
        })
        .collect();
    let state_payload = persist_probe_results(&state, &owner, external, cookie_env).await?;
    Ok(Json(serde_json::json!({
        "checked_at": checked_at,
        "gemini_health": gemini_health,
        "results": results,
        "state": state_payload,
    })))
}
// `POST /api/v1/settings/provider-keys/:provider/default` (só sob flag).
async fn set_session_provider_default(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ModelsError> {
    let raw_provider = provider.to_lowercase();
    let key = vault_key()?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let clearing = raw_provider == "none" || raw_provider == "gemini";
    let provider_id = if clearing {
        None
    } else {
        Some(normalize_provider_id(&raw_provider).ok_or_else(|| {
            ModelsError::Detail(StatusCode::BAD_REQUEST, "Provedor inválido.".to_owned())
        })?)
    };
    let owner_for_write = owner.clone();
    let (payload, cookie) = run_models_write(&state, move |repo| {
        if let Some(provider_id) = provider_id {
            let updated = set_default_provider_key(repo, &owner_for_write, provider_id)?;
            if !updated {
                return Err(ModelsError::Detail(
                    StatusCode::NOT_FOUND,
                    "Salve uma chave de API para este provedor antes de ativá-lo como padrão."
                        .to_owned(),
                ));
            }
        } else {
            clear_default_provider_key(repo, &owner_for_write)?;
        }
        payload_with_cookie(repo, &owner_for_write, &key, is_https, cookie_env.as_ref())
    })
    .await?;
    Ok(json_with_cookie(StatusCode::OK, payload, &cookie))
}
// `DELETE /api/v1/settings/provider-keys/:provider` (só sob flag).
async fn delete_session_provider_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ModelsError> {
    let provider_id = normalize_provider_id(&provider).ok_or_else(|| {
        ModelsError::Detail(StatusCode::BAD_REQUEST, "Provedor inválido.".to_owned())
    })?;
    let key = vault_key()?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let owner_for_write = owner.clone();
    let (payload, cookie) = run_models_write(&state, move |repo| {
        repo.delete_provider_vault_key(&owner_for_write, provider_id)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        payload_with_cookie(repo, &owner_for_write, &key, is_https, cookie_env.as_ref())
    })
    .await?;
    Ok(json_with_cookie(StatusCode::OK, payload, &cookie))
}
// `POST /api/v1/models/vault/:keyId/default` (só sob flag).
async fn set_vault_key_default(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(key_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ModelsError> {
    let key = vault_key()?;
    let owner = session.username.clone();
    let is_https = is_https_request(&headers);
    let owner_for_write = owner.clone();
    let cookie = run_models_write(&state, move |repo| {
        let updated = set_default_provider_key(repo, &owner_for_write, &key_id)?;
        if !updated {
            return Err(ModelsError::Detail(
                StatusCode::NOT_FOUND,
                "Credencial não encontrada neste cofre de sessão.".to_owned(),
            ));
        }
        sync_vault_cookie(repo, &owner_for_write, &key, is_https).map_err(vault_write_error)
    })
    .await?;
    Ok(json_with_cookie(
        StatusCode::OK,
        serde_json::json!({ "status": "updated" }),
        &cookie,
    ))
}
// `POST /api/v1/models/vault/:keyId/test`.
///
// Sonda o provedor com a chave decifrada do cofre e, se a conexão responder,
// executa uma completion mínima do modelo padrão. Resultados de capacidade e
// métricas do teste são gravados no cofre sob lease quando o processo escreve.
async fn test_vault_key(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(key_id): Path<String>,
) -> Result<Response, ModelsError> {
    let key = vault_key()?;
    let owner = session.username.clone();
    let (provider, record_key_id, plain_key, base_url, default_model) = run_models_read(&state, {
        let owner = owner.clone();
        let key_id = key_id.clone();
        move |repo| {
            let record = repo
                .get_encrypted_provider_vault_record(&owner, &key_id)
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            let Some(record) = record else {
                return Err(ModelsError::StatusError(
                    StatusCode::NOT_FOUND,
                    "Credencial não encontrada no cofre da sessão.".to_owned(),
                ));
            };
            let Some(provider_id) = normalize_provider_id(&record.provider) else {
                return Err(ModelsError::StatusError(
                    StatusCode::BAD_REQUEST,
                    "Provedor não suportado para verificação.".to_owned(),
                ));
            };
            let Ok(plain_key) = decrypt_provider_secret(&record.encrypted_api_key, &key) else {
                return Err(ModelsError::StatusError(
                    StatusCode::BAD_REQUEST,
                    "A chave criptografada precisará ser reinserida após rotação da chave mestra."
                        .to_owned(),
                ));
            };
            Ok((
                provider_id.to_owned(),
                record.key_id,
                plain_key,
                record.base_url,
                record.default_model,
            ))
        }
    })
    .await?;
    if external_provider(&provider).is_some_and(|meta| meta.protocol == "web_search") {
        return Ok(Json(serde_json::json!({
            "success": false,
            "error": "Use POST /api/v1/web-search/test/:key_id para validar credenciais de pesquisa."
        })).into_response());
    }
    let client = probe_client().map_err(|err| {
        ApiError::internal(format!("Cliente HTTP das sondas indisponível: {err}"))
    })?;
    let result =
        test_external_provider_connection(&client, &provider, &plain_key, Some(&base_url), None)
            .await;
    let model_evidence = if result.ok && !default_model.trim().is_empty() {
        let probe = probe_provider_model_support(
            &client,
            &provider,
            &plain_key,
            Some(&base_url),
            &default_model,
            Some(5_000),
        )
        .await;
        let streaming_probe = if probe.verdict == "supported" {
            Some(
                probe_provider_streaming_support(
                    &client,
                    &provider,
                    &plain_key,
                    Some(&base_url),
                    &default_model,
                    Some(5_000),
                )
                .await,
            )
        } else {
            None
        };
        let tools_probe = if probe.verdict == "supported" {
            Some(
                probe_provider_tools_support(
                    &client,
                    &provider,
                    &plain_key,
                    Some(&base_url),
                    &default_model,
                    Some(5_000),
                )
                .await,
            )
        } else {
            None
        };
        let structured_probe = if probe.verdict == "supported" {
            Some(
                probe_provider_structured_output_support(
                    &client,
                    &provider,
                    &plain_key,
                    Some(&base_url),
                    &default_model,
                    Some(5_000),
                )
                .await,
            )
        } else {
            None
        };
        let vision_probe = if probe.verdict == "supported" {
            Some(
                probe_provider_vision_support(
                    &client,
                    &provider,
                    &plain_key,
                    Some(&base_url),
                    &default_model,
                    Some(5_000),
                )
                .await,
            )
        } else {
            None
        };
        let meta = external_provider(&provider);
        Some((
            default_model.clone(),
            serde_json::json!({
                "schema_version": 1,
                "capabilities": {
                    "text_generation": probe.verdict,
                    "streaming": streaming_probe.as_ref().map(|value| value.verdict),
                    "tools": tools_probe.as_ref().map(|value| value.verdict),
                    "structured_output": structured_probe.as_ref().map(|value| value.verdict),
                    "vision": vision_probe.as_ref().map(|value| value.verdict),
                    "audio": null
                },
                "probe": {
                    "kind": "minimal_chat_completion",
                    "status_code": probe.status_code,
                    "latency_ms": probe.latency_ms
                },
                "probes": {
                    "streaming": streaming_probe.as_ref().map(|value| serde_json::json!({
                        "kind": "sse_first_chunk",
                        "status_code": value.status_code,
                        "latency_ms": value.latency_ms
                    })),
                    "tools": tools_probe.as_ref().map(|value| serde_json::json!({
                        "kind": "forced_function_call",
                        "status_code": value.status_code,
                        "latency_ms": value.latency_ms
                    })),
                    "structured_output": structured_probe.as_ref().map(|value| serde_json::json!({
                        "kind": "strict_json_schema",
                        "status_code": value.status_code,
                        "latency_ms": value.latency_ms
                    })),
                    "vision": vision_probe.as_ref().map(|value| serde_json::json!({
                        "kind": "inline_synthetic_png",
                        "status_code": value.status_code,
                        "latency_ms": value.latency_ms
                    }))
                },
                "provider_protocol": meta.map(|value| value.protocol).unwrap_or("unknown"),
                "endpoint_host": url_host(&base_url),
                "checked_at": probe_now_iso(),
                "evidence_source": "explicit_connection_test"
            }),
        ))
    } else {
        None
    };
    // Registra status, latência e modelos detectados; a evidência do modelo é separada.
    if state.models_writer.is_some() {
        let owner_for_write = owner.clone();
        let message = result.message.clone();
        let status = if result.ok { "ok" } else { "error" };
        let persist_result = result.clone();
        let persist_evidence = model_evidence.clone();
        let persist_provider = provider.clone();
        let persist_key_id = record_key_id.clone();
        run_models_write(&state, move |repo| {
            repo.record_provider_vault_test_result(
                &owner_for_write,
                &persist_key_id,
                status,
                &message,
                Some(persist_result.latency_ms as f64),
                Some(persist_result.status_code as f64),
                Some(&persist_result.models_detected),
            )
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
            if let Some((model, evidence)) = persist_evidence.as_ref() {
                repo.record_provider_model_capability_evidence(
                    &owner_for_write,
                    &persist_key_id,
                    &persist_provider,
                    model,
                    evidence,
                )
                .map_err(|err| ModelsError::Api(storage_error(err)))?;
            }
            Ok(())
        })
        .await?;
    }
    if !result.ok {
        return Ok((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "status": "error",
                "detail": result.message,
                "latency_ms": result.latency_ms,
                "code": "api_error",
            })),
        )
            .into_response());
    }
    Ok(Json(serde_json::json!({
        "status": "ok",
        "message": result.message,
        "latency_ms": result.latency_ms,
        "models_detected": result.models_detected,
        "capability_probe": model_evidence.as_ref().map(|(model, evidence)| serde_json::json!({
            "model": model,
            "capabilities": evidence.get("capabilities"),
            "probes": evidence.get("probes")
        }))
    }))
    .into_response())
}
// `GET /api/v1/models`: inventário consolidado dos modelos locais (Ollama) e
// online (cofre/ambiente/Gemini), como `buildModelsInventoryPayload`.
///
// O estado do Node chega pelos mesmos headers do hardware (`X-Calmon-Hardware-
// State`) e da configuração híbrida (`X-Calmon-Hybrid-Config`, opcional: sem
// ele valem os defaults do boot do Express). O probe do Ollama é local e só
// roda quando `ollama_connected` é verdadeiro, como no Node.
async fn models_inventory(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, ModelsError> {
    let key = vault_key()?;
    let owner = session.username.clone();
    let cookie_env = read_vault_cookie_envelope(&headers, &owner, &key);
    let hybrid = match headers.get(HYBRID_CONFIG_HEADER) {
        Some(_) => hybrid_config_from_headers(&headers)?,
        None => default_hybrid_config(),
    };
    let storage = hardware_storage(&state)?;
    let header_state = hardware_state_header(&headers)?;
    let persisted = read_app_state(&storage, HARDWARE_PROFILE_NAMESPACE).await?;
    drop(storage);
    let hardware = resolve_hardware_state(header_state.as_ref(), persisted.as_ref(), &headers)?;
    let ollama_connected = hardware
        .connectivity
        .get("ollama_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let gemini_connected = hardware
        .connectivity
        .get("gemini_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let ollama_url = active_profile_ollama_url(&hardware);
    let provider_state = run_models_read(&state, move |repo| {
        let records = repo
            .list_provider_vault_key_records(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        Ok(build_session_provider_keys_payload(
            &owner,
            &records,
            cookie_env.as_ref(),
        ))
    })
    .await?;
    let ollama_probe = if ollama_connected {
        let client = probe_client().map_err(|err| {
            ApiError::internal(format!("Cliente HTTP das sondas indisponível: {err}"))
        })?;
        fetch_ollama_local_models(&client, &ollama_url).await
    } else {
        OllamaTagsProbe::default()
    };
    let real_local_models = if ollama_probe.reachable {
        ollama_probe.models.clone()
    } else {
        Vec::new()
    };
    let mut online_models: Vec<Value> = Vec::new();
    if gemini_connected && is_gemini_api_configured() {
        for (name, provider, role) in [
            (
                "gemini-4-hydrogen",
                "Gemini Online · Web",
                "Híbrido + Pesquisa Web",
            ),
            (
                "gemini-3.1-flash-lite",
                "Gemini Online · Rápido",
                "Respostas Instantâneas",
            ),
        ] {
            online_models.push(serde_json::json!({
                "name": name,
                "provider": provider,
                "role": role,
                "capabilities": resolve_model_capabilities(Some(name)),
            }));
        }
    }
    let providers = provider_state
        .get("providers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for item in &providers {
        if !item.get("configured").map(js_truthy).unwrap_or(false) {
            continue;
        }
        let selected_models: Vec<String> =
            match item.get("enabled_models").and_then(Value::as_array) {
                Some(enabled) if !enabled.is_empty() => enabled.iter().map(js_list_item).collect(),
                _ => {
                    let mut list: Vec<String> = Vec::new();
                    if let Some(default_model) =
                        item.get("default_model").filter(|value| js_truthy(value))
                    {
                        list.push(js_string(default_model));
                    }
                    if let Some(detected) = item.get("detected_models").and_then(Value::as_array) {
                        for value in detected {
                            let candidate = js_trim(&js_list_item(value)).to_owned();
                            if !candidate.is_empty()
                                && is_chat_capable_model(&candidate)
                                && !list
                                    .iter()
                                    .any(|model| model.eq_ignore_ascii_case(&candidate))
                            {
                                list.push(candidate);
                            }
                        }
                    }
                    list
                }
            };
        let clean_selected: Vec<String> = selected_models
            .into_iter()
            .map(|model| js_trim(&model).to_owned())
            .filter(|model| !model.is_empty())
            .collect();
        let visible: Vec<String> = clean_selected
            .iter()
            .filter(|model| !is_deprecated_model_name(model))
            .cloned()
            .collect();
        let models_to_expose = if visible.is_empty() {
            clean_selected
        } else {
            visible
        };
        let mut seen: Vec<String> = Vec::new();
        for clean in models_to_expose {
            if seen.contains(&clean) {
                continue;
            }
            seen.push(clean.clone());
            let name = item.get("name").map(js_string).unwrap_or_default();
            let is_default = item.get("is_default").map(js_truthy).unwrap_or(false);
            let default_model = item.get("default_model").map(js_string).unwrap_or_default();
            let suffix = if is_default && clean == default_model {
                " · Padrão"
            } else {
                ""
            };
            let role = if item.get("source").map(js_string).as_deref() == Some("env") {
                "Variável de Ambiente"
            } else {
                "Cofre Protegido da Sessão"
            };
            online_models.push(serde_json::json!({
                "name": clean,
                "provider": format!("{name}{suffix}"),
                "role": role,
                "capabilities": resolve_model_capabilities(Some(&clean)),
            }));
        }
    }
    let default_external = providers
        .iter()
        .find(|item| {
            item.get("configured").map(js_truthy).unwrap_or(false)
                && item.get("is_default").map(js_truthy).unwrap_or(false)
        })
        .cloned();
    let default_external_model = default_external
        .as_ref()
        .and_then(|item| item.get("default_model"))
        .map(js_string)
        .map(|model| js_trim(&model).to_owned())
        .unwrap_or_default();
    let first_visible_external_model = default_external.as_ref().and_then(|item| {
        item.get("enabled_models")
            .and_then(Value::as_array)
            .and_then(|enabled| {
                enabled
                    .iter()
                    .map(js_list_item)
                    .map(|model| js_trim(&model).to_owned())
                    .find(|model| !model.is_empty() && !is_deprecated_model_name(model))
            })
    });
    let resolved_active_model = if default_external.is_some() {
        if is_deprecated_model_name(&default_external_model)
            && first_visible_external_model.is_some()
        {
            first_visible_external_model.clone().unwrap_or_default()
        } else if !default_external_model.is_empty() {
            default_external_model.clone()
        } else {
            first_visible_external_model
                .clone()
                .unwrap_or_else(|| "auto".to_owned())
        }
    } else if is_gemini_api_configured() {
        "gemini-4-hydrogen".to_owned()
    } else {
        real_local_models
            .first()
            .map(|model| model.name.clone())
            .unwrap_or_else(|| hybrid_default_model(&hybrid))
    };
    let local_models: Vec<Value> = real_local_models
        .iter()
        .map(|model| {
            serde_json::json!({
                "name": model.name.as_str(),
                "size_gb": calmon_contracts::JsNumber(size_in_gb(model.size)),
                "quantization": "Local",
                "family": if model.family.is_empty() { "ollama" } else { model.family.as_str() },
                "status": "online",
            })
        })
        .collect();
    let hybrid_gateway = serde_json::json!({
        "enabled": gemini_connected || default_external.is_some(),
        "provider": default_external
            .as_ref()
            .and_then(|item| item.get("name"))
            .map(js_string)
            .unwrap_or_else(|| "Gemini Online".to_owned()),
        "model": resolved_active_model.clone(),
        "current_spend_usd": hybrid.get("current_spend_usd").cloned().unwrap_or(Value::Null),
        "max_budget_usd": hybrid.get("max_budget_usd").cloned().unwrap_or(Value::Null),
    });
    Ok(Json(serde_json::json!({
        "runtime": if ollama_connected && ollama_probe.reachable { "hybrid" } else { "online" },
        "status": "online",
        "active_model": resolved_active_model,
        "hybrid_gateway": hybrid_gateway,
        "online_models": online_models,
        "local_models": local_models,
        "models": real_local_models.iter().map(OllamaLocalModel::to_json).collect::<Vec<_>>(),
        "ollama_reachable": ollama_probe.reachable,
    })))
}
// `serverState.hybridConfig` do boot do Express (usado sem o header interno).
fn default_hybrid_config() -> Map<String, Value> {
    let mut config = Map::new();
    config.insert(
        "provider_name".to_owned(),
        Value::String("gemini".to_owned()),
    );
    config.insert("enabled".to_owned(), Value::Bool(true));
    config.insert(
        "base_url".to_owned(),
        Value::String(DEFAULT_OLLAMA_URL.to_owned()),
    );
    config.insert(
        "default_model".to_owned(),
        Value::String("gemini-4-hydrogen".to_owned()),
    );
    config.insert("max_budget_usd".to_owned(), Value::from(25));
    config.insert("current_spend_usd".to_owned(), Value::from(0.42));
    config.insert(
        "has_api_key".to_owned(),
        Value::Bool(is_gemini_api_configured()),
    );
    config
}
// `hybridConfig.default_model` como string (default do boot quando ausente).
fn hybrid_default_model(hybrid: &Map<String, Value>) -> String {
    hybrid
        .get("default_model")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| "gemini-4-hydrogen".to_owned())
}
// `getActiveHardwareProfile().ollama_url` no estado já resolvido.
fn active_profile_ollama_url(hardware: &HardwareState) -> String {
    hardware
        .profiles
        .iter()
        .find(|profile| {
            profile.get("id").map(js_string).as_deref() == Some(hardware.active_profile_id.as_str())
        })
        .or_else(|| hardware.profiles.first())
        .and_then(|profile| profile.get("ollama_url"))
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| DEFAULT_OLLAMA_URL.to_owned())
}
// `Number(((size || 0) / 1e9).toFixed(1))`.
fn size_in_gb(size: f64) -> f64 {
    let value = if size.is_finite() { size } else { 0.0 };
    format!("{:.1}", value / 1e9).parse::<f64>().unwrap_or(0.0)
}
// `resolveModelCapabilities` de `modelCapabilities.ts`.
pub fn resolve_model_capabilities(model_name: Option<&str>) -> Vec<&'static str> {
    fn compiled(
        slot: &'static std::sync::OnceLock<regex::Regex>,
        pattern: &str,
    ) -> &'static regex::Regex {
        slot.get_or_init(|| regex::Regex::new(pattern).expect("regex de capacidades compila"))
    }
    static IMAGE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static VIDEO: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static EMBEDDING: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let model = js_trim(model_name.unwrap_or("")).to_lowercase();
    if model.is_empty() {
        return vec!["text"];
    }
    if compiled(
        &EMBEDDING,
        r"(?i)(embed|embedding|bge-|e5-|gte-|text-embedding)",
    )
    .is_match(&model)
    {
        return vec!["embedding"];
    }
    if compiled(
        &VIDEO,
        r"(?i)(\bveo\b|\bsora\b|kling|runway|luma|\bray-?[12]\b|pika|hailuo|seedance|cogvideo|\bwan2|cosmos|gemini-omni|video)",
    )
    .is_match(&model)
    {
        return vec!["video"];
    }
    if compiled(
        &IMAGE,
        r"(?i)(dall-?e|gpt-image|flux|stable-diffusion|sdxl|\bsd3\b|imagen|nano-banana|seedream|seededit|ideogram|recraft|kolors|cogview|glm-image|qwen-image|playground-v|midjourney|photon|gemini-[a-z0-9.-]*-image)",
    )
    .is_match(&model)
    {
        return vec!["image"];
    }
    vec!["text"]
}
// `isDeprecatedModelName` de `modelCapabilities.ts` (4 padrões do Node).
pub fn is_deprecated_model_name(model_name: &str) -> bool {
    static DEPRECATED: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let model = js_trim(model_name);
    if model.is_empty() {
        return false;
    }
    DEPRECATED
        .get_or_init(|| {
            regex::Regex::new(
                r"(?i)^(?:meta/llama-3\.1-(?:8b|70b|405b)-instruct(?:-v1)?|nvidia/minimaxai/minimax-m3\.1-flash|nvidia/meta/llama-3\.1-(?:8b|70b|405b)-instruct)$",
            )
            .expect("regex de modelos aposentados compila")
        })
        .is_match(model)
}
fn storage_error(err: StorageError) -> ApiError {
    tracing::warn!(error = %err, "falha ao consultar o domínio models no SQLite");
    ApiError::internal("Falha ao consultar as credenciais do cofre.")
}
// ---------------------------------------------------------------------------
// Arena (`POST /models/arena`).
// O Node roda cada lado com `runHybridInference` (Gemini/Ollama/externo) e
// resolve a credencial pelo cofre/cookie/env. O runtime Rust é um provedor
// OpenAI-compatible injetado: quando a credencial externa do modelo existe (e o
// Node a usaria), o lado fala direto com ela pelo mesmo protocolo; nos demais
// casos usa o runtime, que substitui Gemini/Ollama. A Anthropic nativa fica no
// Express (o cliente Rust só fala o protocolo OpenAI-compatible).
// ---------------------------------------------------------------------------
// Instrução de sistema do Node (`systemInstruction` + sufixo do ecossistema).
fn arena_system_prompt() -> String {
    const ARENA_INSTRUCTION: &str = "Você está em um comparativo lado a lado (Modo Arena). Entregue sua melhor resposta clara, precisa e objetiva em português.";
    format!(
        "{ARENA_INSTRUCTION}\n\nVocê atua dentro do ecossistema Calmon IA AI Hub como Calmon IA. \
         Responda em português do Brasil claro, objetivo, estruturado em Markdown limpo \
         quando útil e sem expor detalhes técnicos internos desnecessários."
    )
}
// `String(body?.[field] || default).trim()`.
fn arena_model(body: &Value, field: &str, default: &str) -> String {
    let raw = match body.get(field) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => default.to_owned(),
    };
    js_trim(&raw).to_owned()
}
// Credencial de ambiente: a do provedor inferido do modelo ou a primeira.
fn resolve_env_credential(requested: &str) -> Option<ResolvedCredential> {
    let from = |provider: &str| {
        external_provider(provider).filter(|meta| meta.protocol == "openai_compatible")?;
        get_env_provider_credential(provider).map(|env| ResolvedCredential {
            provider: provider.to_owned(),
            api_key: env.api_key,
            base_url: env.base_url,
            model: env.model,
        })
    };
    if let Some(provider) = infer_external_provider_from_model(requested) {
        if let Some(credential) = from(provider) {
            return Some(credential);
        }
    }
    EXTERNAL_PROVIDER_IDS
        .iter()
        .find_map(|provider| from(provider))
}
// Credenciais dos dois lados na precedência do `resolveExternalCredentialForRequest`.
///
// Sem chave mestra ou SQLite só as variáveis de ambiente entram (o cofre e o
// cookie selado ficam ilegíveis, como um registro que não decifra no Node).
async fn resolve_arena_credentials(
    state: &AppState,
    headers: &HeaderMap,
    owner: &str,
    model_a: &str,
    model_b: &str,
) -> (Option<ResolvedCredential>, Option<ResolvedCredential>) {
    let key = vault_key().ok();
    let cookie_env = key.and_then(|key| read_vault_cookie_envelope(headers, owner, &key));
    let Some(key) = key else {
        return (
            resolve_env_credential(model_a),
            resolve_env_credential(model_b),
        );
    };
    if state.storage.is_none() {
        return (
            resolve_env_credential(model_a),
            resolve_env_credential(model_b),
        );
    }
    let owner = owner.to_owned();
    let (read_a, read_b) = (model_a.to_owned(), model_b.to_owned());
    let read = run_models_read(state, move |repo| {
        let records = repo
            .list_provider_vault_key_records(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        let default_db = repo
            .get_default_encrypted_provider_vault_record(&owner)
            .map_err(|err| ModelsError::Api(storage_error(err)))?;
        let resolve = |requested: &str| -> Result<Option<ResolvedCredential>, ModelsError> {
            let inferred = infer_external_provider_from_model(requested);
            if let Some(provider) = inferred {
                let db_record = repo
                    .get_encrypted_provider_vault_record(&owner, provider)
                    .map_err(|err| ModelsError::Api(storage_error(err)))?;
                if let Some(credential) = resolve_provider_credential(
                    provider,
                    db_record.as_ref(),
                    cookie_env.as_ref(),
                    &key,
                ) {
                    return Ok(Some(credential));
                }
            }
            let clean = js_trim(requested).to_lowercase();
            if !clean.is_empty() {
                // `selectLeastUsedKeyCandidate` depende das cotas em memória do
                // Node: aqui vale a primeira chave na ordem do cofre
                // (`is_default DESC, updated_at DESC`).
                let chosen = records.iter().find(|record| {
                    normalize_provider_id(&record.provider)
                        .and_then(external_provider)
                        .is_some_and(|meta| meta.protocol == "openai_compatible")
                        && (record.default_model.to_lowercase() == clean
                            || record
                                .enabled_models
                                .iter()
                                .any(|model| model.to_lowercase() == clean))
                });
                if let Some(chosen) = chosen {
                    let db_record = repo
                        .get_encrypted_provider_vault_record(&owner, &chosen.key_id)
                        .map_err(|err| ModelsError::Api(storage_error(err)))?;
                    if let Some(record) = db_record.as_ref() {
                        if let Some(provider) = normalize_provider_id(&record.provider) {
                            if let Some(mut credential) =
                                credential_from_record(provider, record, &key)
                            {
                                credential.model = js_trim(requested).to_owned();
                                return Ok(Some(credential));
                            }
                        }
                    }
                }
            }
            Ok(resolve_default_credential(
                default_db.as_ref(),
                cookie_env.as_ref(),
                &key,
            ))
        };
        Ok((resolve(&read_a)?, resolve(&read_b)?))
    })
    .await;
    match read {
        Ok(credentials) => credentials,
        Err(_) => {
            // O cofre é um enriquecimento: falha de leitura não derruba a Arena
            // (o Node cairia no catch do `runSide`).
            (
                resolve_env_credential(model_a),
                resolve_env_credential(model_b),
            )
        }
    }
}
// Lado bem-sucedido do `runSide` (mesmos nomes de campo do Node).
fn arena_success_side(
    model_requested: &str,
    model_used: &str,
    provider: &str,
    execution_mode: &str,
    latency_ms: i64,
    text: &str,
    routing_note: Option<String>,
) -> Value {
    let mut side = Map::new();
    side.insert(
        "model_requested".to_owned(),
        Value::String(model_requested.to_owned()),
    );
    side.insert(
        "model_used".to_owned(),
        Value::String(model_used.to_owned()),
    );
    side.insert(
        "execution_mode".to_owned(),
        Value::String(execution_mode.to_owned()),
    );
    side.insert("provider".to_owned(), Value::String(provider.to_owned()));
    side.insert("latency_ms".to_owned(), Value::from(latency_ms));
    side.insert("text".to_owned(), Value::String(text.to_owned()));
    side.insert("reasoning".to_owned(), Value::String(String::new()));
    if let Some(note) = routing_note {
        side.insert("routing_note".to_owned(), Value::String(note));
    }
    side.insert("sources".to_owned(), Value::Array(Vec::new()));
    Value::Object(side)
}
// Lado com erro do `runSide` (o catch literal do Node).
fn arena_error_side(model_id: &str, message: String) -> Value {
    let inferred = infer_external_provider_from_model(model_id);
    let gemini = model_id.starts_with("gemini-");
    let provider = inferred.unwrap_or(if gemini { "gemini" } else { "ollama" });
    let execution_mode = if gemini || inferred.is_some() {
        "ONLINE"
    } else {
        "LOCAL"
    };
    let error = if message.is_empty() {
        "Falha na inferência.".to_owned()
    } else {
        message
    };
    serde_json::json!({
        "model_requested": model_id,
        "model_used": model_id,
        "execution_mode": execution_mode,
        "provider": provider,
        "latency_ms": 0,
        "text": "",
        "error": error,
    })
}
// Modelo enviado ao runtime: o pedido quando é um id concreto; o modelo do
// runtime para `gemini-*`, `auto` e vazio (o runtime substitui Gemini/Ollama).
fn runtime_model_for(requested: &str, runtime_model: &str) -> String {
    if requested.is_empty()
        || requested == "auto"
        || requested == "auto_hybrid"
        || is_gemini_model_id(requested)
    {
        runtime_model.to_owned()
    } else {
        requested.to_owned()
    }
}
// Um lado da Arena: credencial externa quando o Node a usaria; senão runtime.
async fn run_arena_side(
    runtime: Option<&AssistantRuntime>,
    model_id: &str,
    credential: Option<&ResolvedCredential>,
    prompt: &str,
    system: &str,
) -> Value {
    let inferred = infer_external_provider_from_model(model_id);
    // `shouldUseExternal` + a condição interna do `runHybridInference`.
    let external = credential.filter(|credential| {
        inferred.is_some()
            || (!model_id.is_empty()
                && !is_gemini_model_id(model_id)
                && model_id == credential.model)
    });
    let external = external.filter(|credential| {
        (inferred.is_none()
            || Some(credential.provider.as_str()) == inferred
            || credential.provider == "custom"
            || credential.model == model_id)
            // O cliente Rust fala só OpenAI-compatible (Bearer); a Anthropic
            // nativa do Node não é portada.
            && credential.provider != "anthropic"
    });
    let started = Instant::now();
    let (outcome, model_used, provider) = if let Some(credential) = external {
        let model = if model_id.is_empty() {
            credential.model.clone()
        } else {
            model_id.to_owned()
        };
        let outcome = match OpenAiClient::builder(&credential.base_url, &credential.api_key).build()
        {
            Ok(client) => {
                crate::routes::chat::plain_inference(&client, &model, system, prompt).await
            }
            Err(err) => Err(err.to_string()),
        };
        (outcome, model, credential.provider.clone())
    } else if let Some(runtime) = runtime {
        let model = runtime_model_for(model_id, &runtime.model);
        (
            crate::routes::chat::plain_inference(&runtime.client, &model, system, prompt).await,
            model,
            "openai_compatible".to_owned(),
        )
    } else {
        return arena_error_side(
            model_id,
            "Nenhum provedor de IA disponível. Configure uma chave de API em Configurações > Chaves de API ou instale um modelo local no Ollama.".to_owned(),
        );
    };
    let latency_ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
    match outcome {
        Ok(text) => {
            let routing_note = (!model_id.is_empty() && model_used != model_id).then(|| {
                format!(
                    "Modelo \"{model_id}\" executado como \"{model_used}\" no runtime OpenAI-compatible."
                )
            });
            arena_success_side(
                model_id,
                &model_used,
                &provider,
                "ONLINE",
                latency_ms,
                &text,
                routing_note,
            )
        }
        Err(message) => arena_error_side(model_id, message),
    }
}
// `POST /api/v1/models/arena`.
async fn arena(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ModelsError> {
    let body: Value = if body.is_empty() {
        Value::Object(Map::new())
    } else {
        serde_json::from_slice(&body).map_err(|_| ModelsError::InvalidJson)?
    };
    let prompt = js_trim(&body_string(&body, "prompt")).to_owned();
    let model_a = arena_model(&body, "model_a", "gemini-4-hydrogen");
    let model_b = arena_model(&body, "model_b", "gemini-3.1-flash-lite");
    // `enable_web_search` só tem efeito no grounding do Gemini do Node; o
    // runtime OpenAI-compatible não tem busca web.
    let _enable_web_search = body
        .get("enable_web_search")
        .map(js_truthy)
        .unwrap_or(false);
    if prompt.is_empty() {
        return Err(ModelsError::Detail(
            StatusCode::BAD_REQUEST,
            "Digite um prompt para comparar os modelos na Arena.".to_owned(),
        ));
    }
    let (left_credential, right_credential) =
        resolve_arena_credentials(&state, &headers, &session.username, &model_a, &model_b).await;
    let runtime = state.assistant_loop.clone();
    let system = arena_system_prompt();
    let (left, right) = tokio::join!(
        run_arena_side(
            runtime.as_deref(),
            &model_a,
            left_credential.as_ref(),
            &prompt,
            &system
        ),
        run_arena_side(
            runtime.as_deref(),
            &model_b,
            right_credential.as_ref(),
            &prompt,
            &system
        ),
    );
    Ok(Json(serde_json::json!({ "left": left, "right": right })))
}
// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
fn state_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<&'a str, ApiError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(invalid_code, format!("Header {name} inválido (não ASCII)."))
    })?;
    if raw.len() > max_bytes {
        return Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} excede {max_bytes} bytes."),
        ));
    }
    Ok(raw)
}
fn flag_header(
    headers: &HeaderMap,
    name: &str,
    invalid_code: &'static str,
) -> Result<bool, ApiError> {
    let raw = state_header(headers, name, 8, invalid_code)?;
    match raw {
        "1" => Ok(true),
        "0" => Ok(false),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser 0 ou 1."),
        )),
    }
}
// ---------------------------------------------------------------------------
// Porte fiel de src/services/providers/hardwareAdvisor.ts + catálogo curado de
// hybridAiEngine.ts (funções puras, sem rede).
// ---------------------------------------------------------------------------
// Perfil de hardware no subconjunto usado pelo catálogo curado.
#[derive(Debug, Clone, PartialEq)]
pub struct HardwareProfile {
    pub gpu_name: String,
    pub vram_gb: f64,
    pub ram_gb: f64,
}
impl HardwareProfile {
    /// `gpu_name` como `String(...)`, `vram_gb` como `Math.max(0, Number(x) || 0)`
    /// e `ram_gb` como `Math.max(4, Number(x) || 8)`.
    pub fn from_json(value: &Value) -> Self {
        let object = value.as_object();
        let field = |key: &str| object.and_then(|map| map.get(key));
        Self {
            gpu_name: js_to_string(field("gpu_name")),
            vram_gb: js_number_or(field("vram_gb"), 0.0).max(0.0),
            ram_gb: js_number_or(field("ram_gb"), 8.0).max(4.0),
        }
    }
}
// Avaliação de encaixe na VRAM (`VramFitEvaluation`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VramFit {
    pub tier: &'static str,
    pub label: &'static str,
    pub reason: String,
}
// `estimateVramGbFromModelName` (hardwareAdvisor.ts:90-105).
pub fn estimate_vram_gb_from_model_name(model_id: &str) -> f64 {
    let lower = model_id.to_lowercase();
    if let Some(billions) = find_billions(&lower) {
        if billions <= 2.0 {
            return 1.6;
        }
        if billions <= 4.0 {
            return 2.8;
        }
        if billions <= 9.0 {
            return 5.4;
        }
        if billions <= 16.0 {
            return 9.6;
        }
        if billions <= 34.0 {
            return 20.0;
        }
        return 40.0;
    }
    if lower.contains("mini") || lower.contains("tiny") || lower.contains("small") {
        return 2.4;
    }
    if lower.contains("large") || lower.contains("70b") {
        return 38.0;
    }
    5.4
}
// Busca de `/(\d+(?:\.\d+)?)\s*b\b/` sem dependência de regex.
fn find_billions(text: &str) -> Option<f64> {
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_digit() {
            index += 1;
            continue;
        }
        let start = index;
        let mut end = index;
        while end < bytes.len() && bytes[end].is_ascii_digit() {
            end += 1;
        }
        if end < bytes.len()
            && bytes[end] == b'.'
            && bytes.get(end + 1).is_some_and(u8::is_ascii_digit)
        {
            end += 1;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
        }
        let mut after = end;
        while after < bytes.len() && is_js_whitespace(bytes[after]) {
            after += 1;
        }
        if after < bytes.len() && bytes[after] == b'b' {
            let boundary = bytes
                .get(after + 1)
                .map(|byte| !is_js_word_byte(*byte))
                .unwrap_or(true);
            if boundary {
                if let Ok(value) = text[start..end].parse::<f64>() {
                    return Some(value);
                }
            }
        }
        // Qualquer sufixo do mesmo número termina na mesma fronteira: pular o
        // restante do run não perde um match que o regex encontraria.
        index = end;
    }
    None
}
fn is_js_whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c)
}
fn is_js_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}
// `evaluateVramFit` (hardwareAdvisor.ts:107-135).
pub fn evaluate_vram_fit(required_vram_gb: f64, hardware: &HardwareProfile) -> VramFit {
    let vram = hardware.vram_gb;
    let ram = hardware.ram_gb;
    if vram >= required_vram_gb + 0.8 {
        return VramFit {
            tier: "gpu_smooth",
            label: "Roda Liso em GPU",
            reason: format!(
                "Sua {} ({} GB VRAM) comporta os {} GB estimados com folga.",
                hardware.gpu_name,
                js_number_to_string(vram),
                to_fixed_1(required_vram_gb)
            ),
        };
    }
    if ram >= required_vram_gb * 2.2 {
        return VramFit {
            tier: "cpu_ok",
            label: "Roda em CPU / RAM",
            reason: format!(
                "Excede a VRAM dedicada ({} GB), mas roda em {} GB de RAM com velocidade moderada.",
                js_number_to_string(vram),
                js_number_to_string(ram)
            ),
        };
    }
    VramFit {
        tier: "recommend_online",
        label: "Recomendar Online",
        reason: format!(
            "Requer ~{} GB VRAM; excede {} ({} GB) e RAM livre. Use Gemini Online.",
            to_fixed_1(required_vram_gb),
            hardware.gpu_name,
            js_number_to_string(vram)
        ),
    }
}
// Entrada do catálogo curado (`FALLBACK_HF_CATALOG`).
struct CatalogEntry {
    id: &'static str,
    model_tag: &'static str,
    display_name: &'static str,
    description: &'static str,
    downloads: i64,
    likes: i64,
    tag: &'static str,
}
const FALLBACK_HF_CATALOG: [CatalogEntry; 6] = [
    CatalogEntry {
        id: "Qwen/Qwen2.5-Coder-7B-Instruct",
        model_tag: "qwen2.5-coder:7b",
        display_name: "Qwen 2.5 Coder 7B",
        description: "Excelente geração de código e refatoração leve em GPUs de 8 GB.",
        downloads: 915_000,
        likes: 3_420,
        tag: "coding",
    },
    CatalogEntry {
        id: "meta-llama/Llama-3.1-8B-Instruct",
        model_tag: "llama3.1:8b",
        display_name: "Llama 3.1 8B Instruct",
        description: "Modelo versátil de baixa latência, ideal para auditoria local e segurança.",
        downloads: 1_420_000,
        likes: 5_890,
        tag: "security",
    },
    CatalogEntry {
        id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
        model_tag: "deepseek-r1:7b",
        display_name: "DeepSeek R1 Distill 7B",
        description: "Raciocínio passo a passo transparente compatível com notebooks de 8 GB VRAM.",
        downloads: 874_000,
        likes: 4_310,
        tag: "reasoning",
    },
    CatalogEntry {
        id: "Qwen/Qwen2.5-Coder-14B-Instruct",
        model_tag: "qwen2.5-coder:14b",
        display_name: "Qwen 2.5 Coder 14B",
        description: "Alta precisão arquitetural e engenharia de software (requer 12+ GB VRAM ou 32 GB RAM).",
        downloads: 612_000,
        likes: 2_650,
        tag: "coding",
    },
    CatalogEntry {
        id: "meta-llama/Llama-3.2-3B-Instruct",
        model_tag: "llama3.2:3b",
        display_name: "Llama 3.2 3B Ultra Leve",
        description: "Roda fluido até em notebooks sem GPU dedicada para notas, resumos e triagem.",
        downloads: 1_180_000,
        likes: 3_920,
        tag: "lightweight",
    },
    CatalogEntry {
        id: "Qwen/Qwen2.5-32B-Instruct",
        model_tag: "qwen2.5:32b",
        display_name: "Qwen 2.5 32B Instruct",
        description: "Raciocínio avançado para workstations com 24 GB VRAM; em notebooks comuns prefira Gemini Online.",
        downloads: 430_000,
        likes: 1_940,
        tag: "heavy",
    },
];
// `getCuratedHuggingFaceForHardware(hardware)`.
pub fn curated_huggingface_for_hardware(hardware: &HardwareProfile) -> Vec<CuratedHfModel> {
    FALLBACK_HF_CATALOG
        .iter()
        .map(|raw| {
            let required_vram = estimate_vram_gb_from_model_name(raw.id);
            let fit = evaluate_vram_fit(required_vram, hardware);
            CuratedHfModel {
                id: raw.id.to_owned(),
                model_tag: raw.model_tag.to_owned(),
                display_name: raw.display_name.to_owned(),
                description: raw.description.to_owned(),
                downloads: raw.downloads,
                likes: raw.likes,
                tag: raw.tag.to_owned(),
                required_vram_gb: JsNumber(required_vram),
                fit_tier: fit.tier.to_owned(),
                fit_label: fit.label.to_owned(),
                fit_reason: fit.reason,
            }
        })
        .collect()
}
// `buildHardwareAdvisorPayload()` do `serverState.ts`.
fn build_hardware_advisor_payload(hardware: &HardwareState, agents: &[Value]) -> Value {
    let active = effective_hardware_profile(hardware);
    let active_id = active.get("id").map(js_string).unwrap_or_default();
    let active_hardware = HardwareProfile::from_json(active);
    // `providerConnectivity.ollama_connected ? await fetchOllamaLocalModels(...)
    //  : { reachable:false, latencyMs:0, models:[] }`.
    let ollama_connected = hardware
        .connectivity
        .get("ollama_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let probe = if ollama_connected {
        hardware.ollama_probe.clone()
    } else {
        OllamaProbe::default()
    };
    let recommendations = compute_agent_recommendations(
        &active_hardware,
        &hardware.connectivity,
        &probe.installed,
        agents,
    );
    // `serverState.hardwareProfiles.map((p) => ({ ...p, is_active: p.id === activeHw.id }))`.
    let profiles: Vec<Value> = hardware
        .profiles
        .iter()
        .map(|profile| {
            let mut object = match profile {
                Value::Object(map) => map.clone(),
                _ => Map::new(),
            };
            let is_active = object.get("id").map(js_string).as_deref() == Some(active_id.as_str());
            object.insert("is_active".to_owned(), Value::Bool(is_active));
            Value::Object(object)
        })
        .collect();
    let mut providers = hardware.connectivity.clone();
    providers.insert(
        "gemini_api_configured".to_owned(),
        Value::Bool(is_gemini_api_configured()),
    );
    providers.insert("ollama_reachable".to_owned(), Value::Bool(probe.reachable));
    providers.insert(
        "ollama_latency_ms".to_owned(),
        serde_json::to_value(JsNumber(probe.latency_ms)).unwrap_or(Value::Null),
    );
    serde_json::json!({
        "profiles": profiles,
        "active_profile_id": active_id,
        "providers": Value::Object(providers),
        "recommendations": recommendations,
    })
}
// `getActiveHardwareProfile()`: id ativo ou o primeiro perfil.
fn effective_hardware_profile(hardware: &HardwareState) -> &Value {
    hardware
        .profiles
        .iter()
        .find(|profile| {
            profile.get("id").map(js_string).as_deref() == Some(hardware.active_profile_id.as_str())
        })
        .or_else(|| hardware.profiles.first())
        .expect("o estado de hardware sempre tem ao menos um perfil")
}
// Domínio do papel (`classifyRoleDomain`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AgentDomain {
    Security,
    Design,
    Research,
    Study,
    Orchestration,
    Coding,
}
// Entrada do advisor (`AgentRecommendationInput`).
struct AgentRecommendationInput {
    role: String,
    name: String,
    proper_name: String,
    category: Option<String>,
}
// `classifyRoleDomain(role, category)`.
fn classify_role_domain(role: &str, category: Option<&str>) -> AgentDomain {
    let text = format!("{} {}", role, category.unwrap_or("")).to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|needle| text.contains(needle));
    if has(&["security", "sentinel", "cyber", "audit", "privacy"]) {
        AgentDomain::Security
    } else if has(&[
        "design",
        "ux",
        "image",
        "slide",
        "pptx",
        "presentation",
        "creative",
    ]) {
        AgentDomain::Design
    } else if has(&["research", "web", "business", "finance"]) {
        AgentDomain::Research
    } else if has(&["english", "math", "study", "pdf", "doc"]) {
        AgentDomain::Study
    } else if has(&["master", "flow", "manager"]) {
        AgentDomain::Orchestration
    } else {
        AgentDomain::Coding
    }
}
// `agents.map((a) => ({role, name, proper_name, category}))`.
fn agent_recommendation_inputs(agents: &[Value]) -> Vec<AgentRecommendationInput> {
    agents
        .iter()
        .filter_map(|agent| {
            let role = agent.get("role").map(js_string)?;
            let name = agent.get("name").map(js_string).unwrap_or_default();
            let proper_name = match agent.get("proper_name") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => name.clone(),
            };
            Some(AgentRecommendationInput {
                role,
                name,
                proper_name,
                category: agent.get("category").map(js_string),
            })
        })
        .collect()
}
// `pickBestLocalModel(domain)`.
fn pick_best_local_model(
    domain: &str,
    hardware: &HardwareProfile,
    hf_connected: bool,
    has_installed: &dyn Fn(&str) -> bool,
) -> (&'static str, f64) {
    let vram = hardware.vram_gb;
    let ram = hardware.ram_gb;
    match domain {
        "coding" => {
            if vram >= 11.0 && (hf_connected || has_installed("qwen2.5-coder:14b")) {
                ("qwen2.5-coder:14b", 9.2)
            } else if vram >= 6.0 || ram >= 16.0 {
                ("qwen2.5-coder:7b", 4.9)
            } else {
                ("qwen2.5-coder:3b", 2.3)
            }
        }
        "security" => {
            if vram >= 6.0 || ram >= 16.0 {
                ("llama3.1:8b", 4.8)
            } else {
                ("llama3.2:3b", 2.2)
            }
        }
        _ => {
            if vram >= 10.0 && hf_connected {
                ("deepseek-r1:14b", 9.0)
            } else if vram >= 6.0 {
                ("qwen2.5:7b", 4.9)
            } else {
                ("llama3.2:3b", 2.2)
            }
        }
    }
}
// Objeto `AgentHardwareRecommendation` na ordem do Node.
#[allow(clippy::too_many_arguments)]
fn recommendation_entry(
    agent: &AgentRecommendationInput,
    recommended_model: &str,
    execution_mode: &str,
    provider: &str,
    fit_tier: &str,
    fit_label: &str,
    reason: String,
    required_vram_gb: f64,
) -> Value {
    serde_json::json!({
        "agent_role": agent.role.clone(),
        "agent_name": agent.name.clone(),
        "proper_name": agent.proper_name.clone(),
        "recommended_model": recommended_model,
        "execution_mode": execution_mode,
        "provider": provider,
        "fit_tier": fit_tier,
        "fit_label": fit_label,
        "reason": reason,
        "required_vram_gb": JsNumber(required_vram_gb),
    })
}
// Corpo do `agents.map(...)` de `computeAgentRecommendations`.
fn recommendation_for_agent(
    agent: &AgentRecommendationInput,
    hardware: &HardwareProfile,
    can_use_local: bool,
    can_use_online: bool,
    hf_connected: bool,
    installed: &[String],
) -> Value {
    let vram = hardware.vram_gb;
    let has_installed = |prefix: &str| {
        installed
            .iter()
            .any(|model| model.to_lowercase().contains(&prefix.to_lowercase()))
    };
    let pick = |domain: &str| pick_best_local_model(domain, hardware, hf_connected, &has_installed);
    let domain = classify_role_domain(&agent.role, agent.category.as_deref());
    // Segurança prefere execução local por privacidade.
    if domain == AgentDomain::Security {
        if can_use_local {
            let (model, vram_req) = pick("security");
            let fit = evaluate_vram_fit(vram_req, hardware);
            let hf_note = if hf_connected {
                "Catálogo Hugging Face ativo para modelos locais de auditoria."
            } else {
                "Hugging Face desconectado — usando modelo local já compatível com sua GPU/RAM para manter dados sigilosos 100% no computador."
            };
            return recommendation_entry(
                agent,
                model,
                "LOCAL",
                "ollama",
                fit.tier,
                fit.label,
                format!("{hf_note} {}", fit.reason),
                vram_req,
            );
        }
        return recommendation_entry(
            agent,
            "auto",
            "ONLINE",
            "gemini",
            "recommend_online",
            "Online (Ollama desconectado)",
            "Ollama local desconectado. Gemini Online assume com revisão de segurança até o nó local voltar."
                .to_owned(),
            0.0,
        );
    }
    // Design e pesquisa web brilham no Gemini Online.
    if (domain == AgentDomain::Design || domain == AgentDomain::Research) && can_use_online {
        let reason = if domain == AgentDomain::Design {
            if hf_connected {
                "Gemini Online oferece maior criatividade visual, layout e geração multimodal sem sobrecarregar sua GPU."
                    .to_owned()
            } else {
                "Hugging Face desconectado: Gemini Online é o melhor motor para design visual, slides e criação multimodal sem consumir VRAM local."
                    .to_owned()
            }
        } else {
            "Gemini Online integra Pesquisa Web em tempo real com fontes verificáveis e baixa latência."
                .to_owned()
        };
        return recommendation_entry(
            agent,
            "auto",
            "ONLINE",
            "gemini",
            "recommend_online",
            "Ideal Online (Nuvem)",
            reason,
            0.0,
        );
    }
    // Código e engenharia: GPU local quando lisa, senão híbrido.
    if domain == AgentDomain::Coding {
        if can_use_local {
            let (model, vram_req) = pick("coding");
            let fit = evaluate_vram_fit(vram_req, hardware);
            if fit.tier == "gpu_smooth" || !can_use_online {
                return recommendation_entry(
                    agent,
                    model,
                    "LOCAL",
                    "ollama",
                    fit.tier,
                    fit.label,
                    format!(
                        "Código privado processado localmente em {} ({} GB VRAM). {}",
                        hardware.gpu_name,
                        js_number_to_string(vram),
                        fit.reason
                    ),
                    vram_req,
                );
            }
        }
        if can_use_online {
            return recommendation_entry(
                agent,
                "auto",
                "ONLINE",
                "gemini",
                "recommend_online",
                "Recomendar Online",
                format!(
                    "Sua GPU atual ({} GB VRAM) limitaria modelos 14B de código; Gemini Online entrega respostas rápidas e contexto amplo.",
                    js_number_to_string(vram)
                ),
                0.0,
            );
        }
    }
    // Estudo, idiomas, matemática e orquestração: Gemini Online quando há.
    if can_use_online
        && (!can_use_local
            || vram < 8.0
            || domain == AgentDomain::Study
            || domain == AgentDomain::Orchestration)
    {
        let reason = if domain == AgentDomain::Study {
            "Excelente didática em português, explicações passo a passo e pesquisa de referências atualizadas."
                .to_owned()
        } else {
            "Orquestração rápida com raciocínio estruturado e zero consumo de bateria/VRAM do notebook."
                .to_owned()
        };
        return recommendation_entry(
            agent,
            "auto",
            "ONLINE",
            "gemini",
            "recommend_online",
            "Ideal Online (Nuvem)",
            reason,
            0.0,
        );
    }
    let (model, vram_req) = pick("general");
    let fit = evaluate_vram_fit(vram_req, hardware);
    recommendation_entry(
        agent, model, "LOCAL", "ollama", fit.tier, fit.label, fit.reason, vram_req,
    )
}
// `computeAgentRecommendations(hardware, providers, installedLocalModels, agents)`.
fn compute_agent_recommendations(
    hardware: &HardwareProfile,
    connectivity: &Map<String, Value>,
    installed_local_models: &[String],
    agents: &[Value],
) -> Vec<Value> {
    let can_use_local = connectivity
        .get("ollama_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let can_use_online = connectivity
        .get("gemini_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let hf_connected = connectivity
        .get("huggingface_connected")
        .map(js_truthy)
        .unwrap_or(false);
    agent_recommendation_inputs(agents)
        .iter()
        .map(|agent| {
            recommendation_for_agent(
                agent,
                hardware,
                can_use_local,
                can_use_online,
                hf_connected,
                installed_local_models,
            )
        })
        .collect()
}
// `Number(value)` para os tipos que chegam em JSON; `None` equivale a `NaN`.
fn js_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Null => Some(0.0),
        Value::Bool(boolean) => Some(if *boolean { 1.0 } else { 0.0 }),
        Value::Number(number) => number.as_f64().filter(|value| value.is_finite()),
        Value::String(string) => {
            let trimmed = string.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|value| value.is_finite())
            }
        }
        Value::Array(items) => match items.len() {
            0 => Some(0.0),
            1 => js_number(items.first()),
            _ => None,
        },
        Value::Object(_) => None,
    }
}
// `Number(x) || fallback`.
fn js_number_or(value: Option<&Value>, fallback: f64) -> f64 {
    match js_number(value) {
        Some(number) if number != 0.0 => number,
        _ => fallback,
    }
}
// `String(value)` com `undefined`/`null` do JS.
fn js_to_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_owned(),
        Some(Value::Null) => "null".to_owned(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                if item.is_null() {
                    String::new()
                } else {
                    js_to_string(Some(item))
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(other) => js_string(other),
    }
}
// `Number.prototype.toString` para os valores pequenos do perfil.
fn js_number_to_string(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    if value.fract() == 0.0 && value.abs() < 1e21 {
        return format!("{}", value as i64);
    }
    format!("{value}")
}
// `Number.prototype.toFixed(1)`.
fn to_fixed_1(value: f64) -> String {
    format!("{value:.1}")
}
#[cfg(test)]
mod tests {
    use super::{
        auto_cloud_candidate_allowed, automatic_models_for_agent, has_explicit_capability_verdict,
        map_hf_search_result, normalize_hf_model_tag,
    };
    use calmon_storage::EncryptedVaultRecord;

    #[test]
    fn huggingface_model_tags_are_confined_to_hub_references() {
        assert_eq!(
            normalize_hf_model_tag("owner/repository"),
            Some("hf.co/owner/repository".to_owned())
        );
        assert_eq!(
            normalize_hf_model_tag("hf.co/owner/repository:Q4_K_M"),
            Some("hf.co/owner/repository:Q4_K_M".to_owned())
        );
        assert!(normalize_hf_model_tag("https://example.com/model").is_none());
        assert!(normalize_hf_model_tag("../outside/model").is_none());
        assert!(normalize_hf_model_tag("owner/repo/extra").is_none());
    }

    #[test]
    fn huggingface_search_result_matches_frontend_contract() {
        let mapped = map_hf_search_result(serde_json::json!({
            "id": "owner/model-gguf",
            "downloads": 120,
            "likes": 7,
            "pipeline_tag": "text-generation",
            "tags": ["gguf"]
        }))
        .unwrap();
        assert_eq!(mapped["model_tag"], "hf.co/owner/model-gguf");
        assert_eq!(mapped["display_name"], "owner/model-gguf");
        assert_eq!(mapped["downloads"], 120);
    }

    #[test]
    fn auto_cloud_cost_policy_requires_explicit_default_or_free_model() {
        let mut record = EncryptedVaultRecord {
            key_id: "key".to_owned(),
            owner_user_id: "owner".to_owned(),
            provider: "openrouter".to_owned(),
            label: "OpenRouter".to_owned(),
            encrypted_api_key: "cipher".to_owned(),
            masked_key: "masked".to_owned(),
            base_url: "https://openrouter.ai/api/v1".to_owned(),
            default_model: "vendor/model".to_owned(),
            detected_models: Vec::new(),
            enabled_models: Vec::new(),
            is_active: true,
            is_default: false,
        };
        assert!(!auto_cloud_candidate_allowed(&record, "vendor/model"));
        assert!(auto_cloud_candidate_allowed(&record, "vendor/model:free"));
        record.is_default = true;
        assert!(auto_cloud_candidate_allowed(&record, "vendor/model"));
    }

    fn nvidia_vault_record() -> EncryptedVaultRecord {
        EncryptedVaultRecord {
            key_id: "nvidia-principal".to_owned(),
            owner_user_id: "owner".to_owned(),
            provider: "nvidia".to_owned(),
            label: "NVIDIA NIM".to_owned(),
            encrypted_api_key: "cipher".to_owned(),
            masked_key: "nvapi-••••8jOy".to_owned(),
            base_url: "https://integrate.api.nvidia.com/v1".to_owned(),
            default_model: "nvidia/nemotron-3.5-lightning-30b-a3b".to_owned(),
            detected_models: vec![
                "nvidia/nemotron-3.5-lightning-30b-a3b",
                "bigcode/starcoder2-15b",
                "google/gemma-3-12b-it",
                "google/gemma-3-4b-it",
                "minimaxai/minimax-m3.1-flash",
                "moonshotai/kimi-k3.1-pro",
                "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
                "nvidia/nemotron-3-ultra-550b-a55b",
                "nvidia/nemotron-3.5-bolt-e4b",
                "nvidia/nemotron-3.5-super-vl-120b-a12b",
                "poolside/laguna-xs-2.1",
                "qwen/qwen4-35b-a3b",
                "stepfun-ai/step-5-preview",
                "thinkingmachines/inkling-2-mini",
                "thinkingmachines/inkling-2-small",
                "z-ai/glm-5.3-flash",
                "nvidia/nv-embedqa-e5-v5",
                "nvidia/llama-3.1-nemoguard-8b-content-safety",
                "nvidia/parakeet-ctc-1.1b-asr",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
            enabled_models: Vec::new(),
            is_active: true,
            is_default: true,
        }
    }

    #[test]
    fn escolhe_melhor_modelo_por_papel_entre_modelos_nvidia() {
        let record = nvidia_vault_record();
        let evidence = serde_json::json!({"models": []});
        let top = |role: &str| {
            automatic_models_for_agent(&record, Some(role), &evidence)
                .into_iter()
                .next()
                .unwrap_or_default()
        };
        assert_eq!(top("sentinel_security"), "moonshotai/kimi-k3.1-pro");
        assert_eq!(top("research_analyst"), "moonshotai/kimi-k3.1-pro");
        assert_eq!(top("software_architect"), "qwen/qwen4-35b-a3b");
        assert_eq!(top("math_tutor"), "qwen/qwen4-35b-a3b");
        assert_eq!(top("ux_ui_designer"), "google/gemma-3-12b-it");
        assert_eq!(top("english_tutor"), "google/gemma-3-12b-it");
        let security = automatic_models_for_agent(&record, Some("sentinel_security"), &evidence);
        assert!(security.iter().all(|model| !model.contains("embed")
            && !model.contains("guard")
            && !model.contains("parakeet")));
        assert!(security.len() >= 6, "deve manter alternativas de fallback");
    }

    #[test]
    fn modelo_marcado_indisponivel_por_404_e_pulado_no_roteamento() {
        let record = nvidia_vault_record();
        let evidence = serde_json::json!({
            "schema_version": 1,
            "models": [{
                "key_id": "nvidia-principal",
                "provider": "nvidia",
                "model": "moonshotai/kimi-k3.1-pro",
                "evidence": {
                    "capabilities": { "text_generation": "unsupported" },
                    "probe": { "status_code": 404 }
                }
            }]
        });
        let models = automatic_models_for_agent(&record, Some("sentinel_security"), &evidence);
        assert!(!models
            .iter()
            .any(|model| model == "moonshotai/kimi-k3.1-pro"));
        assert_eq!(
            models.first().map(String::as_str),
            Some("qwen/qwen4-35b-a3b")
        );
    }

    #[test]
    fn router_identifica_capacidade_explicitamente_nao_suportada() {
        let evidence = serde_json::json!({
            "models": [{
                "key_id": "key",
                "model": "model-a",
                "evidence": {
                    "capabilities": {
                        "tools": "unsupported",
                        "vision": "supported"
                    }
                }
            }]
        });
        assert!(has_explicit_capability_verdict(
            &evidence,
            "key",
            "model-a",
            "tools",
            "unsupported"
        ));
        assert!(!has_explicit_capability_verdict(
            &evidence,
            "key",
            "model-a",
            "tools",
            "supported"
        ));
        assert!(!has_explicit_capability_verdict(
            &evidence,
            "other-key",
            "model-a",
            "tools",
            "unsupported"
        ));
        assert!(!has_explicit_capability_verdict(
            &evidence,
            "key",
            "model-b",
            "tools",
            "unsupported"
        ));
    }

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, HeaderMap, Method, Request, StatusCode};
    use calmon_storage::{
        decrypt_provider_secret, encrypt_provider_secret, mask_api_key, seal_vault_cookie_envelope,
        unseal_vault_cookie_envelope, vault_key_from_env, UpsertProviderVaultKeyInput,
        VaultRepository, WriterCoordinator, WriterMode,
    };
    use http_body_util::BodyExt;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    const CURATED: &str = "/api/v1/models/huggingface/curated";
    const HARDWARE: &str = "/api/v1/models/hardware";
    const RECOMMENDATIONS: &str = "/api/v1/models/agent-recommendations";
    const DETECT: &str = "/api/v1/models/detect-provider";
    const ARENA: &str = "/api/v1/models/arena";
    const VAULT: &str = "/api/v1/models/vault";
    const VAULT_KEY_ID: &str = "/api/v1/models/vault/session_openai";
    /// O segredo mestre é global do processo; os testes que escrevem no cofre
    /// fixam uma chave sintética uma única vez (nenhum outro teste a lê).
    fn init_vault_key_env() {
        use std::sync::Once;
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            std::env::set_var("KEYVAULT_MASTER_KEY", "test-master-key-0123456789");
        });
    }
    fn writer_for(fixture: &Fixture) -> Arc<DomainWriter> {
        Arc::new(DomainWriter::new(
            "models",
            fixture.db.path().to_path_buf(),
            Arc::new(WriterCoordinator::new(fixture._dir.path())),
            Duration::from_millis(500),
        ))
    }
    struct Response {
        status: StatusCode,
        headers: HeaderMap,
        body: String,
        json: serde_json::Value,
    }
    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: &str,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::from(body.to_owned())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
        Response {
            status,
            headers,
            body,
            json,
        }
    }
    fn json_headers<'a>(extra: Vec<(&'a str, &'a str)>) -> Vec<(&'a str, &'a str)> {
        let mut headers = vec![
            ("x-calmon-session", SESSION),
            ("content-type", "application/json"),
        ];
        headers.extend(extra);
        headers
    }
    async fn fixture() -> Fixture {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        sqlx::query(
            "CREATE TABLE provider_vault_keys (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL,
                provider TEXT NOT NULL,
                label TEXT NOT NULL,
                encrypted_api_key TEXT NOT NULL,
                masked_key TEXT NOT NULL,
                base_url TEXT NOT NULL DEFAULT '',
                default_model TEXT NOT NULL DEFAULT '',
                detected_models_json TEXT NOT NULL DEFAULT '[]',
                enabled_models_json TEXT NOT NULL DEFAULT '[]',
                is_active INTEGER NOT NULL DEFAULT 1,
                is_default INTEGER NOT NULL DEFAULT 0,
                last_tested_at TEXT,
                last_test_status TEXT,
                last_test_message TEXT,
                last_latency_ms REAL,
                last_status_code REAL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE audit_logs (
                id TEXT PRIMARY KEY,
                action TEXT NOT NULL,
                actor TEXT,
                resource TEXT NOT NULL,
                detail TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(pool)
        .await
        .unwrap();
        for (id, owner, provider, is_default, updated) in [
            (
                "session_openai",
                "ana",
                "openai",
                1,
                "2026-01-03T00:00:00.000Z",
            ),
            ("session_groq", "ana", "groq", 0, "2026-01-02T00:00:00.000Z"),
            (
                "session_custom",
                "ana",
                "desconhecido",
                0,
                "2026-01-01T00:00:00.000Z",
            ),
            (
                "session_beto",
                "beto",
                "openai",
                1,
                "2026-01-04T00:00:00.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO provider_vault_keys
                    (id, owner_user_id, provider, label, encrypted_api_key, masked_key,
                     base_url, default_model, is_active, is_default, last_tested_at,
                     last_test_status, last_test_message, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'cifrado', 'sk-***', 'https://api.exemplo/v1',
                         'modelo-x', 1, ?5, NULL, NULL, NULL,
                         '2026-01-01T00:00:00.000Z', ?6)",
            )
            .bind(id)
            .bind(owner)
            .bind(provider)
            .bind(format!("Rótulo {id}"))
            .bind(is_default)
            .bind(updated)
            .execute(pool)
            .await
            .unwrap();
        }
        builder.finish().await
    }
    async fn app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    /// App com o lease `models` ligado (rotas de escrita registradas).
    async fn app_with_writer() -> (AppState, Fixture) {
        init_vault_key_env();
        let fixture = fixture().await;
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer_for(&fixture));
        (state, fixture)
    }
    /// Grava uma credencial cifrada de verdade (a chave mestra dos testes).
    fn seed_key(
        db_path: &std::path::Path,
        key_id: &str,
        owner: &str,
        provider: &str,
        api_key: &str,
        is_default: bool,
    ) {
        let key = vault_key_from_env().unwrap();
        let repo = VaultRepository::writable(db_path).unwrap();
        repo.upsert_provider_vault_key(&UpsertProviderVaultKeyInput {
            key_id: key_id.to_owned(),
            owner_user_id: owner.to_owned(),
            provider: provider.to_owned(),
            label: format!("Rótulo {key_id}"),
            encrypted_api_key: Some(encrypt_provider_secret(api_key, &key).unwrap()),
            masked_key: Some(mask_api_key(api_key)),
            base_url: "https://api.exemplo/v1".to_owned(),
            default_model: "modelo-y".to_owned(),
            detected_models: None,
            enabled_models: None,
            is_active: true,
            is_default,
        })
        .unwrap();
    }
    /// Cookie `calmon_provider_vault` selado com o dono e as entradas dadas.
    fn sealed_cookie(key: &[u8; 32], owner: &str, entries: serde_json::Value) -> String {
        let envelope = serde_json::json!({
            "ownerUserId": owner,
            "updatedAt": "2026-12-16T00:00:00.000Z",
            "entries": entries,
        })
        .to_string();
        let sealed = seal_vault_cookie_envelope(&envelope, key).unwrap();
        format!("calmon_provider_vault={sealed}")
    }
    fn set_cookie(response: &Response) -> String {
        response
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned()
    }
    /// Grava um namespace de `app_state_snapshots` (fora do lease, como o Node).
    fn seed_namespace(path: &std::path::Path, namespace: &str, value: serde_json::Value) {
        let repo = VaultRepository::writable(path).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES (?1, ?2, '2026-01-01T00:00:00.000Z') \
                 ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json",
                (namespace, value.to_string()),
            )
            .unwrap();
    }
    /// Lê um namespace de `app_state_snapshots` (o registro gravado pelo PUT).
    fn read_namespace(path: &std::path::Path, namespace: &str) -> serde_json::Value {
        let repo = VaultRepository::writable(path).unwrap();
        let raw: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                (namespace,),
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&raw).unwrap()
    }
    /// Worker Python falso atendendo `/hardware/scan` em porta efêmera.
    async fn fake_hardware_worker() -> (String, tokio::task::JoinHandle<()>) {
        async fn scan(
            axum::Json(_body): axum::Json<serde_json::Value>,
        ) -> axum::Json<serde_json::Value> {
            axum::Json(serde_json::json!({
                "os": "windows",
                "cpu": { "model": "Ryzen 7 5800X", "cores": 8 },
                "ram": { "total_gb": 32 },
                "gpus": [{ "name": "RTX 4060", "vram_gb": 8 }],
                "has_nvidia_cuda": true,
            }))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new().route("/hardware/scan", axum::routing::post(scan));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }
    /// Perfil de hardware como o Node serializa.
    fn hardware_profile(id: &str, ram_gb: i64, vram_gb: i64) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "label": format!("Perfil {id}"),
            "owner": "Ana",
            "cpu": "Ryzen 7",
            "ram_gb": ram_gb,
            "gpu_name": "RTX 4060",
            "vram_gb": vram_gb,
            "ollama_url": "http://127.0.0.1:11434",
            "is_active": true,
        })
    }
    fn cookie_value_of(set_cookie: &str) -> &str {
        set_cookie
            .split(';')
            .next()
            .unwrap()
            .split_once('=')
            .unwrap()
            .1
    }
    /// Remove (e restaura) as variáveis de provedor do processo para os
    /// cenários que dependem do estado "não configurado".
    struct EnvRestore(Vec<(&'static str, Option<std::ffi::OsString>)>);
    impl Drop for EnvRestore {
        fn drop(&mut self) {
            for (name, value) in self.0.drain(..) {
                match value {
                    Some(value) => std::env::set_var(name, value),
                    None => std::env::remove_var(name),
                }
            }
        }
    }
    /// Mantém o ambiente limpo e serializa os testes que dependem disso.
    struct CleanedProviderEnv {
        // Drop antes do `_guard`: as variáveis voltam com o lock ainda preso.
        _restore: EnvRestore,
        _guard: std::sync::MutexGuard<'static, ()>,
    }
    fn clean_provider_env() -> CleanedProviderEnv {
        static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let guard = ENV_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let names = [
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "DEEPSEEK_API_KEY",
            "NVIDIA_API_KEY",
            "GROQ_API_KEY",
            "OPENROUTER_API_KEY",
            "XAI_API_KEY",
            "CUSTOM_LLM_API_KEY",
            "CUSTOM_LLM_BASE_URL",
            "CUSTOM_LLM_MODEL",
            "GEMINI_API_KEY",
        ];
        let saved = names
            .iter()
            .map(|name| (*name, std::env::var_os(name)))
            .collect::<Vec<_>>();
        for name in names {
            std::env::remove_var(name);
        }
        CleanedProviderEnv {
            _restore: EnvRestore(saved),
            _guard: guard,
        }
    }
    #[tokio::test]
    async fn rotas_migradas_sem_sessao_respondem_401() {
        let (state, _fixture) = app().await;
        for (method, uri) in [
            (Method::GET, VAULT),
            (Method::GET, CURATED),
            (Method::GET, HARDWARE),
            (Method::GET, RECOMMENDATIONS),
            (Method::POST, DETECT),
            (Method::POST, ARENA),
            (Method::PUT, HARDWARE),
            (Method::GET, "/api/v1/settings/provider-keys"),
            (Method::GET, "/api/v1/models/hybrid-config"),
            (Method::POST, "/api/v1/settings/provider-keys/health"),
        ] {
            let response = send(
                state.clone(),
                method,
                uri,
                &[("content-type", "application/json")],
                "{}",
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }
    #[tokio::test]
    async fn detect_provider_reconhece_prefixos_na_ordem_do_express() {
        let (state, _fixture) = app().await;
        for (api_key, expected) in [
            (
                "sk-ant-123",
                serde_json::json!({"provider":"anthropic","detected":true}),
            ),
            (
                "SK-OR-v1-abc",
                serde_json::json!({"provider":"openrouter","detected":true}),
            ),
            (
                "gsk_abc",
                serde_json::json!({"provider":"groq","detected":true}),
            ),
            (
                "xai-abc",
                serde_json::json!({"provider":"xai","detected":true}),
            ),
            (
                "xai_abc",
                serde_json::json!({"provider":"xai","detected":true}),
            ),
            (
                "nvapi-abc",
                serde_json::json!({"provider":"nvidia","detected":true}),
            ),
            (
                "sk-proj-abc",
                serde_json::json!({"provider":"openai","detected":true}),
            ),
            (
                "AIzaSy",
                serde_json::json!({"provider":null,"detected":false}),
            ),
            ("", serde_json::json!({"provider":null,"detected":false})),
        ] {
            let body = serde_json::json!({ "api_key": api_key }).to_string();
            let response = send(
                state.clone(),
                Method::POST,
                DETECT,
                &json_headers(vec![]),
                &body,
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{api_key}");
            assert_eq!(response.json, expected, "{api_key}");
        }
    }
    #[tokio::test]
    async fn detect_provider_com_corpo_invalido_responde_400_invalid_json() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            DETECT,
            &json_headers(vec![]),
            "{nao-e-json",
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_json");
        assert_eq!(response.json["error"], "Bad Request");
        assert_eq!(response.json["status"], 400);
    }
    #[tokio::test]
    async fn detect_provider_cookie_sem_csrf_responde_403_como_o_express() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            DETECT,
            &[
                ("cookie", "calmon_session=sess-ana"),
                ("content-type", "application/json"),
            ],
            "{}",
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "forbidden");
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn curated_hf_desligado_devolve_lista_vazia_sem_exigir_hardware() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "0"),
            ],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.body, "[]");
    }
    #[tokio::test]
    async fn curated_sem_header_le_do_sqlite_e_valida_headers() {
        let (state, fixture) = app().await;
        seed_namespace(
            fixture.db.path(),
            "integration_connectors",
            serde_json::json!([{"id": "huggingface", "connected": true}]),
        );
        seed_namespace(
            fixture.db.path(),
            "hardware_profile",
            serde_json::json!({
                "profiles": [{"id": "nb-1", "gpu_name": "RTX 4060", "vram_gb": 8, "ram_gb": 32, "is_active": true}],
                "active_profile_id": "nb-1"
            }),
        );
        let missing_flag = send(
            state.clone(),
            Method::GET,
            CURATED,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(missing_flag.status, StatusCode::OK, "{}", missing_flag.body);
        assert_eq!(missing_flag.json.as_array().unwrap().len(), 6);
        assert_eq!(missing_flag.json[0]["id"], "Qwen/Qwen2.5-Coder-7B-Instruct");
        let missing_profile = send(
            state.clone(),
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "1"),
            ],
            "",
        )
        .await;
        assert_eq!(missing_profile.status, StatusCode::SERVICE_UNAVAILABLE);
        let invalid_flag = send(
            state.clone(),
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "sim"),
            ],
            "",
        )
        .await;
        assert_eq!(invalid_flag.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_flag.json["code"], "invalid_hf_connected_header");
        let invalid_profile = send(
            state,
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "1"),
                ("x-calmon-hardware-profile", "{nao-e-json"),
            ],
            "",
        )
        .await;
        assert_eq!(invalid_profile.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid_profile.json["code"],
            "invalid_hardware_profile_header"
        );
    }
    #[tokio::test]
    async fn curated_serializa_o_catalogo_como_o_express() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            CURATED,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hf-connected", "1"),
                (
                    "x-calmon-hardware-profile",
                    r#"{"id":"nb-1","gpu_name":"RTX 4060","vram_gb":8,"ram_gb":32}"#,
                ),
            ],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let items = response.json.as_array().unwrap();
        assert_eq!(items.len(), 6);
        assert_eq!(items[0]["id"], "Qwen/Qwen2.5-Coder-7B-Instruct");
        assert_eq!(items[0]["required_vram_gb"], serde_json::json!(5.4));
        assert_eq!(items[0]["fit_tier"], "gpu_smooth");
        // 20.0 precisa sair `20` (JSON.stringify do JS), não `20.0`.
        assert!(response.body.contains(r#""required_vram_gb":20,"#));
        assert_eq!(items[5]["fit_tier"], "recommend_online");
        assert_eq!(
            items[5]["fit_reason"],
            "Requer ~20.0 GB VRAM; excede RTX 4060 (8 GB) e RAM livre. Use Gemini Online."
        );
    }
    #[test]
    fn estimativa_de_vram_espelha_o_regex_do_engine() {
        use super::estimate_vram_gb_from_model_name;
        assert_eq!(
            estimate_vram_gb_from_model_name("Qwen/Qwen2.5-Coder-7B-Instruct"),
            5.4
        );
        assert_eq!(
            estimate_vram_gb_from_model_name("Qwen/Qwen2.5-32B-Instruct"),
            20.0
        );
        assert_eq!(
            estimate_vram_gb_from_model_name("meta-llama/Llama-3.2-3B-Instruct"),
            2.8
        );
        assert_eq!(estimate_vram_gb_from_model_name("modelo-1.5b"), 1.6);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-8 b"), 5.4);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-12b-x"), 9.6);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-70b"), 40.0);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-mini"), 2.4);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-large"), 38.0);
        assert_eq!(estimate_vram_gb_from_model_name("modelo-sem-numero"), 5.4);
    }
    #[tokio::test]
    async fn agent_recommendations_monta_mapa_na_ordem_e_sobrescreve_repetido() {
        let (state, _fixture) = app().await;
        let raw = r#"[{"agent_role":"zeta","recommended_model":"m1","reason":"r1","execution_mode":"LOCAL","extra":"ignorado"},{"agent_role":"alfa","recommended_model":"m2","reason":"r2","execution_mode":"ONLINE"},{"agent_role":"zeta","recommended_model":"m3","reason":"r3","execution_mode":"ONLINE"}]"#;
        let response = send(
            state,
            Method::GET,
            RECOMMENDATIONS,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-agent-recommendations", raw),
            ],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.body,
            r#"{"zeta":{"model":"m3","reason":"r3","execution_mode":"ONLINE"},"alfa":{"model":"m2","reason":"r2","execution_mode":"ONLINE"}}"#
        );
    }
    #[tokio::test]
    async fn agent_recommendations_header_ausente_503_e_invalido_400() {
        let (state, _fixture) = app().await;
        let missing = send(
            state.clone(),
            Method::GET,
            RECOMMENDATIONS,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        let invalid = send(
            state,
            Method::GET,
            RECOMMENDATIONS,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-agent-recommendations", r#"[{"agent_role":1}]"#),
            ],
            "",
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_agent_recommendations_header");
    }
    #[tokio::test]
    async fn vault_lista_metadados_do_dono_sem_a_chave_cifrada() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            VAULT,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let keys = response.json["keys"].as_array().unwrap();
        assert_eq!(keys.len(), 3, "só as chaves da ana");
        assert_eq!(keys[0]["key_id"], "session_openai");
        assert_eq!(keys[0]["provider_name"], "OpenAI (GPT)");
        assert_eq!(keys[0]["preferred_model"], "modelo-x");
        assert_eq!(keys[0]["owner_user_id"], "ana");
        assert_eq!(keys[1]["provider_name"], "Groq Cloud");
        assert_eq!(keys[2]["provider_name"], "desconhecido");
        assert!(keys[0].get("encrypted_api_key").is_none());
        assert!(keys[0]["last_tested_at"].is_null());
    }
    #[tokio::test]
    async fn vault_de_outro_dono_nao_aparece() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            VAULT,
            &[("x-calmon-session", "sess-carla")],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.body, r#"{"keys":[]}"#);
    }
    #[tokio::test]
    async fn vault_sem_storage_responde_503() {
        let response = send(
            AppState::new("4.2.1"),
            Method::GET,
            VAULT,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    #[tokio::test]
    async fn troca_de_senha_pendente_bloqueia_as_rotas_migradas() {
        let (state, _fixture) = app().await;
        for (method, uri) in [
            (Method::GET, VAULT),
            (Method::GET, CURATED),
            (Method::GET, RECOMMENDATIONS),
            (Method::POST, DETECT),
        ] {
            let mut headers = vec![("x-calmon-session", "sess-dora-troca")];
            if method == Method::POST {
                headers.push(("content-type", "application/json"));
            }
            let response = send(state.clone(), method, uri, &headers, "{}").await;
            assert_eq!(response.status, StatusCode::FORBIDDEN, "{uri}");
            assert_eq!(response.json["code"], "password_change_required", "{uri}");
        }
    }
    #[tokio::test]
    async fn rotas_adiadas_nao_existem_no_axum() {
        let (state, _fixture) = app().await;
        // POST /models/vault compartilha o caminho do GET migrado → 405.
        let conflict = send(
            state.clone(),
            Method::POST,
            VAULT,
            &json_headers(vec![]),
            "{}",
        )
        .await;
        assert_eq!(conflict.status, StatusCode::METHOD_NOT_ALLOWED);
        // POST /models/hybrid-config divide o caminho com o GET migrado.
        let hybrid_post = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/hybrid-config",
            &json_headers(vec![]),
            "{}",
        )
        .await;
        assert_eq!(hybrid_post.status, StatusCode::METHOD_NOT_ALLOWED);
        // Sem o lease `models`, as escritas do cofre não são registradas.
        for (method, uri) in [
            (Method::PUT, "/api/v1/settings/provider-keys/openai"),
            (
                Method::POST,
                "/api/v1/settings/provider-keys/openai/default",
            ),
            (Method::DELETE, "/api/v1/settings/provider-keys/openai"),
            (Method::DELETE, "/api/v1/models/vault/session_openai"),
            (Method::POST, "/api/v1/models/vault/session_openai/default"),
        ] {
            let response = send(state.clone(), method, uri, &json_headers(vec![]), "{}").await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(response.json["code"], "not_found", "{uri}");
        }
        // Rotas que continuam no Express (rede, IA, SSE).
        for (method, uri) in [
            (Method::PUT, "/api/v1/models/providers"),
            (Method::POST, "/api/v1/models/recommendations/apply"),
            (Method::POST, "/api/v1/models/calmon-ia/provision"),
        ] {
            let response = send(state.clone(), method, uri, &json_headers(vec![]), "{}").await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(response.json["code"], "not_found", "{uri}");
        }
    }
    #[tokio::test]
    async fn vault_post_grava_sela_cookie_e_delete_remove() {
        init_vault_key_env();
        let fixture = fixture().await;
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer_for(&fixture));
        let response = send(
            state.clone(),
            Method::POST,
            VAULT,
            &json_headers(vec![]),
            r#"{"provider":"openai","api_key":" sk-sintetica-abc ","base_url":"https://api.openai.com/v1","default_model":"gpt-4o-mini","is_default":true}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED, "{}", response.body);
        assert_eq!(response.json["key_id"], "session_openai");
        assert_eq!(response.json["provider"], "openai");
        assert_eq!(response.json["provider_name"], "OpenAI (GPT)");
        assert_eq!(response.json["preferred_model"], "gpt-4o-mini");
        assert_eq!(
            response.json["masked_key"],
            mask_api_key("sk-sintetica-abc")
        );
        assert_eq!(response.json["owner_user_id"], "ana");
        assert!(response.json["last_tested_at"].is_null());
        assert!(
            !response.body.contains("sk-sintetica-abc"),
            "a chave em claro não pode vazar na resposta"
        );
        assert!(
            !response.body.contains("encrypted_api_key"),
            "a chave cifrada não pode vazar na resposta"
        );
        let key = vault_key_from_env().unwrap();
        let set_cookie = response
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(set_cookie.starts_with("calmon_provider_vault="));
        assert!(set_cookie.contains("Path=/api/v1"));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Lax"));
        assert!(!set_cookie.contains("Secure"), "HTTP local não leva Secure");
        let cookie_value = set_cookie
            .split(';')
            .next()
            .unwrap()
            .split('=')
            .nth(1)
            .unwrap();
        let envelope = unseal_vault_cookie_envelope(Some(cookie_value), "ana", &key).unwrap();
        assert_eq!(envelope["entries"]["openai"]["apiKey"], "sk-sintetica-abc");
        let repo = VaultRepository::writable(fixture.db.path()).unwrap();
        let record = repo
            .get_encrypted_provider_vault_record("ana", "session_openai")
            .unwrap()
            .unwrap();
        assert_eq!(
            decrypt_provider_secret(&record.encrypted_api_key, &key).unwrap(),
            "sk-sintetica-abc"
        );
        let deleted = send(
            state,
            Method::DELETE,
            VAULT_KEY_ID,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK, "{}", deleted.body);
        assert_eq!(deleted.json["deleted"], true);
        assert!(repo
            .get_encrypted_provider_vault_record("ana", "session_openai")
            .unwrap()
            .is_none());
        // Sem credenciais decifráveis restantes, o cookie é esvaziado.
        let cookie_after = deleted
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(cookie_after.contains("Max-Age=0"));
    }
    #[tokio::test]
    async fn vault_post_valida_provedor_chave_e_url_como_o_express() {
        init_vault_key_env();
        let fixture = fixture().await;
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer_for(&fixture));
        for (body, expected) in [
            (
                r#"{"provider":"desconhecido","api_key":"x"}"#,
                "Provedor inválido.",
            ),
            (
                r#"{"provider":"openai","api_key":"   "}"#,
                "Informe uma chave de API válida.",
            ),
            (
                r#"{"provider":"openai","api_key":"x","base_url":"http://api.openai.com/v1"}"#,
                "devem usar HTTPS",
            ),
            (
                r#"{"provider":"openai","api_key":"x","base_url":"https://127.0.0.1/v1"}"#,
                "não são permitidos",
            ),
            (
                r#"{"provider":"custom","api_key":"x"}"#,
                "Informe uma URL HTTPS válida",
            ),
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                VAULT,
                &json_headers(vec![]),
                body,
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert!(
                response.json["detail"].as_str().unwrap().contains(expected),
                "{}",
                response.body
            );
            // O wrapper do /api acrescenta o code ao `{detail}` do handler.
            assert_eq!(response.json["code"], "api_error", "{}", response.body);
        }
    }
    #[tokio::test]
    async fn vault_post_recusa_quando_outra_instancia_tem_o_lease() {
        init_vault_key_env();
        let fixture = fixture().await;
        let coordinator = Arc::new(WriterCoordinator::new(fixture._dir.path()));
        let held = coordinator.acquire(WriterMode::Rust).unwrap();
        let writer = Arc::new(DomainWriter::new(
            "models",
            fixture.db.path().to_path_buf(),
            coordinator,
            Duration::from_millis(150),
        ));
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_models_writer(writer);
        let response = send(
            state,
            Method::POST,
            VAULT,
            &json_headers(vec![]),
            r#"{"provider":"openai","api_key":"sk-sintetica"}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
    #[tokio::test]
    async fn settings_lista_payload_mascarado_com_cookie_selado() {
        init_vault_key_env();
        let (state, fixture) = app().await;
        let key = vault_key_from_env().unwrap();
        seed_key(
            fixture.db.path(),
            "session_openai",
            "ana",
            "openai",
            "sk-sintetica-openai",
            true,
        );
        let cookie = sealed_cookie(
            &key,
            "ana",
            serde_json::json!({
                "xai": {
                    "provider": "xai",
                    "apiKey": "xai-cookie-key",
                    "baseUrl": "https://api.x.ai/v1",
                    "defaultModel": "grok-cookie",
                    "isDefault": false
                }
            }),
        );
        let response = send(
            state,
            Method::GET,
            "/api/v1/settings/provider-keys",
            &[("x-calmon-session", SESSION), ("cookie", &cookie)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["storage_security"]["owner_user_id"], "ana");
        assert_eq!(
            response.json["storage_security"]["cookie_name"],
            "calmon_provider_vault"
        );
        let providers = response.json["providers"].as_array().unwrap();
        assert_eq!(providers.len(), super::EXTERNAL_PROVIDER_IDS.len());
        let openai = providers
            .iter()
            .find(|provider| provider["provider"] == "openai")
            .unwrap();
        assert_eq!(openai["configured"], true);
        assert_eq!(openai["source"], "http_only_cookie_and_vault");
        assert_eq!(openai["masked_key"], mask_api_key("sk-sintetica-openai"));
        assert_eq!(openai["key_id"], "session_openai");
        assert_eq!(openai["is_default"], true);
        let xai = providers
            .iter()
            .find(|provider| provider["provider"] == "xai")
            .unwrap();
        assert_eq!(xai["configured"], true);
        assert_eq!(xai["source"], "http_only_cookie");
        assert_eq!(xai["masked_key"], mask_api_key("xai-cookie-key"));
        assert_eq!(xai["base_url"], "https://api.x.ai/v1");
        assert_eq!(xai["default_model"], "grok-cookie");
        assert_eq!(xai["is_active"], true);
        assert!(!response.body.contains("sk-sintetica-openai"));
        assert!(!response.body.contains("xai-cookie-key"));
        assert!(!response.body.contains("encrypted_api_key"));
    }
    #[tokio::test]
    async fn put_settings_grava_cifra_mascara_e_sela_cookie() {
        let (state, fixture) = app_with_writer().await;
        let response = send(
            state,
            Method::PUT,
            "/api/v1/settings/provider-keys/openai",
            &json_headers(vec![]),
            // `default_model` igual ao já gravado no fixture: o smoke test do
            // modelo (rede real) não roda neste teste.
            r#"{"api_key":" sk-sintetica-abc ","base_url":"https://api.openai.com/v1","default_model":"modelo-x","is_default":true,"label":" Meu rótulo ","detected_models":[" m1 ","","m1","m2"],"enabled_models":["m1"]}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let providers = response.json["providers"].as_array().unwrap();
        let openai = providers
            .iter()
            .find(|provider| provider["provider"] == "openai")
            .unwrap();
        assert_eq!(openai["configured"], true);
        assert_eq!(openai["masked_key"], mask_api_key("sk-sintetica-abc"));
        assert_eq!(openai["detected_models"], serde_json::json!(["m1", "m2"]));
        assert_eq!(openai["enabled_models"], serde_json::json!(["m1"]));
        assert_eq!(openai["is_active"], true);
        assert_eq!(openai["is_default"], true);
        assert!(!response.body.contains("sk-sintetica-abc"));
        assert!(!response.body.contains("v1:"), "envelope cifrado não vaza");
        let key = vault_key_from_env().unwrap();
        let set_cookie = set_cookie(&response);
        assert!(set_cookie.starts_with("calmon_provider_vault="));
        assert!(set_cookie.contains("Path=/api/v1"));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Lax"));
        assert!(!set_cookie.contains("Secure"));
        let envelope =
            unseal_vault_cookie_envelope(Some(cookie_value_of(&set_cookie)), "ana", &key).unwrap();
        assert_eq!(envelope["entries"]["openai"]["apiKey"], "sk-sintetica-abc");
        let repo = VaultRepository::writable(fixture.db.path()).unwrap();
        let record = repo
            .get_encrypted_provider_vault_record("ana", "session_openai")
            .unwrap()
            .unwrap();
        assert_eq!(
            decrypt_provider_secret(&record.encrypted_api_key, &key).unwrap(),
            "sk-sintetica-abc"
        );
        let records = repo.list_provider_vault_key_records("ana").unwrap();
        let saved = records
            .iter()
            .find(|record| record.key_id == "session_openai")
            .unwrap();
        assert_eq!(saved.label, "Meu rótulo");
        assert_eq!(saved.default_model, "modelo-x");
        let audits: i64 = repo
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM audit_logs WHERE action = 'vault.provider_key.saved'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(audits >= 1);
    }
    #[tokio::test]
    async fn put_settings_valida_provedor_url_e_chave() {
        let (state, _fixture) = app_with_writer().await;
        for (uri, body, expected) in [
            (
                "/api/v1/settings/provider-keys/desconhecido",
                r#"{"api_key":"x"}"#,
                "Provedor externo não suportado. Use",
            ),
            (
                "/api/v1/settings/provider-keys/openai",
                r#"{"api_key":"x","base_url":"http://api.openai.com/v1"}"#,
                "devem usar HTTPS",
            ),
            (
                "/api/v1/settings/provider-keys/nvidia",
                r#"{}"#,
                "Informe a chave de API do provedor NVIDIA.",
            ),
        ] {
            let response = send(state.clone(), Method::PUT, uri, &json_headers(vec![]), body).await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{uri}");
            assert!(
                response.json["detail"].as_str().unwrap().contains(expected),
                "{uri}: {}",
                response.body
            );
            // O wrapper do /api acrescenta o code ao `{detail}` do handler.
            assert_eq!(response.json["code"], "api_error", "{uri}");
        }
    }
    #[tokio::test]
    async fn default_por_provedor_move_o_default_e_sela_cookie() {
        let (state, fixture) = app_with_writer().await;
        let key = vault_key_from_env().unwrap();
        seed_key(
            fixture.db.path(),
            "session_groq",
            "ana",
            "groq",
            "gsk-real",
            false,
        );
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/settings/provider-keys/groq/default",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let providers = response.json["providers"].as_array().unwrap();
        let groq = providers
            .iter()
            .find(|provider| provider["provider"] == "groq")
            .unwrap();
        let openai = providers
            .iter()
            .find(|provider| provider["provider"] == "openai")
            .unwrap();
        assert_eq!(groq["is_default"], true);
        assert_eq!(openai["is_default"], false);
        let set_cookie = set_cookie(&response);
        let envelope =
            unseal_vault_cookie_envelope(Some(cookie_value_of(&set_cookie)), "ana", &key).unwrap();
        assert_eq!(envelope["entries"]["groq"]["isDefault"], true);
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/settings/provider-keys/deepseek/default",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json["detail"],
            "Salve uma chave de API para este provedor antes de ativá-lo como padrão."
        );
        assert!(missing.headers.get(header::SET_COOKIE).is_none());
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/settings/provider-keys/desconhecido/default",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["detail"], "Provedor inválido.");
        // 'gemini' limpa o default (a chave do Gemini é do servidor).
        let cleared = send(
            state,
            Method::POST,
            "/api/v1/settings/provider-keys/gemini/default",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(cleared.status, StatusCode::OK);
        let providers = cleared.json["providers"].as_array().unwrap();
        assert!(providers
            .iter()
            .all(|provider| provider["is_default"] == false));
    }
    #[tokio::test]
    async fn delete_por_provedor_remove_e_atualiza_cookie() {
        let (state, fixture) = app_with_writer().await;
        let key = vault_key_from_env().unwrap();
        seed_key(
            fixture.db.path(),
            "session_openai",
            "ana",
            "openai",
            "sk-real-openai",
            true,
        );
        seed_key(
            fixture.db.path(),
            "session_groq",
            "ana",
            "groq",
            "gsk-real",
            false,
        );
        let response = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/settings/provider-keys/openai",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let set_cookie = set_cookie(&response);
        let envelope =
            unseal_vault_cookie_envelope(Some(cookie_value_of(&set_cookie)), "ana", &key).unwrap();
        assert!(envelope["entries"].get("openai").is_none());
        assert_eq!(envelope["entries"]["groq"]["apiKey"], "gsk-real");
        let repo = VaultRepository::writable(fixture.db.path()).unwrap();
        assert!(repo
            .get_encrypted_provider_vault_record("ana", "openai")
            .unwrap()
            .is_none());
        let invalid = send(
            state,
            Method::DELETE,
            "/api/v1/settings/provider-keys/desconhecido",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["detail"], "Provedor inválido.");
    }
    #[tokio::test]
    async fn default_do_cofre_por_key_id_e_test_de_credencial() {
        let (state, fixture) = app_with_writer().await;
        let key = vault_key_from_env().unwrap();
        seed_key(
            fixture.db.path(),
            "session_groq",
            "ana",
            "groq",
            "gsk-real",
            false,
        );
        let updated = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/vault/session_groq/default",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK, "{}", updated.body);
        assert_eq!(updated.json, serde_json::json!({"status":"updated"}));
        let set_cookie = set_cookie(&updated);
        let envelope =
            unseal_vault_cookie_envelope(Some(cookie_value_of(&set_cookie)), "ana", &key).unwrap();
        assert_eq!(envelope["entries"]["groq"]["isDefault"], true);
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/vault/nao-existe/default",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json["detail"],
            "Credencial não encontrada neste cofre de sessão."
        );
        assert!(missing.headers.get(header::SET_COOKIE).is_none());
        let not_found = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/vault/nao-existe/test",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(not_found.status, StatusCode::NOT_FOUND);
        assert_eq!(not_found.json["status"], "error");
        assert_eq!(
            not_found.json["detail"],
            "Credencial não encontrada no cofre da sessão."
        );
        let unsupported = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/vault/session_custom/test",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(unsupported.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            unsupported.json["detail"],
            "Provedor não suportado para verificação."
        );
        let rotation = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/vault/session_openai/test",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(rotation.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            rotation.json["detail"],
            "A chave criptografada precisará ser reinserida após rotação da chave mestra."
        );
    }
    #[tokio::test]
    async fn test_de_provedor_sem_chave_responde_o_resultado_do_node() {
        let (state, _fixture) = app_with_writer().await;
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/settings/provider-keys/desconhecido/test",
            &json_headers(vec![]),
            "{}",
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["detail"], "Provedor externo não suportado.");
        let no_key = send(
            state.clone(),
            Method::POST,
            "/api/v1/settings/provider-keys/nvidia/test",
            &json_headers(vec![]),
            "{}",
        )
        .await;
        assert_eq!(no_key.status, StatusCode::BAD_REQUEST, "{}", no_key.body);
        assert_eq!(no_key.json["ok"], false);
        assert_eq!(no_key.json["provider"], "nvidia");
        assert_eq!(no_key.json["status_code"], 400);
        assert_eq!(no_key.json["latency_ms"], 0);
        assert_eq!(no_key.json["endpoint_host"], "integrate.api.nvidia.com");
        assert_eq!(no_key.json["models_detected"], serde_json::json!([]));
        assert_eq!(
            no_key.json["message"],
            "Informe uma chave de API válida antes de testar a conexão."
        );
        assert_eq!(
            no_key.json["state"]["storage_security"]["owner_user_id"],
            "ana"
        );
        // Registro do fixture (chave não decifrável) → mesma resposta de "sem
        // chave", sem rede, e o resultado é gravado no cofre sob lease.
        let undecryptable = send(
            state.clone(),
            Method::POST,
            "/api/v1/settings/provider-keys/openai/test",
            &json_headers(vec![]),
            "{}",
        )
        .await;
        assert_eq!(
            undecryptable.status,
            StatusCode::BAD_REQUEST,
            "{}",
            undecryptable.body
        );
        assert_eq!(
            undecryptable.json["message"],
            "Informe uma chave de API válida antes de testar a conexão."
        );
        let openai = undecryptable.json["state"]["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["provider"] == "openai")
            .unwrap();
        assert_eq!(openai["last_test_status"], "error");
        assert_eq!(openai["last_status_code"], 400);
    }
    #[tokio::test]
    async fn inventory_sem_storage_responde_503() {
        let state = AppState::new("4.2.1");
        let response = send(
            state,
            Method::GET,
            "/api/v1/models",
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    #[tokio::test]
    async fn inventory_monta_o_payload_do_node_sem_probe() {
        let _env = clean_provider_env();
        init_vault_key_env();
        let (state, _fixture) = app().await;
        let hardware_state = serde_json::json!({
            "profiles": [{
                "id": "hw-teste",
                "label": "Contrato",
                "owner": "Contrato",
                "cpu": "CPU",
                "ram_gb": 16,
                "gpu_name": "GPU",
                "vram_gb": 0,
                "ollama_url": "http://127.0.0.1:1",
                "is_active": true,
            }],
            "active_profile_id": "hw-teste",
            "provider_connectivity": {
                "ollama_connected": false,
                "huggingface_connected": false,
                "gemini_connected": false,
            },
        });
        let response = send(
            state,
            Method::GET,
            "/api/v1/models",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hardware-state", &hardware_state.to_string()),
            ],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["runtime"], "online");
        assert_eq!(response.json["status"], "online");
        assert_eq!(response.json["ollama_reachable"], false);
        assert_eq!(response.json["models"], serde_json::json!([]));
        assert_eq!(response.json["active_model"], "modelo-x");
        assert_eq!(response.json["hybrid_gateway"]["enabled"], true);
        assert_eq!(response.json["hybrid_gateway"]["provider"], "OpenAI (GPT)");
        assert_eq!(response.json["hybrid_gateway"]["max_budget_usd"], 25);
        assert_eq!(response.json["hybrid_gateway"]["current_spend_usd"], 0.42);
        let online = response.json["online_models"].as_array().unwrap();
        assert_eq!(online.len(), 2, "{}", response.body);
        assert_eq!(online[0]["name"], "modelo-x");
        assert_eq!(online[0]["provider"], "OpenAI (GPT) · Padrão");
        assert_eq!(online[0]["role"], "Cofre Protegido da Sessão");
        assert_eq!(online[0]["capabilities"], serde_json::json!(["text"]));
        assert_eq!(online[1]["provider"], "Groq Cloud");
    }
    #[tokio::test]
    async fn inventory_com_ollama_anexa_modelos_locais_e_capacidades() {
        let _env = clean_provider_env();
        init_vault_key_env();
        async fn tags() -> axum::Json<serde_json::Value> {
            axum::Json(serde_json::json!({"models": [
                {"name": "llama3.2:3b", "size": 2_000_000_000.0, "family": "llama",
                 "modified_at": "2026-01-01T00:00:00.000Z"},
                {"name": "flux.1-schnell", "size": 12_000_000_000.0}
            ]}))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = axum::Router::new().route("/api/tags", axum::routing::get(tags));
            let _ = axum::serve(listener, app).await;
        });
        let (state, _fixture) = app().await;
        let hardware_state = serde_json::json!({
            "profiles": [{"id": "hw-teste", "ollama_url": format!("http://{address}")}],
            "active_profile_id": "hw-teste",
            "provider_connectivity": {
                "ollama_connected": true,
                "huggingface_connected": false,
                "gemini_connected": false,
            },
        });
        let response = send(
            state,
            Method::GET,
            "/api/v1/models",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hardware-state", &hardware_state.to_string()),
            ],
            "",
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["runtime"], "hybrid");
        assert_eq!(response.json["ollama_reachable"], true);
        assert_eq!(response.json["models"].as_array().unwrap().len(), 2);
        assert_eq!(response.json["local_models"][0]["name"], "llama3.2:3b");
        assert_eq!(response.json["local_models"][0]["size_gb"], 2);
        assert_eq!(response.json["local_models"][0]["quantization"], "Local");
        assert_eq!(response.json["local_models"][1]["family"], "ollama");
        // O provedor default do cofre (OpenAI) vence o modelo local na escolha
        // do modelo ativo, como no Node.
        assert_eq!(response.json["active_model"], "modelo-x");
    }
    #[tokio::test]
    async fn inventory_usa_a_config_hibrida_do_header() {
        let _env = clean_provider_env();
        init_vault_key_env();
        let (state, _fixture) = app().await;
        let hardware_state = serde_json::json!({
            "profiles": [{"id": "hw-teste", "ollama_url": "http://127.0.0.1:1"}],
            "active_profile_id": "hw-teste",
            "provider_connectivity": {"ollama_connected": false, "gemini_connected": false},
        });
        let hybrid_config = serde_json::json!({
            "provider_name": "openai",
            "enabled": true,
            "base_url": "https://api.openai.com/v1",
            "default_model": "gpt-4o-mini",
            "max_budget_usd": 10,
            "current_spend_usd": 1.5,
            "has_api_key": true,
        });
        let response = send(
            state,
            Method::GET,
            "/api/v1/models",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hardware-state", &hardware_state.to_string()),
                ("x-calmon-hybrid-config", &hybrid_config.to_string()),
            ],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["hybrid_gateway"]["max_budget_usd"], 10);
        assert_eq!(response.json["hybrid_gateway"]["current_spend_usd"], 1.5);
    }
    #[test]
    fn capacidades_e_modelos_aposentados_como_o_node() {
        use super::{is_deprecated_model_name, resolve_model_capabilities};
        assert_eq!(resolve_model_capabilities(None), vec!["text"]);
        assert_eq!(
            resolve_model_capabilities(Some("text-embedding-3")),
            vec!["embedding"]
        );
        assert_eq!(resolve_model_capabilities(Some("veo-3")), vec!["video"]);
        assert_eq!(resolve_model_capabilities(Some("dall-e-3")), vec!["image"]);
        assert_eq!(
            resolve_model_capabilities(Some("gemini-2.5-image")),
            vec!["image"]
        );
        assert_eq!(
            resolve_model_capabilities(Some("gpt-4o-mini")),
            vec!["text"]
        );
        assert!(is_deprecated_model_name("meta/llama-3.1-70b-instruct"));
        assert!(is_deprecated_model_name("meta/llama-3.1-70b-instruct-v1"));
        assert!(is_deprecated_model_name(
            "nvidia/minimaxai/minimax-m3.1-flash"
        ));
        assert!(is_deprecated_model_name(
            "nvidia/meta/llama-3.1-8b-instruct"
        ));
        assert!(!is_deprecated_model_name("meta/llama-3.2-3b-instruct"));
        assert!(!is_deprecated_model_name("  "));
    }
    #[tokio::test]
    async fn health_com_provedores_indecifraveis_nao_faz_rede() {
        let _env = clean_provider_env();
        init_vault_key_env();
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/settings/provider-keys/health",
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let results = response.json["results"].as_array().unwrap();
        assert_eq!(results.len(), 2, "{}", response.body);
        for item in results {
            assert_eq!(item["ok"], false);
            assert_eq!(item["status_code"], 400);
            assert_eq!(item["latency_ms"], 0);
            assert_eq!(
                item["message"],
                "Informe uma chave de API válida antes de testar a conexão."
            );
        }
        assert!(response.json["gemini_health"].is_null());
    }
    #[tokio::test]
    async fn vault_test_de_chave_indecifravel_responde_o_400_do_node() {
        init_vault_key_env();
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/models/vault/session_openai/test",
            &json_headers(vec![]),
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json["detail"],
            "A chave criptografada precisará ser reinserida após rotação da chave mestra."
        );
        // O wrapper do /api acrescenta o code ao `{status, detail}` do handler.
        assert_eq!(response.json["code"], "api_error");
    }
    #[tokio::test]
    async fn hybrid_config_test_do_ollama_usa_o_perfil_persistido() {
        let _env = clean_provider_env();
        async fn tags() -> axum::Json<serde_json::Value> {
            axum::Json(serde_json::json!({"models": [{"name": "llama3.2:3b", "size": 10}]}))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = axum::Router::new().route("/api/tags", axum::routing::get(tags));
            let _ = axum::serve(listener, app).await;
        });
        let (state, fixture) = app().await;
        seed_namespace(
            fixture.db.path(),
            "hardware_profile",
            serde_json::json!({
                "profiles": [{
                    "id": "hw-teste",
                    "label": "Contrato",
                    "owner": "Contrato",
                    "cpu": "CPU",
                    "ram_gb": 16,
                    "gpu_name": "GPU",
                    "vram_gb": 0,
                    "ollama_url": format!("http://{address}"),
                    "is_active": true,
                }],
                "active_profile_id": "hw-teste",
                "provider_connectivity": {"ollama_connected": true, "huggingface_connected": false, "gemini_connected": false},
            }),
        );
        let response = send(
            state,
            Method::POST,
            "/api/v1/models/hybrid-config/test",
            &json_headers(vec![("x-calmon-hybrid-config", "{}")]),
            r#"{"provider_name":"ollama"}"#,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["success"], true);
        assert_eq!(
            response.json["message"],
            "Ollama conectado (1 modelos locais encontrados)."
        );
    }
    #[tokio::test]
    async fn hybrid_config_test_do_provedor_externo_sem_chave() {
        let _env = clean_provider_env();
        init_vault_key_env();
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/models/hybrid-config/test",
            &json_headers(vec![("x-calmon-hybrid-config", "{}")]),
            r#"{"provider_name":"openai"}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["success"], false);
        assert_eq!(response.json["latency_ms"], 0);
        assert_eq!(
            response.json["error"],
            "Informe uma chave de API válida antes de testar a conexão."
        );
        assert_eq!(response.json["models_detected"], serde_json::json!([]));
    }
    #[tokio::test]
    async fn health_sem_provedores_configurados_devolve_o_payload_vazio() {
        let _env = clean_provider_env();
        init_vault_key_env();
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/settings/provider-keys/health",
            &[("x-calmon-session", "sess-carla")],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["results"], serde_json::json!([]));
        assert!(response.json["gemini_health"].is_null());
        assert!(response.json["checked_at"].as_str().unwrap().ends_with('Z'));
        assert_eq!(
            response.json["state"]["storage_security"]["owner_user_id"],
            "carla"
        );
    }
    #[tokio::test]
    async fn hybrid_config_le_e_grava_com_estado_vindo_do_proxy() {
        let (state, fixture) = app_with_writer().await;
        let key = vault_key_from_env().unwrap();
        let current = r#"{"provider_name":"gemini","enabled":true,"base_url":"http://127.0.0.1:11434","default_model":"gemini-4-hydrogen","max_budget_usd":25,"current_spend_usd":0.42,"has_api_key":false}"#;
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/models/hybrid-config",
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        // Sem o proxy Node, o GET usa o snapshot persistido ou os defaults.
        assert_eq!(missing.status, StatusCode::OK, "{}", missing.body);
        assert_eq!(missing.json["provider_name"], "gemini");
        assert_eq!(missing.json["default_model"], "gemini-4-hydrogen");
        assert_eq!(missing.json["max_budget_usd"], serde_json::json!(25));
        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/models/hybrid-config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hybrid-config", "[1]"),
            ],
            "",
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_hybrid_config_header");
        let read = send(
            state.clone(),
            Method::GET,
            "/api/v1/models/hybrid-config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hybrid-config", current),
            ],
            "",
        )
        .await;
        assert_eq!(read.status, StatusCode::OK);
        assert_eq!(read.json["provider_name"], "gemini");
        assert_eq!(read.json["max_budget_usd"], serde_json::json!(25));
        let cookie = sealed_cookie(&key, "ana", serde_json::json!({}));
        let saved = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/hybrid-config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hybrid-config", current),
                ("cookie", &cookie),
                ("content-type", "application/json"),
            ],
            r#"{"provider_name":"openai","api_key":"sk-hybrid-abc","base_url":"https://api.openai.com/v1","default_model":"gpt-4o-mini","max_budget_usd":"12.5"}"#,
        )
        .await;
        assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
        assert_eq!(saved.json["provider_name"], "openai");
        assert_eq!(saved.json["default_model"], "gpt-4o-mini");
        assert_eq!(saved.json["base_url"], "https://api.openai.com/v1");
        assert_eq!(saved.json["max_budget_usd"], serde_json::json!(12.5));
        assert_eq!(saved.json["has_api_key"], true);
        assert!(!saved.body.contains("sk-hybrid-abc"));
        let set_cookie = set_cookie(&saved);
        let envelope =
            unseal_vault_cookie_envelope(Some(cookie_value_of(&set_cookie)), "ana", &key).unwrap();
        assert_eq!(envelope["entries"]["openai"]["apiKey"], "sk-hybrid-abc");
        let repo = VaultRepository::writable(fixture.db.path()).unwrap();
        let record = repo
            .get_encrypted_provider_vault_record("ana", "session_openai")
            .unwrap()
            .unwrap();
        assert_eq!(
            decrypt_provider_secret(&record.encrypted_api_key, &key).unwrap(),
            "sk-hybrid-abc"
        );
        let invalid_json = send(
            state.clone(),
            Method::POST,
            "/api/v1/models/hybrid-config",
            &json_headers(vec![("x-calmon-hybrid-config", current)]),
            "{nao-e-json",
        )
        .await;
        assert_eq!(invalid_json.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_json.json["code"], "invalid_json");
        // Gemini sem chave no ambiente → resposta determinística do Node.
        let _env = clean_provider_env();
        let gemini_test = send(
            state,
            Method::POST,
            "/api/v1/models/hybrid-config/test",
            &json_headers(vec![("x-calmon-hybrid-config", current)]),
            "{}",
        )
        .await;
        assert_eq!(gemini_test.status, StatusCode::OK, "{}", gemini_test.body);
        assert_eq!(gemini_test.json["success"], false);
        assert_eq!(gemini_test.json["latency_ms"], 32);
        assert_eq!(
            gemini_test.json["error"],
            "GEMINI_API_KEY não encontrada no ambiente do servidor."
        );
    }
    #[tokio::test]
    async fn hybrid_config_sem_header_le_snapshot_persistido() {
        let (state, fixture) = app_with_writer().await;
        seed_namespace(
            fixture.db.path(),
            "hybrid_config",
            serde_json::json!({
                "provider_name": "ollama",
                "enabled": false,
                "base_url": "http://127.0.0.1:11434",
                "default_model": "llama3.2:3b",
                "max_budget_usd": 7,
                "current_spend_usd": 0.5
            }),
        );
        let response = send(
            state,
            Method::GET,
            "/api/v1/models/hybrid-config",
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["provider_name"], "ollama");
        assert_eq!(response.json["enabled"], false);
        assert_eq!(response.json["default_model"], "llama3.2:3b");
        assert_eq!(response.json["max_budget_usd"], serde_json::json!(7));
    }
    #[tokio::test]
    async fn hardware_get_com_worker_anexa_scan_e_recomenda() {
        let _env = clean_provider_env();
        let fixture = fixture().await;
        seed_namespace(
            fixture.db.path(),
            "agents_list",
            serde_json::json!([
                {"role": "sentinel_security", "name": "Sentinela", "proper_name": "Kira", "category": "security"},
                {"role": "calmon_master", "name": "Maestro", "proper_name": "Maestro", "category": "orchestration"},
            ]),
        );
        seed_namespace(
            fixture.db.path(),
            "hardware_profile",
            serde_json::json!({
                "profiles": [hardware_profile("nb-teste", 32, 8)],
                "active_profile_id": "nb-teste",
                "provider_connectivity": {
                    "ollama_connected": true,
                    "huggingface_connected": true,
                    "gemini_connected": true,
                },
            }),
        );
        let (worker_url, server) = fake_hardware_worker().await;
        let state = AppState::new("4.2.1")
            .with_storage(fixture.db.clone())
            .with_python_worker(calmon_services::python_worker::PythonWorkerConfig::new(
                worker_url,
            ));
        let response = send(
            state,
            Method::GET,
            HARDWARE,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["active_profile_id"], "nb-teste");
        assert_eq!(response.json["profiles"][0]["is_active"], true);
        assert_eq!(response.json["providers"]["ollama_connected"], true);
        assert_eq!(response.json["providers"]["gemini_connected"], true);
        assert_eq!(response.json["providers"]["gemini_api_configured"], false);
        // Sem probe do Ollama no estado, vale o fallback do Node.
        assert_eq!(response.json["providers"]["ollama_reachable"], false);
        assert_eq!(
            response.json["providers"]["ollama_latency_ms"],
            serde_json::json!(0)
        );
        assert_eq!(response.json["worker_hardware"]["os"], "windows");
        assert_eq!(response.json["worker_hardware"]["has_nvidia_cuda"], true);
        let recommendations = response.json["recommendations"].as_array().unwrap();
        assert_eq!(recommendations.len(), 2);
        assert_eq!(recommendations[0]["agent_role"], "sentinel_security");
        assert_eq!(recommendations[0]["recommended_model"], "llama3.1:8b");
        assert_eq!(recommendations[0]["execution_mode"], "LOCAL");
        assert_eq!(recommendations[0]["provider"], "ollama");
        assert_eq!(recommendations[0]["fit_tier"], "gpu_smooth");
        // 4.8 precisa sair `4.8` e 0 como `0` (JSON.stringify do JS).
        assert!(response.body.contains(r#""required_vram_gb":4.8"#));
        assert_eq!(recommendations[1]["agent_role"], "calmon_master");
        assert_eq!(recommendations[1]["execution_mode"], "ONLINE");
        assert_eq!(recommendations[1]["provider"], "gemini");
    }
    #[tokio::test]
    async fn hardware_get_sem_worker_devolve_o_advisor() {
        let _env = clean_provider_env();
        let (state, _fixture) = app().await;
        // Porta fechada: o cliente do worker devolve None (offline).
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new("http://127.0.0.1:9"),
        );
        let response = send(
            state,
            Method::GET,
            HARDWARE,
            &[("x-calmon-session", SESSION)],
            "",
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert!(response.json.get("worker_hardware").is_none());
        // Defaults do boot do Express (sem a detecção da máquina real).
        assert_eq!(response.json["profiles"].as_array().unwrap().len(), 2);
        assert_eq!(response.json["active_profile_id"], "nb-engenharia");
        assert_eq!(response.json["providers"]["ollama_connected"], true);
        assert_eq!(response.json["providers"]["gemini_connected"], false);
        assert_eq!(response.json["recommendations"], serde_json::json!([]));
    }
    #[tokio::test]
    async fn hardware_put_normaliza_persiste_e_troca_o_ativo() {
        let (state, fixture) = app_with_writer().await;
        let saved = send(
            state.clone(),
            Method::PUT,
            HARDWARE,
            &json_headers(vec![]),
            r#"{"profile":{"id":"nb-novo","label":"  Meu PC  ","owner":"  Pessoal  ","cpu":" Ryzen ","ram_gb":300,"gpu_name":" RTX ","vram_gb":-3,"ollama_url":"http://192.168.1.24:11434/"}}"#,
        )
        .await;
        assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
        assert_eq!(saved.json["active_profile_id"], "nb-novo");
        let profile = saved.json["profiles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|profile| profile["id"] == "nb-novo")
            .unwrap();
        assert_eq!(profile["label"], "Meu PC");
        assert_eq!(profile["owner"], "Pessoal");
        assert_eq!(profile["cpu"], "Ryzen");
        assert_eq!(profile["ram_gb"], serde_json::json!(256));
        assert_eq!(profile["gpu_name"], "RTX");
        assert_eq!(profile["vram_gb"], serde_json::json!(0));
        assert_eq!(profile["ollama_url"], "http://127.0.0.1:11434");
        assert_eq!(profile["is_active"], true);
        let persisted = read_namespace(fixture.db.path(), "hardware_profile");
        assert_eq!(persisted["active_profile_id"], "nb-novo");
        assert_eq!(persisted["profiles"].as_array().unwrap().len(), 3);
        assert!(persisted["provider_connectivity"].is_object());
        // Só `active_profile_id`: troca o ativo entre perfis existentes.
        let switched = send(
            state,
            Method::PUT,
            HARDWARE,
            &json_headers(vec![]),
            r#"{"active_profile_id":"nb-engenharia"}"#,
        )
        .await;
        assert_eq!(switched.status, StatusCode::OK, "{}", switched.body);
        assert_eq!(switched.json["active_profile_id"], "nb-engenharia");
        let persisted = read_namespace(fixture.db.path(), "hardware_profile");
        assert_eq!(persisted["active_profile_id"], "nb-engenharia");
    }
    #[tokio::test]
    async fn hardware_put_sem_writer_responde_503() {
        let (state, _fixture) = app().await;
        let response = send(state, Method::PUT, HARDWARE, &json_headers(vec![]), "{}").await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn hardware_valida_corpo_e_header_de_estado() {
        let (state, _fixture) = app().await;
        let invalid_json = send(
            state.clone(),
            Method::PUT,
            HARDWARE,
            &json_headers(vec![]),
            "{nao-e-json",
        )
        .await;
        assert_eq!(invalid_json.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_json.json["code"], "invalid_json");
        let invalid_state = send(
            state.clone(),
            Method::GET,
            HARDWARE,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-hardware-state", "[1]"),
            ],
            "",
        )
        .await;
        assert_eq!(invalid_state.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_state.json["code"], "invalid_hardware_state_header");
        // Header do proxy vence os defaults e traz o probe pronto do Ollama.
        let header_state = send(
            state,
            Method::GET,
            HARDWARE,
            &[
                ("x-calmon-session", SESSION),
                (
                    "x-calmon-hardware-state",
                    r#"{"profiles":[{"id":"nb-header","label":"H","owner":"O","cpu":"C","ram_gb":16,"gpu_name":"G","vram_gb":4,"ollama_url":"http://127.0.0.1:11434"}],"active_profile_id":"nb-header","provider_connectivity":{"ollama_connected":true,"huggingface_connected":false,"gemini_connected":false},"ollama_probe":{"reachable":true,"latencyMs":12,"models":[{"name":"qwen2.5-coder:14b"}]}}"#,
                ),
            ],
            "",
        )
        .await;
        assert_eq!(header_state.status, StatusCode::OK, "{}", header_state.body);
        assert_eq!(header_state.json["active_profile_id"], "nb-header");
        assert_eq!(header_state.json["providers"]["ollama_reachable"], true);
        assert_eq!(
            header_state.json["providers"]["ollama_latency_ms"],
            serde_json::json!(12)
        );
        let keys: Vec<&str> = header_state.json["providers"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "ollama_connected",
                "huggingface_connected",
                "gemini_connected",
                "gemini_api_configured",
                "ollama_reachable",
                "ollama_latency_ms",
            ]
        );
    }
    // ---- `POST /models/arena` contra um provedor SSE falso ----
    use crate::control_plane::assistant_loop::AssistantRuntime;
    use axum::body::Bytes as AxumBytes;
    use axum::extract::State as AxumState;
    use axum::routing::post as axum_post;
    use axum::Router as AxumRouter;
    use calmon_services::provider::OpenAiClient;
    use std::sync::Mutex;
    use tokio::net::TcpListener;
    #[derive(Clone, Default)]
    struct ArenaProvider {
        captured: Arc<Mutex<Vec<serde_json::Value>>>,
    }
    /// Provedor OpenAI-compatible falso: ecoa o modelo pedido no texto e falha
    /// quando o modelo contém "falha".
    async fn arena_provider_handler(
        AxumState(fake): AxumState<ArenaProvider>,
        body: AxumBytes,
    ) -> axum::response::Response {
        let payload: serde_json::Value =
            serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
        if let Ok(mut captured) = fake.captured.lock() {
            captured.push(payload.clone());
        }
        let model = payload
            .get("model")
            .and_then(|model| model.as_str())
            .unwrap_or("")
            .to_owned();
        if model.contains("falha") {
            return axum::response::Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .body(Body::from("provedor fora do ar"))
                .unwrap();
        }
        let script = [
            format!(
                "data: {}\n\n",
                serde_json::json!({
                    "choices": [{ "index": 0, "delta": { "content": format!("resposta de {model}") } }]
                })
            ),
            format!(
                "data: {}\n\n",
                serde_json::json!({
                    "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }]
                })
            ),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat();
        axum::response::Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap()
    }
    async fn spawn_arena_provider() -> (
        String,
        tokio::task::JoinHandle<()>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let fake = ArenaProvider::default();
        let captured = fake.captured.clone();
        let app = AxumRouter::new()
            .route("/v1/chat/completions", axum_post(arena_provider_handler))
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task, captured)
    }
    /// App com o runtime injetado apontando para o provedor falso.
    async fn arena_app() -> (
        AppState,
        Fixture,
        String,
        tokio::task::JoinHandle<()>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        let (state, fixture) = app().await;
        let (base_url, server, captured) = spawn_arena_provider().await;
        let client = OpenAiClient::builder(base_url.clone(), "test")
            .build()
            .expect("cliente");
        let runtime = AssistantRuntime {
            client,
            model: "runtime-model".to_owned(),
            max_steps: 2,
            fallback_clients: Vec::new(),
            is_local: false,
        };
        (
            state.with_assistant_loop(Arc::new(runtime)),
            fixture,
            base_url,
            server,
            captured,
        )
    }
    #[tokio::test]
    async fn arena_roda_os_dois_lados_em_paralelo_no_runtime() {
        let _env = clean_provider_env();
        let (state, _fixture, _base_url, server, captured) = arena_app().await;
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"  Explique phishing  ","model_a":"gemini-4-hydrogen","model_b":"qwen2.5:7b"}"#,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let left = &response.json["left"];
        assert_eq!(left["model_requested"], "gemini-4-hydrogen");
        assert_eq!(left["model_used"], "runtime-model");
        assert_eq!(left["provider"], "openai_compatible");
        assert_eq!(left["execution_mode"], "ONLINE");
        assert_eq!(left["text"], "resposta de runtime-model");
        assert_eq!(left["reasoning"], "");
        assert_eq!(left["sources"], serde_json::json!([]));
        assert!(left["routing_note"].is_string());
        assert!(left.get("error").is_none());
        let right = &response.json["right"];
        assert_eq!(right["model_requested"], "qwen2.5:7b");
        assert_eq!(right["model_used"], "qwen2.5:7b");
        assert_eq!(right["text"], "resposta de qwen2.5:7b");
        assert!(right.get("routing_note").is_none());
        // As duas chamadas chegaram ao provedor com o prompt normalizado.
        let captured = captured.lock().unwrap();
        assert_eq!(captured.len(), 2);
        for request in captured.iter() {
            let messages = request["messages"].as_array().unwrap();
            assert!(messages[0]["content"]
                .as_str()
                .unwrap()
                .contains("Modo Arena"));
            assert_eq!(messages[1]["content"], "Explique phishing");
        }
    }
    #[tokio::test]
    async fn arena_sem_prompt_responde_400_com_a_mensagem_do_express() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"   "}"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json,
            serde_json::json!({
                "detail": "Digite um prompt para comparar os modelos na Arena.",
                "code": "api_error",
            })
        );
    }
    #[tokio::test]
    async fn arena_modelo_invalido_responde_400_invalid_json() {
        // O Node não valida modelos (`String(...).trim()`): o único 400 do
        // corpo é o parser do Express, reproduzido pelo `ModelsError::InvalidJson`.
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"oi","model_a": }"#,
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_json");
        assert_eq!(response.json["status"], 400);
    }
    #[tokio::test]
    async fn arena_coage_modelos_como_o_express() {
        let _env = clean_provider_env();
        let (state, _fixture, _base_url, server, captured) = arena_app().await;
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"oi","model_a":42,"model_b":"   "}"#,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        // `String(42)` e `String('   ').trim()`: nenhum modelo é recusado.
        assert_eq!(response.json["left"]["model_requested"], "42");
        assert_eq!(response.json["left"]["model_used"], "42");
        assert_eq!(response.json["right"]["model_requested"], "");
        assert_eq!(response.json["right"]["model_used"], "runtime-model");
        let models: Vec<String> = captured
            .lock()
            .unwrap()
            .iter()
            .filter_map(|request| request["model"].as_str().map(str::to_owned))
            .collect();
        assert!(models.contains(&"42".to_owned()), "{models:?}");
        assert!(models.contains(&"runtime-model".to_owned()), "{models:?}");
    }
    #[tokio::test]
    async fn arena_erro_do_provedor_vira_lado_com_erro_como_o_node() {
        let _env = clean_provider_env();
        let (state, _fixture, _base_url, server, _captured) = arena_app().await;
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"oi","model_a":"falha-model","model_b":"gemini-4-hydrogen"}"#,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let left = &response.json["left"];
        assert_eq!(left["model_requested"], "falha-model");
        assert_eq!(left["model_used"], "falha-model");
        assert_eq!(left["execution_mode"], "LOCAL");
        assert_eq!(left["provider"], "ollama");
        assert_eq!(left["latency_ms"], 0);
        assert_eq!(left["text"], "");
        assert!(left.get("reasoning").is_none());
        assert!(left.get("sources").is_none());
        let error = left["error"].as_str().unwrap();
        assert!(error.contains("HTTP 500"), "{error}");
        // O outro lado não é afetado pela falha.
        assert_eq!(response.json["right"]["text"], "resposta de runtime-model");
    }
    #[tokio::test]
    async fn arena_sem_runtime_devolve_lados_com_erro_como_o_node() {
        let _env = clean_provider_env();
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"oi","model_a":"gpt-4o-mini","model_b":"gemini-3.1-flash-lite"}"#,
        )
        .await;
        // O `runSide` do Node captura a falha: a resposta é 200 com os lados.
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let expected = "Nenhum provedor de IA disponível. Configure uma chave de API em Configurações > Chaves de API ou instale um modelo local no Ollama.";
        assert_eq!(response.json["left"]["error"], expected);
        assert_eq!(response.json["left"]["model_used"], "gpt-4o-mini");
        assert_eq!(response.json["left"]["execution_mode"], "ONLINE");
        assert_eq!(response.json["left"]["provider"], "openai");
        assert_eq!(response.json["right"]["error"], expected);
        assert_eq!(response.json["right"]["execution_mode"], "ONLINE");
        assert_eq!(response.json["right"]["provider"], "gemini");
    }
    #[tokio::test]
    async fn arena_usa_a_credencial_do_cofre_quando_o_node_usaria() {
        init_vault_key_env();
        let _env = clean_provider_env();
        let (state, fixture, base_url, server, _captured) = arena_app().await;
        let key = vault_key_from_env().unwrap();
        let repo = VaultRepository::writable(fixture.db.path()).unwrap();
        repo.upsert_provider_vault_key(&UpsertProviderVaultKeyInput {
            key_id: "session_openai".to_owned(),
            owner_user_id: "ana".to_owned(),
            provider: "openai".to_owned(),
            label: "OpenAI".to_owned(),
            encrypted_api_key: Some(encrypt_provider_secret("sk-cofre", &key).unwrap()),
            masked_key: Some(mask_api_key("sk-cofre")),
            base_url: base_url.clone(),
            default_model: "gpt-arena".to_owned(),
            detected_models: None,
            enabled_models: None,
            is_active: true,
            is_default: true,
        })
        .unwrap();
        let response = send(
            state,
            Method::POST,
            ARENA,
            &json_headers(vec![]),
            r#"{"prompt":"oi","model_a":"gpt-arena","model_b":"gemini-4-hydrogen"}"#,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        // O modelo inferido (gpt-*) usa a credencial do cofre: o provedor do
        // lado é o dono da chave, não o runtime.
        assert_eq!(response.json["left"]["provider"], "openai");
        assert_eq!(response.json["left"]["model_used"], "gpt-arena");
        assert_eq!(response.json["left"]["text"], "resposta de gpt-arena");
        assert_eq!(response.json["right"]["provider"], "openai_compatible");
    }
}
