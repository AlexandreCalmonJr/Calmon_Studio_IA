//! Executor Rust da equivalência Node × Rust do domínio `presentations`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados; o script Node semeia a cópia, roda a
//! MESMA lista com o router de `presentationsRouter.ts` e compara os dois lados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example presentations-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```
//!
//! Formato dos resultados (mesmo envelope dos demais examples):
//! `{"results": [{"op", "ok": true, "result"} | {"op", "ok": false, "error"}]}`.
//!
//! Operações aceitas (namespace `presentation_decks`):
//! - `{"op": "listDecks"}` → `GET /presentations`;
//! - `{"op": "getDeck", "id": "deck_..."}` → `GET /presentations/:id`
//!   (`null` = 404);
//! - `{"op": "createDeck", "body": {...}}` → `POST /presentations`;
//! - `{"op": "updateDeck", "id": "deck_...", "patch": {...}}` → `PUT`
//!   (`null` = 404);
//! - `{"op": "deleteDeck", "id": "deck_..."}` → `DELETE` (booleano,
//!   `false` = 404);
//! - `{"op": "addSlide", "deckId": "...", "body": {...}}` →
//!   `{"status": "added", "slide", "deck"}` | `{"status": "deckMissing"}` (404)
//!   | `{"status": "slideLimit"}` (400 no teto de 60 slides);
//! - `{"op": "updateSlide", "deckId": "...", "slideId": "...", "patch": {...}}` →
//!   `{"status": "updated", "slide", "deck"}` | `{"status": "missing"}` (404);
//! - `{"op": "deleteSlide", "deckId": "...", "slideId": "..."}` →
//!   `{"status": "deleted", "deck"}` | `{"status": "deckMissing"}` |
//!   `{"status": "slideMissing"}`;
//! - `{"op": "applyAiEdit", "deckId": "...", "edits": [{"id", "title"?, "bullets"?}]}`
//!   → aplica a resposta já extraída da IA: `null` = deck inexistente, senão
//!   `{"deck", "updated"}` (`updated: 0` = o router responderia 502 sem
//!   persistir, como no Node).

use std::path::PathBuf;

use calmon_storage::{
    js_string, js_truthy, AddSlideOutcome, AiSlideEdit, DeleteSlideOutcome,
    PresentationsRepository, StorageError, UpdateSlideOutcome,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "listDecks")]
    ListDecks,
    #[serde(rename = "getDeck")]
    GetDeck { id: String },
    #[serde(rename = "createDeck")]
    CreateDeck { body: Value },
    #[serde(rename = "updateDeck")]
    UpdateDeck { id: String, patch: Value },
    #[serde(rename = "deleteDeck")]
    DeleteDeck { id: String },
    #[serde(rename = "addSlide")]
    AddSlide {
        #[serde(rename = "deckId")]
        deck_id: String,
        body: Value,
    },
    #[serde(rename = "updateSlide")]
    UpdateSlide {
        #[serde(rename = "deckId")]
        deck_id: String,
        #[serde(rename = "slideId")]
        slide_id: String,
        patch: Value,
    },
    #[serde(rename = "deleteSlide")]
    DeleteSlide {
        #[serde(rename = "deckId")]
        deck_id: String,
        #[serde(rename = "slideId")]
        slide_id: String,
    },
    #[serde(rename = "applyAiEdit")]
    ApplyAiEdit {
        #[serde(rename = "deckId")]
        deck_id: String,
        edits: Vec<Value>,
    },
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListDecks => "listDecks",
        Op::GetDeck { .. } => "getDeck",
        Op::CreateDeck { .. } => "createDeck",
        Op::UpdateDeck { .. } => "updateDeck",
        Op::DeleteDeck { .. } => "deleteDeck",
        Op::AddSlide { .. } => "addSlide",
        Op::UpdateSlide { .. } => "updateSlide",
        Op::DeleteSlide { .. } => "deleteSlide",
        Op::ApplyAiEdit { .. } => "applyAiEdit",
    }
}

/// `item.id || ''`, `title`/`bullets` só quando a chave existe (`!== undefined`),
/// como o `ai_slide_edits` do adaptador Axum.
fn parse_edits(edits: &[Value]) -> Vec<AiSlideEdit> {
    edits
        .iter()
        .map(|edit| AiSlideEdit {
            id: match edit.get("id") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => String::new(),
            },
            title: edit.get("title").cloned(),
            bullets: edit.get("bullets").cloned(),
        })
        .collect()
}

fn run(repo: &PresentationsRepository, op: &Op) -> Result<Value, StorageError> {
    match op {
        Op::ListDecks => repo.list_decks(),
        Op::GetDeck { id } => Ok(repo.get_deck(id)?.unwrap_or(Value::Null)),
        Op::CreateDeck { body } => repo.create_deck(body),
        Op::UpdateDeck { id, patch } => Ok(repo.update_deck(id, patch)?.unwrap_or(Value::Null)),
        Op::DeleteDeck { id } => Ok(Value::Bool(repo.delete_deck(id)?)),
        Op::AddSlide { deck_id, body } => Ok(match repo.add_slide(deck_id, body)? {
            AddSlideOutcome::DeckMissing => json!({ "status": "deckMissing" }),
            AddSlideOutcome::SlideLimit => json!({ "status": "slideLimit" }),
            AddSlideOutcome::Added { slide, deck } => {
                json!({ "status": "added", "slide": slide, "deck": deck })
            }
        }),
        Op::UpdateSlide {
            deck_id,
            slide_id,
            patch,
        } => Ok(match repo.update_slide(deck_id, slide_id, patch)? {
            UpdateSlideOutcome::Missing => json!({ "status": "missing" }),
            UpdateSlideOutcome::Updated { slide, deck } => {
                json!({ "status": "updated", "slide": slide, "deck": deck })
            }
        }),
        Op::DeleteSlide { deck_id, slide_id } => {
            Ok(match repo.delete_slide(deck_id, slide_id)? {
                DeleteSlideOutcome::DeckMissing => json!({ "status": "deckMissing" }),
                DeleteSlideOutcome::SlideMissing => json!({ "status": "slideMissing" }),
                DeleteSlideOutcome::Deleted(deck) => {
                    json!({ "status": "deleted", "deck": deck })
                }
            })
        }
        Op::ApplyAiEdit { deck_id, edits } => {
            Ok(match repo.apply_ai_edit(deck_id, &parse_edits(edits))? {
                Some(outcome) => json!({ "deck": outcome.deck, "updated": outcome.updated }),
                None => Value::Null,
            })
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let mut db: Option<PathBuf> = None;
    let mut ops_file: Option<PathBuf> = None;
    let mut out_file: Option<PathBuf> = None;
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--db" => db = args.next().map(PathBuf::from),
            "--ops" => ops_file = args.next().map(PathBuf::from),
            "--out" => out_file = args.next().map(PathBuf::from),
            other => return Err(format!("argumento desconhecido: {other}").into()),
        }
    }
    let db = db.ok_or("--db é obrigatório")?;
    let ops_file = ops_file.ok_or("--ops é obrigatório")?;
    let out_file = out_file.ok_or("--out é obrigatório")?;

    let OpsFile { ops } = serde_json::from_str(&std::fs::read_to_string(ops_file)?)?;
    let repo = PresentationsRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(error) => results.push(json!({
                "op": name,
                "ok": false,
                "error": { "kind": "sql", "message": error.to_string() },
            })),
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_string_pretty(&json!({ "results": results }))?,
    )?;
    Ok(())
}
