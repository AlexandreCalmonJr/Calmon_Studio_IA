//! Repositório do domínio `brand-kits` (server/routes/brandKitsRouter.ts).
//!
//! Espelha o caminho Node:
//! - `server/routes/brandKitsRouter.ts` (5 rotas: listar, criar, atualizar,
//!   apagar e exportar CSS/JSON);
//! - `server/state/statePersistence.ts::persistStateNamespace` e
//!   `server/brain/repos/maintenanceRepo.ts` (namespace `brand_kits` de
//!   `app_state_snapshots`).
//!
//! O Node guarda a lista inteira como JSON no namespace `brand_kits` (global,
//! sem escopo por dono) e persiste `kits.slice(0, 40)` a cada mutação. Este
//! repositório usa o MESMO namespace, então o estado é o mesmo dos dois lados;
//! a partir da migração o Rust é o dono das escritas do domínio.
//!
//! O runtime é READ-ONLY por padrão; as operações de escrita só existem com a
//! conexão gravável aberta sob lease pelo `calmon-api` (ADR-008).
//!
//! ## Diferenças declaradas em relação ao Node
//!
//! - O Node carrega o namespace uma vez no boot e mantém a lista em memória;
//!   aqui cada requisição lê o SQLite (fonte única, sem cache divergente).
//! - `version` que não seja string é tratada como `""` no bump (o Node
//!   lançaria `TypeError` e responderia 500); com `v1.N` o resultado é idêntico.
//! - Como `persist()` no Node, toda gravação persiste só os 40 primeiros kits:
//!   mutações além do teto respondem sucesso mas não vão ao disco.
//! - A formatação de números usa o Display do Rust (mesmo resultado do
//!   `String(number)` do JS na faixa real de versões e de `files`).

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{Map, Value};

use crate::chat::js_trim;
use crate::knowledge::js_number;
use crate::maestro::js_number_json;
use crate::workflows::{js_slice, js_string};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Namespace de `serverState.brandKits` em `app_state_snapshots`.
pub const BRAND_KITS_NAMESPACE: &str = "brand_kits";
/// `MAX_KITS` do router: a lista persistida nunca passa de 40 kits.
pub const MAX_BRAND_KITS: usize = 40;
/// Máximo de cores por kit (`cleanColors(...).slice(0, 40)`).
pub const MAX_BRAND_COLORS: usize = 40;
/// Máximo de linhas tipográficas por kit.
pub const MAX_BRAND_TYPOGRAPHY: usize = 24;
/// Máximo de componentes por kit.
pub const MAX_BRAND_COMPONENTS: usize = 60;
/// `STATUSES` do router (comparação estrita de string).
pub const BRAND_STATUSES: [&str; 3] = ["Ativo", "Rascunho", "Arquivado"];

/// `maintenanceRepo.ts:28-39` (UPSERT do namespace).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?, ?, ?) \
     ON CONFLICT(namespace) DO UPDATE SET \
       payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:41-48` (leitura do namespace).
pub const LOAD_STATE_SQL: &str = "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?";

/// Falhas de domínio da criação de kit.
#[derive(Debug, thiserror::Error)]
pub enum BrandKitError {
    /// `name` vazio depois de `clean` → o router responde 400.
    #[error("Informe o nome do kit.")]
    EmptyName,
    /// Falha de SQLite/JSON.
    #[error(transparent)]
    Storage(#[from] StorageError),
}

// ---------------------------------------------------------------------------
// Helpers de semântica JS (porta direta dos `clean*` do router).
// ---------------------------------------------------------------------------

/// `String(value ?? '').trim().slice(0, max)`.
pub fn clean_brand_text(value: Option<&Value>, max: usize) -> String {
    let raw = match value {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    };
    js_slice(js_trim(&raw), max)
}

/// Campos de `(item ?? {})` quando o item é objeto; primitivos não têm campos
/// (acessar `.name` de string/número em JS devolve `undefined`).
fn object_fields(item: &Value) -> Option<&Map<String, Value>> {
    match item {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// `^#[0-9a-fA-F]{3,8}$`.
