//! Repositório do domínio `presentations` (server/routes/presentationsRouter.ts).
//!
//! Espelha o caminho Node:
//! - `server/routes/presentationsRouter.ts` (10 rotas: CRUD de decks, slides,
//!   ajuste por IA e exportação);
//! - `server/state/statePersistence.ts::persistStateNamespace` e
//!   `server/brain/repos/maintenanceRepo.ts` (namespace `presentation_decks` de
//!   `app_state_snapshots`).
//!
//! O Node guarda a lista inteira como JSON no namespace `presentation_decks`
//! (global, sem escopo por dono) e persiste `decks.slice(0, 40)` a cada mutação.
//! Este repositório usa o MESMO namespace, então o estado é o mesmo dos dois
//! lados; a partir da migração o Rust é o dono das escritas do domínio.
//!
//! O runtime é READ-ONLY por padrão; as operações de escrita só existem com a
//! conexão gravável aberta sob lease pelo `calmon-api` (ADR-008).
//!
//! ## Diferenças declaradas em relação ao Node
//!
//! - O Node carrega o namespace uma vez no boot e mantém a lista em memória;
//!   aqui cada requisição lê o SQLite (fonte única, sem cache divergente).
//! - O ajuste por IA é aplicado pelo chamador (que fala com o modelo); este
//!   repositório só aplica os campos já extraídos, preservando os ids.
//! - Entradas do namespace que não são objetos (dado corrompido) respondem
//!   como inexistentes nas mutações; o Node lançaria `TypeError` (500).
//! - `slides` ausente ou que não seja array é tratado como lista vazia nas
//!   mutações de slide; o Node lançaria `TypeError` no `.length`/`.push`.

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::chat::js_trim;
use crate::workflows::{js_slice, js_string};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Namespace de `presentation_decks` em `app_state_snapshots`.
pub const PRESENTATION_DECKS_NAMESPACE: &str = "presentation_decks";
/// `MAX_DECKS` do router: a lista persistida nunca passa de 40 decks.
pub const MAX_PRESENTATION_DECKS: usize = 40;
/// `MAX_SLIDES` do router: no máximo 60 slides por deck.
pub const MAX_PRESENTATION_SLIDES: usize = 60;
/// `cleanText(req.body?.title, 120)` na criação/edição do deck.
pub const MAX_DECK_TITLE: usize = 120;
/// `cleanText(req.body?.title, 140)` no slide.
pub const MAX_SLIDE_TITLE: usize = 140;
/// `cleanText(req.body?.subtitle, 160)` no deck.
pub const MAX_DECK_SUBTITLE: usize = 160;
/// `cleanBullets(...).slice(0, 12)`.
pub const MAX_PRESENTATION_BULLETS: usize = 12;
/// `cleanText(item, 280)` por bullet.
pub const MAX_BULLET_CHARS: usize = 280;
/// `cleanText(req.body?.notes, 600)`.
pub const MAX_SLIDE_NOTES: usize = 600;
/// `cleanText(req.body?.theme, 80)`.
pub const MAX_PRESENTATION_THEME: usize = 80;
/// `cleanText(req.body?.instruction, 500)` no ajuste por IA.
pub const MAX_AI_INSTRUCTION: usize = 500;
/// Título default do deck novo (`'Nova Apresentação'`).
pub const DEFAULT_DECK_TITLE: &str = "Nova Apresentação";
/// Tema default do deck novo.
pub const DEFAULT_PRESENTATION_THEME: &str = "Minimalista Claro · Inter / Inter Mono";
/// `LAYOUTS` do router (comparação estrita de string).
pub const SLIDE_LAYOUTS: [&str; 6] = [
    "titulo",
    "topicos",
    "duas-colunas",
    "metrica",
    "midia",
    "tabela",
];

