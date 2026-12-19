//! Repositório e regras puras do domínio `maestro` (Fase 4/5, Lote I).
//!
//! Espelha `server/routes/maestroRouter.ts` (11 rotas) e as peças puras de
//! `server/maestro/maestroEngine.ts` + `server/brain/offlineBrainEngine.ts`:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`maestro_playbooks`] | `GET /maestro/playbooks` |
//! | [`build_excel_gen_ui_dashboard`] | `POST /maestro/excel-dashboard` |
//! | [`MaestroRepository::query_semantic_cache`] | `POST /offline-brain/query` |
//! | [`MaestroRepository::list_pending_sync`] | `GET /offline-brain/queue` |
//! | [`MaestroRepository::store_semantic_cache`] | `POST /offline-brain/cache` |
//! | [`MaestroRepository::enqueue_offline_action`] | `POST /offline-brain/queue` |
//! | [`MaestroRepository::mark_synced`] | `POST /offline-brain/sync` |
//!
//! ## Cache semântica
//!
//! O casamento é o porte fiel de `querySemanticCache`: normalização (lowercase →
//! NFD → sem marcas → espaços colapsados), remoção de stopwords, similaridade
//! por trigramas (cosseno) combinada com sobreposição de tokens, limiar 0.42 e
//! `toFixed(4)`. A soma do cosseno mantém a ORDEM de inserção dos trigramas
//! (como o `Map` do JS), senão a aritmética de ponto flutuante divergiria.
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008).
//!
//! A normalização de texto reusa a dobra de acentos dos outros domínios
//! (`fold_diacritics`): cobre letras latinas decomponíveis, sem depender de
//! `unicode-normalization`. Os trigramas seguem unidades UTF-16 do JS para
//! texto BMP; as entradas reais do domínio são tokens ASCII.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, OpenFlags};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::knowledge::{fold_diacritics, js_number};
use crate::workflows::js_string;
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Playbooks enriquecidos do Maestro (`ENRICHED_AGENT_PLAYBOOKS`), gerados de
/// `maestroEngine.ts` por `scripts/contract/maestro-playbooks.ts`. O contrato
/// do domínio falha se o JSON divergir do TS.
pub const MAESTRO_PLAYBOOKS_JSON: &str = include_str!("maestro_playbooks.json");

/// `ENRICHED_AGENT_PLAYBOOKS` como JSON (ordem de campos preservada).
pub fn maestro_playbooks() -> Value {
    serde_json::from_str(MAESTRO_PLAYBOOKS_JSON).expect("maestro_playbooks.json é JSON válido")
}

// ---------------------------------------------------------------------------
// Helpers de semântica JS.
// ---------------------------------------------------------------------------

