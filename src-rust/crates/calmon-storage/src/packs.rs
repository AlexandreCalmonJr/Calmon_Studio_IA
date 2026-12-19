//! Repositório e regras puras do domínio `packs` (Fase 4/5, Lote H).
//!
//! Espelha `server/routes/packsRouter.ts` (10 rotas) e as funções puras de
//! `src/services/store/modulePackEngine.ts` usadas por elas:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`PacksRepository::list_custom_packs`] | `GET /admin/packs` |
//! | [`PacksRepository::upsert_custom_pack`] | `POST /admin/packs` |
//! | [`PacksRepository::upsert_custom_pack`] | `PUT /admin/packs/:packId` |
//! | [`PacksRepository::delete_custom_pack`] | `DELETE /admin/packs/:packId` |
//! | [`build_packs_response_payload`] | resposta comum das rotas acima |
//!
//! ## Catálogo estático
//!
//! `packs_catalog.json` é gerado de `modulePackEngine.ts` por
//! `scripts/contract/packs-catalog.ts` (o contrato do domínio falha se os dois
//! divergirem). Ele contém o catálogo oficial, as abas sempre visíveis, o mapa
//! de rótulos e os pacotes pré-instalados: dados estáticos, sem estado do Node.
//!
//! ## Provisionamento (adiado)
//!
//! `buildPacksResponsePayload` do Express chama `hydrateInstalledPackResourcesForUser`,
//! que provisiona agentes/skills/trilhas em `serverState` e no SQLite (inclusive
//! arquivos `SOUL.md`/`MEMORY.md` no workspace). Esse provisionamento depende do
//! estado em memória do Node e NÃO é executado pelo Rust: as rotas migradas
//! reproduzem o corpo JSON, e a próxima leitura `GET /packs` no Express garante
//! o provisionamento idempotente. Está documentado no plano da Fase 4.
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{Map, Value};

use crate::workflows::{fold_diacritics, js_slice, js_string, js_truthy};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Catálogo estático gerado de `modulePackEngine.ts`.
pub const PACKS_CATALOG_JSON: &str = include_str!("packs_catalog.json");
/// Namespace de `serverState.agentsList` em `app_state_snapshots`.
pub const AGENTS_LIST_NAMESPACE: &str = "agents_list";
/// `saveStateNamespace` (`maintenanceRepo.ts:31-38`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";
/// `loadStateNamespace` (`maintenanceRepo.ts:44-47`).
pub const LOAD_STATE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";

pub const COUNT_INSTALLED_PACKS_SQL: &str =
    "SELECT COUNT(*) AS total FROM installed_packs WHERE owner_user_id = ?1";
pub const INSERT_INSTALLED_PACK_SQL: &str = "INSERT OR IGNORE INTO installed_packs \
     (owner_user_id, pack_id, version, is_installed, installed_at, updated_at) \
     VALUES (?1, ?2, ?3, 1, ?4, ?4)";
pub const LIST_INSTALLED_PACKS_SQL: &str = "SELECT pack_id, version, installed_at \
     FROM installed_packs WHERE owner_user_id = ?1 AND is_installed = 1 \
     ORDER BY installed_at ASC";
pub const LIST_CUSTOM_PACKS_SQL: &str = "SELECT id, name, tagline, description, category, \
     version, definition_json, created_by, updated_at FROM custom_packs \
     ORDER BY updated_at DESC";
pub const UPSERT_CUSTOM_PACK_SQL: &str = "INSERT INTO custom_packs ( \
       id, name, tagline, description, category, version, accent_color, \
       definition_json, created_by, created_at, updated_at \
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '#f97316', ?7, ?8, ?9, ?9) \
     ON CONFLICT(id) DO UPDATE SET \
       name = excluded.name, \
       tagline = excluded.tagline, \
       description = excluded.description, \
       category = excluded.category, \
       version = excluded.version, \
       definition_json = excluded.definition_json, \
       updated_at = excluded.updated_at";
pub const FIND_CUSTOM_PACK_SQL: &str = "SELECT id FROM custom_packs WHERE id = ?1";
pub const DELETE_CUSTOM_PACK_SQL: &str = "DELETE FROM custom_packs WHERE id = ?1";
pub const DELETE_INSTALLED_PACK_SQL: &str = "DELETE FROM installed_packs WHERE pack_id = ?1";
pub const INSERT_AUDIT_LOG_SQL: &str = "INSERT INTO audit_logs \
     (id, action, actor, resource, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)";

/// Categorias aceitas por `sanitizeCustomPackInput`.
pub const VALID_PACK_CATEGORIES: &[&str] = &[
    "engineering",
    "development",
    "security",
    "productivity",
    "infrastructure",
];

/// Erros de validação/escrita do domínio `packs`.
#[derive(Debug, thiserror::Error)]
pub enum PackError {
    /// Mensagem de validação idêntica à lançada pelo Node.
    #[error("{0}")]
    Message(String),
    #[error(transparent)]
    Storage(#[from] StorageError),
}

impl From<rusqlite::Error> for PackError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(StorageError::Rusqlite(value))
    }
}

impl From<serde_json::Error> for PackError {
    fn from(value: serde_json::Error) -> Self {
        Self::Storage(StorageError::Json(value))
    }
}

