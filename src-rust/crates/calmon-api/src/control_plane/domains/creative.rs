//! Capacidades de Criativo (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/creative.ts`:
//! `studio.creative.list`, `generate_image`, `generate_video`,
//! `generate_music`, `create_spreadsheet`, `refine` e `export`.
//!
//! O estado `controlPlaneState.creativeJobs`/`artifacts` do Node vira
//! [`CreativeState`], protegido por `Mutex` e compartilhado pelos handlers,
//! com os mesmos tetos (`MAX_JOBS = 200`, mais novo primeiro). Cada escrita
//! registra a operação inversa no ledger de undo do gateway, como
//! `ctx.registerUndo` no Node.

use std::sync::{Arc, Mutex, MutexGuard};

use calmon_storage::{js_string, json_number};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use base64::Engine as _;

use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};
use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::control_plane::hash::format_f64_js;
use crate::control_plane::live_transport::base64_encode;

/// Teto de jobs e artefatos em memória (`MAX_JOBS` de `state.ts`).
pub const MAX_JOBS: usize = 200;

/// Lista de artefatos devolvida por `studio.creative.list`.
pub const LIST_ARTIFACTS_LIMIT: usize = 20;

/// Teto do recorte do prompt no título do artefato de exportação.
pub const EXPORT_TITLE_PROMPT_MAX: usize = 60;

/// Job criativo (`CreativeJob` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreativeJob {
    pub id: String,
    pub kind: String,
    pub prompt: String,
    pub status: String,
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    pub created_at: String,
    pub updated_at: String,
}

/// Artefato criativo (`ArtifactRecord` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactRecord {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub mime_type: String,
    pub size_bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub created_at: String,
}

/// Estado em memória do domínio criativo.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CreativeState {
    /// Jobs criativos, mais novo primeiro (`creativeJobs`).
    pub jobs: Vec<CreativeJob>,
    /// Artefatos gerados, mais novo primeiro (`artifacts`).
    pub artifacts: Vec<ArtifactRecord>,
}

impl CreativeState {
    /// Insere um job no início e aplica o teto de `MAX_JOBS`.
    pub fn push_job(&mut self, job: CreativeJob) -> CreativeJob {
        self.jobs.insert(0, job);
        self.jobs.truncate(MAX_JOBS);
        self.jobs
            .first()
            .cloned()
            .expect("job recém-inserido existe")
    }

    /// Insere um artefato no início e aplica o teto de `MAX_JOBS`.
    pub fn push_artifact(&mut self, artifact: ArtifactRecord) -> ArtifactRecord {
        self.artifacts.insert(0, artifact);
        self.artifacts.truncate(MAX_JOBS);
        self.artifacts
            .first()
            .cloned()
            .expect("artefato recém-inserido existe")
    }