pub fn is_valid_brand_hex(hex: &str) -> bool {
    let bytes = hex.as_bytes();
    (4..=9).contains(&bytes.len())
        && bytes[0] == b'#'
        && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

/// `STATUSES.includes(value)` → o status canônico, se válido.
pub fn valid_brand_status(value: &Value) -> Option<&'static str> {
    let text = value.as_str()?;
    BRAND_STATUSES
        .iter()
        .copied()
        .find(|status| *status == text)
}

/// `cleanColors(value)`.
pub fn clean_brand_colors(value: Option<&Value>) -> Value {
    let Some(Value::Array(items)) = value else {
        return Value::Array(Vec::new());
    };
    let mut out = Vec::new();
    for item in items {
        let record = object_fields(item);
        let name = clean_brand_text(record.and_then(|r| r.get("name")), 60);
        let role = clean_brand_text(record.and_then(|r| r.get("role")), 60);
        let raw_hex = clean_brand_text(record.and_then(|r| r.get("hex")), 9);
        let hex = if is_valid_brand_hex(&raw_hex) {
            raw_hex
        } else {
            "#000000".to_owned()
        };
        if name.is_empty() {
            continue;
        }
        let mut color = Map::new();
        color.insert("name".to_owned(), Value::from(name));
        color.insert("role".to_owned(), Value::from(role));
        color.insert("hex".to_owned(), Value::from(hex));
        out.push(Value::Object(color));
        if out.len() >= MAX_BRAND_COLORS {
            break;
        }
    }
    Value::Array(out)
}

/// `cleanTypography(value)`.
pub fn clean_brand_typography(value: Option<&Value>) -> Value {
    let Some(Value::Array(items)) = value else {
        return Value::Array(Vec::new());
    };
    let mut out = Vec::new();
    for item in items {
        let record = object_fields(item);
        let label = clean_brand_text(record.and_then(|r| r.get("label")), 80);
        let spec = clean_brand_text(record.and_then(|r| r.get("spec")), 80);
        let sample = clean_brand_text(record.and_then(|r| r.get("sample")), 180);
        if label.is_empty() {
            continue;
        }
        let mut row = Map::new();
        row.insert("label".to_owned(), Value::from(label));
        row.insert("spec".to_owned(), Value::from(spec));
        row.insert("sample".to_owned(), Value::from(sample));
        out.push(Value::Object(row));
        if out.len() >= MAX_BRAND_TYPOGRAPHY {
            break;
        }
    }
    Value::Array(out)
}

/// `cleanComponents(value)` (`files = Math.max(0, Number(files) || 0)`).
pub fn clean_brand_components(value: Option<&Value>) -> Value {
    let Some(Value::Array(items)) = value else {
        return Value::Array(Vec::new());
    };
    let mut out = Vec::new();
    for item in items {
        let record = object_fields(item);
        let name = clean_brand_text(record.and_then(|r| r.get("name")), 80);
        let kind = {
            let cleaned = clean_brand_text(record.and_then(|r| r.get("kind")), 40);
            if cleaned.is_empty() {
                "UI".to_owned()
            } else {
                cleaned
            }
        };
        // `Number(undefined)` = NaN; `NaN || 0` = 0; `Math.max(0, x)`.
        let files = match record.and_then(|r| r.get("files")) {
            Some(value) => js_number(value),
            None => f64::NAN,
        };
        let files = if files == 0.0 || files.is_nan() {
            0.0
        } else {
            files
        };
        let files = files.max(0.0);
        if name.is_empty() {
            continue;
        }
        let mut component = Map::new();
        component.insert("name".to_owned(), Value::from(name));
        component.insert("kind".to_owned(), Value::from(kind));
        // `js_number_json`: inteiros saem sem `.0` (JSON.stringify) e Infinity
        // vira `null`.
        component.insert("files".to_owned(), js_number_json(files));
        out.push(Value::Object(component));
        if out.len() >= MAX_BRAND_COMPONENTS {
            break;
        }
    }
    Value::Array(out)
}