fn catalog_root() -> &'static Value {
    static ROOT: OnceLock<Value> = OnceLock::new();
    ROOT.get_or_init(|| {
        serde_json::from_str(PACKS_CATALOG_JSON).expect("packs_catalog.json deve ser JSON válido")
    })
}

/// `MODULE_PACK_CATALOG` na ordem original.
pub fn catalog_packs() -> &'static Vec<Value> {
    catalog_root()["catalog"]
        .as_array()
        .expect("catalog deve ser array")
}

/// `MODULE_PACK_CATALOG.map(p => p.id)`.
pub fn official_pack_ids() -> Vec<String> {
    catalog_packs()
        .iter()
        .filter_map(|pack| pack["id"].as_str().map(str::to_owned))
        .collect()
}

/// `CORE_ALWAYS_VISIBLE_TABS`.
pub fn core_always_visible_tabs() -> &'static Vec<Value> {
    catalog_root()["core_always_visible_tabs"]
        .as_array()
        .expect("core_always_visible_tabs deve ser array")
}

fn all_modular_tabs() -> &'static Vec<Value> {
    catalog_root()["all_modular_tabs"]
        .as_array()
        .expect("all_modular_tabs deve ser array")
}

fn modular_tab_label_map() -> &'static Map<String, Value> {
    catalog_root()["modular_tab_label_map"]
        .as_object()
        .expect("modular_tab_label_map deve ser objeto")
}