    /// Remove um artefato pelo id (`artifacts.filter(...)` do undo do Node).
    pub fn remove_artifact(&mut self, artifact_id: &str) {
        self.artifacts.retain(|item| item.id != artifact_id);
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `String(text).trim()` do JavaScript.
pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `String(input.prompt || '').trim()`.
fn prompt_of(input: &Value) -> String {
    let raw = match input.get("prompt") {
        Some(Value::String(text)) => text.as_str(),
        Some(Value::Null) | None => "",
        Some(other) => return js_trim(&js_string(other)).to_owned(),
    };
    js_trim(raw).to_owned()
}

/// Campo de string opcional com semântica do `||` (string vazia cai no default).
pub(crate) fn non_empty_string<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

/// `studio.creative.list`.
fn list(state: &Mutex<CreativeState>, input: &Value) -> Result<Value, String> {
    let state = lock(state);
    let kind = non_empty_string(input, "kind");
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .map(|value| value as usize)
        .unwrap_or(20);
    let jobs = state
        .jobs
        .iter()
        .filter(|job| kind.is_none_or(|kind| job.kind == kind))
        .take(limit)
        .cloned()
        .collect::<Vec<_>>();
    let artifacts = state
        .artifacts
        .iter()
        .take(LIST_ARTIFACTS_LIMIT)
        .cloned()
        .collect::<Vec<_>>();
    Ok(json!({ "jobs": jobs, "artifacts": artifacts }))
}

/// Maps a creative kind to the provider label that handles it.
/// Retorna (chave, nome_do_provedor) se houver chave de API configurada.
fn creative_api_key() -> Option<(String, &'static str)> {
    if let Ok(v) = std::env::var("NVIDIA_API_KEY") {
        if !v.is_empty() {
            return Some((v, "nvidia"));
        }
    }
    if let Ok(v) = std::env::var("OPENAI_API_KEY") {
        if !v.is_empty() {
            return Some((v, "openai"));
        }
    }
    // Hugging Face: usado apenas quando não houver chave OpenAI (nem NVIDIA).
    if let Ok(v) = std::env::var("HF_TOKEN") {
        if !v.is_empty() {
            return Some((v, "huggingface"));
        }
    }
    if let Ok(v) = std::env::var("FREEAI_API_KEY") {
        if !v.is_empty() {
            return Some((v, "freeai"));
        }
    }
    if let Ok(v) = std::env::var("FREE_AI_API_KEY") {
        if !v.is_empty() {
            return Some((v, "free_ai"));
        }
    }
    None
}

fn base_url(provider: &str) -> String {
    let (envs, default) = match provider {
        "nvidia" => (["NVIDIA_BASE_URL"], "https://integrate.api.nvidia.com/v1"),
        "huggingface" => (["HF_BASE_URL"], "https://router.huggingface.co/v1"),
        "freeai" => (["FREEAI_BASE_URL"], "https://freeai.com/api/v1"),
        "free_ai" => (["FREE_AI_BASE_URL"], "https://api.free.ai/v1"),
        _ => (["OPENAI_BASE_URL"], "https://api.openai.com/v1"),
    };
    let mut value = None;
    for name in envs {
        if let Ok(v) = std::env::var(name) {
            if !v.is_empty() {
                value = Some(v);
                break;
            }
        }
    }
    value
        .unwrap_or_else(|| default.to_owned())
        .trim_end_matches('/')
        .to_owned()
}

fn model_for(
    kind: &str,
    provider: &str,
    detected: &[String],
    enabled: &[String],
    default_model: &str,
) -> String {
    // 1. Tentar modelo da lista enabled (preferencial) ou detected do cofre
    let candidates = if !enabled.is_empty() {
        enabled
    } else {
        detected
    };
    if !candidates.is_empty() {
        if let Some(chosen) = select_model_for_kind(kind, candidates) {
            return chosen;
        }
    }

    // 2. Tentar variáveis de ambiente (existing logic)
    let (env_names, default) = match (provider, kind) {
        ("huggingface", "image") => (
            vec!["HF_IMAGE_MODEL"],
            "stabilityai/stable-diffusion-xl-base-1.0",
        ),
        ("huggingface", "video") => (vec!["HF_VIDEO_MODEL"], "ali-vilab/text-to-video-ms-1.7b"),
        ("huggingface", "music") => (vec!["HF_TTS_MODEL"], "hexgrad/Kokoro-82M"),
        ("huggingface", _) => (vec!["HF_CHAT_MODEL"], "Qwen/Qwen2.5-7B-Instruct"),
        ("freeai", _) => (vec!["FREEAI_MODEL"], "auto/coding:free"),
        ("free_ai", "image") => (vec!["FREE_AI_IMAGE_MODEL"], "sdxl"),
        ("free_ai", "video") => (vec!["FREE_AI_VIDEO_MODEL"], "cogvideox"),
        ("free_ai", "music") => (vec!["FREE_AI_MUSIC_MODEL"], "ace-step"),
        ("free_ai", _) => (vec!["FREE_AI_CHAT_MODEL"], "auto"),
        (_, "image") | (_, "slides") => (vec!["OPENAI_IMAGE_MODEL"], "gpt-image-1"),
        (_, "video") => (vec!["OPENAI_VIDEO_MODEL"], "sora"),
        (_, "music") => (vec!["OPENAI_TTS_MODEL"], "tts-1"),
        _ => (vec!["OPENAI_CHAT_MODEL"], "gpt-4o-mini"),
    };
    for name in env_names {
        if let Ok(v) = std::env::var(name) {
            if !v.is_empty() {
                return v;
            }
        }
    }
    // 3. Fallback para o default_model salvo no cofre, somente se ele for
    // compatível com o tipo de geração (ex.: "auto" de chat não serve para imagem).
    if !default_model.is_empty() {
        let candidate = default_model.to_owned();
        if select_model_for_kind(kind, std::slice::from_ref(&candidate)).is_some() {
            return candidate;
        }
    }
    default.to_owned()
}

/// Heurística: escolhe o melhor modelo da lista detectada/enabled para o tipo de geração.
fn select_model_for_kind(kind: &str, models: &[String]) -> Option<String> {
    let keywords: &[&str] = match kind {
        "image" => &[
            "dall",
            "flux",
            "stable",
            "sdxl",
            "sd_",
            "sd-",
            "image",
            "midjourney",
            "imagen",
            "hidream",
        ],
        "video" => &["sora", "video", "wan", "cogvideo", "runway", "kling"],
        "music" => &["tts", "speech", "kokoro", "voice", "audio", "whisper"],
        _ => &[], // chat/slides: seleciona modelo que não é de imagem/video/áudio
    };
    if keywords.is_empty() {
        // Para slides/chat, pega o primeiro modelo que NÃO é de imagem/video/áudio
        let non_media: Vec<&String> = models
            .iter()
            .filter(|m| {
                let l = m.to_lowercase();
                ![
                    "dall",
                    "flux",
                    "stable",
                    "sdxl",
                    "sd_",
                    "sd-",
                    "image",
                    "midjourney",
                    "imagen",
                    "hidream",
                    "sora",
                    "video",
                    "wan",
                    "cogvideo",
                    "runway",
                    "kling",
                    "tts",
                    "speech",
                    "kokoro",
                    "voice",
                    "audio",
                    "whisper",
                ]
                .iter()
                .any(|kw| l.contains(kw))
            })
            .collect();
        if let Some(m) = non_media.first() {
            return Some((*m).clone());
        }
        // Se todos são de mídia, retorna o primeiro
        return models.first().cloned();
    }
    // Busca por palavra-chave no nome do modelo
    for model in models {
        let lower = model.to_lowercase();
        if keywords.iter().any(|kw| lower.contains(kw)) {
            return Some(model.clone());
        }
    }
    None
}

fn provider_label(
    kind: &str,
    provider: Option<&str>,
    detected: &[String],
    enabled: &[String],
    default_model: &str,
) -> String {
    match provider {
        Some(p) => format!(
            "{}:{}",
            p,
            model_for(kind, p, detected, enabled, default_model)
        ),
        None => "local:studio".to_owned(),
    }
}

/// Executa a geração real em segundo plano e atualiza o job.
async fn run_generation(
    state: Arc<Mutex<CreativeState>>,
    job_id: String,
    kind: String,
    prompt: String,
    aspect_ratio: String,
    api_key: String,
    provider: String,
    base_url: String,
    detected: Vec<String>,
    enabled: Vec<String>,
    default_model: String,
) {
    // marca como processing
    {
        let mut s = lock(&state);
        if let Some(j) = s.jobs.iter_mut().find(|j| j.id == job_id) {
            j.status = "processing".to_owned();
            j.updated_at = iso_now();
        }
    }

    let client = match reqwest::Client::builder().build() {
        Ok(c) => c,
        Err(e) => {
            fail_job(&state, &job_id, &format!("cliente http: {e}"));
            return;
        }
    };

    let result = match kind.as_str() {
        "image" => {
            generate_image(
                &client,
                &api_key,
                &provider,
                &base_url,
                &detected,
                &enabled,
                &default_model,
                &prompt,
                &aspect_ratio,
            )
            .await
        }
        "music" => {
            generate_music(
                &client,
                &api_key,
                &provider,
                &base_url,
                &detected,
                &enabled,
                &default_model,
                &prompt,
            )
            .await
        }
        "video" => {
            generate_video(
                &client,
                &api_key,
                &provider,
                &base_url,
                &detected,
                &enabled,
                &default_model,
                &prompt,
            )
            .await
        }
        "slides" => {
            generate_slides(
                &client,
                &api_key,
                &provider,
                &base_url,
                &detected,
                &enabled,
                &default_model,
                &prompt,
            )
            .await
        }
        _ => Err("kind desconhecido".to_owned()),
    };

    match result {
        Ok(result_url) => {
            let mut s = lock(&state);
            if let Some(j) = s.jobs.iter_mut().find(|j| j.id == job_id) {
                j.status = "completed".to_owned();
                j.result_url = Some(result_url);
                j.updated_at = iso_now();
            }
        }
        Err(err) => fail_job(&state, &job_id, &err),
    }
}

fn fail_job(state: &Arc<Mutex<CreativeState>>, job_id: &str, err: &str) {
    let mut s = lock(state);
    if let Some(j) = s.jobs.iter_mut().find(|j| j.id == job_id) {
        j.status = "failed".to_owned();
        let mut meta = j.metadata.clone().unwrap_or_default();
        meta.insert("error".to_owned(), Value::String(err.to_owned()));
        j.metadata = Some(meta);
        j.updated_at = iso_now();
    }
}

fn iso_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{}", ms)
}

/// Faz polling de um job assíncrono do Free.ai até gerar a URL de saída.
async fn poll_free_ai_job(
    client: &reqwest::Client,
    api_key: &str,
    base_url: &str,
    job_id: &str,
) -> Result<String, String> {
    let site = base_url
        .replace("api.free.ai", "free.ai")
        .trim_end_matches('/')
        .trim_end_matches("/v1")
        .to_owned();
    let poll_url = format!("{}/api/v1/jobs/{}/", site, job_id);
    for _ in 0..24 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        let resp = client
            .get(&poll_url)
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|e| format!("rede: {e}"))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("free_ai job: {text}"));
        }
        let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
        let job = v.get("job").unwrap_or(&v);
        let status = job.get("status").and_then(Value::as_str).unwrap_or("");
        let output = job.get("output_url").and_then(Value::as_str).unwrap_or("");
        if !output.is_empty() {
            return Ok(output.to_owned());
        }
        if status == "failed" || status == "error" {
            return Err(format!("free_ai job falhou: {job}"));
        }
    }
    Err(format!("free_ai job ainda processando (job {job_id})"))
}