/// `name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')`.
pub fn brand_color_slug(name: &str) -> String {
    let lowered = name.to_lowercase();
    let mut slug = String::new();
    let mut in_run = false;
    for character in lowered.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            slug.push(character);
            in_run = false;
        } else if !in_run {
            slug.push('-');
            in_run = true;
        }
    }
    slug.trim_matches('-').to_owned()
}

/// `kitToCss(kit)`: variáveis `--brand-<slug>: <hex>;` dentro de `:root`.
pub fn brand_kit_to_css(kit: &Value) -> String {
    let lines: Vec<String> = kit
        .get("colors")
        .and_then(Value::as_array)
        .map(|colors| {
            colors
                .iter()
                .map(|color| {
                    let name = color.get("name").map(js_string).unwrap_or_default();
                    let hex = color.get("hex").map(js_string).unwrap_or_default();
                    format!("  --brand-{}: {};", brand_color_slug(&name), hex)
                })
                .collect()
        })
        .unwrap_or_default();
    format!(":root {{\n{}\n}}", lines.join("\n"))
}

/// `Number(text)` para o `version` persistido (mesma aproximação de
/// [`crate::knowledge::js_number`]).
fn js_number_str(text: &str) -> f64 {
    js_number(&Value::String(text.to_owned()))
}

/// `String(number)` para o resultado do bump (a faixa real é `-Infinity..99`).
fn js_number_text(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value == f64::INFINITY {
        return "Infinity".to_owned();
    }
    if value == f64::NEG_INFINITY {
        return "-Infinity".to_owned();
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    // O Display do Rust já imprime o menor decimal que volta ao mesmo double.
    format!("{value}")
}

/// `v1.${Math.min(99, Number(version.replace(/^v1\./, '')) + 1 || 1)}`.
pub fn next_brand_version(current: &str) -> String {
    let rest = current.strip_prefix("v1.").unwrap_or(current);
    let incremented = js_number_str(rest) + 1.0;
    let chosen = if incremented != 0.0 && !incremented.is_nan() {
        incremented
    } else {
        1.0
    };
    format!("v1.{}", js_number_text(chosen.min(99.0)))
}

// ---------------------------------------------------------------------------
// Repositório.
// ---------------------------------------------------------------------------

/// Repositório do domínio `brand-kits` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct BrandKitsRepository {
    conn: Connection,
}

impl BrandKitsRepository {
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