/// `\s` do JavaScript (o `char::is_whitespace` do Rust difere em U+FEFF e U+0085).
pub fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        ' ' | '\t' | '\n' | '\u{0b}' | '\u{0c}' | '\r' | '\u{00a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// `text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')`
/// seguido de `replace(/\s+/g, ' ').trim()`.
pub fn normalize_cache_text(text: &str) -> String {
    let lowered = text.to_lowercase();
    let folded = fold_diacritics(&lowered);
    let mut collapsed = String::with_capacity(folded.len());
    let mut pending_space = false;
    for character in folded.chars() {
        if is_js_whitespace(character) {
            pending_space = true;
        } else {
            if pending_space && !collapsed.is_empty() {
                collapsed.push(' ');
            }
            pending_space = false;
            collapsed.push(character);
        }
    }
    collapsed
}

/// Stopwords do cache semântico (já após a dobra de acentos).
pub const SEMANTIC_CACHE_STOPWORDS: &[&str] = &[
    "a",
    "o",
    "as",
    "os",
    "um",
    "uma",
    "uns",
    "umas",
    "de",
    "do",
    "da",
    "dos",
    "das",
    "em",
    "no",
    "na",
    "nos",
    "nas",
    "por",
    "para",
    "com",
    "sem",
    "sobre",
    "entre",
    "e",
    "ou",
    "mas",
    "que",
    "qual",
    "quais",
    "como",
    "quando",
    "onde",
    "porque",
    "se",
    "ja",
    "nao",
    "sim",
    "mais",
    "menos",
    "muito",
    "pouco",
    "isso",
    "isto",
    "aquilo",
    "este",
    "esta",
    "esse",
    "essa",
    "aquele",
    "aquela",
    "eu",
    "voce",
    "ele",
    "ela",
    "nos",
    "vos",
    "eles",
    "elas",
    "me",
    "te",
    "lhe",
    "meu",
    "minha",
    "seu",
    "sua",
    "nosso",
    "nossa",
    "frase",
    "frases",
    "explique",
    "explicar",
    "explica",
    "responda",
    "responder",
    "diga",
    "dizer",
    "apenas",
    "favor",
    "gentileza",
    "resuma",
    "resumir",
    "resumo",
];

/// `contentTokens`: split em `[^a-z0-9]+`, descarta < 3 e stopwords.
pub fn content_tokens(text: &str) -> Vec<String> {
    normalize_cache_text(text)
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|token| token.len() >= 3 && !SEMANTIC_CACHE_STOPWORDS.contains(token))
        .map(str::to_owned)
        .collect()
}

/// `Map<string, number>` do JS preservando a ordem de inserção (a soma do
/// cosseno depende dela para bater bit a bit com o Node).
#[derive(Debug, Default)]
pub struct TrigramVec {
    entries: Vec<(String, f64)>,
    index: HashMap<String, usize>,
}

impl TrigramVec {
    /// `trigramVec(text)`.
    pub fn from_text(text: &str) -> Self {
        let normalized = normalize_cache_text(text);
        let clean = format!(" {normalized} ");
        let chars: Vec<char> = clean.chars().collect();
        let mut vector = Self::default();
        if chars.len() >= 3 {
            for window in chars.windows(3) {
                let trigram: String = window.iter().collect();
                match vector.index.get(&trigram) {
                    Some(position) => vector.entries[*position].1 += 1.0,
                    None => {
                        vector.index.insert(trigram.clone(), vector.entries.len());
                        vector.entries.push((trigram, 1.0));
                    }
                }
            }
        }
        vector
    }

    fn get(&self, trigram: &str) -> Option<f64> {
        self.index
            .get(trigram)
            .map(|position| self.entries[*position].1)
    }

    fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// `cosine(a, b)` com a mesma ordem de acumulação do JS.
pub fn cosine(a: &TrigramVec, b: &TrigramVec) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0_f64;
    let mut norm_a = 0.0_f64;
    let mut norm_b = 0.0_f64;
    for (_, value) in &a.entries {
        norm_a += value * value;
    }
    for (_, value) in &b.entries {
        norm_b += value * value;
    }
    for (trigram, value_a) in &a.entries {
        if let Some(value_b) = b.get(trigram) {
            dot += value_a * value_b;
        }
    }
    let denominator = norm_a.sqrt() * norm_b.sqrt();
    if denominator == 0.0 {
        0.0
    } else {
        dot / denominator
    }
}

/// `Number.prototype.toFixed` para um f64 finito.
///
/// A expansão decimal exata do binário é arredondada meio-para-cima na
/// quantidade de casas pedida (o JS escolhe o maior inteiro em caso de empate).
pub fn js_to_fixed(value: f64, digits: usize) -> String {
    if !value.is_finite() {
        return if value.is_nan() {
            "NaN".to_owned()
        } else if value > 0.0 {
            "Infinity".to_owned()
        } else {
            "-Infinity".to_owned()
        };
    }
    // 30 casas decimais enxergam qualquer empate possível de um f64 < 1.
    let exact = format!("{value:.30}");
    // O JS só prefixa "-" quando x < 0 (e -0.0 não é < 0).
    let negative = value < 0.0;
    let unsigned = exact.trim_start_matches('-');
    let (integer_part, fraction_part) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let mut digits_vec: Vec<u8> = integer_part
        .bytes()
        .chain(fraction_part.bytes())
        .map(|byte| byte - b'0')
        .collect();
    let keep = integer_part.len() + digits;
    let round_up = digits_vec.get(keep).is_some_and(|digit| *digit >= 5);
    digits_vec.truncate(keep);
    if round_up {
        let mut position = digits_vec.len();
        loop {
            if position == 0 {
                digits_vec.insert(0, 1);
                break;
            }
            position -= 1;
            if digits_vec[position] == 9 {
                digits_vec[position] = 0;
            } else {
                digits_vec[position] += 1;
                break;
            }
        }
    }
    let mut text: String = digits_vec
        .iter()
        .map(|digit| char::from(b'0' + digit))
        .collect();
    if digits > 0 {
        if text.len() <= digits {
            text = format!("{}{}", "0".repeat(digits + 1 - text.len()), text);
        }
        text.insert(text.len() - digits, '.');
    }
    if negative {
        text.insert(0, '-');
    }
    text
}

/// Serializa um f64 como o `JSON.stringify` do JS: inteiros saem sem `.0`.
pub fn js_number_json(value: f64) -> Value {
    if value.is_finite() && value.fract() == 0.0 && value.abs() < 9.007_199_254_740_992e15 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}

// ---------------------------------------------------------------------------
// Funções puras do maestroEngine.
// ---------------------------------------------------------------------------

/// `buildExcelGenUiDashboard(title, rows, labelKey, valueKey)`.
pub fn build_excel_gen_ui_dashboard(
    title: &str,
    rows: &[Value],
    label_key: &str,
    value_key: &str,
) -> Value {
    let mut sum = 0.0_f64;
    let mut max = f64::NEG_INFINITY;
    let mut series: Vec<Value> = Vec::new();

    for row in rows {
        let object = row.as_object();
        let label_value = object.and_then(|map| map.get(label_key));
        let label = match label_value {
            Some(Value::Null) | None => "Item".to_owned(),
            Some(value) => js_string(value),
        };
        let raw_number = object
            .and_then(|map| map.get(value_key))
            .cloned()
            .unwrap_or_else(|| Value::from(0));
        let number = js_number(&raw_number);
        let safe = if number.is_finite() { number } else { 0.0 };
        sum += safe;
        if safe > max {
            max = safe;
        }
        let mut entry = Map::new();
        entry.insert("label".to_owned(), Value::String(label));
        entry.insert("value".to_owned(), js_number_json(safe));
        series.push(Value::Object(entry));
    }

    let average = if rows.is_empty() {
        0.0
    } else {
        sum / rows.len() as f64
    };
    let maximum = if rows.is_empty() { 0.0 } else { max };

    let kpis = vec![
        kpi("Total", js_to_fixed(sum, 2)),
        kpi("Média", js_to_fixed(average, 2)),
        kpi("Máximo", js_to_fixed(maximum, 2)),
        kpi("Registros", rows.len().to_string()),
    ];

    let mut out = Map::new();
    out.insert("title".to_owned(), Value::String(title.to_owned()));
    out.insert("rowCount".to_owned(), Value::from(rows.len()));
    out.insert("kpis".to_owned(), Value::Array(kpis));
    out.insert(
        "chartSeries".to_owned(),
        Value::Array(series.iter().take(24).cloned().collect()),
    );
    out.insert(
        "rows".to_owned(),
        Value::Array(series.into_iter().take(100).collect()),
    );
    Value::Object(out)
}

fn kpi(label: &str, value: String) -> Value {
    let mut entry = Map::new();
    entry.insert("label".to_owned(), Value::String(label.to_owned()));
    entry.insert("value".to_owned(), Value::String(value));
    Value::Object(entry)
}

// ---------------------------------------------------------------------------
// Cache semântica (função pura usada pelo repositório).
// ---------------------------------------------------------------------------

/// Resultado de `querySemanticCache`.
#[derive(Debug, Clone, PartialEq)]
pub struct CacheHit {
    pub answer: String,
    pub source_label: String,
    pub similarity: f64,
}

impl CacheHit {
    /// JSON na ordem do Express: `{answer, sourceLabel, similarity}`.
    pub fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("answer".to_owned(), Value::String(self.answer.clone()));
        out.insert(
            "sourceLabel".to_owned(),
            Value::String(self.source_label.clone()),
        );
        out.insert("similarity".to_owned(), js_number_json(self.similarity));
        Value::Object(out)
    }
}

/// Linha da cache já lida do banco.
#[derive(Debug, Clone)]
pub struct CacheRow {
    pub question_norm: String,
    pub answer: String,
    pub source_label: String,
}

/// Núcleo puro de `querySemanticCache` (limiar padrão 0.42).
pub fn match_semantic_cache(rows: &[CacheRow], question: &str, threshold: f64) -> Option<CacheHit> {
    if rows.is_empty() {
        return None;
    }
    let question_normalized = normalize_cache_text(question);
    let question_content = content_tokens(question);
    let question_set: Vec<String> = dedup(question_content.clone());
    let question_vec = TrigramVec::from_text(&question_content.join(" "));
    let mut best: Option<CacheHit> = None;

    for row in rows {
        let row_normalized = normalize_cache_text(&row.question_norm);
        if !row_normalized.is_empty() && row_normalized == question_normalized {
            return Some(CacheHit {
                answer: row.answer.clone(),
                source_label: row.source_label.clone(),
                similarity: 1.0,
            });
        }

        let row_content = content_tokens(&row.question_norm);
        if question_content.is_empty() || row_content.is_empty() {
            continue;
        }
        let row_set: Vec<String> = dedup(row_content.clone());

        let mut overlap = 0_usize;
        for token in &question_set {
            if row_set.contains(token) {
                overlap += 1;
            }
        }
        if overlap == 0 {
            continue;
        }

        let trigram_similarity = cosine(
            &question_vec,
            &TrigramVec::from_text(&row_content.join(" ")),
        );
        let token_similarity = overlap as f64 / question_set.len().max(row_set.len()) as f64;
        let similarity = trigram_similarity.max((trigram_similarity + token_similarity) / 2.0);

        if similarity >= threshold && best.as_ref().is_none_or(|hit| similarity > hit.similarity) {
            let rounded = js_to_fixed(similarity, 4)
                .parse::<f64>()
                .unwrap_or(similarity);
            best = Some(CacheHit {
                answer: row.answer.clone(),
                source_label: row.source_label.clone(),
                similarity: rounded,
            });
        }
    }
    best
}

fn dedup(tokens: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for token in tokens {
        if !out.contains(&token) {
            out.push(token);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Repositório.
// ---------------------------------------------------------------------------

pub const LIST_SEMANTIC_CACHE_SQL: &str = "SELECT question_norm, answer, source_label \
     FROM offline_semantic_cache WHERE user_id = ?1";
pub const UPSERT_SEMANTIC_CACHE_SQL: &str = "INSERT INTO offline_semantic_cache \
     (id, user_id, question_norm, answer, source_label, updated_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
     ON CONFLICT(id) DO UPDATE SET answer = excluded.answer, \
     source_label = excluded.source_label, updated_at = excluded.updated_at";
pub const LIST_PENDING_SYNC_SQL: &str = "SELECT id, user_id, entity_type, payload_json, \
     payload_sha256, status, created_at, synced_at FROM offline_sync_queue \
     WHERE user_id = ?1 AND status = 'pending' ORDER BY created_at ASC LIMIT ?2 OFFSET ?3";
pub const INSERT_OFFLINE_ACTION_SQL: &str = "INSERT INTO offline_sync_queue \
     (id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, NULL)";
pub const MARK_SYNCED_SQL: &str = "UPDATE offline_sync_queue SET status = 'synced', \
     synced_at = ?1 WHERE id = ?2 AND user_id = ?3";

/// `sc_` + 16 primeiros hex do SHA-256 de `${userId}:${question}`.
pub fn semantic_cache_id(user_id: &str, question: &str) -> String {
    let digest = Sha256::digest(format!("{user_id}:{question}").as_bytes());
    format!("sc_{}", hex(&digest)[..16].to_owned())
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// Repositório do domínio `maestro` sobre uma conexão SQLite (read-only ou
/// gravável conforme o construtor).
#[derive(Debug)]
pub struct MaestroRepository {
    conn: Connection,
}

impl MaestroRepository {
    /// Abre em modo READ-ONLY (rotas de leitura).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita em teste/equivalência ou no runtime sob lease.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    // ---------------------------------------------------------------- leitura

    /// `querySemanticCache(userId, question, threshold = 0.42)`.
    pub fn query_semantic_cache(
        &self,
        user_id: &str,
        question: &str,
        threshold: f64,
    ) -> Result<Option<CacheHit>, StorageError> {
        let mut statement = self.conn.prepare_cached(LIST_SEMANTIC_CACHE_SQL)?;
        let rows = statement.query_map([user_id], |row| {
            Ok(CacheRow {
                question_norm: row.get(0)?,
                answer: row.get(1)?,
                source_label: row.get(2)?,
            })
        })?;
        let mut collected = Vec::new();
        for row in rows {
            collected.push(row?);
        }
        Ok(match_semantic_cache(&collected, question, threshold))
    }

    /// `listPendingSync(userId, limit = 100, offset = 0)`.
    pub fn list_pending_sync(
        &self,
        user_id: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Value>, StorageError> {
        // `Math.min(500, Math.max(1, Number(limit) || 100))`.
        let requested = if limit == 0 { 100 } else { limit };
        let safe_limit = requested.clamp(1, 500);
        let safe_offset = offset.max(0);
        let mut statement = self.conn.prepare_cached(LIST_PENDING_SYNC_SQL)?;
        let rows = statement.query_map(params![user_id, safe_limit, safe_offset], |row| {
            let id: String = row.get(0)?;
            let user: String = row.get(1)?;
            let entity_type: String = row.get(2)?;
            let payload_json: String = row.get(3)?;
            let payload_sha256: String = row.get(4)?;
            let status: String = row.get(5)?;
            let created_at: String = row.get(6)?;
            let synced_at: Option<String> = row.get(7)?;
            Ok(queue_item(
                &id,
                &user,
                &entity_type,
                &payload_json,
                &payload_sha256,
                &status,
                &created_at,
                synced_at.as_deref(),
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ---------------------------------------------------------------- escrita

    /// `storeSemanticCache(userId, question, answer, sourceLabel)`.
    pub fn store_semantic_cache(
        &self,
        user_id: &str,
        question: &str,
        answer: &str,
        source_label: &str,
    ) -> Result<String, StorageError> {
        let id = semantic_cache_id(user_id, question);
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        self.conn.execute(
            UPSERT_SEMANTIC_CACHE_SQL,
            params![id, user_id, question.trim(), answer, source_label, now],
        )?;
        tx.commit()?;
        Ok(id)
    }

    /// `enqueueOfflineAction(userId, entityType, payload)`.
    pub fn enqueue_offline_action(
        &self,
        user_id: &str,
        entity_type: &str,
        payload: &Value,
    ) -> Result<Value, StorageError> {
        let payload_json = serde_json::to_string(payload)?;
        let payload_sha256 = hex(&Sha256::digest(payload_json.as_bytes()));
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let random: String =
            self.conn
                .query_row("SELECT lower(hex(randomblob(8)))", [], |row| row.get(0))?;
        // Mesma forma de `crypto.randomUUID().slice(0, 12)`: 8 hex + '-' + 3 hex.
        let id = format!("oq_{}-{}", &random[..8], &random[8..11]);
        self.conn.execute(
            INSERT_OFFLINE_ACTION_SQL,
            params![id, user_id, entity_type, payload_json, payload_sha256, now],
        )?;
        tx.commit()?;
        Ok(queue_item(
            &id,
            user_id,
            entity_type,
            &payload_json,
            &payload_sha256,
            "pending",
            &now,
            None,
        ))
    }

    /// `markSynced(userId, itemIds)`: devolve o total de linhas atualizadas.
    pub fn mark_synced(&self, user_id: &str, item_ids: &[String]) -> Result<u64, StorageError> {
        if item_ids.is_empty() {
            return Ok(0);
        }
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let mut updated = 0_u64;
        {
            let mut statement = self.conn.prepare_cached(MARK_SYNCED_SQL)?;
            for id in item_ids {
                updated += statement.execute(params![now, id, user_id])? as u64;
            }
        }
        tx.commit()?;
        Ok(updated)
    }
}

/// Item da fila offline com a ordem de campos do objeto do Express.
fn queue_item(
    id: &str,
    user_id: &str,
    entity_type: &str,
    payload_json: &str,
    payload_sha256: &str,
    status: &str,
    created_at: &str,
    synced_at: Option<&str>,
) -> Value {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(id.to_owned()));
    out.insert("user_id".to_owned(), Value::String(user_id.to_owned()));
    out.insert(
        "entity_type".to_owned(),
        Value::String(entity_type.to_owned()),
    );
    out.insert(
        "payload_json".to_owned(),
        Value::String(payload_json.to_owned()),
    );
    out.insert(
        "payload_sha256".to_owned(),
        Value::String(payload_sha256.to_owned()),
    );
    out.insert("status".to_owned(), Value::String(status.to_owned()));
    out.insert(
        "created_at".to_owned(),
        Value::String(created_at.to_owned()),
    );
    out.insert(
        "synced_at".to_owned(),
        synced_at.map_or(Value::Null, |value| Value::String(value.to_owned())),
    );
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::{
        build_excel_gen_ui_dashboard, content_tokens, js_to_fixed, match_semantic_cache,
        normalize_cache_text, semantic_cache_id, CacheRow, MaestroRepository,
        SEMANTIC_CACHE_STOPWORDS,
    };
    use serde_json::json;

    const OFFLINE_DDL: &str = "
        CREATE TABLE offline_semantic_cache (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            question_norm TEXT NOT NULL,
            answer TEXT NOT NULL,
            source_label TEXT NOT NULL DEFAULT 'Cérebro Local',
            updated_at TEXT NOT NULL
        );
        CREATE TABLE offline_sync_queue (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            payload_sha256 TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            synced_at TEXT
        );
    ";

    fn seeded() -> (tempfile::TempDir, MaestroRepository) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        let repo = MaestroRepository::writable(&file).unwrap();
        repo.connection().execute_batch(OFFLINE_DDL).unwrap();
        (dir, repo)
    }

    #[test]
    fn normalizacao_e_tokens_espelham_o_js() {
        assert_eq!(
            normalize_cache_text("  Qual é a SELIC?\tHoje "),
            "qual e a selic? hoje"
        );
        assert_eq!(normalize_cache_text("JÁ NÃO"), "ja nao");
        assert_eq!(
            content_tokens("Em uma frase, o que é a taxa Selic?"),
            vec!["taxa", "selic"]
        );
        assert!(SEMANTIC_CACHE_STOPWORDS.contains(&"explique"));
        assert_eq!(content_tokens("a de o"), Vec::<String>::new());
    }

    #[test]
    fn to_fixed_reproduz_o_arredondamento_do_js() {
        assert_eq!(js_to_fixed(0.125, 2), "0.13");
        assert_eq!(js_to_fixed(1.005, 2), "1.00");
        assert_eq!(js_to_fixed(2.675, 2), "2.67");
        assert_eq!(js_to_fixed(1.0, 2), "1.00");
        assert_eq!(js_to_fixed(0.0, 2), "0.00");
        assert_eq!(js_to_fixed(-0.004, 2), "-0.00");
        assert_eq!(js_to_fixed(9.999, 2), "10.00");
        assert_eq!(js_to_fixed(0.66666, 4), "0.6667");
    }

    #[test]
    fn cache_exata_tem_similaridade_um() {
        let rows = vec![CacheRow {
            question_norm: "Qual a cotação do dólar?".to_owned(),
            answer: "R$ 5,00".to_owned(),
            source_label: "Cérebro Local".to_owned(),
        }];
        let hit = match_semantic_cache(&rows, "qual a cotacao do dolar?", 0.42).unwrap();
        assert_eq!(hit.similarity, 1.0);
        assert_eq!(hit.answer, "R$ 5,00");
    }

    #[test]
    fn cache_aproximada_respeita_limiar_e_melhores() {
        let rows = vec![
            CacheRow {
                question_norm: "taxa selic meta".to_owned(),
                answer: "15%".to_owned(),
                source_label: "A".to_owned(),
            },
            CacheRow {
                question_norm: "taxa selic meta anual".to_owned(),
                answer: "15,5%".to_owned(),
                source_label: "B".to_owned(),
            },
        ];
        let hit = match_semantic_cache(&rows, "selic meta", 0.42).unwrap();
        assert!(hit.similarity >= 0.42 && hit.similarity < 1.0);
        assert_eq!(hit.answer, "15%");
        assert!(match_semantic_cache(&rows, "previsão do tempo", 0.42).is_none());
    }

    #[test]
    fn escrita_e_leitura_da_cache_offline() {
        let (_db, repo) = seeded();
        assert!(repo
            .query_semantic_cache("ana", "qual a selic", 0.42)
            .unwrap()
            .is_none());
        let id = repo
            .store_semantic_cache("ana", "qual a selic", "15% ao ano", "BCB")
            .unwrap();
        assert_eq!(id, semantic_cache_id("ana", "qual a selic"));
        let hit = repo
            .query_semantic_cache("ana", "qual a selic", 0.42)
            .unwrap()
            .unwrap();
        assert_eq!(hit.answer, "15% ao ano");
        assert_eq!(hit.similarity, 1.0);
        // Outro dono não enxerga a cache.
        assert!(repo
            .query_semantic_cache("bia", "qual a selic", 0.42)
            .unwrap()
            .is_none());
        // Upsert não duplica.
        repo.store_semantic_cache("ana", "qual a selic", "16% ao ano", "BCB")
            .unwrap();
        let total: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM offline_semantic_cache", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(total, 1);
    }

    #[test]
    fn fila_offline_enfileira_lista_e_sincroniza() {
        let (_db, repo) = seeded();
        let item = repo
            .enqueue_offline_action("ana", "nota", &json!({"titulo":"rascunho","n":2}))
            .unwrap();
        assert!(item["id"].as_str().unwrap().starts_with("oq_"));
        assert_eq!(
            item["payload_json"],
            json!("{\"titulo\":\"rascunho\",\"n\":2}")
        );
        assert_eq!(item["status"], json!("pending"));
        assert_eq!(item["synced_at"], json!(null));

        let listed = repo.list_pending_sync("ana", 100, 0).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["id"], item["id"]);

        let ids = vec![
            item["id"].as_str().unwrap().to_owned(),
            "oq_inexistente".to_owned(),
        ];
        assert_eq!(repo.mark_synced("ana", &ids).unwrap(), 1);
        assert!(repo.list_pending_sync("ana", 100, 0).unwrap().is_empty());
        // Como o Node, o UPDATE casa a linha mesmo já sincronizada (changes=1).
        assert_eq!(repo.mark_synced("ana", &ids).unwrap(), 1);
        // Outro usuário não altera a fila de ana.
        assert_eq!(repo.mark_synced("bia", &ids).unwrap(), 0);
    }

    #[test]
    fn conta_apenas_le_e_recusa_escrita() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        let writable = MaestroRepository::writable(&file).unwrap();
        writable.connection().execute_batch(OFFLINE_DDL).unwrap();
        let read = MaestroRepository::read_only(&file).unwrap();
        assert!(read.list_pending_sync("ana", 100, 0).unwrap().is_empty());
        assert!(read.store_semantic_cache("ana", "q", "a", "s").is_err());
        assert!(read
            .enqueue_offline_action("ana", "nota", &json!({}))
            .is_err());
    }

    #[test]
    fn dashboard_de_planilha_espelha_o_motor() {
        let dashboard = build_excel_gen_ui_dashboard(
            "Vendas",
            &[
                json!({"produto":"A","total":10}),
                json!({"produto":"B","total":"2.5"}),
                json!({"produto":"C","total":"abc"}),
            ],
            "produto",
            "total",
        );
        assert_eq!(dashboard["rowCount"], json!(3));
        assert_eq!(
            dashboard["kpis"][0],
            json!({"label":"Total","value":"12.50"})
        );
        assert_eq!(
            dashboard["kpis"][1],
            json!({"label":"Média","value":"4.17"})
        );
        assert_eq!(
            dashboard["kpis"][2],
            json!({"label":"Máximo","value":"10.00"})
        );
        assert_eq!(
            dashboard["kpis"][3],
            json!({"label":"Registros","value":"3"})
        );
        assert_eq!(
            dashboard["chartSeries"][1],
            json!({"label":"B","value":2.5})
        );
        assert_eq!(dashboard["chartSeries"][2], json!({"label":"C","value":0}));

        let empty = build_excel_gen_ui_dashboard("Vazio", &[], "label", "value");
        assert_eq!(empty["kpis"][2], json!({"label":"Máximo","value":"0.00"}));
    }
}