async fn generate_image(
    client: &reqwest::Client,
    api_key: &str,
    provider: &str,
    base_url: &str,
    detected: &[String],
    enabled: &[String],
    default_model: &str,
    prompt: &str,
    aspect_ratio: &str,
) -> Result<String, String> {
    if provider == "free_ai" {
        let model = model_for("image", provider, detected, enabled, default_model);
        let body = json!({ "prompt": prompt, "model": model });
        let resp = client
            .post(format!("{}/image/generate/", base_url))
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("rede: {e}"))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("free_ai image: {text}"));
        }
        let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
        if let Some(url) = v
            .get("image_url")
            .or_else(|| v.get("url"))
            .and_then(Value::as_str)
        {
            return Ok(url.to_owned());
        }
        return Err(format!("free_ai image sem url: {v}"));
    }
    if provider == "huggingface" {
        let model = model_for("image", provider, detected, enabled, default_model);
        let url = std::env::var("HF_IMAGE_ENDPOINT").unwrap_or_else(|_| {
            format!(
                "https://router.huggingface.co/hf-inference/models/{}",
                model
            )
        });
        let (width, height) = match aspect_ratio {
            "16:9" => (1024i64, 576i64),
            "9:16" => (576i64, 1024i64),
            _ => (1024i64, 1024i64),
        };
        let body = json!({
            "inputs": prompt,
            "parameters": { "width": width, "height": height }
        });
        let resp = client
            .post(&url)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("rede: {e}"))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("huggingface image: {text}"));
        }
        let bytes = resp.bytes().await.map_err(|e| format!("bytes: {e}"))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(format!("data:image/png;base64,{b64}"));
    }
    let size = match aspect_ratio {
        "16:9" => "1792x1024",
        "9:16" => "1024x1792",
        _ => "1024x1024",
    };
    let body = json!({
        "model": model_for("image", provider, detected, enabled, default_model),
        "prompt": prompt,
        "n": 1,
        "size": size,
        "response_format": "b64_json"
    });
    let resp = client
        .post(format!("{}/images/generations", base_url))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("rede: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("openai image: {text}"));
    }
    let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
    let b64 = v
        .get("data")
        .and_then(|d| d.get(0))
        .and_then(|x| x.get("b64_json"))
        .and_then(Value::as_str)
        .ok_or_else(|| "resposta sem b64_json".to_owned())?;
    Ok(format!("data:image/png;base64,{b64}"))
}

