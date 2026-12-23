//! Capacidades de Conhecimento (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/knowledge.ts`:
//! `studio.knowledge.save_memory`, `search` e `forget`.
//!
//! `controlPlaneState.knowledge` vira [`KnowledgeState`], protegido por `Mutex`,
//! com o teto de 1.000 registros e o mais novo primeiro. Cada escrita registra
//! a operação inversa no ledger de undo do gateway.

use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};
use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};

/// Teto da lista de conhecimento (`controlPlaneState.knowledge.length = 1_000`).
pub const MAX_KNOWLEDGE: usize = 1_000;

/// Limite do recorte devolvido em `search` (`item.content.slice(0, 500)`).
pub const SEARCH_EXCERPT_MAX: usize = 500;

/// Limite padrão de resultados de busca.
pub const SEARCH_DEFAULT_LIMIT: usize = 5;

/// Registro de conhecimento (`KnowledgeMemoryRecord` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnowledgeMemoryRecord {
    pub id: String,
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Estado em memória do conhecimento do Studio.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct KnowledgeState {
    /// Registros, mais novo primeiro (`controlPlaneState.knowledge`).
    pub items: Vec<KnowledgeMemoryRecord>,
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Termos de busca: `String(query).toLowerCase().split(/\s+/).filter(Boolean)`.
fn search_terms(query: &str) -> Vec<String> {
    let lowered = query.to_lowercase();
    let mut terms = Vec::new();
    let mut current = String::new();
    for character in lowered.chars() {
        if is_js_whitespace(character) {
            if !current.is_empty() {
                terms.push(std::mem::take(&mut current));
            }
        } else {
            current.push(character);
        }
    }
    if !current.is_empty() {
        terms.push(current);
    }
    terms
}

/// `studio.knowledge.save_memory`.
fn save_memory(
    state: &Arc<Mutex<KnowledgeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let title = input
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let content = input
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let tags = input
        .get("tags")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let source = input
        .get("source")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("assistant")
        .to_owned();
    let record = KnowledgeMemoryRecord {
        id: ctx.ids.make_id("mem", ctx.now_ms(), 3),
        title: title.clone(),
        content,
        tags,
        source,
        created_at: ctx.now_iso(),
        updated_at: ctx.now_iso(),
    };
    {
        let mut state = lock(state);
        state.items.insert(0, record.clone());
        state.items.truncate(MAX_KNOWLEDGE);
    }

    let undo_state = state.clone();
    let record_id = record.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Esquecer memória {title}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let record_id = record_id.clone();
            Box::pin(async move {
                lock(&undo_state).items.retain(|item| item.id != record_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({ "memory_id": record.id, "title": record.title }))
}

/// `studio.knowledge.search`.
fn search(state: &Mutex<KnowledgeState>, input: &Value) -> Result<Value, String> {
    let query = input.get("query").and_then(Value::as_str).unwrap_or("");
    let terms = search_terms(query);
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .map(|value| value as usize)
        .unwrap_or(SEARCH_DEFAULT_LIMIT);
    let state = lock(state);
    let mut scored: Vec<(&KnowledgeMemoryRecord, usize)> = state
        .items
        .iter()
        .map(|item| {
            let haystack =
                format!("{} {} {}", item.title, item.content, item.tags.join(" ")).to_lowercase();
            let score = terms
                .iter()
                .filter(|term| haystack.contains(term.as_str()))
                .count();
            (item, score)
        })
        .filter(|(_, score)| *score > 0)
        .collect();
    // `Array.prototype.sort` é estável: empates mantêm a ordem de inserção.
    scored.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    let results = scored
        .into_iter()
        .take(limit)
        .map(|(item, score)| {
            json!({
                "id": item.id,
                "title": item.title,
                "excerpt": slice_utf16(&item.content, SEARCH_EXCERPT_MAX),
                "source": item.source,
                "score": score,
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({ "results": results }))
}

/// `studio.knowledge.forget`.
fn forget(
    state: &Arc<Mutex<KnowledgeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let memory_id = input
        .get("memory_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let record = {
        let mut state = lock(state);
        let Some(record) = state
            .items
            .iter()
            .find(|item| item.id == memory_id)
            .cloned()
        else {
            return Err("Memória não encontrada.".to_owned());
        };
        state.items.retain(|item| item.id != memory_id);
        record
    };

    let undo_state = state.clone();
    let undo_record = record.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Restaurar memória {}", record.title),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let record = undo_record.clone();
            Box::pin(async move {
                lock(&undo_state).items.insert(0, record);
                Ok(())
            })
        }),
    ));
    Ok(json!({ "forgotten": true, "memory_id": memory_id }))
}

/// Registra os três handlers do namespace `studio.knowledge` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<KnowledgeState>> {
    let state = Arc::new(Mutex::new(KnowledgeState::default()));

    let s = state.clone();
    gateway.register_handler(
        "studio.knowledge.save_memory",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { save_memory(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.knowledge.search",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { search(&s, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.knowledge.forget",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { forget(&s, &ctx, &input) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, T0_ISO};
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_knowledge() -> (Arc<ToolGateway>, Arc<Mutex<KnowledgeState>>) {
        let mut gateway = new_gateway();
        let state = register(&mut gateway);
        (Arc::new(gateway), state)
    }

    #[tokio::test]
    async fn salva_busca_esquece_e_desfaz() {
        let (gateway, state) = gateway_with_knowledge();
        let saved_one = invoke_auto(
            &gateway,
            "studio.knowledge.save_memory",
            json!({
                "title": "LGPD",
                "content": "Dados pessoais exigem minimização e base legal.",
                "tags": ["privacidade", "brasil"],
                "source": "documento",
            }),
        )
        .await;
        assert_eq!(
            saved_one.status,
            ExecutionStatus::Executed,
            "{:?}",
            saved_one.error
        );
        let memory_id = saved_one.output.as_ref().unwrap()["memory_id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(memory_id.starts_with("mem_"));

        let saved_two = invoke_auto(
            &gateway,
            "studio.knowledge.save_memory",
            json!({
                "title": "Proatividade",
                "content": "Sugestões respeitam quiet hours e intervalo mínimo.",
                "tags": ["design"],
            }),
        )
        .await;
        assert_eq!(saved_two.status, ExecutionStatus::Executed);
        {
            let state = lock(&state);
            assert_eq!(state.items.len(), 2);
            assert_eq!(state.items[0].title, "Proatividade");
            assert_eq!(state.items[0].source, "assistant");
            assert_eq!(state.items[0].created_at, T0_ISO);
            assert_eq!(state.items[1].tags, vec!["privacidade", "brasil"]);
        }

        let search = invoke_auto(
            &gateway,
            "studio.knowledge.search",
            json!({ "query": "dados privacidade" }),
        )
        .await;
        assert_eq!(search.status, ExecutionStatus::Executed);
        let results = search.output.unwrap()["results"].clone();
        assert_eq!(results.as_array().unwrap().len(), 1);
        assert_eq!(results[0]["id"], memory_id);
        assert_eq!(results[0]["title"], "LGPD");
        assert_eq!(results[0]["score"], 2);
        assert_eq!(results[0]["source"], "documento");
        assert_eq!(
            results[0]["excerpt"],
            "Dados pessoais exigem minimização e base legal."
        );

        let no_match = invoke_auto(
            &gateway,
            "studio.knowledge.search",
            json!({ "query": "inexistente" }),
        )
        .await;
        assert!(no_match.output.unwrap()["results"]
            .as_array()
            .unwrap()
            .is_empty());

        let forgotten = invoke_auto(
            &gateway,
            "studio.knowledge.forget",
            json!({ "memory_id": memory_id }),
        )
        .await;
        assert_eq!(
            forgotten.status,
            ExecutionStatus::Executed,
            "{:?}",
            forgotten.error
        );
        assert_eq!(
            forgotten.output.as_ref().unwrap(),
            &json!({ "forgotten": true, "memory_id": memory_id })
        );
        assert_eq!(lock(&state).items.len(), 1);

        let undo = gateway
            .perform_undo(forgotten.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        {
            let state = lock(&state);
            assert_eq!(state.items.len(), 2);
            assert_eq!(state.items[0].id, memory_id);
        }

        let undo_save = gateway
            .perform_undo(saved_one.undo_id.as_deref().unwrap())
            .await;
        assert!(undo_save.ok);
        assert!(lock(&state).items.iter().all(|item| item.id != memory_id));

        let missing = invoke_auto(
            &gateway,
            "studio.knowledge.forget",
            json!({ "memory_id": "mem_inexistente" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Memória não encontrada."));
    }

    #[tokio::test]
    async fn teto_de_mil_memorias_e_trechos() {
        let (gateway, state) = gateway_with_knowledge();
        {
            let mut state = lock(&state);
            for index in 0..1_005 {
                state.items.push(KnowledgeMemoryRecord {
                    id: format!("mem_{index}"),
                    title: format!("t{index}"),
                    content: "x".repeat(600),
                    tags: Vec::new(),
                    source: "assistant".to_owned(),
                    created_at: T0_ISO.to_owned(),
                    updated_at: T0_ISO.to_owned(),
                });
            }
            state.items.truncate(MAX_KNOWLEDGE);
        }
        let saved = invoke_auto(
            &gateway,
            "studio.knowledge.save_memory",
            json!({ "title": "Novo", "content": "conteúdo" }),
        )
        .await;
        assert_eq!(saved.status, ExecutionStatus::Executed);
        assert_eq!(lock(&state).items.len(), MAX_KNOWLEDGE);

        let search = invoke_auto(
            &gateway,
            "studio.knowledge.search",
            json!({ "query": "t0", "limit": 1 }),
        )
        .await;
        let results = search.output.unwrap()["results"].clone();
        assert_eq!(
            results[0]["excerpt"].as_str().unwrap().len(),
            SEARCH_EXCERPT_MAX
        );
    }
}
