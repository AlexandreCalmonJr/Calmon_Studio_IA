//! Memória de sessão e resumo durável (fatia 3e do ADR-017).
//!
//! Porte de `memory.*` de `server/control-plane/capabilities/liveMemory.ts`,
//! de `getSessionMemory` (`state.ts`) e de `memorySummarizer.ts`.
//!
//! Tudo é em memória no Node (o SQLite do resumo é opcional e só entra se um
//! store for anexado); aqui [`MemoryState`] guarda as memórias curtas por
//! `usuario:sessao` e os resumos por sessão, sem variável estática. A
//! persistência em SQLite fica para a ligação no runtime sob lease.
//!
//! # Diferença declarada no undo de `memory.write`
//!
//! O Node copia a lista com `[...memories]` (cópia RASA): ao atualizar uma chave
//! existente, o objeto mutado também aparece na cópia e o undo restaura o valor
//! JÁ atualizado. [`restore_with_aliasing`] reproduz essa semântica de
//! referência para o golden bater; é um efeito colateral do Node, não um
//! contrato desejado.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::domains::text::{collapse_whitespace, slice_utf16, utf16_len};
use crate::control_plane::gateway::{ToolGateway, UndoRegistration};

/// Teto do resumo gravado (`saveSessionSummary` corta em 4.000).
pub const MAX_SUMMARY: usize = 4_000;

/// Memória curta de uma sessão (`SessionMemoryRecord` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionMemoryRecord {
    /// Chave do fato.
    pub key: String,
    /// Valor guardado.
    pub value: String,
    /// ISO-8601 da última escrita.
    pub updated_at: String,
}

/// Resumo durável de uma sessão (`SessionSummary` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    /// Sessão resumida.
    pub session_id: String,
    /// Usuário dono.
    pub user_id: String,
    /// Texto do resumo, até 4.000 unidades UTF-16.
    pub summary: String,
    /// Turnos considerados.
    pub turn_count: usize,
    /// ISO-8601 da atualização.
    pub updated_at: String,
}

/// Turno de conversa usado no resumo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SummaryTurn {
    /// `user` ou `assistant`.
    pub role: String,
    /// Conteúdo já trimado e não vazio.
    pub content: String,
}

/// Estado em memória das capacidades `memory.*`.
#[derive(Debug, Clone, Default)]
pub struct MemoryState {
    /// Memórias curtas por `usuario:sessao`, mais novas no início da lista.
    pub sessions: HashMap<String, Vec<SessionMemoryRecord>>,
    /// Resumos duráveis por `usuario:sessao`.
    pub summaries: HashMap<String, SessionSummary>,
}

fn session_key(user_id: &str, session_id: &str) -> String {
    format!("{user_id}:{session_id}")
}

impl MemoryState {
    /// Mesma lista viva do Node (`getSessionMemory` cria vazia se faltar).
    pub fn session_memory(
        &mut self,
        user_id: &str,
        session_id: &str,
    ) -> &mut Vec<SessionMemoryRecord> {
        self.sessions
            .entry(session_key(user_id, session_id))
            .or_default()
    }

    /// Resumo da sessão, se existir (`getSessionSummary`).
    pub fn get_summary(&self, user_id: &str, session_id: &str) -> Option<&SessionSummary> {
        if user_id.is_empty() || session_id.is_empty() {
            return None;
        }
        self.summaries.get(&session_key(user_id, session_id))
    }

    /// Salva o resumo com os normalizadores de `saveSessionSummary`.
    pub fn save_summary(
        &mut self,
        user_id: &str,
        session_id: &str,
        summary: &str,
        turn_count: usize,
        updated_at: &str,
    ) -> SessionSummary {
        let summary = SessionSummary {
            user_id: user_id.to_owned(),
            session_id: session_id.to_owned(),
            summary: slice_utf16(summary, MAX_SUMMARY),
            turn_count,
            updated_at: updated_at.to_owned(),
        };
        self.summaries
            .insert(session_key(user_id, session_id), summary.clone());
        summary
    }

    /// Remove o resumo (`deleteSessionSummary`), devolvendo se existia.
    pub fn delete_summary(&mut self, user_id: &str, session_id: &str) -> bool {
        self.summaries
            .remove(&session_key(user_id, session_id))
            .is_some()
    }