/// `maintenanceRepo.ts:28-39` (UPSERT do namespace).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?, ?, ?) \
     ON CONFLICT(namespace) DO UPDATE SET \
       payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:41-48` (leitura do namespace).
pub const LOAD_STATE_SQL: &str = "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?";

// ---------------------------------------------------------------------------
// Tipos do contrato (`frontend-server/src/lib/presentations.ts`).
// ---------------------------------------------------------------------------

/// Slide de uma apresentação (`PresentationSlide`).
///
/// Campos fora do contrato são preservados no round-trip do namespace
/// (`extra`), como o Node faz ao manter o objeto em memória.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PresentationSlide {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub bullets: Vec<String>,
    #[serde(default)]
    pub layout: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

/// Deck de apresentação (`PresentationDeck`): campos do contrato em camelCase.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PresentationDeck {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub theme: String,
    #[serde(default)]
    pub slides: Vec<PresentationSlide>,
    #[serde(rename = "createdAt", default)]
    pub created_at: String,
    #[serde(rename = "updatedAt", default)]
    pub updated_at: String,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

impl PresentationDeck {
    /// Lê o objeto persistido no namespace (campos desconhecidos preservados).
    pub fn from_value(value: Value) -> Option<Self> {
        serde_json::from_value(value).ok()
    }

    /// Serializa de volta no formato do namespace.
    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

// ---------------------------------------------------------------------------
// Helpers de semântica JS (porta direta dos `clean*` do router).
// ---------------------------------------------------------------------------

/// `String(value ?? '').trim().slice(0, max)`.
pub fn clean_presentation_text(value: Option<&Value>, max: usize) -> String {
    let raw = match value {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    };
    js_slice(js_trim(&raw), max)
}

/// `Array.isArray(value) ? value.map(i => cleanText(i, 280)).filter(Boolean).slice(0, 12) : []`.
pub fn clean_presentation_bullets(value: Option<&Value>) -> Vec<String> {
    let Some(Value::Array(items)) = value else {
        return Vec::new();
    };
    items
        .iter()
        .map(|item| clean_presentation_text(Some(item), MAX_BULLET_CHARS))
        .filter(|item| !item.is_empty())
        .take(MAX_PRESENTATION_BULLETS)
        .collect()
}

/// `LAYOUTS.includes(String(value))`: devolve o layout canônico quando válido.
pub fn valid_slide_layout(value: &Value) -> Option<String> {
    let label = js_string(value);
    SLIDE_LAYOUTS.contains(&label.as_str()).then_some(label)
}

/// Item reconhecido da resposta de IA: id do slide existente e campos opcionais.
///
/// `title`/`bullets` guardam o valor CRU do JSON porque o Node só testa
/// `!== undefined` e aplica o `cleanText`/`cleanBullets` correspondente.
#[derive(Debug, Clone, PartialEq)]
pub struct AiSlideEdit {
    pub id: String,
    pub title: Option<Value>,
    pub bullets: Option<Value>,
}

/// Resultado de `add_slide`.
#[derive(Debug, Clone, PartialEq)]
pub enum AddSlideOutcome {
    /// Deck inexistente → 404.
    DeckMissing,
    /// Já há 60 slides → 400.
    SlideLimit,
    /// Slide criado (201 `{slide, deck}`).
    Added { slide: Value, deck: Value },
}

/// Resultado de `update_slide`.
#[derive(Debug, Clone, PartialEq)]
pub enum UpdateSlideOutcome {
    /// Deck ou slide inexistente → 404 de slide.
    Missing,
    /// Slide alterado (200 `{slide, deck}`).
    Updated { slide: Value, deck: Value },
}

/// Resultado de `delete_slide`.
#[derive(Debug, Clone, PartialEq)]
pub enum DeleteSlideOutcome {
    /// Deck inexistente → 404 de apresentação.
    DeckMissing,
    /// Slide inexistente → 404 de slide.
    SlideMissing,
    /// Slide removido (200 `{deleted:true, deck}`).
    Deleted(Value),
}

/// Resultado de `apply_ai_edit`.
#[derive(Debug, Clone, PartialEq)]
pub struct AiEditOutcome {
    /// Deck depois das alterações.
    pub deck: Value,
    /// Quantos slides reconhecidos foram atualizados.
    pub updated: usize,
}

// ---------------------------------------------------------------------------
// Repositório.
// ---------------------------------------------------------------------------

/// Repositório do domínio `presentations` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct PresentationsRepository {
    conn: Connection,
}

impl PresentationsRepository {
    /// Abre em modo READ-ONLY (runtime de produção), como o [`crate::ReadOnlyDb`].
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita: teste/equivalência (`test-writable`) ou runtime com
    /// lease (`writer`, habilitado pelo calmon-api).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    /// Conexão subjacente (teste/equivalência).
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// `nowIso()`: `new Date().toISOString()` pelo próprio SQLite.
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Hex aleatório do próprio SQLite (`crypto.randomBytes(n).toString('hex')`).
    fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    /// `loadStateNamespace<PresentationDeck[]>('presentation_decks')` com
    /// `Array.isArray`: JSON inválido ou payload que não é array → lista vazia.
    ///
    /// `!row?.payload_json`: NULL (e tipos que não são texto, como BLOB) viram
    /// lista vazia em vez de erro, como em `brand_kits`.
    fn load_decks(&self) -> Result<Vec<Value>, StorageError> {
        let payload = self
            .conn
            .query_row(LOAD_STATE_SQL, [PRESENTATION_DECKS_NAMESPACE], |row| {
                row.get::<_, rusqlite::types::Value>(0)
            })
            .optional()?;
        let Some(rusqlite::types::Value::Text(raw)) = payload else {
            return Ok(Vec::new());
        };
        match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Array(items)) => Ok(items),
            _ => Ok(Vec::new()),
        }
    }

    /// `persistStateNamespace(store, 'presentation_decks', decks.slice(0, 40))`.
    fn save_decks(&self, decks: &[Value]) -> Result<(), StorageError> {
        let kept = &decks[..decks.len().min(MAX_PRESENTATION_DECKS)];
        let raw = serde_json::to_string(&Value::Array(kept.to_vec()))?;
        let now = self.now_iso()?;
        self.conn.prepare_cached(SAVE_STATE_SQL)?.execute(params![
            PRESENTATION_DECKS_NAMESPACE,
            raw,
            now
        ])?;
        Ok(())
    }

    /// `GET /presentations` → array inteiro (sem clamp de leitura).
    pub fn list_decks(&self) -> Result<Value, StorageError> {
        Ok(Value::Array(self.load_decks()?))
    }

    /// `decks.find(deck => deck.id === id) ?? null`.
    pub fn get_deck(&self, id: &str) -> Result<Option<Value>, StorageError> {
        Ok(self
            .load_decks()?
            .into_iter()
            .find(|deck| deck_id_matches(deck, id)))
    }

    /// `POST /presentations`: monta o deck com defaults e o põe na frente.
    pub fn create_deck(&self, body: &Value) -> Result<Value, StorageError> {
        let now = self.now_iso()?;
        let title = {
            let cleaned = clean_presentation_text(body.get("title"), MAX_DECK_TITLE);
            if cleaned.is_empty() {
                DEFAULT_DECK_TITLE.to_owned()
            } else {
                cleaned
            }
        };
        let subtitle = clean_presentation_text(body.get("subtitle"), MAX_DECK_SUBTITLE);
        let theme = {
            let cleaned = clean_presentation_text(body.get("theme"), MAX_PRESENTATION_THEME);
            if cleaned.is_empty() {
                DEFAULT_PRESENTATION_THEME.to_owned()
            } else {
                cleaned
            }
        };

        // Ordem das propriedades igual ao objeto do Node (JSON.stringify).
        let mut slide = Map::new();
        slide.insert(
            "id".to_owned(),
            Value::from(format!("slide_{}", self.random_hex(4)?)),
        );
        slide.insert("title".to_owned(), Value::from(title.clone()));
        slide.insert(
            "bullets".to_owned(),
            Value::Array(vec![
                Value::from("Visão geral"),
                Value::from("Próximos passos"),
            ]),
        );
        slide.insert("layout".to_owned(), Value::from("titulo"));

        let mut deck = Map::new();
        deck.insert(
            "id".to_owned(),
            Value::from(format!("deck_{}", self.random_hex(5)?)),
        );
        deck.insert("title".to_owned(), Value::from(title));
        deck.insert("subtitle".to_owned(), Value::from(subtitle));
        deck.insert("theme".to_owned(), Value::from(theme));
        deck.insert(
            "slides".to_owned(),
            Value::Array(vec![Value::Object(slide)]),
        );
        deck.insert("createdAt".to_owned(), Value::from(now.clone()));
        deck.insert("updatedAt".to_owned(), Value::from(now));
        let deck = Value::Object(deck);

        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        decks.insert(0, deck.clone());
        decks.truncate(MAX_PRESENTATION_DECKS);
        self.save_decks(&decks)?;
        tx.commit()?;
        Ok(deck)
    }

    /// `PUT /presentations/:id`: atualização parcial; `None` quando não existe.
    pub fn update_deck(&self, id: &str, patch: &Value) -> Result<Option<Value>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        let Some(index) = decks.iter().position(|deck| deck_id_matches(deck, id)) else {
            // Nada foi gravado: o Drop da transação faz ROLLBACK.
            return Ok(None);
        };
        let Some(deck) = decks[index].as_object_mut() else {
            return Ok(None);
        };
        if let Some(value) = patch.get("title") {
            let cleaned = clean_presentation_text(Some(value), MAX_DECK_TITLE);
            if !cleaned.is_empty() {
                deck.insert("title".to_owned(), Value::from(cleaned));
            }
        }
        if let Some(value) = patch.get("subtitle") {
            deck.insert(
                "subtitle".to_owned(),
                Value::from(clean_presentation_text(Some(value), MAX_DECK_SUBTITLE)),
            );
        }
        if let Some(value) = patch.get("theme") {
            let cleaned = clean_presentation_text(Some(value), MAX_PRESENTATION_THEME);
            if !cleaned.is_empty() {
                deck.insert("theme".to_owned(), Value::from(cleaned));
            }
        }
        deck.insert("updatedAt".to_owned(), Value::from(self.now_iso()?));

        let updated = decks[index].clone();
        self.save_decks(&decks)?;
        tx.commit()?;
        Ok(Some(updated))
    }

    /// `DELETE /presentations/:id`: `false` quando o id não existia.
    pub fn delete_deck(&self, id: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        let before = decks.len();
        decks.retain(|deck| !deck_id_matches(deck, id));
        if decks.len() == before {
            return Ok(false);
        }
        self.save_decks(&decks)?;
        tx.commit()?;
        Ok(true)
    }

    /// `POST /presentations/:id/slides`.
    pub fn add_slide(&self, deck_id: &str, body: &Value) -> Result<AddSlideOutcome, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        let Some(index) = decks.iter().position(|deck| deck_id_matches(deck, deck_id)) else {
            return Ok(AddSlideOutcome::DeckMissing);
        };
        let Some(deck) = decks[index].as_object_mut() else {
            return Ok(AddSlideOutcome::DeckMissing);
        };
        let mut slides = match deck.get("slides") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        if slides.len() >= MAX_PRESENTATION_SLIDES {
            return Ok(AddSlideOutcome::SlideLimit);
        }

        let layout = body
            .get("layout")
            .and_then(valid_slide_layout)
            .unwrap_or_else(|| "topicos".to_owned());
        let title = {
            let cleaned = clean_presentation_text(body.get("title"), MAX_SLIDE_TITLE);
            if cleaned.is_empty() {
                format!("Slide {}", slides.len() + 1)
            } else {
                cleaned
            }
        };
        let bullets = clean_presentation_bullets(body.get("bullets"));

        let mut slide = Map::new();
        slide.insert(
            "id".to_owned(),
            Value::from(format!("slide_{}", self.random_hex(4)?)),
        );
        slide.insert("title".to_owned(), Value::from(title));
        slide.insert(
            "bullets".to_owned(),
            Value::Array(bullets.into_iter().map(Value::from).collect()),
        );
        slide.insert("layout".to_owned(), Value::from(layout));
        let slide = Value::Object(slide);

        slides.push(slide.clone());
        deck.insert("slides".to_owned(), Value::Array(slides));
        deck.insert("updatedAt".to_owned(), Value::from(self.now_iso()?));

        let deck = decks[index].clone();
        self.save_decks(&decks)?;
        tx.commit()?;
        Ok(AddSlideOutcome::Added { slide, deck })
    }

    /// `PATCH /presentations/:id/slides/:slideId`.
    pub fn update_slide(
        &self,
        deck_id: &str,
        slide_id: &str,
        patch: &Value,
    ) -> Result<UpdateSlideOutcome, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        let Some(index) = decks.iter().position(|deck| deck_id_matches(deck, deck_id)) else {
            return Ok(UpdateSlideOutcome::Missing);
        };
        let Some(deck) = decks[index].as_object_mut() else {
            return Ok(UpdateSlideOutcome::Missing);
        };
        let Some(Value::Array(slides)) = deck.get_mut("slides") else {
            return Ok(UpdateSlideOutcome::Missing);
        };
        let Some(slide_index) = slides
            .iter()
            .position(|slide| slide_id_matches(slide, slide_id))
        else {
            return Ok(UpdateSlideOutcome::Missing);
        };
        let Some(slide) = slides[slide_index].as_object_mut() else {
            return Ok(UpdateSlideOutcome::Missing);
        };

        if let Some(value) = patch.get("title") {
            let cleaned = clean_presentation_text(Some(value), MAX_SLIDE_TITLE);
            if !cleaned.is_empty() {
                slide.insert("title".to_owned(), Value::from(cleaned));
            }
        }
        if let Some(value) = patch.get("bullets") {
            slide.insert(
                "bullets".to_owned(),
                Value::Array(
                    clean_presentation_bullets(Some(value))
                        .into_iter()
                        .map(Value::from)
                        .collect(),
                ),
            );
        }
        if let Some(value) = patch.get("notes") {
            slide.insert(
                "notes".to_owned(),
                Value::from(clean_presentation_text(Some(value), MAX_SLIDE_NOTES)),
            );
        }
        if let Some(layout) = patch.get("layout").and_then(valid_slide_layout) {
            slide.insert("layout".to_owned(), Value::from(layout));
        }
        let slide = slides[slide_index].clone();
        deck.insert("updatedAt".to_owned(), Value::from(self.now_iso()?));

        let deck = decks[index].clone();
        self.save_decks(&decks)?;
        tx.commit()?;
        Ok(UpdateSlideOutcome::Updated { slide, deck })
    }

    /// `DELETE /presentations/:id/slides/:slideId`.
    pub fn delete_slide(
        &self,
        deck_id: &str,
        slide_id: &str,
    ) -> Result<DeleteSlideOutcome, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        let Some(index) = decks.iter().position(|deck| deck_id_matches(deck, deck_id)) else {
            return Ok(DeleteSlideOutcome::DeckMissing);
        };
        let Some(deck) = decks[index].as_object_mut() else {
            return Ok(DeleteSlideOutcome::DeckMissing);
        };
        let mut slides = match deck.get("slides") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        let before = slides.len();
        slides.retain(|slide| !slide_id_matches(slide, slide_id));
        if slides.len() == before {
            return Ok(DeleteSlideOutcome::SlideMissing);
        }
        deck.insert("slides".to_owned(), Value::Array(slides));
        deck.insert("updatedAt".to_owned(), Value::from(self.now_iso()?));

        let deck = decks[index].clone();
        self.save_decks(&decks)?;
        tx.commit()?;
        Ok(DeleteSlideOutcome::Deleted(deck))
    }

    /// Aplica os ajustes reconhecidos da IA ao deck (ids preservados).
    ///
    /// `None` = deck inexistente (404). Quando nenhum id casa, devolve
    /// `updated == 0` SEM persistir (o Node lança antes do `persist()`, que
    /// vira 502 na rota).
    pub fn apply_ai_edit(
        &self,
        deck_id: &str,
        edits: &[AiSlideEdit],
    ) -> Result<Option<AiEditOutcome>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut decks = self.load_decks()?;
        let Some(index) = decks.iter().position(|deck| deck_id_matches(deck, deck_id)) else {
            return Ok(None);
        };
        if !decks[index].is_object() {
            return Ok(None);
        }

        let mut updated = 0usize;
        {
            let deck = decks[index].as_object_mut().expect("objeto verificado");
            if let Some(Value::Array(slides)) = deck.get_mut("slides") {
                for edit in edits {
                    let Some(slide) = slides
                        .iter_mut()
                        .find(|slide| slide_id_matches(slide, &edit.id))
                    else {
                        continue;
                    };
                    let Some(slide) = slide.as_object_mut() else {
                        continue;
                    };
                    if let Some(title) = &edit.title {
                        let cleaned = clean_presentation_text(Some(title), MAX_SLIDE_TITLE);
                        if !cleaned.is_empty() {
                            slide.insert("title".to_owned(), Value::from(cleaned));
                        }
                    }
                    if let Some(bullets) = &edit.bullets {
                        slide.insert(
                            "bullets".to_owned(),
                            Value::Array(
                                clean_presentation_bullets(Some(bullets))
                                    .into_iter()
                                    .map(Value::from)
                                    .collect(),
                            ),
                        );
                    }
                    updated += 1;
                }
            }
        }

        if updated > 0 {
            if let Some(deck) = decks[index].as_object_mut() {
                deck.insert("updatedAt".to_owned(), Value::from(self.now_iso()?));
            }
            self.save_decks(&decks)?;
        }
        let deck = decks[index].clone();
        tx.commit()?;
        Ok(Some(AiEditOutcome { deck, updated }))
    }
}

/// `deck.id === id` (igualdade estrita de string: id numérico nunca casa).
fn deck_id_matches(deck: &Value, id: &str) -> bool {
    deck.get("id").and_then(Value::as_str) == Some(id)
}

/// `slide.id === id` (igualdade estrita de string).
fn slide_id_matches(slide: &Value, id: &str) -> bool {
    slide.get("id").and_then(Value::as_str) == Some(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn seeded_db(dir: &Path) -> std::path::PathBuf {
        let db = dir.join("brain.db");
        std::fs::write(&db, []).unwrap();
        let repo = PresentationsRepository::writable(&db).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        db
    }

    #[test]
    fn clean_de_texto_reproduz_string_null_e_limites() {
        assert_eq!(clean_presentation_text(None, 80), "");
        assert_eq!(clean_presentation_text(Some(&Value::Null), 80), "");
        assert_eq!(
            clean_presentation_text(Some(&json!("  Deck  ")), 80),
            "Deck"
        );
        assert_eq!(clean_presentation_text(Some(&json!(12.5)), 80), "12.5");
        assert_eq!(clean_presentation_text(Some(&json!(false)), 80), "false");
        assert_eq!(clean_presentation_text(Some(&json!(0)), 80), "0");
        assert_eq!(clean_presentation_text(Some(&json!("abcdef")), 3), "abc");
        // slice por unidades UTF-16: o par substituto inteiro cabe ou não.
        assert_eq!(clean_presentation_text(Some(&json!("a😀b")), 2), "a");
        assert_eq!(clean_presentation_text(Some(&json!("a😀b")), 3), "a😀");
    }

    #[test]
    fn bullets_limpam_filtram_e_limitam() {
        let many: Vec<Value> = (0..20).map(|index| json!(format!("b{index}"))).collect();
        assert_eq!(
            clean_presentation_bullets(Some(&Value::Array(many))).len(),
            MAX_PRESENTATION_BULLETS
        );
        assert_eq!(
            clean_presentation_bullets(Some(&json!(["  a  ", "", "   ", null, 7, true]))),
            vec!["a", "7", "true"]
        );
        assert_eq!(clean_presentation_bullets(None), Vec::<String>::new());
        assert_eq!(
            clean_presentation_bullets(Some(&json!("nao-e-array"))),
            Vec::<String>::new()
        );
        let long = "x".repeat(400);
        let cleaned = clean_presentation_bullets(Some(&json!([long])));
        assert_eq!(cleaned[0].chars().count(), MAX_BULLET_CHARS);
    }

    #[test]
    fn layout_usa_string_do_valor_e_lista_fechada() {
        assert_eq!(
            valid_slide_layout(&json!("titulo")),
            Some("titulo".to_owned())
        );
        assert_eq!(
            valid_slide_layout(&json!(["duas-colunas"])),
            Some("duas-colunas".to_owned())
        );
        assert_eq!(valid_slide_layout(&json!("Titulo")), None);
        assert_eq!(valid_slide_layout(&Value::Null), None);
        assert_eq!(valid_slide_layout(&json!({})), None);
    }

    #[test]
    fn create_aplica_defaults_e_persiste_no_namespace() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();

        let deck = repo.create_deck(&json!({})).unwrap();
        assert_eq!(deck["title"], DEFAULT_DECK_TITLE);
        assert_eq!(deck["subtitle"], "");
        assert_eq!(deck["theme"], DEFAULT_PRESENTATION_THEME);
        assert!(deck["id"].as_str().unwrap().starts_with("deck_"));
        assert_eq!(deck["id"].as_str().unwrap().len(), 5 + 10);
        assert_eq!(deck["createdAt"], deck["updatedAt"]);
        assert_eq!(deck["slides"].as_array().unwrap().len(), 1);
        assert_eq!(deck["slides"][0]["title"], DEFAULT_DECK_TITLE);
        assert_eq!(deck["slides"][0]["layout"], "titulo");
        assert_eq!(
            deck["slides"][0]["bullets"],
            json!(["Visão geral", "Próximos passos"])
        );
        // O tipo do contrato lê o objeto persistido.
        let typed = PresentationDeck::from_value(deck.clone()).unwrap();
        assert_eq!(typed.title, DEFAULT_DECK_TITLE);
        assert_eq!(typed.slides[0].id, deck["slides"][0]["id"]);

        let raw: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?",
                [PRESENTATION_DECKS_NAMESPACE],
                |row| row.get(0),
            )
            .unwrap();
        let stored: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(stored.as_array().unwrap().len(), 1);
        assert_eq!(stored[0]["id"], deck["id"]);

        let custom = repo
            .create_deck(&json!({"title": "  Roadmap  ", "subtitle": "Q1", "theme": "Escuro"}))
            .unwrap();
        assert_eq!(custom["title"], "Roadmap");
        assert_eq!(custom["subtitle"], "Q1");
        assert_eq!(custom["theme"], "Escuro");
        // Mais novo primeiro.
        assert_eq!(repo.list_decks().unwrap()[0]["id"], custom["id"]);
    }

    #[test]
    fn lista_respeita_o_teto_de_40_e_payload_invalido_vira_vazio() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();
        for index in 0..45 {
            repo.create_deck(&json!({"title": format!("deck {index}")}))
                .unwrap();
        }
        let decks = repo.list_decks().unwrap();
        assert_eq!(decks.as_array().unwrap().len(), MAX_PRESENTATION_DECKS);
        assert_eq!(decks[0]["title"], "deck 44");

        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = '{\"a\":1}' WHERE namespace = ?",
                [PRESENTATION_DECKS_NAMESPACE],
            )
            .unwrap();
        assert_eq!(repo.list_decks().unwrap(), json!([]));
        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = 'não é json' WHERE namespace = ?",
                [PRESENTATION_DECKS_NAMESPACE],
            )
            .unwrap();
        assert_eq!(repo.list_decks().unwrap(), json!([]));
    }

    #[test]
    fn payload_nulo_ou_blob_vira_lista_vazia() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        std::fs::write(&db, []).unwrap();
        let repo = PresentationsRepository::writable(&db).unwrap();
        // Coluna anulável: NULL é o caso `!row?.payload_json` do Node.
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json,
                    updated_at TEXT NOT NULL
                 );
                 INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                 VALUES ('presentation_decks', NULL, '2026-01-01T00:00:00.000Z');",
            )
            .unwrap();
        assert_eq!(repo.list_decks().unwrap(), json!([]));

        // BLOB não é texto: também vira lista vazia, nunca erro.
        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = X'5B5D' WHERE namespace = ?",
                [PRESENTATION_DECKS_NAMESPACE],
            )
            .unwrap();
        assert_eq!(repo.list_decks().unwrap(), json!([]));

        // Linha ausente também é lista vazia.
        repo.connection()
            .execute("DELETE FROM app_state_snapshots", [])
            .unwrap();
        assert_eq!(repo.list_decks().unwrap(), json!([]));
    }

    #[test]
    fn update_parcial_e_delete_reproduzem_o_router() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();
        let deck = repo
            .create_deck(&json!({"title": "Original", "subtitle": "Sub", "theme": "Tema"}))
            .unwrap();
        let id = deck["id"].as_str().unwrap().to_owned();

        let updated = repo
            .update_deck(
                &id,
                &json!({"title": "  Novo  ", "subtitle": "", "theme": "   "}),
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated["title"], "Novo");
        assert_eq!(updated["subtitle"], "");
        assert_eq!(updated["theme"], "Tema", "tema vazio mantém o anterior");
        assert_ne!(updated["updatedAt"], deck["updatedAt"]);

        // Título vazio mantém o anterior; campos ausentes não mudam.
        let kept = repo
            .update_deck(&id, &json!({"title": "   "}))
            .unwrap()
            .unwrap();
        assert_eq!(kept["title"], "Novo");

        assert!(repo
            .update_deck("nada", &json!({"title": "x"}))
            .unwrap()
            .is_none());
        assert!(repo.get_deck(&id).unwrap().is_some());
        assert!(repo.get_deck("nada").unwrap().is_none());

        assert!(repo.delete_deck(&id).unwrap());
        assert!(!repo.delete_deck(&id).unwrap());
        assert_eq!(repo.list_decks().unwrap(), json!([]));
    }

    #[test]
    fn slides_crud_limite_e_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();
        let deck = repo.create_deck(&json!({"title": "D"})).unwrap();
        let id = deck["id"].as_str().unwrap().to_owned();

        let added = repo
            .add_slide(
                &id,
                &json!({"title": "  ", "bullets": ["a", "", "b"], "layout": "metrica"}),
            )
            .unwrap();
        let AddSlideOutcome::Added { slide, deck } = added else {
            panic!("esperava Added: {added:?}");
        };
        assert_eq!(slide["title"], "Slide 2");
        assert_eq!(slide["bullets"], json!(["a", "b"]));
        assert_eq!(slide["layout"], "metrica");
        assert_eq!(deck["slides"].as_array().unwrap().len(), 2);

        let slide_id = slide["id"].as_str().unwrap().to_owned();
        let patched = repo
            .update_slide(
                &id,
                &slide_id,
                &json!({"title": "Novo", "bullets": ["x"], "notes": "  nota  ", "layout": "midia"}),
            )
            .unwrap();
        let UpdateSlideOutcome::Updated { slide, deck } = patched else {
            panic!("esperava Updated: {patched:?}");
        };
        assert_eq!(slide["title"], "Novo");
        assert_eq!(slide["bullets"], json!(["x"]));
        assert_eq!(slide["notes"], "nota");
        assert_eq!(slide["layout"], "midia");
        assert_eq!(deck["slides"][1]["id"], slide_id);

        // Layout inválido é ignorado; título vazio mantém.
        let kept = repo
            .update_slide(&id, &slide_id, &json!({"layout": "nada", "title": ""}))
            .unwrap();
        let UpdateSlideOutcome::Updated { slide, .. } = kept else {
            panic!("esperava Updated");
        };
        assert_eq!(slide["layout"], "midia");
        assert_eq!(slide["title"], "Novo");

        assert_eq!(
            repo.update_slide(&id, "slide_nada", &json!({})).unwrap(),
            UpdateSlideOutcome::Missing
        );
        assert_eq!(
            repo.update_slide("deck_nada", &slide_id, &json!({}))
                .unwrap(),
            UpdateSlideOutcome::Missing
        );

        let deleted = repo.delete_slide(&id, &slide_id).unwrap();
        let DeleteSlideOutcome::Deleted(deck) = deleted else {
            panic!("esperava Deleted: {deleted:?}");
        };
        assert_eq!(deck["slides"].as_array().unwrap().len(), 1);
        assert_eq!(
            repo.delete_slide(&id, &slide_id).unwrap(),
            DeleteSlideOutcome::SlideMissing
        );
        assert_eq!(
            repo.delete_slide("deck_nada", &slide_id).unwrap(),
            DeleteSlideOutcome::DeckMissing
        );
    }

    #[test]
    fn add_slide_recusa_no_limite_de_60() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();
        let deck = repo.create_deck(&json!({"title": "D"})).unwrap();
        let id = deck["id"].as_str().unwrap().to_owned();
        for index in 0..(MAX_PRESENTATION_SLIDES - 1) {
            let outcome = repo
                .add_slide(&id, &json!({"title": format!("s{index}")}))
                .unwrap();
            assert!(matches!(outcome, AddSlideOutcome::Added { .. }));
        }
        assert_eq!(
            repo.get_deck(&id).unwrap().unwrap()["slides"]
                .as_array()
                .unwrap()
                .len(),
            MAX_PRESENTATION_SLIDES
        );
        assert_eq!(
            repo.add_slide(&id, &json!({"title": "além"})).unwrap(),
            AddSlideOutcome::SlideLimit
        );
        // Nada além do limite foi persistido.
        assert_eq!(
            repo.get_deck(&id).unwrap().unwrap()["slides"]
                .as_array()
                .unwrap()
                .len(),
            MAX_PRESENTATION_SLIDES
        );
        assert_eq!(
            repo.add_slide("deck_nada", &json!({})).unwrap(),
            AddSlideOutcome::DeckMissing
        );
    }

    #[test]
    fn ai_edit_preserva_ids_e_conta_reconhecidos() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();
        let deck = repo.create_deck(&json!({"title": "D"})).unwrap();
        let id = deck["id"].as_str().unwrap().to_owned();
        let first_slide = deck["slides"][0]["id"].as_str().unwrap().to_owned();

        let outcome = repo
            .apply_ai_edit(
                &id,
                &[
                    AiSlideEdit {
                        id: first_slide.clone(),
                        title: Some(json!("  Título IA  ")),
                        bullets: Some(json!(["um", "dois", ""])),
                    },
                    AiSlideEdit {
                        id: "slide_inexistente".to_owned(),
                        title: Some(json!("ignorado")),
                        bullets: None,
                    },
                ],
            )
            .unwrap()
            .unwrap();
        assert_eq!(outcome.updated, 1);
        let slides = outcome.deck["slides"].as_array().unwrap();
        assert_eq!(slides.len(), 1);
        assert_eq!(slides[0]["id"], first_slide.as_str(), "id preservado");
        assert_eq!(slides[0]["title"], "Título IA");
        assert_eq!(slides[0]["bullets"], json!(["um", "dois"]));

        // Nenhum id reconhecido: updated 0 e nada persistido.
        let before = repo.get_deck(&id).unwrap().unwrap();
        let none = repo
            .apply_ai_edit(
                &id,
                &[AiSlideEdit {
                    id: "slide_inexistente".to_owned(),
                    title: Some(json!("x")),
                    bullets: None,
                }],
            )
            .unwrap()
            .unwrap();
        assert_eq!(none.updated, 0);
        assert_eq!(repo.get_deck(&id).unwrap().unwrap(), before);

        assert!(repo.apply_ai_edit("deck_nada", &[]).unwrap().is_none());
    }

    #[test]
    fn deck_roundtrip_preserva_campos_desconhecidos() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = PresentationsRepository::writable(&db).unwrap();
        let seeded = json!([{
            "id": "deck_seed",
            "title": "Semente",
            "subtitle": "Sub",
            "theme": "Tema",
            "slides": [{
                "id": "slide_seed",
                "title": "S1",
                "bullets": ["a"],
                "layout": "titulo",
                "notes": "nota",
                "future_field": {"x": 1}
            }],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z",
            "future_deck_field": [1, 2]
        }]);
        repo.save_decks(seeded.as_array().unwrap()).unwrap();

        let typed =
            PresentationDeck::from_value(repo.get_deck("deck_seed").unwrap().unwrap()).unwrap();
        assert_eq!(typed.slides[0].notes.as_deref(), Some("nota"));
        assert_eq!(typed.extra["future_deck_field"], json!([1, 2]));
        assert_eq!(typed.slides[0].extra["future_field"], json!({"x": 1}));
        assert_eq!(typed.to_value()["id"], "deck_seed");
    }

    #[test]
    fn read_only_recusa_escrita() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        {
            let writable = PresentationsRepository::writable(&db).unwrap();
            writable.create_deck(&json!({"title": "D"})).unwrap();
        }
        let ro = PresentationsRepository::read_only(&db).unwrap();
        assert_eq!(ro.list_decks().unwrap().as_array().unwrap().len(), 1);
        let err = ro.create_deck(&json!({"title": "X"})).unwrap_err();
        assert!(matches!(err, StorageError::Rusqlite(_)));
    }
}