async fn generate_music(
    client: &reqwest::Client,
    api_key: &str,
    provider: &str,
    base_url: &str,
    detected: &[String],
    enabled: &[String],
    default_model: &str,
    prompt: &str,
) -> Result<String, String> {
    if provider == "free_ai" {
        let model = model_for("music", provider, detected, enabled, default_model);
        let body = json!({ "prompt": prompt, "model": model });
        let resp = client
            .post(format!("{}/music/generate/", base_url))
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("rede: {e}"))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("free_ai music: {text}"));
        }
        let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
        for key in ["audio_url", "music_url", "url", "output_url"] {
            if let Some(url) = v.get(key).and_then(Value::as_str) {
                if !url.is_empty() {
                    return Ok(url.to_owned());
                }
            }
        }
        let Some(job_id) = v.get("job_id").and_then(Value::as_str) else {
            return Err(format!("free_ai music sem url nem job: {v}"));
        };
        return poll_free_ai_job(client, api_key, base_url, job_id).await;
    }
    let body = json!({
        "model": model_for("music", provider, detected, enabled, default_model),
        "input": prompt,
        "voice": "alloy"
    });
    let resp = client
        .post(format!("{}/audio/speech", base_url))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("rede: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("tts: {text}"));
    }
    let bytes = resp.bytes().await.map_err(|e| format!("bytes: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:audio/mpeg;base64,{b64}"))
}

async fn generate_video(
    client: &reqwest::Client,
    api_key: &str,
    provider: &str,
    base_url: &str,
    detected: &[String],
    enabled: &[String],
    default_model: &str,
    prompt: &str,
) -> Result<String, String> {
    if provider == "free_ai" {
        let model = model_for("video", provider, detected, enabled, default_model);
        let body = json!({ "prompt": prompt, "model": model });
        let resp = client
            .post(format!("{}/video/generate/", base_url))
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("rede: {e}"))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("free_ai video: {text}"));
        }
        let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
        for key in ["video_url", "url", "output_url"] {
            if let Some(url) = v.get(key).and_then(Value::as_str) {
                if !url.is_empty() {
                    return Ok(url.to_owned());
                }
            }
        }
        let Some(job_id) = v.get("job_id").and_then(Value::as_str) else {
            return Err(format!("free_ai video sem url nem job: {v}"));
        };
        return poll_free_ai_job(client, api_key, base_url, job_id).await;
    }
    if provider == "huggingface" {
        let model = model_for("video", provider, detected, enabled, default_model);
        let url = std::env::var("HF_VIDEO_ENDPOINT").unwrap_or_else(|_| {
            format!(
                "https://router.huggingface.co/hf-inference/models/{}",
                model
            )
        });
        let body = json!({ "inputs": prompt });
        let resp = client
            .post(&url)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("rede: {e}"))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("huggingface video: {text}"));
        }
        let bytes = resp.bytes().await.map_err(|e| format!("bytes: {e}"))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(format!("data:video/mp4;base64,{b64}"));
    }
    // Sora API (assíncrona). Tenta criar o job; se indisponível, retorna erro.
    let body = json!({ "model": model_for("video", provider, detected, enabled, default_model), "prompt": prompt });
    let resp = client
        .post(format!("{}/videos", base_url))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("rede: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("openai video: {text}"));
    }
    let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
    if let Some(url) = v.get("url").and_then(Value::as_str) {
        return Ok(url.to_owned());
    }
    Err("vídeo criado mas sem url imediata (assíncrono)".to_owned())
}