/// `MODULE_PACK_CATEGORY_LABELS[category]`.
pub fn category_label(category: &str) -> Option<String> {
    catalog_root()["category_labels"]
        .get(category)
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// `DEFAULT_PREINSTALLED_PACK_IDS`.
pub fn default_preinstalled_pack_ids() -> Vec<String> {
    catalog_root()["default_preinstalled_pack_ids"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// `normalizePackSlug`: trim → lowercase → NFD sem marcas → `[^a-z0-9_-]+`
/// vira `_` → tira `_` das pontas → corta em 48 unidades UTF-16.
pub fn normalize_pack_slug(raw: &str) -> String {
    let lowered = raw.trim().to_lowercase();
    let folded = fold_diacritics(&lowered);
    let mut slug = String::new();
    let mut previous_replaced = false;
    for character in folded.chars() {
        if character.is_ascii_lowercase()
            || character.is_ascii_digit()
            || character == '_'
            || character == '-'
        {
            slug.push(character);
            previous_replaced = false;
        } else if !previous_replaced {
            slug.push('_');
            previous_replaced = true;
        }
    }
    let trimmed = slug.trim_matches('_');
    js_slice(trimmed, 48)
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// `String(x).trim().slice(0, max)`.
fn trim_slice(text: &str, max: usize) -> String {
    js_slice(text.trim(), max)
}

/// `Array.from(new Set(items.map(f).filter(Boolean))).slice(0, max)`.
fn unique_limited(items: &[Value], max: usize, map: impl Fn(&Value) -> String) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if out.len() >= max {
            break;
        }
        let mapped = map(item);
        if mapped.is_empty() || !seen.insert(mapped.clone()) {
            continue;
        }
        out.push(Value::String(mapped));
    }
    out
}

fn array_or_empty(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

/// `sanitizeCustomPackInput` de `modulePackEngine.ts`.
///
/// `generated_id` substitui `pack_${Date.now().toString(36)}` quando o id
/// normalizado tem menos de 3 caracteres (o chamador informa o relógio para o
/// resultado ser determinístico em teste).
pub fn sanitize_custom_pack_input(
    input: &Value,
    created_by: &str,
    generated_id: &str,
) -> Result<Value, PackError> {
    let name = trim_slice(&string_or(input.get("name"), ""), 80);
    if crate::workflows::js_len(&name) < 3 {
        return Err(PackError::Message(
            "Informe um nome de pacote com pelo menos 3 caracteres.".to_owned(),
        ));
    }

    let raw_id = normalize_pack_slug(&string_or(input.get("id"), &name));
    let id = if crate::workflows::js_len(&raw_id) >= 3 {
        raw_id
    } else {
        generated_id.to_owned()
    };
    if catalog_packs()
        .iter()
        .any(|pack| pack["id"].as_str() == Some(id.as_str()))
    {
        return Err(PackError::Message(format!(
            "O identificador \"{id}\" pertence a um pacote oficial. Escolha outro ID."
        )));
    }

    let category = input
        .get("category")
        .and_then(Value::as_str)
        .filter(|category| VALID_PACK_CATEGORIES.contains(category))
        .unwrap_or("engineering")
        .to_owned();

    let allowed_tab_ids: HashSet<&str> = all_modular_tabs()
        .iter()
        .filter_map(|tab| tab["id"].as_str())
        .collect();
    let mut tabs: Vec<Value> = Vec::new();
    let mut seen_tabs: HashSet<String> = HashSet::new();
    for tab in array_or_empty(input.get("tabs")) {
        let tab = js_string(tab).trim().to_owned();
        if tabs.len() >= 12 {
            break;
        }
        if allowed_tab_ids.contains(tab.as_str()) && seen_tabs.insert(tab.clone()) {
            tabs.push(Value::String(tab));
        }
    }

    let mut tab_labels = Map::new();
    for tab in &tabs {
        let tab_id = tab.as_str().unwrap_or_default();
        let label = modular_tab_label_map()
            .get(tab_id)
            .and_then(Value::as_str)
            .unwrap_or(tab_id);
        tab_labels.insert(tab_id.to_owned(), Value::String(label.to_owned()));
    }

    let agents = array_or_empty(input.get("agents"))
        .iter()
        .take(8)
        .enumerate()
        .map(|(index, agent)| sanitize_agent(agent, index, &id, &name, &category))
        .collect::<Vec<_>>();

    let skills = unique_limited(array_or_empty(input.get("skills")), 16, |skill| {
        js_slice(js_string(skill).trim(), 64)
    });

    let presets_source = match input.get("mcp_presets") {
        Some(Value::Array(items)) => items.clone(),
        _ => vec![Value::String("mcp_local_workspace".to_owned())],
    };
    let mcp_presets = unique_limited(&presets_source, 10, |preset| {
        js_slice(js_string(preset).trim(), 64)
    });

    let workflows = unique_limited(array_or_empty(input.get("workflows")), 10, |workflow| {
        js_slice(js_string(workflow).trim(), 100)
    });

    let study_tracks = array_or_empty(input.get("study_tracks"))
        .iter()
        .take(8)
        .filter(|track| {
            crate::workflows::js_len(js_string(track.get("title").unwrap_or(&Value::Null)).trim())
                >= 3
        })
        .enumerate()
        .map(|(index, track)| sanitize_study_track(track, index, &id, &name))
        .collect::<Vec<_>>();

    let tagline = trim_slice(
        &string_or(
            input.get("tagline"),
            &format!(
                "Pacote personalizado com {} módulos e {} agente(s).",
                tabs.len(),
                agents.len()
            ),
        ),
        160,
    );
    let description = trim_slice(
        &string_or(
            input.get("description"),
            "Pacote modular criado no Estúdio Dev/Admin para organizar agentes, módulos e conhecimento sob medida.",
        ),
        480,
    );
    let version_raw = trim_slice(&string_or(input.get("version"), "1.0.0"), 24);
    let version = if version_raw.is_empty() {
        "1.0.0".to_owned()
    } else {
        version_raw
    };

    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(id));
    out.insert("name".to_owned(), Value::String(name));
    out.insert("tagline".to_owned(), Value::String(tagline));
    out.insert("description".to_owned(), Value::String(description));
    out.insert("category".to_owned(), Value::String(category.clone()));
    out.insert(
        "category_label".to_owned(),
        Value::String(
            category_label(&category).unwrap_or_else(|| "Engenharia & Arquitetura".to_owned()),
        ),
    );
    out.insert("version".to_owned(), Value::String(version));
    out.insert("tabs".to_owned(), Value::Array(tabs));
    out.insert("tab_labels".to_owned(), Value::Object(tab_labels));
    out.insert("agents".to_owned(), Value::Array(agents));
    out.insert("skills".to_owned(), Value::Array(skills));
    out.insert("mcp_presets".to_owned(), Value::Array(mcp_presets));
    out.insert("workflows".to_owned(), Value::Array(workflows));
    out.insert("study_tracks".to_owned(), Value::Array(study_tracks));
    out.insert("is_custom".to_owned(), Value::Bool(true));
    out.insert(
        "created_by".to_owned(),
        Value::String(created_by.to_owned()),
    );
    Ok(Value::Object(out))
}

fn sanitize_agent(
    agent: &Value,
    index: usize,
    pack_id: &str,
    pack_name: &str,
    category: &str,
) -> Value {
    let proper_name = trim_slice(
        &string_or(
            agent.get("proper_name").or_else(|| agent.get("name")),
            &format!("Agente {}", index + 1),
        ),
        40,
    );
    let role_raw = normalize_pack_slug(&string_or(
        agent.get("role"),
        &format!("{pack_id}_{proper_name}"),
    ));
    let role = if role_raw.is_empty() {
        format!("{pack_id}_agent_{}", index + 1)
    } else {
        role_raw
    };
    let default_handle = format!("@{}", normalize_pack_slug(&proper_name).replace('_', ""));
    let raw_handle = trim_slice(&string_or(agent.get("handle"), &default_handle), 32);
    let handle = if raw_handle.starts_with('@') {
        raw_handle
    } else {
        format!("@{raw_handle}")
    };
    let autonomy = match agent.get("autonomy_level").and_then(Value::as_str) {
        Some("read_only") => "read_only",
        Some("autonomous") => "autonomous",
        _ => "ask_approval",
    };
    let installed_skills = match agent.get("installed_skills") {
        Some(Value::Array(items)) => items
            .iter()
            .take(10)
            .map(|skill| js_string(skill).trim().to_owned())
            .filter(|skill| !skill.is_empty())
            .map(Value::String)
            .collect(),
        _ => Vec::new(),
    };
    let allowed_tools = match agent.get("allowed_tools") {
        Some(Value::Array(items)) => items
            .iter()
            .take(10)
            .map(|tool| js_string(tool).trim().to_owned())
            .filter(|tool| !tool.is_empty())
            .map(Value::String)
            .collect(),
        _ => vec![Value::String("read_file".to_owned())],
    };

    let mut out = Map::new();
    out.insert("role".to_owned(), Value::String(role));
    out.insert(
        "name".to_owned(),
        Value::String(trim_slice(&string_or(agent.get("name"), &proper_name), 64)),
    );
    out.insert("proper_name".to_owned(), Value::String(proper_name));
    out.insert("handle".to_owned(), Value::String(handle));
    out.insert("category".to_owned(), Value::String(category.to_owned()));
    out.insert(
        "mission".to_owned(),
        Value::String(trim_slice(
            &string_or(
                agent.get("mission"),
                &format!("Especialista dedicado do pacote {pack_name}."),
            ),
            280,
        )),
    );
    out.insert(
        "preferred_model".to_owned(),
        Value::String(trim_slice(
            &string_or(agent.get("preferred_model"), "gemini-2.5-flash"),
            80,
        )),
    );
    out.insert(
        "autonomy_level".to_owned(),
        Value::String(autonomy.to_owned()),
    );
    out.insert(
        "installed_skills".to_owned(),
        Value::Array(installed_skills),
    );
    out.insert("allowed_tools".to_owned(), Value::Array(allowed_tools));
    out.insert(
        "mascot_color".to_owned(),
        Value::String(trim_slice(
            &string_or(agent.get("mascot_color"), "#f97316"),
            16,
        )),
    );
    Value::Object(out)
}

fn sanitize_study_track(track: &Value, index: usize, pack_id: &str, pack_name: &str) -> Value {
    let title = trim_slice(&string_or(track.get("title"), ""), 120);
    let track_slug_raw = normalize_pack_slug(&string_or(track.get("id"), &title));
    let track_slug = if track_slug_raw.is_empty() {
        format!("track_{}", index + 1)
    } else {
        track_slug_raw
    };
    let doc_name_raw = string_or(
        track.get("document_name"),
        &format!("{pack_id}-{track_slug}.md"),
    )
    .trim()
    .to_owned();
    // `[^a-zA-Z0-9._-]+` vira um único `-` por run.
    let mut doc_name = String::new();
    let mut previous_replaced = false;
    for character in doc_name_raw.chars() {
        if character.is_ascii_alphanumeric()
            || character == '.'
            || character == '_'
            || character == '-'
        {
            doc_name.push(character);
            previous_replaced = false;
        } else if !previous_replaced {
            doc_name.push('-');
            previous_replaced = true;
        }
    }
    let doc_name = js_slice(&doc_name, 120);
    let level = match track.get("level").and_then(Value::as_str) {
        Some("essencial") => "essencial",
        Some("avancado") => "avancado",
        _ => "intermediario",
    };
    let summary = trim_slice(
        &string_or(
            track.get("summary"),
            &format!("Guia de estudo do pacote {pack_name}."),
        ),
        260,
    );
    let markdown_content = js_slice(
        &string_or(
            track.get("markdown_content"),
            &format!("# {title}\n\n{summary}"),
        ),
        20_000,
    );
    let document_name = if doc_name.ends_with(".md") {
        doc_name
    } else {
        format!("{doc_name}.md")
    };

    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(track_slug));
    out.insert("title".to_owned(), Value::String(title));
    out.insert("level".to_owned(), Value::String(level.to_owned()));
    out.insert("summary".to_owned(), Value::String(summary));
    out.insert("document_name".to_owned(), Value::String(document_name));
    out.insert(
        "markdown_content".to_owned(),
        Value::String(markdown_content),
    );
    Value::Object(out)
}

/// `mergeCatalogWithCustomPacks`: catálogo oficial + customizados sem id repetido.
pub fn merge_catalog_with_custom_packs(custom_packs: &[Value]) -> Vec<Value> {
    let mut merged = catalog_packs().clone();
    let mut seen: HashSet<String> = merged
        .iter()
        .filter_map(|pack| pack["id"].as_str().map(str::to_owned))
        .collect();
    for custom in custom_packs {
        let Some(id) = custom["id"].as_str() else {
            continue;
        };
        if seen.contains(id) {
            continue;
        }
        seen.insert(id.to_owned());
        let mut map = custom.as_object().cloned().unwrap_or_default();
        map.insert("is_custom".to_owned(), Value::Bool(true));
        merged.push(Value::Object(map));
    }
    merged
}

/// `getModulePackById`.
pub fn get_module_pack_by_id(pack_id: &str, custom_packs: &[Value]) -> Option<Value> {
    merge_catalog_with_custom_packs(custom_packs)
        .into_iter()
        .find(|pack| pack["id"].as_str() == Some(pack_id))
}

fn pack_tabs(pack: &Value) -> Vec<String> {
    pack["tabs"]
        .as_array()
        .map(|tabs| tabs.iter().map(js_string).collect())
        .unwrap_or_default()
}

/// `getUnlockedTabsForPacks`.
pub fn get_unlocked_tabs_for_packs(
    installed_ids: &[String],
    custom_packs: &[Value],
) -> Vec<String> {
    let mut unlocked: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for tab in core_always_visible_tabs() {
        let tab = js_string(tab);
        if seen.insert(tab.clone()) {
            unlocked.push(tab);
        }
    }
    let installed: HashSet<&str> = installed_ids.iter().map(String::as_str).collect();
    for pack in merge_catalog_with_custom_packs(custom_packs) {
        let Some(id) = pack["id"].as_str() else {
            continue;
        };
        if !installed.contains(id) {
            continue;
        }
        for tab in pack_tabs(&pack) {
            if seen.insert(tab.clone()) {
                unlocked.push(tab);
            }
        }
    }
    unlocked
}

/// `summarizeInstalledPacks`.
pub fn summarize_installed_packs(installed_ids: &[String], custom_packs: &[Value]) -> Value {
    let catalog = merge_catalog_with_custom_packs(custom_packs);
    let installed: HashSet<&str> = installed_ids.iter().map(String::as_str).collect();
    let active: Vec<&Value> = catalog
        .iter()
        .filter(|pack| {
            pack["id"]
                .as_str()
                .map(|id| installed.contains(id))
                .unwrap_or(false)
        })
        .collect();

    let mut tabs = HashSet::new();
    let mut bundled_agents = 0_usize;
    let mut study_tracks = 0_usize;
    for pack in &active {
        for tab in pack_tabs(pack) {
            tabs.insert(tab);
        }
        bundled_agents += pack["agents"].as_array().map(Vec::len).unwrap_or(0);
        study_tracks += pack["study_tracks"].as_array().map(Vec::len).unwrap_or(0);
    }

    let mut summary = Map::new();
    summary.insert("totalPacks".to_owned(), Value::from(catalog.len()));
    summary.insert("installedCount".to_owned(), Value::from(active.len()));
    summary.insert("unlockedModulesCount".to_owned(), Value::from(tabs.len()));
    summary.insert("bundledAgentsCount".to_owned(), Value::from(bundled_agents));
    summary.insert("studyTracksCount".to_owned(), Value::from(study_tracks));
    Value::Object(summary)
}

/// `buildPacksResponsePayload` sem o provisionamento (ver o cabeçalho do módulo).
pub fn build_packs_response_payload(
    repo: &PacksRepository,
    owner_user_id: &str,
    now: &str,
) -> Result<Value, StorageError> {
    let installed = repo.list_installed_packs(owner_user_id, now)?;
    let custom_packs = repo.list_custom_packs()?;
    let installed_map: HashMap<String, Value> = installed
        .iter()
        .filter_map(|record| {
            record["pack_id"]
                .as_str()
                .map(|id| (id.to_owned(), record.clone()))
        })
        .collect();
    let installed_ids: Vec<String> = installed
        .iter()
        .filter_map(|record| record["pack_id"].as_str().map(str::to_owned))
        .collect();

    let packs = merge_catalog_with_custom_packs(&custom_packs)
        .into_iter()
        .map(|pack| {
            let id = pack["id"].as_str().unwrap_or_default().to_owned();
            let record = installed_map.get(&id);
            let mut map = pack.as_object().cloned().unwrap_or_default();
            map.insert("installed".to_owned(), Value::Bool(record.is_some()));
            map.insert(
                "installed_version".to_owned(),
                record
                    .and_then(|record| record.get("version"))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            map.insert(
                "installed_at".to_owned(),
                record
                    .and_then(|record| record.get("installed_at"))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            Value::Object(map)
        })
        .collect::<Vec<_>>();

    let mut payload = Map::new();
    payload.insert("packs".to_owned(), Value::Array(packs));
    payload.insert(
        "custom_packs".to_owned(),
        Value::Array(custom_packs.clone()),
    );
    payload.insert(
        "installed_pack_ids".to_owned(),
        Value::Array(installed_ids.iter().cloned().map(Value::String).collect()),
    );
    payload.insert(
        "unlocked_tabs".to_owned(),
        Value::Array(
            get_unlocked_tabs_for_packs(&installed_ids, &custom_packs)
                .into_iter()
                .map(Value::String)
                .collect(),
        ),
    );
    payload.insert(
        "summary".to_owned(),
        summarize_installed_packs(&installed_ids, &custom_packs),
    );
    Ok(Value::Object(payload))
}

/// `Date.now().toString(36)` / id do audit log.
fn base36(mut value: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).expect("base36 é ASCII")
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

/// `pack_${Date.now().toString(36)}` de `sanitizeCustomPackInput` quando o id
/// normalizado tem menos de 3 caracteres.
pub fn generated_pack_id(now_ms: u128) -> String {
    format!("pack_{}", base36(now_ms))
}

/// Repositório do domínio `packs` sobre uma conexão SQLite (read-only ou
/// gravável conforme o construtor).
#[derive(Debug)]
pub struct PacksRepository {
    conn: Connection,
}

impl PacksRepository {
    /// Abre em modo READ-ONLY (rota de leitura sem escrita).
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

    /// Timestamp ISO-8601 com milissegundos (mesmo formato de `nowIso()`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Hex aleatório do próprio SQLite (`randomBytes(n)` do Node).
    pub fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    /// `ensureDefaultPacksSeeded`: só semeia quando o dono não tem nenhum
    /// registro em `installed_packs`.
    pub fn ensure_default_packs_seeded(
        &self,
        owner_user_id: &str,
        now: &str,
    ) -> Result<(), StorageError> {
        let total: i64 =
            self.conn
                .query_row(COUNT_INSTALLED_PACKS_SQL, [owner_user_id], |row| row.get(0))?;
        if total > 0 {
            return Ok(());
        }
        let mut stmt = self.conn.prepare_cached(INSERT_INSTALLED_PACK_SQL)?;
        for pack_id in default_preinstalled_pack_ids() {
            let version = get_module_pack_by_id(&pack_id, &[])
                .and_then(|pack| pack["version"].as_str().map(str::to_owned))
                .unwrap_or_else(|| "1.0.0".to_owned());
            stmt.execute(params![owner_user_id, pack_id, version, now])?;
        }
        Ok(())
    }

    /// `listInstalledPacks` (com a semeadura do Node).
    pub fn list_installed_packs(
        &self,
        owner_user_id: &str,
        now: &str,
    ) -> Result<Vec<Value>, StorageError> {
        self.ensure_default_packs_seeded(owner_user_id, now)?;
        let mut stmt = self.conn.prepare_cached(LIST_INSTALLED_PACKS_SQL)?;
        let rows = stmt.query_map([owner_user_id], |row| {
            let mut map = Map::new();
            map.insert("pack_id".to_owned(), Value::String(row.get(0)?));
            map.insert("version".to_owned(), Value::String(row.get(1)?));
            map.insert("installed_at".to_owned(), Value::String(row.get(2)?));
            Ok(Value::Object(map))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `listCustomPacks` (ordena por `updated_at DESC`; `updated_at` não sai no DTO).
    pub fn list_custom_packs(&self) -> Result<Vec<Value>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_CUSTOM_PACKS_SQL)?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
            ))
        })?;

        let mut out = Vec::new();
        for row in rows {
            let (id, name, tagline, description, category, version, definition_json, created_by) =
                row?;
            let Ok(parsed) = serde_json::from_str::<Value>(&definition_json) else {
                continue;
            };
            let parsed = parsed.as_object().cloned().unwrap_or_default();
            let parsed_str = |key: &str| parsed.get(key).map(js_string).unwrap_or_default();
            let fallback = |primary: &str, secondary: String, last: String| {
                if !primary.is_empty() {
                    primary.to_owned()
                } else if !secondary.is_empty() {
                    secondary
                } else {
                    last
                }
            };

            let mut map = Map::new();
            map.insert("id".to_owned(), Value::String(id.clone()));
            map.insert(
                "name".to_owned(),
                Value::String(fallback(&name, parsed_str("name"), id.clone())),
            );
            map.insert(
                "tagline".to_owned(),
                Value::String(fallback(&tagline, parsed_str("tagline"), String::new())),
            );
            map.insert(
                "description".to_owned(),
                Value::String(fallback(
                    &description,
                    parsed_str("description"),
                    String::new(),
                )),
            );
            map.insert(
                "category".to_owned(),
                Value::String(fallback(
                    &category,
                    parsed_str("category"),
                    "engineering".to_owned(),
                )),
            );
            map.insert(
                "category_label".to_owned(),
                Value::String({
                    let label = parsed_str("category_label");
                    if label.is_empty() {
                        "Engenharia & Arquitetura".to_owned()
                    } else {
                        label
                    }
                }),
            );
            map.insert(
                "version".to_owned(),
                Value::String(fallback(
                    &version,
                    parsed_str("version"),
                    "1.0.0".to_owned(),
                )),
            );
            for key in [
                "tabs",
                "agents",
                "skills",
                "mcp_presets",
                "workflows",
                "study_tracks",
            ] {
                let value = parsed
                    .get(key)
                    .filter(|value| value.is_array())
                    .cloned()
                    .unwrap_or_else(|| Value::Array(Vec::new()));
                map.insert(key.to_owned(), value);
            }
            map.insert(
                "tab_labels".to_owned(),
                parsed
                    .get("tab_labels")
                    .filter(|value| value.is_object())
                    .cloned()
                    .unwrap_or_else(|| Value::Object(Map::new())),
            );
            map.insert("is_custom".to_owned(), Value::Bool(true));
            map.insert(
                "created_by".to_owned(),
                Value::String(if created_by.is_empty() {
                    "admin".to_owned()
                } else {
                    created_by
                }),
            );
            out.push(Value::Object(map));
        }
        Ok(out)
    }

    /// Grava o pacote já sanitizado (`upsertCustomPack` + auditoria) em
    /// `BEGIN IMMEDIATE`.
    pub fn save_custom_pack(
        &self,
        normalized: &Value,
        created_by: &str,
        now: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let definition_json = serde_json::to_string(normalized)?;
        self.conn.execute(
            UPSERT_CUSTOM_PACK_SQL,
            params![
                normalized["id"].as_str().unwrap_or_default(),
                js_string(&normalized["name"]),
                js_string(&normalized["tagline"]),
                js_string(&normalized["description"]),
                js_string(&normalized["category"]),
                js_string(&normalized["version"]),
                definition_json,
                created_by,
                now,
            ],
        )?;
        let tabs = normalized["tabs"].as_array().map(Vec::len).unwrap_or(0);
        let agents = normalized["agents"].as_array().map(Vec::len).unwrap_or(0);
        self.append_audit_log(
            "custom_pack.saved",
            created_by,
            normalized["id"].as_str().unwrap_or_default(),
            &format!(
                "Pacote personalizado \"{}\" v{} salvo com {} módulo(s) e {} agente(s).",
                js_string(&normalized["name"]),
                js_string(&normalized["version"]),
                tabs,
                agents
            ),
            now,
        )?;
        tx.commit()?;
        Ok(())
    }

    /// `upsertCustomPack`: sanitiza + grava (espelho do store Node).
    pub fn upsert_custom_pack(
        &self,
        created_by: &str,
        input: &Value,
        now: &str,
        generated_id: &str,
    ) -> Result<Value, PackError> {
        let normalized = sanitize_custom_pack_input(input, created_by, generated_id)?;
        self.save_custom_pack(&normalized, created_by, now)?;
        Ok(normalized)
    }

    /// `deleteCustomPack`: apaga o pacote e TODAS as linhas de
    /// `installed_packs` com o mesmo id (sem filtro de dono, como o Node).
    pub fn delete_custom_pack(
        &self,
        actor: &str,
        pack_id: &str,
        now: &str,
    ) -> Result<bool, StorageError> {
        let clean_id = normalize_pack_slug(pack_id);
        let tx = ImmediateTx::begin(&self.conn)?;
        let existing: Option<String> = self
            .conn
            .query_row(FIND_CUSTOM_PACK_SQL, [&clean_id], |row| row.get(0))
            .optional()?;
        if existing.is_none() {
            return Ok(false);
        }
        self.conn.execute(DELETE_CUSTOM_PACK_SQL, [&clean_id])?;
        self.conn.execute(DELETE_INSTALLED_PACK_SQL, [&clean_id])?;
        self.append_audit_log(
            "custom_pack.deleted",
            actor,
            &clean_id,
            &format!("Pacote personalizado {clean_id} removido do Estúdio de Pacotes."),
            now,
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// `appendAuditLog` do store (id `aud_<ms base36>_<16 hex>`).
    pub fn append_audit_log(
        &self,
        action: &str,
        actor: &str,
        resource: &str,
        detail: &str,
        now: &str,
    ) -> Result<(), StorageError> {
        let id = format!("aud_{}_{}", base36(now_ms()), self.random_hex(8)?);
        self.conn.execute(
            INSERT_AUDIT_LOG_SQL,
            params![id, action, actor, resource, detail, now],
        )?;
        Ok(())
    }

    /// `loadStateNamespace('agents_list')` já parseado (só array).
    pub fn load_agents_list(&self) -> Result<Option<Value>, StorageError> {
        let raw: Option<String> = self
            .conn
            .query_row(LOAD_STATE_SQL, [AGENTS_LIST_NAMESPACE], |row| row.get(0))
            .optional()?;
        Ok(raw
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .filter(Value::is_array))
    }

    /// `persistStateNamespace(store, 'agents_list', ...)`.
    pub fn save_agents_list(&self, value: &Value, now: &str) -> Result<(), StorageError> {
        self.conn.execute(
            SAVE_STATE_SQL,
            params![AGENTS_LIST_NAMESPACE, serde_json::to_string(value)?, now],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_db() -> (tempfile::TempDir, PacksRepository) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        let repo = PacksRepository::writable(&file).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE installed_packs (
                    owner_user_id TEXT NOT NULL,
                    pack_id TEXT NOT NULL,
                    version TEXT NOT NULL DEFAULT '1.0.0',
                    is_installed INTEGER NOT NULL DEFAULT 1,
                    installed_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (owner_user_id, pack_id)
                 );
                 CREATE TABLE custom_packs (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    tagline TEXT NOT NULL DEFAULT '',
                    description TEXT NOT NULL DEFAULT '',
                    category TEXT NOT NULL DEFAULT 'desenvolvimento',
                    version TEXT NOT NULL DEFAULT '1.0.0',
                    accent_color TEXT NOT NULL DEFAULT '#6366f1',
                    definition_json TEXT NOT NULL,
                    created_by TEXT NOT NULL DEFAULT 'admin',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );
                 CREATE TABLE audit_logs (
                    id TEXT PRIMARY KEY,
                    action TEXT NOT NULL,
                    actor TEXT NOT NULL DEFAULT 'system',
                    resource TEXT NOT NULL,
                    detail TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                 );
                 CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        (dir, repo)
    }

    #[test]
    fn normalize_slug_espelha_o_node() {
        assert_eq!(
            normalize_pack_slug("  Meu Pacote Técnico!  "),
            "meu_pacote_tecnico"
        );
        assert_eq!(normalize_pack_slug("a--b__c"), "a--b__c");
        assert_eq!(normalize_pack_slug("  -- "), "--");
        assert_eq!(normalize_pack_slug("Ação & Cia"), "acao_cia");
        assert_eq!(normalize_pack_slug(&"x".repeat(60)).len(), 48);
    }

    #[test]
    fn sanitize_preenche_defaults_e_respeita_limites() {
        let pack = sanitize_custom_pack_input(
            &json!({
                "id": "meu_pacote",
                "name": "Meu Pacote",
                "category": "invalida",
                "tabs": ["coding", "coding", "nao_existe", "skills"],
                "agents": [{ "name": "Agente Um" }, { "proper_name": "Dois", "handle": "dois" }],
                "skills": ["a", "a", "b"],
                "study_tracks": [{ "title": "Trilha" }, { "title": "x" }]
            }),
            "admin",
            "pack_gerado",
        )
        .unwrap();
        assert_eq!(pack["id"], "meu_pacote");
        assert_eq!(pack["category"], "engineering");
        assert_eq!(pack["category_label"], "Engenharia & Arquitetura");
        assert_eq!(pack["tabs"], json!(["coding", "skills"]));
        assert_eq!(
            pack["tab_labels"],
            json!({"coding":"IDE & Código","skills":"Habilidades"})
        );
        assert_eq!(pack["agents"][0]["role"], "meu_pacote_agente_um");
        assert_eq!(pack["agents"][1]["handle"], "@dois");
        assert_eq!(pack["skills"], json!(["a", "b"]));
        assert_eq!(pack["study_tracks"].as_array().unwrap().len(), 1);
        assert_eq!(
            pack["study_tracks"][0]["document_name"],
            "meu_pacote-trilha.md"
        );
        assert_eq!(pack["is_custom"], true);
        assert_eq!(pack["created_by"], "admin");
    }

    #[test]
    fn sanitize_recusa_nome_curto_e_id_oficial() {
        let short =
            sanitize_custom_pack_input(&json!({"name": "ab"}), "admin", "pack_x").unwrap_err();
        assert_eq!(
            short.to_string(),
            "Informe um nome de pacote com pelo menos 3 caracteres."
        );
        let official = sanitize_custom_pack_input(
            &json!({"id": "engineering_architecture", "name": "Engenharia"}),
            "admin",
            "pack_x",
        )
        .unwrap_err();
        assert!(official
            .to_string()
            .contains("pertence a um pacote oficial"));
    }

    #[test]
    fn catálogo_deriva_tabs_e_resumo() {
        let ids = official_pack_ids();
        assert_eq!(ids.len(), catalog_packs().len());
        let unlocked = get_unlocked_tabs_for_packs(&["creative_productivity".to_owned()], &[]);
        assert!(unlocked.contains(&"overview".to_owned()));
        assert!(unlocked.contains(&"creative_studio".to_owned()));
        let summary = summarize_installed_packs(&["creative_productivity".to_owned()], &[]);
        assert_eq!(summary["installedCount"], 1);
        assert_eq!(summary["bundledAgentsCount"], 1);
        assert_eq!(summary["studyTracksCount"], 1);
    }

    #[test]
    fn custom_pack_round_trip_e_remocao_de_instalados() {
        let (_dir, repo) = temp_db();
        let now = "2026-01-01T00:00:00.000Z";
        let saved = repo
            .upsert_custom_pack(
                "admin",
                &json!({"id": "pacote_teste", "name": "Pacote Teste", "tabs": ["coding"]}),
                now,
                "pack_x",
            )
            .unwrap();
        assert_eq!(saved["id"], "pacote_teste");
        let listed = repo.list_custom_packs().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["name"], "Pacote Teste");
        assert_eq!(listed[0]["tabs"], json!(["coding"]));

        repo.connection()
            .execute(
                "INSERT INTO installed_packs VALUES ('admin','pacote_teste','1.0.0',1,?1,?1)",
                [now],
            )
            .unwrap();
        assert!(repo
            .delete_custom_pack("admin", "pacote_teste", now)
            .unwrap());
        assert!(repo.list_custom_packs().unwrap().is_empty());
        let remaining: i64 = repo
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM installed_packs WHERE pack_id='pacote_teste'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
        let audits: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM audit_logs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(audits, 2);
    }

    #[test]
    fn instalados_semeiam_default_uma_unica_vez() {
        let (_dir, repo) = temp_db();
        let now = "2026-01-01T00:00:00.000Z";
        let first = repo.list_installed_packs("ana", now).unwrap();
        assert_eq!(first.len(), default_preinstalled_pack_ids().len());
        assert_eq!(first[0]["pack_id"], "creative_productivity");
        assert_eq!(first[0]["version"], "1.1.0");
        let second = repo.list_installed_packs("ana", now).unwrap();
        assert_eq!(second.len(), first.len());
        // Outro dono tem a própria semeadura.
        assert_eq!(
            repo.list_installed_packs("beto", now).unwrap().len(),
            first.len()
        );
    }

    #[test]
    fn payload_espelha_instalados_e_customizados() {
        let (_dir, repo) = temp_db();
        let now = "2026-01-01T00:00:00.000Z";
        repo.upsert_custom_pack(
            "admin",
            &json!({"id": "pacote_extra", "name": "Pacote Extra", "tabs": ["advisor"]}),
            now,
            "pack_x",
        )
        .unwrap();
        let payload = build_packs_response_payload(&repo, "ana", now).unwrap();
        assert!(payload["packs"].as_array().unwrap().len() > catalog_packs().len());
        assert_eq!(payload["custom_packs"].as_array().unwrap().len(), 1);
        assert_eq!(
            payload["installed_pack_ids"],
            json!(["creative_productivity"])
        );
        assert!(payload["unlocked_tabs"]
            .as_array()
            .unwrap()
            .contains(&Value::String("creative_studio".to_owned())));
        assert!(!payload["unlocked_tabs"]
            .as_array()
            .unwrap()
            .contains(&Value::String("advisor".to_owned())));
        assert_eq!(payload["summary"]["installedCount"], 1);
        let custom = payload["packs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|pack| pack["id"] == "pacote_extra")
            .unwrap();
        assert_eq!(custom["installed"], false);
        assert_eq!(custom["installed_version"], Value::Null);
        let installed = payload["packs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|pack| pack["id"] == "creative_productivity")
            .unwrap();
        assert_eq!(installed["installed"], true);
        assert_eq!(installed["installed_version"], "1.1.0");
    }

    #[test]
    fn agents_list_e_persistido_no_snapshot() {
        let (_dir, repo) = temp_db();
        let now = "2026-01-01T00:00:00.000Z";
        assert!(repo.load_agents_list().unwrap().is_none());
        repo.save_agents_list(&json!([{"role":"x"}]), now).unwrap();
        assert_eq!(
            repo.load_agents_list().unwrap(),
            Some(json!([{"role":"x"}]))
        );
    }
}