    /// Resumos do usuário, mais recentes primeiro (`listSessionSummaries`).
    ///
    /// O limite é normalizado como no Node: `max(1, min(200, limit || 20))`.
    pub fn list_summaries(&self, user_id: &str, limit: usize) -> Vec<SessionSummary> {
        let normalized_limit = limit.clamp(1, 200);
        let mut summaries = self
            .summaries
            .values()
            .filter(|summary| summary.user_id == user_id)
            .cloned()
            .collect::<Vec<_>>();
        summaries.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        summaries.truncate(normalized_limit);
        summaries
    }
}

/// Sumariza e guarda quando há massa crítica (`summarizeSession` do Node).
///
/// `min_turns` é o `Number(minTurns) || 6` já convertido (o mínimo efetivo é
/// 2); `force` recalcula mesmo com poucos turnos. Sem resumo novo devolve o
/// resumo existente (possivelmente `None`).
pub fn summarize_session(
    state: &mut MemoryState,
    user_id: &str,
    session_id: &str,
    turns: Vec<SummaryTurn>,
    min_turns: Option<f64>,
    force: bool,
    now: &str,
) -> Option<SessionSummary> {
    let min_turns = min_turns
        .filter(|value| value.is_finite())
        .unwrap_or(6.0)
        .max(2.0);
    let existing = state.get_summary(user_id, session_id).cloned();
    if !force && (turns.len() as f64) < min_turns {
        return existing;
    }
    let summary = summarize_turns(&turns);
    if summary.is_empty() {
        return existing;
    }
    Some(state.save_summary(user_id, session_id, &summary, turns.len(), now))
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Restaura `previous` preservando a identidade dos objetos ainda presentes,
/// como a cópia rasa `[...memories]` do Node seguida de `length = 0` + `push`.
fn restore_with_aliasing(target: &mut Vec<SessionMemoryRecord>, previous: &[SessionMemoryRecord]) {
    let current = target.clone();
    *target = previous
        .iter()
        .map(|record| {
            current
                .iter()
                .find(|candidate| candidate.key == record.key)
                .cloned()
                .unwrap_or_else(|| record.clone())
        })
        .collect();
}

/// Chave efetiva da sessão: `input.session_id || ctx.sessionId || 'default'`.
fn session_key_from(input: &Value, ctx: &ToolContextLike<'_>) -> String {
    input
        .get("session_id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .or(ctx.session_id)
        .unwrap_or("default")
        .to_owned()
}

/// Recorte do contexto usado para resolver a sessão (facilita os testes).
struct ToolContextLike<'a> {
    session_id: Option<&'a str>,
}

/// Lê os turnos válidos de `turns` (filtro do `summarizeTurns`).
pub fn parse_turns(input: Option<&Value>) -> Vec<SummaryTurn> {
    input
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let role = item.get("role")?.as_str()?;
                    if role != "user" && role != "assistant" {
                        return None;
                    }
                    let content = item.get("content")?.as_str()?.trim();
                    if content.is_empty() {
                        return None;
                    }
                    Some(SummaryTurn {
                        role: role.to_owned(),
                        content: content.to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Resumo determinístico de turnos (`summarizeTurns`).
///
/// Limpa a lista como o Node: só `user`/`assistant`, conteúdo trimado e não
/// vazio (o route passa turnos crus; a capability já os limpa antes).
pub fn summarize_turns(turns: &[SummaryTurn]) -> String {
    let clean = turns
        .iter()
        .filter(|turn| turn.role == "user" || turn.role == "assistant")
        .map(|turn| SummaryTurn {
            role: turn.role.clone(),
            content: turn.content.trim().to_owned(),
        })
        .filter(|turn| !turn.content.is_empty())
        .collect::<Vec<_>>();
    if clean.is_empty() {
        return String::new();
    }
    let turns = &clean;
    let users = turns
        .iter()
        .filter(|turn| turn.role == "user")
        .collect::<Vec<_>>();
    let assistants = turns
        .iter()
        .filter(|turn| turn.role == "assistant")
        .collect::<Vec<_>>();
    let requests = users[users.len().saturating_sub(6)..]
        .iter()
        .map(|turn| first_sentence(&turn.content, 110))
        .filter(|sentence| !sentence.is_empty())
        .collect::<Vec<_>>();
    let answers = assistants[assistants.len().saturating_sub(4)..]
        .iter()
        .map(|turn| first_sentence(&turn.content, 110))
        .filter(|sentence| !sentence.is_empty())
        .collect::<Vec<_>>();
    let keywords = top_keywords(turns, 8);
    let last = turns.last();
    let parts = [
        format!("Sessão com {} turno(s).", turns.len()),
        if requests.is_empty() {
            String::new()
        } else {
            format!("Pedidos recentes: {}.", requests.join(" | "))
        },
        if answers.is_empty() {
            String::new()
        } else {
            format!("Respostas-chave: {}.", answers.join(" | "))
        },
        if keywords.is_empty() {
            String::new()
        } else {
            format!("Termos frequentes: {}.", keywords.join(", "))
        },
        last.map(|turn| {
            format!(
                "Último turno ({}): {}.",
                turn.role,
                first_sentence(&turn.content, 140)
            )
        })
        .unwrap_or_default(),
    ];
    parts
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Primeira frase limpa, cortada em `max` unidades UTF-16 com reticências.
fn first_sentence(text: &str, max: usize) -> String {
    let clean = collapse_whitespace(&strip_code_fences(text))
        .trim()
        .to_owned();
    if clean.is_empty() {
        return String::new();
    }
    let sentence = first_segment(&clean);
    if utf16_len(&sentence) > max {
        format!("{}…", slice_utf16(&sentence, max.saturating_sub(1)))
    } else {
        sentence
    }
}

/// Troca blocos de código cercados por espaço (`/```[\s\S]*?```/g`).
fn strip_code_fences(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        output.push_str(rest.get(..start).unwrap_or_default());
        let after = rest.get(start + 3..).unwrap_or_default();
        match after.find("```") {
            Some(end) => {
                output.push(' ');
                rest = after.get(end + 3..).unwrap_or_default();
            }
            None => {
                // Cerca sem fecho: o Node não casa a regex e mantém o texto.
                output.push_str(rest);
                return output;
            }
        }
    }
    output.push_str(rest);
    output
}

/// Primeiro segmento de `split(/(?<=[.!?])\s+/)`.
fn first_segment(clean: &str) -> String {
    let characters = clean.char_indices().collect::<Vec<_>>();
    for (position, (_, character)) in characters.iter().enumerate() {
        if matches!(character, '.' | '!' | '?') {
            if let Some((next_index, next)) = characters.get(position + 1) {
                if crate::control_plane::domains::text::is_js_whitespace(*next) {
                    return clean.get(..*next_index).unwrap_or(clean).to_owned();
                }
            }
        }
    }
    clean.to_owned()
}

/// Palavras mais frequentes de 4+ caracteres, sem stopwords.
fn top_keywords(turns: &[SummaryTurn], limit: usize) -> Vec<String> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for turn in turns {
        let lowered = turn.content.to_lowercase();
        let mut word = String::new();
        for character in lowered.chars().chain(std::iter::once(' ')) {
            if character.is_alphanumeric() {
                word.push(character);
                continue;
            }
            if word.chars().count() >= 4 && !is_stopword(&word) {
                match counts.iter_mut().find(|(known, _)| known == &word) {
                    Some((_, count)) => *count += 1,
                    None => counts.push((word.clone(), 1)),
                }
            }
            word.clear();
        }
    }
    counts.sort_by(|left, right| {
        right
            .1
            .cmp(&left.1)
            .then_with(|| locale_compare(&left.0, &right.0))
    });
    counts
        .into_iter()
        .take(limit)
        .map(|(word, _)| word)
        .collect()
}

/// Comparação aproximada do `localeCompare` padrão (en-US): acentos dobrados.
fn locale_compare(left: &str, right: &str) -> Ordering {
    let folded_left = left.chars().map(fold_char).collect::<String>();
    let folded_right = right.chars().map(fold_char).collect::<String>();
    folded_left.cmp(&folded_right).then_with(|| left.cmp(right))
}

/// Dobra os acentos latinos comuns para a letra base.
fn fold_char(character: char) -> char {
    match character {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        other => other,
    }
}

/// Stopwords do `memorySummarizer` (após `toLowerCase`).
fn is_stopword(word: &str) -> bool {
    matches!(
        word,
        "para"
            | "pelo"
            | "pela"
            | "como"
            | "mais"
            | "menos"
            | "isso"
            | "esta"
            | "este"
            | "essa"
            | "esse"
            | "aqui"
            | "onde"
            | "quando"
            | "porque"
            | "sobre"
            | "entre"
            | "depois"
            | "antes"
            | "agora"
            | "você"
            | "voce"
            | "pode"
            | "quero"
            | "fazer"
            | "tenho"
            | "está"
            | "ser"
            | "são"
            | "sao"
            | "uma"
            | "um"
            | "dos"
            | "das"
            | "com"
            | "sem"
            | "que"
            | "não"
            | "nao"
            | "por"
            | "mas"
            | "seu"
            | "sua"
            | "meu"
            | "minha"
            | "the"
            | "and"
            | "for"
            | "with"
            | "this"
            | "that"
    )
}

/// Registra os quatro handlers de `memory` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<MemoryState>> {
    let memory = Arc::new(Mutex::new(MemoryState::default()));

    let m = memory.clone();
    gateway.register_handler(
        "memory.read",
        Arc::new(move |input, ctx| {
            let m = m.clone();
            Box::pin(async move {
                let session = session_key_from(
                    &input,
                    &ToolContextLike {
                        session_id: ctx.tool.session_id.as_deref(),
                    },
                );
                let memories = {
                    let mut state = lock(&m);
                    state.session_memory(&ctx.tool.user_id, &session).clone()
                };
                Ok(json!({ "memories": memories }))
            })
        }),
    );

    let m = memory.clone();
    gateway.register_handler(
        "memory.write",
        Arc::new(move |input, ctx| {
            let m = m.clone();
            Box::pin(async move {
                let Some(key) = input.get("key").and_then(Value::as_str) else {
                    return Err("memory.write sem key.".to_owned());
                };
                let value = input.get("value").and_then(Value::as_str).unwrap_or("");
                let session = session_key_from(
                    &input,
                    &ToolContextLike {
                        session_id: ctx.tool.session_id.as_deref(),
                    },
                );
                let now = ctx.now_iso();
                let user = ctx.tool.user_id.clone();
                let (previous, memories) = {
                    let mut state = lock(&m);
                    let list = state.session_memory(&user, &session);
                    let previous = list.clone();
                    if let Some(existing) = list.iter_mut().find(|item| item.key == key) {
                        existing.value = value.to_owned();
                        existing.updated_at = now.clone();
                    } else {
                        list.insert(
                            0,
                            SessionMemoryRecord {
                                key: key.to_owned(),
                                value: value.to_owned(),
                                updated_at: now.clone(),
                            },
                        );
                    }
                    (previous, list.clone())
                };
                let undo_session = session.clone();
                ctx.register_undo(UndoRegistration::new(
                    format!("Reverter memória {key}"),
                    Box::new(move || {
                        let m = m.clone();
                        let previous = previous.clone();
                        let user = user.clone();
                        let session = undo_session.clone();
                        Box::pin(async move {
                            let mut state = lock(&m);
                            let list = state.session_memory(&user, &session);
                            restore_with_aliasing(list, &previous);
                            Ok(())
                        })
                    }),
                ));
                Ok(json!({ "session_id": session, "key": key, "memories": memories }))
            })
        }),
    );

    let m = memory.clone();
    gateway.register_handler(
        "memory.forget",
        Arc::new(move |input, ctx| {
            let m = m.clone();
            Box::pin(async move {
                let Some(key) = input.get("key").and_then(Value::as_str) else {
                    return Err("memory.forget sem key.".to_owned());
                };
                let session = session_key_from(
                    &input,
                    &ToolContextLike {
                        session_id: ctx.tool.session_id.as_deref(),
                    },
                );
                let user = ctx.tool.user_id.clone();
                let (previous, forgotten) = {
                    let mut state = lock(&m);
                    let list = state.session_memory(&user, &session);
                    let previous = list.clone();
                    let index = list.iter().position(|item| item.key == key);
                    if let Some(index) = index {
                        list.remove(index);
                    }
                    (previous, index.is_some())
                };
                ctx.register_undo(UndoRegistration::new(
                    format!("Restaurar memória {key}"),
                    Box::new(move || {
                        let m = m.clone();
                        let previous = previous.clone();
                        let user = user.clone();
                        let session = session.clone();
                        Box::pin(async move {
                            let mut state = lock(&m);
                            let list = state.session_memory(&user, &session);
                            restore_with_aliasing(list, &previous);
                            Ok(())
                        })
                    }),
                ));
                Ok(json!({ "forgotten": forgotten, "key": key }))
            })
        }),
    );

    let m = memory.clone();
    gateway.register_handler(
        "memory.summarize",
        Arc::new(move |input, ctx| {
            let m = m.clone();
            Box::pin(async move {
                let turns = parse_turns(input.get("turns"));
                let session = session_key_from(
                    &input,
                    &ToolContextLike {
                        session_id: ctx.tool.session_id.as_deref(),
                    },
                );
                let user = ctx.tool.user_id.clone();
                let now = ctx.now_iso();
                let summary_text = summarize_turns(&turns);
                let (previous, saved) = {
                    let mut state = lock(&m);
                    let previous = state.get_summary(&user, &session).cloned();
                    let saved = if summary_text.is_empty() {
                        previous.clone()
                    } else {
                        Some(state.save_summary(&user, &session, &summary_text, turns.len(), &now))
                    };
                    (previous, saved)
                };
                if saved.is_some() {
                    let undo_session = session.clone();
                    ctx.register_undo(UndoRegistration::new(
                        format!("Reverter resumo da sessão {session}"),
                        Box::new(move || {
                            let m = m.clone();
                            let previous = previous.clone();
                            let user = user.clone();
                            let session = undo_session.clone();
                            Box::pin(async move {
                                let mut state = lock(&m);
                                match previous {
                                    Some(previous) => {
                                        state.save_summary(
                                            &previous.user_id,
                                            &previous.session_id,
                                            &previous.summary,
                                            previous.turn_count,
                                            &previous.updated_at,
                                        );
                                    }
                                    None => {
                                        state.delete_summary(&user, &session);
                                    }
                                }
                                Ok(())
                            })
                        }),
                    ));
                }
                match saved {
                    Some(summary) => Ok(json!({
                        "session_id": session,
                        "summary": summary.summary,
                        "turn_count": summary.turn_count,
                        "updated_at": summary.updated_at,
                    })),
                    None => Ok(json!({
                        "session_id": session,
                        "summary": null,
                        "turn_count": 0,
                        "updated_at": null,
                    })),
                }
            })
        }),
    );

    memory
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turns(items: &[(&str, &str)]) -> Vec<SummaryTurn> {
        items
            .iter()
            .map(|(role, content)| SummaryTurn {
                role: (*role).to_owned(),
                content: (*content).to_owned(),
            })
            .collect()
    }

    #[test]
    fn resumo_segue_o_formato_do_node() {
        let summary = summarize_turns(&turns(&[
            ("user", "Preciso abrir o módulo de design do Studio."),
            ("assistant", "Abrindo Design Studio. Algo mais?"),
            ("user", "Quero aplicar tokens de cor no design agora."),
        ]));
        assert!(summary.starts_with("Sessão com 3 turno(s)."), "{summary}");
        assert!(summary.contains("Pedidos recentes: Preciso abrir o módulo de design do Studio. | Quero aplicar tokens de cor no design agora.."), "{summary}");
        assert!(
            summary.contains("Respostas-chave: Abrindo Design Studio."),
            "{summary}"
        );
        assert!(summary.contains("Termos frequentes:"), "{summary}");
        assert!(
            summary.ends_with("Último turno (user): Quero aplicar tokens de cor no design agora.."),
            "{summary}"
        );
    }

    #[test]
    fn resumo_vazio_sem_turnos() {
        assert_eq!(summarize_turns(&[]), "");
    }

    #[test]
    fn primeira_frase_remove_codigo_e_corta() {
        let sentence = first_sentence(
            "Antes. ```código\nlongo``` Depois. Outra frase com muitos caracteres.",
            10,
        );
        assert_eq!(sentence, "Antes.");

        let long = first_sentence(&"x".repeat(200), 110);
        assert_eq!(utf16_len(&long), 110);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn palavras_frequentes_sem_stopwords() {
        let keywords = top_keywords(
            &turns(&[
                ("user", "design design tokens para o design"),
                ("assistant", "tokens e design"),
            ]),
            8,
        );
        assert_eq!(keywords, vec!["design".to_owned(), "tokens".to_owned()]);
    }

    #[test]
    fn resumos_guardam_e_listam_por_usuario() {
        let mut state = MemoryState::default();
        state.save_summary("u1", "s1", "primeiro", 2, "2024-01-01T00:00:00.000Z");
        state.save_summary("u1", "s2", "segundo", 3, "2024-01-02T00:00:00.000Z");
        state.save_summary("u2", "s1", "outro", 1, "2024-01-03T00:00:00.000Z");
        let listed = state.list_summaries("u1", 20);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].summary, "segundo");
        assert!(state.delete_summary("u1", "s1"));
        assert!(!state.delete_summary("u1", "s1"));
        assert_eq!(state.list_summaries("u1", 20).len(), 1);
        // turnCount negativo vira 0 no Node; aqui é usize, sempre >= 0.
        assert_eq!(
            state
                .get_summary("u2", "s1")
                .map(|summary| summary.turn_count),
            Some(1)
        );
    }
}