async fn generate_slides(
    client: &reqwest::Client,
    api_key: &str,
    provider: &str,
    base_url: &str,
    detected: &[String],
    enabled: &[String],
    default_model: &str,
    prompt: &str,
) -> Result<String, String> {
    let body = json!({
        "model": model_for("slides", provider, detected, enabled, default_model),
        "messages": [
            { "role": "system", "content": "Gere um outline de slides em Markdown, um slide por seção com título e 3 bullets." },
            { "role": "user", "content": prompt }
        ]
    });
    let resp = client
        .post(format!("{}/chat/completions", base_url))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("rede: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("chat: {text}"));
    }
    let v: Value = resp.json().await.map_err(|e| format!("json: {e}"))?;
    let text = v
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .ok_or_else(|| "resposta sem conteúdo".to_owned())?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(text.as_bytes());
    Ok(format!("data:text/markdown;base64,{b64}"))
}

/// `createMediaJob` de `creative.ts`.
async fn create_media_job(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
    kind: &'static str,
    db_path: std::sync::Arc<Option<std::path::PathBuf>>,
) -> Result<Value, String> {
    let prompt = prompt_of(input);
    if prompt.is_empty() {
        return Err("Informe o prompt da geração.".to_owned());
    }
    let aspect_ratio = non_empty_string(input, "aspect_ratio")
        .unwrap_or(if kind == "video" || kind == "slides" {
            "16:9"
        } else {
            "1:1"
        })
        .to_owned();
    let estimated_cost_usd = match kind {
        "video" => 0.18,
        "image" => 0.04,
        "slides" => 0.06,
        _ => 0.0,
    };
    // Quando há chave de API, a geração real é executada em segundo plano
    // (run_generation) e o job passa de "queued" para "completed"/"failed".
    // Sem chave, o rótulo fica "local:studio" e o job permanece "queued".
    // Resolve credencial: primeiro o cofre do usuário (SQLite), depois env.
    let owner = ctx.tool.user_id.clone();
    let db_path_for_vault = db_path.clone();
    let vault_cred = tokio::task::spawn_blocking(move || {
        let Some(db_path) = (*db_path_for_vault).clone() else {
            return None;
        };
        if !db_path.is_file() {
            return None;
        }
        let key = calmon_storage::vault_key_from_env().ok()?;
        let repo = calmon_storage::ModelsRepository::read_only(&db_path).ok()?;
        let records = repo
            .list_active_encrypted_provider_vault_records(&owner)
            .ok()?;
        // Prefere o provedor padrão; senão o primeiro ativo compatível.
        let mut candidates: Vec<&calmon_storage::EncryptedVaultRecord> =
            records.iter().filter(|r| r.is_default).collect();
        if candidates.is_empty() {
            candidates = records.iter().collect();
        }
        for rec in candidates {
            let Some(meta) = calmon_storage::external_provider(&rec.provider) else {
                continue;
            };
            if meta.protocol != "openai_compatible" {
                continue;
            }
            let Ok(api_key) = calmon_storage::decrypt_provider_secret(&rec.encrypted_api_key, &key)
            else {
                continue;
            };
            if api_key.trim().is_empty() {
                continue;
            }
            let Ok(base_url) =
                calmon_storage::validate_provider_base_url(&rec.provider, &rec.base_url)
            else {
                continue;
            };
            return Some((
                api_key,
                rec.provider.clone(),
                base_url,
                rec.detected_models.clone(),
                rec.enabled_models.clone(),
                rec.default_model.clone(),
            ));
        }
        None
    })
    .await
    .ok()
    .flatten();

    let resolved = if let Some(cred) = vault_cred {
        Some(cred)
    } else if let Some((key, prov)) = creative_api_key() {
        Some((
            key,
            prov.to_owned(),
            base_url(prov),
            vec![],
            vec![],
            String::new(),
        ))
    } else {
        None
    };
    let provider = provider_label(
        kind,
        resolved.as_ref().map(|c| c.1.as_str()),
        resolved.as_ref().map(|c| c.3.as_slice()).unwrap_or(&[]),
        resolved.as_ref().map(|c| c.4.as_slice()).unwrap_or(&[]),
        resolved.as_ref().map(|c| c.5.as_str()).unwrap_or(""),
    );
    let id = ctx.ids.make_id("job", ctx.now_ms(), 3);
    let mut metadata = Map::new();
    metadata.insert(
        "aspect_ratio".to_owned(),
        Value::String(aspect_ratio.clone()),
    );
    metadata.insert(
        "estimated_cost_usd".to_owned(),
        json_number(estimated_cost_usd),
    );
    metadata.insert(
        "requested_by".to_owned(),
        Value::String(ctx.tool.actor.clone()),
    );
    let job = CreativeJob {
        id: id.clone(),
        kind: kind.to_owned(),
        prompt,
        status: "queued".to_owned(),
        provider: provider.to_owned(),
        result_url: None,
        artifact_id: None,
        metadata: Some(metadata),
        created_at: ctx.now_iso(),
        updated_at: ctx.now_iso(),
    };
    let job = lock(state).push_job(job);

    // Geração real em segundo plano quando houver chave de API.
    // Em ambientes sem runtime (testes unitários) a tarefa não é agendada
    // e o job permanece em "queued".
    if let Some((api_key, provider, base_url, detected, enabled, default_model)) = resolved.clone()
    {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let state = state.clone();
            let job_id = job.id.clone();
            let prompt = job.prompt.clone();
            let kind = kind.to_owned();
            let aspect_ratio = aspect_ratio.clone();
            handle.spawn(async move {
                run_generation(
                    state,
                    job_id,
                    kind,
                    prompt,
                    aspect_ratio,
                    api_key,
                    provider,
                    base_url,
                    detected,
                    enabled,
                    default_model,
                )
                .await;
            });
        }
    }

    let undo_state = state.clone();
    let job_id = job.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Cancelar job {kind}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let job_id = job_id.clone();
            Box::pin(async move {
                lock(&undo_state).jobs.retain(|item| item.id != job_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "job_id": job.id,
        "kind": kind,
        "status": job.status,
        "provider": job.provider,
        "estimated_cost_usd": json_number(estimated_cost_usd),
    }))
}