    /// `loadStateNamespace<BrandKit[]>('brand_kits')` com `Array.isArray`.
    ///
    /// `!row?.payload_json`: NULL (e tipos que não são texto, como BLOB) viram
    /// lista vazia em vez de erro.
    fn load_kits(&self) -> Result<Vec<Value>, StorageError> {
        let payload = self
            .conn
            .query_row(LOAD_STATE_SQL, [BRAND_KITS_NAMESPACE], |row| {
                row.get::<_, rusqlite::types::Value>(0)
            })
            .optional()?;
        let Some(rusqlite::types::Value::Text(raw)) = payload else {
            return Ok(Vec::new());
        };
        match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Array(items)) => Ok(items),
            // JSON inválido ou payload que não é array → lista vazia (Node).
            _ => Ok(Vec::new()),
        }
    }

    /// `persistStateNamespace(store, 'brand_kits', kits.slice(0, MAX_KITS))`.
    ///
    /// Como o `persist()` do Node, o que vai ao disco é sempre o prefixo de 40:
    /// uma mutação em um kit além do teto (só possível com namespace editado à
    /// mão) responde sucesso mas não é persistida.
    fn save_kits(&self, kits: &[Value]) -> Result<(), StorageError> {
        let kits = &kits[..kits.len().min(MAX_BRAND_KITS)];
        let payload = Value::Array(kits.to_vec());
        let raw = serde_json::to_string(&payload)?;
        let now = self.now_iso()?;
        self.conn.prepare_cached(SAVE_STATE_SQL)?.execute(params![
            BRAND_KITS_NAMESPACE,
            raw,
            now
        ])?;
        Ok(())
    }

    /// `GET /brand-kits` → `{kits}` (a lista inteira, sem clamp de leitura).
    pub fn list_kits(&self) -> Result<Value, StorageError> {
        Ok(Value::Array(self.load_kits()?))
    }

    /// `POST /brand-kits`: valida o nome, monta o kit e o põe na frente da lista.
    pub fn create_kit(&self, input: &Value) -> Result<Value, BrandKitError> {
        let name = clean_brand_text(input.get("name"), 80);
        if name.is_empty() {
            return Err(BrandKitError::EmptyName);
        }
        let now = self.now_iso()?;
        let id = format!("kit_{}", self.random_hex(5)?);

        // Ordem das propriedades igual ao objeto do Node (JSON.stringify).
        let mut kit = Map::new();
        kit.insert("id".to_owned(), Value::from(id));
        kit.insert("name".to_owned(), Value::from(name));
        kit.insert(
            "status".to_owned(),
            Value::from(
                input
                    .get("status")
                    .and_then(valid_brand_status)
                    .unwrap_or("Rascunho"),
            ),
        );
        kit.insert(
            "description".to_owned(),
            Value::from(clean_brand_text(input.get("description"), 400)),
        );
        kit.insert("version".to_owned(), Value::from("v1.0"));
        kit.insert("colors".to_owned(), clean_brand_colors(input.get("colors")));
        kit.insert(
            "typography".to_owned(),
            clean_brand_typography(input.get("typography")),
        );
        kit.insert(
            "components".to_owned(),
            clean_brand_components(input.get("components")),
        );
        kit.insert("createdAt".to_owned(), Value::from(now.clone()));
        kit.insert("updatedAt".to_owned(), Value::from(now));
        let kit = Value::Object(kit);

        let tx = ImmediateTx::begin(&self.conn)?;
        let mut kits = self.load_kits()?;
        kits.insert(0, kit.clone());
        kits.truncate(MAX_BRAND_KITS);
        self.save_kits(&kits)?;
        tx.commit()?;
        Ok(kit)
    }

    /// `PUT /brand-kits/:id`: atualização parcial; `None` quando não existe.
    pub fn update_kit(&self, id: &str, patch: &Value) -> Result<Option<Value>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut kits = self.load_kits()?;
        let Some(index) = kits
            .iter()
            .position(|kit| kit.get("id").and_then(Value::as_str) == Some(id))
        else {
            // Nada foi gravado: o Drop da transação faz ROLLBACK.
            return Ok(None);
        };

        let Some(kit) = kits[index].as_object_mut() else {
            return Ok(None);
        };
        if let Some(value) = patch.get("name") {
            let cleaned = clean_brand_text(Some(value), 80);
            if !cleaned.is_empty() {
                kit.insert("name".to_owned(), Value::from(cleaned));
            }
        }
        if let Some(value) = patch.get("description") {
            kit.insert(
                "description".to_owned(),
                Value::from(clean_brand_text(Some(value), 400)),
            );
        }
        if let Some(status) = patch.get("status").and_then(valid_brand_status) {
            kit.insert("status".to_owned(), Value::from(status));
        }
        if let Some(value) = patch.get("colors") {
            kit.insert("colors".to_owned(), clean_brand_colors(Some(value)));
        }
        if let Some(value) = patch.get("typography") {
            kit.insert("typography".to_owned(), clean_brand_typography(Some(value)));
        }
        if let Some(value) = patch.get("components") {
            kit.insert("components".to_owned(), clean_brand_components(Some(value)));
        }
        let current_version = kit
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        kit.insert(
            "version".to_owned(),
            Value::from(next_brand_version(&current_version)),
        );
        kit.insert("updatedAt".to_owned(), Value::from(self.now_iso()?));

        let updated = kits[index].clone();
        self.save_kits(&kits)?;
        tx.commit()?;
        Ok(Some(updated))
    }

    /// `DELETE /brand-kits/:id`: `false` quando o id não existia.
    pub fn delete_kit(&self, id: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut kits = self.load_kits()?;
        let before = kits.len();
        kits.retain(|kit| kit.get("id").and_then(Value::as_str) != Some(id));
        if kits.len() == before {
            return Ok(false);
        }
        self.save_kits(&kits)?;
        tx.commit()?;
        Ok(true)
    }

    /// `GET /brand-kits/:id/export` → `{kit, css, json}`.
    pub fn export_kit(&self, id: &str) -> Result<Option<Value>, StorageError> {
        let kits = self.load_kits()?;
        let Some(kit) = kits
            .into_iter()
            .find(|kit| kit.get("id").and_then(Value::as_str) == Some(id))
        else {
            return Ok(None);
        };
        let mut out = Map::new();
        out.insert("kit".to_owned(), kit.clone());
        out.insert("css".to_owned(), Value::from(brand_kit_to_css(&kit)));
        // `JSON.stringify(kit, null, 2)` (serde_json preserva a ordem do parse).
        out.insert(
            "json".to_owned(),
            Value::from(serde_json::to_string_pretty(&kit)?),
        );
        Ok(Some(Value::Object(out)))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::{
        brand_color_slug, brand_kit_to_css, clean_brand_colors, clean_brand_components,
        clean_brand_text, clean_brand_typography, next_brand_version, BrandKitError,
        BrandKitsRepository, BRAND_KITS_NAMESPACE, MAX_BRAND_KITS,
    };

    fn seeded_db(dir: &std::path::Path) -> std::path::PathBuf {
        let db = dir.join("brain.db");
        std::fs::write(&db, []).unwrap();
        let repo = BrandKitsRepository::writable(&db).unwrap();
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
        assert_eq!(clean_brand_text(None, 80), "");
        assert_eq!(clean_brand_text(Some(&Value::Null), 80), "");
        assert_eq!(
            clean_brand_text(Some(&json!("  Loja Aurora  ")), 80),
            "Loja Aurora"
        );
        assert_eq!(clean_brand_text(Some(&json!(12.5)), 80), "12.5");
        assert_eq!(clean_brand_text(Some(&json!(true)), 80), "true");
        assert_eq!(clean_brand_text(Some(&json!("abcdef")), 3), "abc");
        // slice por unidades UTF-16: o par substituto inteiro cabe ou não.
        assert_eq!(clean_brand_text(Some(&json!("a😀b")), 2), "a");
        assert_eq!(clean_brand_text(Some(&json!("a😀b")), 3), "a😀");
    }

    #[test]
    fn cores_normalizam_hex_nome_e_limites() {
        let colors = clean_brand_colors(Some(&json!([
            {"name": " Primária ", "role": "acao", "hex": "#AbC"},
            {"name": "Inválida", "hex": "vermelho"},
            {"name": "", "hex": "#fff"},
            null,
            {"name": "Sem hex"},
            "texto"
        ])));
        let colors = colors.as_array().unwrap();
        assert_eq!(colors.len(), 3, "{colors:?}");
        assert_eq!(
            colors[0],
            json!({"name": "Primária", "role": "acao", "hex": "#AbC"})
        );
        assert_eq!(
            colors[1],
            json!({"name": "Inválida", "role": "", "hex": "#000000"})
        );
        assert_eq!(
            colors[2],
            json!({"name": "Sem hex", "role": "", "hex": "#000000"})
        );

        let many: Vec<Value> = (0..50)
            .map(|index| json!({"name": format!("cor {index}"), "hex": "#123456"}))
            .collect();
        assert_eq!(
            clean_brand_colors(Some(&Value::Array(many)))
                .as_array()
                .unwrap()
                .len(),
            super::MAX_BRAND_COLORS
        );
        assert_eq!(clean_brand_colors(None), json!([]));
        assert_eq!(clean_brand_colors(Some(&json!("x"))), json!([]));
    }

    #[test]
    fn tipografia_normaliza_campos_e_limita_em_24() {
        let rows = clean_brand_typography(Some(&json!([
            {"label": " Título ", "spec": "32/1.2", "sample": "Aa"},
            {"label": "", "spec": "x"},
            null,
            {"label": "Sem spec"},
            "texto"
        ])));
        let rows = rows.as_array().unwrap();
        assert_eq!(rows.len(), 2, "{rows:?}");
        assert_eq!(
            rows[0],
            json!({"label": "Título", "spec": "32/1.2", "sample": "Aa"})
        );
        assert_eq!(
            rows[1],
            json!({"label": "Sem spec", "spec": "", "sample": ""})
        );

        // Cortes: label/spec em 80, sample em 180.
        let long = "a".repeat(200);
        let clamped = clean_brand_typography(Some(&json!([
            {"label": long, "spec": long, "sample": long}
        ])));
        assert_eq!(clamped[0]["label"].as_str().unwrap().len(), 80);
        assert_eq!(clamped[0]["spec"].as_str().unwrap().len(), 80);
        assert_eq!(clamped[0]["sample"].as_str().unwrap().len(), 180);

        let many: Vec<Value> = (0..30)
            .map(|index| json!({"label": format!("n{index}")}))
            .collect();
        assert_eq!(
            clean_brand_typography(Some(&Value::Array(many)))
                .as_array()
                .unwrap()
                .len(),
            super::MAX_BRAND_TYPOGRAPHY
        );
        assert_eq!(clean_brand_typography(None), json!([]));
        assert_eq!(clean_brand_typography(Some(&json!("x"))), json!([]));
    }

    #[test]
    fn componentes_usam_files_numerico_com_clamp() {
        let components = clean_brand_components(Some(&json!([
            {"name": "Botão", "files": 3},
            {"name": "Card", "files": -2, "kind": ""},
            {"name": "Input", "files": "2.5"},
            {"name": "Sem arquivos"},
            {"name": "", "files": 1}
        ])));
        let components = components.as_array().unwrap();
        assert_eq!(components.len(), 4);
        assert_eq!(
            components[0],
            json!({"name": "Botão", "kind": "UI", "files": 3})
        );
        assert_eq!(
            components[1],
            json!({"name": "Card", "kind": "UI", "files": 0})
        );
        assert_eq!(
            components[2],
            json!({"name": "Input", "kind": "UI", "files": 2.5})
        );
        assert_eq!(
            components[3],
            json!({"name": "Sem arquivos", "kind": "UI", "files": 0})
        );

        let many: Vec<Value> = (0..70)
            .map(|index| json!({"name": format!("c{index}")}))
            .collect();
        assert_eq!(
            clean_brand_components(Some(&Value::Array(many)))
                .as_array()
                .unwrap()
                .len(),
            super::MAX_BRAND_COMPONENTS
        );
        assert_eq!(clean_brand_components(None), json!([]));
        assert_eq!(clean_brand_components(Some(&json!("x"))), json!([]));
    }

    #[test]
    fn slug_e_css_seguem_o_node() {
        assert_eq!(brand_color_slug("Cor Primária!"), "cor-prim-ria");
        assert_eq!(brand_color_slug("  Ação 2 "), "a-o-2");
        assert_eq!(brand_color_slug("---"), "");
        let kit = json!({
            "colors": [
                {"name": "Primária", "hex": "#ff0000"},
                {"name": "Fundo Escuro", "hex": "#000"}
            ]
        });
        assert_eq!(
            brand_kit_to_css(&kit),
            ":root {\n  --brand-prim-ria: #ff0000;\n  --brand-fundo-escuro: #000;\n}"
        );
        assert_eq!(brand_kit_to_css(&json!({})), ":root {\n\n}");
    }

    #[test]
    fn versao_incrementa_e_satura_em_99() {
        assert_eq!(next_brand_version("v1.0"), "v1.1");
        assert_eq!(next_brand_version("v1.7"), "v1.8");
        assert_eq!(next_brand_version("v1.98"), "v1.99");
        assert_eq!(next_brand_version("v1.99"), "v1.99");
        assert_eq!(next_brand_version("v1.abc"), "v1.1");
        assert_eq!(next_brand_version("v2.3"), "v1.1");
        assert_eq!(next_brand_version("v1."), "v1.1");
    }

    #[test]
    fn crud_persiste_no_namespace_e_exporta() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = BrandKitsRepository::writable(&db).unwrap();

        let created = repo
            .create_kit(&json!({
                "name": " Aurora ",
                "description": "marca",
                "status": "Ativo",
                "colors": [{"name": "Primária", "role": "acao", "hex": "#ff8800"}],
                "typography": [{"label": "Título", "spec": "32/1.2", "sample": "Aa"}],
                "components": [{"name": "Botão", "kind": "UI", "files": 2}]
            }))
            .unwrap();
        let id = created["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("kit_"));
        assert_eq!(id.len(), 4 + 10);
        assert_eq!(created["name"], "Aurora");
        assert_eq!(created["version"], "v1.0");
        assert_eq!(created["status"], "Ativo");
        assert_eq!(created["createdAt"], created["updatedAt"]);

        // Persistido no MESMO namespace do Node.
        let raw: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?",
                [BRAND_KITS_NAMESPACE],
                |row| row.get(0),
            )
            .unwrap();
        let stored: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(stored.as_array().unwrap().len(), 1);
        assert_eq!(stored[0]["id"], id.as_str());

        // Defaults de criação.
        let draft = repo
            .create_kit(&json!({"name": "B", "status": "Inválido"}))
            .unwrap();
        assert_eq!(draft["status"], "Rascunho");
        assert_eq!(draft["version"], "v1.0");
        assert_eq!(draft["colors"], json!([]));
        // Mais novo primeiro.
        assert_eq!(repo.list_kits().unwrap()[0]["id"], draft["id"]);
        assert_eq!(repo.list_kits().unwrap()[1]["id"], id.as_str());

        // Update parcial: nome, arrays e bump de versão.
        let updated = repo
            .update_kit(
                &id,
                &json!({
                    "name": "  Aurora 2 ",
                    "colors": [{"name": "Secundária", "hex": "nope"}],
                    "status": "Arquivado"
                }),
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated["name"], "Aurora 2");
        assert_eq!(updated["version"], "v1.1");
        assert_eq!(updated["status"], "Arquivado");
        assert_eq!(updated["colors"][0]["hex"], "#000000");
        assert_eq!(updated["typography"][0]["label"], "Título");

        // Nome vazio mantém o anterior; status inválido é ignorado.
        let kept = repo
            .update_kit(&id, &json!({"name": "   ", "status": "Nada"}))
            .unwrap()
            .unwrap();
        assert_eq!(kept["name"], "Aurora 2");
        assert_eq!(kept["status"], "Arquivado");
        assert_eq!(kept["version"], "v1.2");

        // Export: mesmo kit + CSS + JSON.stringify(kit, null, 2).
        let export = repo.export_kit(&id).unwrap().unwrap();
        assert_eq!(export["kit"], kept);
        assert_eq!(
            export["json"].as_str().unwrap(),
            serde_json::to_string_pretty(&kept).unwrap()
        );
        assert_eq!(
            export["css"].as_str().unwrap(),
            ":root {\n  --brand-secund-ria: #000000;\n}"
        );
        assert!(repo.export_kit("kit_inexistente").unwrap().is_none());

        // Delete.
        assert!(repo.delete_kit(&id).unwrap());
        assert!(!repo.delete_kit(&id).unwrap());
        assert_eq!(repo.list_kits().unwrap().as_array().unwrap().len(), 1);

        // O update de id inexistente não grava nada.
        assert!(repo
            .update_kit("nada", &json!({"name": "x"}))
            .unwrap()
            .is_none());
    }

    #[test]
    fn nome_vazio_vira_erro_de_dominio() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = BrandKitsRepository::writable(&db).unwrap();
        let err = repo.create_kit(&json!({"name": "   "})).unwrap_err();
        assert!(matches!(err, BrandKitError::EmptyName));
        assert_eq!(err.to_string(), "Informe o nome do kit.");
        assert_eq!(repo.list_kits().unwrap(), json!([]));
    }

    #[test]
    fn lista_respeita_o_teto_de_40_e_le_payload_existente() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = BrandKitsRepository::writable(&db).unwrap();
        for index in 0..45 {
            repo.create_kit(&json!({"name": format!("kit {index}")}))
                .unwrap();
        }
        let kits = repo.list_kits().unwrap();
        assert_eq!(kits.as_array().unwrap().len(), MAX_BRAND_KITS);
        assert_eq!(kits[0]["name"], "kit 44");

        // Mutação além do teto: responde como o Node (objeto atualizado), mas o
        // `persist()` grava só os 40 primeiros, então nada muda no disco.
        let mut beyond = kits.as_array().cloned().unwrap();
        beyond.push(json!({
            "id": "kit_fora", "name": "Fora", "status": "Rascunho",
            "description": "", "version": "v1.0", "colors": [],
            "typography": [], "components": [],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }));
        let payload = serde_json::to_string(&Value::Array(beyond)).unwrap();
        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = ? WHERE namespace = ?",
                rusqlite::params![payload, BRAND_KITS_NAMESPACE],
            )
            .unwrap();
        let updated = repo
            .update_kit("kit_fora", &json!({"name": "Mudou"}))
            .unwrap()
            .unwrap();
        assert_eq!(updated["name"], "Mudou");
        assert!(!repo
            .list_kits()
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|kit| kit["id"] == "kit_fora"));

        // Payload fora do formato vira lista vazia (Array.isArray no Node).
        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = '{\"a\":1}' WHERE namespace = ?",
                [BRAND_KITS_NAMESPACE],
            )
            .unwrap();
        assert_eq!(repo.list_kits().unwrap(), json!([]));
        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = 'não é json' WHERE namespace = ?",
                [BRAND_KITS_NAMESPACE],
            )
            .unwrap();
        assert_eq!(repo.list_kits().unwrap(), json!([]));
    }

    #[test]
    fn payload_nulo_ou_blob_vira_lista_vazia() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        std::fs::write(&db, []).unwrap();
        let repo = BrandKitsRepository::writable(&db).unwrap();
        // Coluna anulável: NULL é o caso `!row?.payload_json` do Node.
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json,
                    updated_at TEXT NOT NULL
                 );
                 INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                 VALUES ('brand_kits', NULL, '2026-01-01T00:00:00.000Z');",
            )
            .unwrap();
        assert_eq!(repo.list_kits().unwrap(), json!([]));

        // BLOB não é texto: também vira lista vazia, nunca erro.
        repo.connection()
            .execute(
                "UPDATE app_state_snapshots SET payload_json = X'5B5D' WHERE namespace = ?",
                [BRAND_KITS_NAMESPACE],
            )
            .unwrap();
        assert_eq!(repo.list_kits().unwrap(), json!([]));

        // Linha ausente também é lista vazia.
        repo.connection()
            .execute("DELETE FROM app_state_snapshots", [])
            .unwrap();
        assert_eq!(repo.list_kits().unwrap(), json!([]));
    }
}