/// Texto de uma célula da planilha (`cell === null ? '' : String(cell)`).
fn spreadsheet_cell(cell: &Value) -> String {
    match cell {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number
            .as_f64()
            .map(format_f64_js)
            .unwrap_or_else(|| number.to_string()),
        other => js_string(other),
    }
}

/// Escapa uma célula CSV como o Node: aspas quando contém `"`, `,` ou `\n`.
fn escape_csv_cell(text: &str) -> String {
    if text.contains('"') || text.contains(',') || text.contains('\n') {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_owned()
    }
}

/// `studio.creative.create_spreadsheet`.
fn create_spreadsheet(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let title = input
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let columns = input
        .get("columns")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| item.as_str().unwrap_or("").to_owned())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let rows = input
        .get("rows")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let row_count = rows.len();
    let header = columns.join(",");
    let body = rows
        .iter()
        .map(|row| {
            let cells = row
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .map(|cell| escape_csv_cell(&spreadsheet_cell(cell)))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            cells.join(",")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let csv = format!("{header}\n{body}");
    let size_bytes = csv.len();
    let artifact = ArtifactRecord {
        id: ctx.ids.make_id("art", ctx.now_ms(), 3),
        kind: "spreadsheet".to_owned(),
        title: title.clone(),
        mime_type: "text/csv".to_owned(),
        size_bytes,
        url: Some(format!(
            "data:text/csv;base64,{}",
            base64_encode(csv.as_bytes())
        )),
        created_at: ctx.now_iso(),
    };
    let artifact = lock(state).push_artifact(artifact);

    let undo_state = state.clone();
    let artifact_id = artifact.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Excluir planilha {title}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let artifact_id = artifact_id.clone();
            Box::pin(async move {
                lock(&undo_state)
                    .artifacts
                    .retain(|item| item.id != artifact_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "artifact_id": artifact.id,
        "title": artifact.title,
        "size_bytes": size_bytes,
        "row_count": row_count,
    }))
}

/// `studio.creative.refine`.
fn refine(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let job_id = input
        .get("job_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let prompt = input
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let now = ctx.now_iso();
    let (previous_prompt, previous_status, job_prompt, job_status) = {
        let mut state = lock(state);
        let Some(job) = state.jobs.iter_mut().find(|item| item.id == job_id) else {
            return Err("Job não encontrado.".to_owned());
        };
        let previous_prompt = job.prompt.clone();
        let previous_status = job.status.clone();
        job.prompt = prompt;
        job.status = "queued".to_owned();
        job.updated_at = now;
        (
            previous_prompt,
            previous_status,
            job.prompt.clone(),
            job.status.clone(),
        )
    };

    let undo_state = state.clone();
    let undo_clock = ctx.clock.clone();
    let undo_job_id = job_id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Reverter refinamento de {job_id}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_clock = undo_clock.clone();
            let undo_job_id = undo_job_id.clone();
            let previous_prompt = previous_prompt.clone();
            let previous_status = previous_status.clone();
            Box::pin(async move {
                let mut state = lock(&undo_state);
                if let Some(job) = state.jobs.iter_mut().find(|item| item.id == undo_job_id) {
                    job.prompt = previous_prompt;
                    job.status = previous_status;
                    job.updated_at = undo_clock.now_iso();
                }
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "job_id": job_id,
        "prompt": job_prompt,
        "status": job_status,
    }))
}

/// `studio.creative.export`.
fn export(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let job_id = input
        .get("job_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let format = non_empty_string(input, "format").map(str::to_owned);
    let job = {
        let state = lock(state);
        state.jobs.iter().find(|item| item.id == job_id).cloned()
    };
    let Some(job) = job else {
        return Err("Job não encontrado.".to_owned());
    };
    let kind = match job.kind.as_str() {
        "spreadsheet" => "spreadsheet",
        "video" => "video",
        _ => "image",
    };
    let format_label = format.as_deref().unwrap_or("export");
    let title = format!(
        "{} ({format_label})",
        slice_utf16(&job.prompt, EXPORT_TITLE_PROMPT_MAX)
    );
    let mime_type = match format.as_deref() {
        Some("pdf") => "application/pdf",
        Some("csv") => "text/csv",
        _ => "application/octet-stream",
    };
    let artifact = ArtifactRecord {
        id: ctx.ids.make_id("art", ctx.now_ms(), 3),
        kind: kind.to_owned(),
        title,
        mime_type: mime_type.to_owned(),
        size_bytes: 0,
        url: None,
        created_at: ctx.now_iso(),
    };
    let artifact = lock(state).push_artifact(artifact);

    let undo_state = state.clone();
    let artifact_id = artifact.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Remover exportação {}", artifact.id),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let artifact_id = artifact_id.clone();
            Box::pin(async move {
                lock(&undo_state)
                    .artifacts
                    .retain(|item| item.id != artifact_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "artifact_id": artifact.id,
        "job_id": job.id,
        "format": format.unwrap_or_else(|| "original".to_owned()),
    }))
}

/// Registra os handlers do namespace `studio.creative` no gateway.
/// `db_path` (opcional) habilita a resolução de credenciais a partir do cofre
/// de chaves do usuário (SQLite), com fallback para variáveis de ambiente.
pub fn register(
    gateway: &mut ToolGateway,
    db_path: Option<std::path::PathBuf>,
) -> Arc<Mutex<CreativeState>> {
    let state = Arc::new(Mutex::new(CreativeState::default()));

    let db_path_root = std::sync::Arc::new(db_path);

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.list",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list(&s, &input) })
        }),
    );

    let db_path = db_path_root.clone();
    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_image",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            let db_path = db_path.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "image", db_path).await })
        }),
    );

    let db_path = db_path_root.clone();
    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_video",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            let db_path = db_path.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "video", db_path).await })
        }),
    );

    let db_path = db_path_root.clone();
    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_music",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            let db_path = db_path.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "music", db_path).await })
        }),
    );

    let db_path = db_path_root.clone();
    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_slides",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            let db_path = db_path.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "slides", db_path).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.create_spreadsheet",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_spreadsheet(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.refine",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { refine(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.export",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { export(&s, &ctx, &input) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, T0_ISO};
    use crate::control_plane::live_transport::base64_encode;
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_creative() -> (Arc<ToolGateway>, Arc<Mutex<CreativeState>>) {
        let mut gateway = new_gateway();
        let state = register(&mut gateway, None);
        (Arc::new(gateway), state)
    }

    #[tokio::test]
    async fn gera_lista_refina_e_exporta_com_undo() {
        let (gateway, state) = gateway_with_creative();

        let image = invoke_auto(
            &gateway,
            "studio.creative.generate_image",
            json!({ "prompt": "gato laranja", "aspect_ratio": "4:3" }),
        )
        .await;
        assert_eq!(image.status, ExecutionStatus::Executed, "{:?}", image.error);
        let output = image.output.clone().unwrap();
        assert_eq!(output["kind"], "image");
        assert_eq!(output["status"], "queued");
        assert_eq!(output["estimated_cost_usd"], json!(0.04));
        let image_job = output["job_id"].as_str().unwrap().to_owned();
        assert!(image_job.starts_with("job_"));
        let image_undo = image.undo_id.clone().expect("generate_image tem undo");

        let video = invoke_auto(
            &gateway,
            "studio.creative.generate_video",
            json!({ "prompt": "onda azul" }),
        )
        .await;
        assert_eq!(video.status, ExecutionStatus::Executed);
        assert_eq!(
            video.output.as_ref().unwrap()["estimated_cost_usd"],
            json!(0.18)
        );
        let video_job = video.output.as_ref().unwrap()["job_id"]
            .as_str()
            .unwrap()
            .to_owned();

        let music = invoke_auto(
            &gateway,
            "studio.creative.generate_music",
            json!({ "prompt": "lofi suave" }),
        )
        .await;
        assert_eq!(music.status, ExecutionStatus::Executed);
        assert_eq!(
            music.output.as_ref().unwrap()["estimated_cost_usd"],
            json!(0)
        );

        // Estado interno na ordem do Node: job mais novo primeiro, defaults do
        // metadata e ator do contexto.
        {
            let state = lock(&state);
            assert_eq!(state.jobs.len(), 3);
            assert_eq!(state.jobs[0].kind, "music");
            assert_eq!(state.jobs[1].kind, "video");
            assert_eq!(
                state.jobs[1].metadata.as_ref().unwrap()["aspect_ratio"],
                json!("16:9")
            );
            assert_eq!(state.jobs[2].kind, "image");
            assert_eq!(
                state.jobs[2].metadata.as_ref().unwrap()["aspect_ratio"],
                json!("4:3")
            );
            assert_eq!(
                state.jobs[2].metadata.as_ref().unwrap()["requested_by"],
                json!("tester")
            );
            assert_eq!(state.jobs[0].created_at, T0_ISO);
        }

        let listed = invoke_auto(
            &gateway,
            "studio.creative.list",
            json!({ "kind": "video", "limit": 1 }),
        )
        .await;
        assert_eq!(listed.status, ExecutionStatus::Executed);
        let listed = listed.output.unwrap();
        assert_eq!(listed["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(listed["jobs"][0]["id"], video_job);
        assert!(listed["artifacts"].as_array().unwrap().is_empty());

        let refined = invoke_auto(
            &gateway,
            "studio.creative.refine",
            json!({ "job_id": image_job, "prompt": "gato laranja dormindo" }),
        )
        .await;
        assert_eq!(refined.status, ExecutionStatus::Executed);
        assert_eq!(
            refined.output.as_ref().unwrap()["prompt"],
            "gato laranja dormindo"
        );
        assert_eq!(refined.output.as_ref().unwrap()["status"], "queued");
        let refine_undo = refined.undo_id.clone().expect("refine tem undo");
        let undo = gateway.perform_undo(&refine_undo).await;
        assert!(undo.ok, "{:?}", undo.error);
        {
            let state = lock(&state);
            let job = state.jobs.iter().find(|job| job.id == image_job).unwrap();
            assert_eq!(job.prompt, "gato laranja");
            assert_eq!(job.status, "queued");
            assert_eq!(job.updated_at, T0_ISO);
        }

        let exported = invoke_auto(
            &gateway,
            "studio.creative.export",
            json!({ "job_id": video_job, "format": "mp4" }),
        )
        .await;
        assert_eq!(
            exported.status,
            ExecutionStatus::Executed,
            "{:?}",
            exported.error
        );
        let export_output = exported.output.unwrap();
        assert_eq!(export_output["job_id"], video_job);
        assert_eq!(export_output["format"], "mp4");
        assert_eq!(lock(&state).artifacts.len(), 1);
        assert_eq!(lock(&state).artifacts[0].kind, "video");
        assert_eq!(lock(&state).artifacts[0].title, "onda azul (mp4)");
        assert_eq!(lock(&state).artifacts[0].size_bytes, 0);
        assert!(lock(&state).artifacts[0].url.is_none());

        let undo = gateway
            .perform_undo(exported.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert!(lock(&state).artifacts.is_empty());

        let without_format = invoke_auto(
            &gateway,
            "studio.creative.export",
            json!({ "job_id": image_job }),
        )
        .await;
        assert_eq!(without_format.status, ExecutionStatus::Executed);
        assert_eq!(
            without_format.output.as_ref().unwrap()["format"],
            "original"
        );
        assert_eq!(lock(&state).artifacts[0].title, "gato laranja (export)");
        assert_eq!(lock(&state).artifacts[0].kind, "image");

        // Undo de generate_image remove o job de volta.
        let undo = gateway.perform_undo(&image_undo).await;
        assert!(undo.ok);
        assert!(lock(&state).jobs.iter().all(|job| job.id != image_job));
    }

    #[tokio::test]
    async fn planilha_escreve_csv_escapado_e_desfaz() {
        let (gateway, state) = gateway_with_creative();
        let result = invoke_auto(
            &gateway,
            "studio.creative.create_spreadsheet",
            json!({
                "title": "Vendas",
                "columns": ["nome", "nota"],
                "rows": [
                    ["Ana, Silva", "10"],
                    ["Diz \"oi\"", null],
                    ["Linha\nNova", true],
                    [1.5, false],
                ],
            }),
        )
        .await;
        assert_eq!(
            result.status,
            ExecutionStatus::Executed,
            "{:?}",
            result.error
        );
        let output = result.output.clone().unwrap();
        assert_eq!(output["title"], "Vendas");
        assert_eq!(output["row_count"], 4);

        let expected_csv =
            "nome,nota\n\"Ana, Silva\",10\n\"Diz \"\"oi\"\"\",\n\"Linha\nNova\",true\n1.5,false";
        assert_eq!(output["size_bytes"], json!(expected_csv.len()));
        let artifact = lock(&state).artifacts[0].clone();
        assert_eq!(artifact.kind, "spreadsheet");
        assert_eq!(artifact.mime_type, "text/csv");
        assert_eq!(artifact.size_bytes, expected_csv.len());
        assert_eq!(
            artifact.url.as_deref(),
            Some(
                format!(
                    "data:text/csv;base64,{}",
                    base64_encode(expected_csv.as_bytes())
                )
                .as_str()
            )
        );

        let undo = gateway
            .perform_undo(result.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert!(lock(&state).artifacts.is_empty());
    }

    #[tokio::test]
    async fn erros_de_validacao_e_tetos_do_buffer() {
        let (gateway, state) = gateway_with_creative();

        let blank = invoke_auto(
            &gateway,
            "studio.creative.generate_image",
            json!({ "prompt": "  " }),
        )
        .await;
        assert_eq!(blank.status, ExecutionStatus::Failed);
        assert_eq!(blank.error.as_deref(), Some("Informe o prompt da geração."));
        assert!(lock(&state).jobs.is_empty());

        let missing = invoke_auto(
            &gateway,
            "studio.creative.refine",
            json!({ "job_id": "job_inexistente", "prompt": "novo" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Job não encontrado."));

        let missing_export = invoke_auto(
            &gateway,
            "studio.creative.export",
            json!({ "job_id": "job_inexistente" }),
        )
        .await;
        assert_eq!(missing_export.status, ExecutionStatus::Failed);
        assert_eq!(missing_export.error.as_deref(), Some("Job não encontrado."));

        // Teto de 200 jobs, mais novo primeiro.
        {
            let mut state = lock(&state);
            for index in 0..205 {
                state.push_job(CreativeJob {
                    id: format!("job_{index}"),
                    kind: "image".to_owned(),
                    prompt: format!("p{index}"),
                    status: "queued".to_owned(),
                    provider: "local:studio".to_owned(),
                    result_url: None,
                    artifact_id: None,
                    metadata: None,
                    created_at: T0_ISO.to_owned(),
                    updated_at: T0_ISO.to_owned(),
                });
            }
            assert_eq!(state.jobs.len(), MAX_JOBS);
            assert_eq!(state.jobs[0].id, "job_204");
            assert_eq!(state.jobs[199].id, "job_5");
        }
    }
}
