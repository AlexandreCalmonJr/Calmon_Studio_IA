//! Registro de capacidades do control plane (fatia 3a do ADR-017).
//!
//! Contraparte de `server/control-plane/capabilityRegistry.ts` e
//! `assistantTools.ts` (nomes de ferramenta e declarações).
//!
//! # Contrato
//!
//! O manifesto gerado pelo Node (`control_plane_manifest.json`) continua sendo
//! a fonte única do catálogo: [`CapabilityRegistry::embedded`] o lê em runtime
//! (uma vez, via [`OnceLock`]) e preserva a ordem em que as capabilities
//! aparecem nele. A consulta por id usa um índice `HashMap`, mas qualquer
//! iteração (nomes de ferramenta, declarações, `ids()`) percorre o `Vec` na
//! ordem do manifesto, nunca a ordem do mapa.
//!
//! As regras portadas do Node:
//!
//! - `sanitizeToolName`: `[^a-zA-Z0-9_]+` vira `_`, as pontas `_` são removidas
//!   e o resultado é cortado em 64 caracteres; nome vazio cai para `tool`.
//! - `buildToolNameMap`: colisão recebe `_` + os 6 primeiros dígitos hex dos
//!   bytes UTF-8 do id (equivalente a `Buffer.from(id).toString('hex')`), com o
//!   nome base truncado para o total caber em 64.
//! - `MODEL_EXCLUDED_CAPABILITIES`: capacidades de autoelevação que nunca
//!   entram no catálogo do modelo.
//! - Declarações neutras: `name`, `description` (`"{title}. {description}
//!   {riskHint}"`, `trim` e corte em 1024) e `parameters` (o JSON Schema já
//!   convertido do manifesto).
//!
//! # Diferença JS × Rust conhecida
//!
//! No Node, `String.prototype.slice(0, 1024)` conta unidades UTF-16, enquanto
//! aqui o corte conta `char`s (pontos de código). Para texto no BMP (todo o
//! português do manifesto) o resultado é idêntico; só há diferença quando um
//! par substituto (emoji, por exemplo) cai exatamente na fronteira do corte.
//! Os nomes de ferramenta não têm essa diferença: a sanitização só deixa
//! ASCII, então cortar em 64 é igual nas duas linguagens.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use super::types::RiskLevel;

/// Manifesto embutido, gerado a partir do registro do Node.
const EMBEDDED_MANIFEST: &str = include_str!("../routes/control_plane_manifest.json");

/// Tamanho máximo de um nome de ferramenta aceito pelos provedores.
const MAX_TOOL_NAME: usize = 64;

/// Tamanho máximo da descrição de uma declaração (mesmo corte do Node).
const MAX_DECLARATION_DESCRIPTION: usize = 1_024;

/// Limite padrão de ferramentas declaradas ao modelo (igual ao Node).
pub const MAX_TOOLS: usize = 128;

/// Capacidades que só um humano pode acionar (nunca por decisão do modelo).
///
/// Porte de `MODEL_EXCLUDED_CAPABILITIES` de `assistantTools.ts`.
pub const MODEL_EXCLUDED_CAPABILITIES: [&str; 3] = [
    "studio.system.kill_switch",
    "studio.governance.set_autonomy",
    "studio.agents.update_tools",
];

/// Indica se a capability é de autoelevação/contenção global.
pub fn is_model_excluded(capability_id: &str) -> bool {
    MODEL_EXCLUDED_CAPABILITIES.contains(&capability_id)
}

/// Uma entrada do manifesto de capacidades.
///
/// Espelha o item de `capabilityManifest()` do Node. Campos opcionais têm
/// defaults para que o manifesto possa evoluir sem quebrar o parse.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityDescriptor {
    pub id: String,
    pub namespace: String,
    pub title: String,
    pub description: String,
    pub risk: RiskLevel,
    #[serde(default)]
    pub undoable: bool,
    #[serde(default)]
    pub requires_approval: bool,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default = "default_input_schema")]
    pub input_schema: Value,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Orçamento de latência em ms (`latencyBudgetMs` da definição).
    #[serde(default)]
    pub latency_budget_ms: Option<u64>,
}

impl CapabilityDescriptor {
    /// Dica de risco da declaração (mesma regra de `riskHint` no Node).
    pub fn risk_hint(&self) -> &'static str {
        risk_hint(self.risk, self.undoable)
    }
}

fn default_input_schema() -> Value {
    serde_json::json!({ "type": "object" })
}

/// Erro ao ler um manifesto de capacidades.
#[derive(Debug, Error)]
pub enum RegistryError {
    /// O JSON não bate com o formato do manifesto.
    #[error("manifesto de capacidades inválido: {0}")]
    Manifest(#[from] serde_json::Error),
}

/// Formato do arquivo `control_plane_manifest.json`.
#[derive(Deserialize)]
struct ManifestFile {
    capabilities: Vec<CapabilityDescriptor>,
}

/// Registro imutável de capabilities, na ordem do manifesto.
#[derive(Debug, Default, Clone)]
pub struct CapabilityRegistry {
    capabilities: Vec<CapabilityDescriptor>,
    by_id: HashMap<String, usize>,
}

impl CapabilityRegistry {
    /// Registro do manifesto embutido (carregado uma única vez).
    ///
    /// Nunca entra em pânico: se o manifesto embutido estiver corrompido, o
    /// erro é logado e o registro fica vazio (nenhuma ferramenta é declarada,
    /// falha fechada). Os testes do módulo garantem que o manifesto real tem
    /// 82 capabilities, então uma quebra aparece no CI.
    pub fn embedded() -> &'static CapabilityRegistry {
        static EMBEDDED: OnceLock<CapabilityRegistry> = OnceLock::new();
        EMBEDDED.get_or_init(|| match CapabilityRegistry::from_manifest_json(EMBEDDED_MANIFEST) {
            Ok(registry) => registry,
            Err(error) => {
                tracing::error!(%error, "manifesto embutido de capacidades inválido; registro vazio");
                CapabilityRegistry::default()
            }
        })
    }

    /// Monta o registro a partir do JSON do manifesto.
    ///
    /// Ids duplicados seguem a semântica do `Map` do Node: a posição da
    /// primeira ocorrência é mantida e a última definição vence.
    pub fn from_manifest_json(json: &str) -> Result<Self, RegistryError> {
        let manifest: ManifestFile = serde_json::from_str(json)?;
        let mut capabilities: Vec<CapabilityDescriptor> =
            Vec::with_capacity(manifest.capabilities.len());
        let mut by_id: HashMap<String, usize> = HashMap::with_capacity(manifest.capabilities.len());
        for descriptor in manifest.capabilities {
            if let Some(&index) = by_id.get(&descriptor.id) {
                if let Some(slot) = capabilities.get_mut(index) {
                    *slot = descriptor;
                }
            } else {
                by_id.insert(descriptor.id.clone(), capabilities.len());
                capabilities.push(descriptor);
            }
        }
        Ok(Self {
            capabilities,
            by_id,
        })
    }

    /// Capability pelo id, se existir.
    pub fn get(&self, id: &str) -> Option<&CapabilityDescriptor> {
        self.by_id
            .get(id)
            .and_then(|&index| self.capabilities.get(index))
    }

    /// Todas as capabilities, na ordem do manifesto.
    pub fn list(&self) -> &[CapabilityDescriptor] {
        &self.capabilities
    }

    /// Capabilities de um namespace, na ordem do manifesto.
    ///
    /// Igual a `listCapabilities(namespace)` no Node: casa o campo
    /// `namespace` ou o prefixo `"{namespace}."` do id.
    pub fn list_by_namespace(&self, namespace: &str) -> Vec<&CapabilityDescriptor> {
        let prefix = format!("{namespace}.");
        self.capabilities
            .iter()
            .filter(|capability| {
                capability.namespace == namespace || capability.id.starts_with(&prefix)
            })
            .collect()
    }

    /// Quantidade de capabilities.
    pub fn len(&self) -> usize {
        self.capabilities.len()
    }

    /// Se o registro está vazio.
    pub fn is_empty(&self) -> bool {
        self.capabilities.is_empty()
    }

    /// Ids na ordem do manifesto.
    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.capabilities
            .iter()
            .map(|capability| capability.id.as_str())
    }

    /// Mapa id da capability → nome de ferramenta.
    ///
    /// Porte de `buildToolNameMap`: nomes estáveis e únicos, com sufixo hex
    /// para colisões. A ordem de construção é a do manifesto (Vec).
    pub fn tool_name_map(&self) -> BTreeMap<String, String> {
        build_tool_name_map(self.ids())
    }

    /// Declarações neutras (JSON Schema puro) para os provedores externos.
    ///
    /// Aplica o limite padrão de [`MAX_TOOLS`] e sempre exclui
    /// [`MODEL_EXCLUDED_CAPABILITIES`] além das capabilities informadas.
    pub fn tool_declarations(&self, exclude: &[&str]) -> Vec<ToolDeclaration> {
        self.tool_declarations_with_limit(exclude, MAX_TOOLS)
    }

    /// Igual a [`Self::tool_declarations`] com limite explícito.
    ///
    /// `max_tools == 0` cai para [`MAX_TOOLS`], como `Number(maxTools) > 0 ?
    /// ... : 128` no Node. A seleção acontece antes da nomeação, então os nomes
    /// são os mesmos que o Node daria para o subconjunto selecionado.
    pub fn tool_declarations_with_limit(
        &self,
        exclude: &[&str],
        max_tools: usize,
    ) -> Vec<ToolDeclaration> {
        let max_tools = if max_tools > 0 { max_tools } else { MAX_TOOLS };
        let selected: Vec<&CapabilityDescriptor> = self
            .capabilities
            .iter()
            .filter(|capability| {
                !is_model_excluded(&capability.id) && !exclude.contains(&capability.id.as_str())
            })
            .take(max_tools)
            .collect();
        let tool_by_capability =
            build_tool_name_map(selected.iter().map(|capability| capability.id.as_str()));
        selected
            .iter()
            .filter_map(|capability| {
                let name = tool_by_capability.get(&capability.id)?;
                Some(ToolDeclaration {
                    name: name.clone(),
                    description: declaration_description(capability),
                    parameters: capability.input_schema.clone(),
                })
            })
            .collect()
    }
}

/// Declaração neutra de ferramenta (`NeutralToolDeclaration` do Node).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDeclaration {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// Inverte o mapa nome de ferramenta → id da capability.
///
/// Porte de `invertToolMap`, usado pelo executor para achar a capability a
/// partir do nome proposto pelo modelo. Se dois ids chegarem ao mesmo nome
/// final (só possível com colisão do sufixo hex, que o algoritmo não revalida),
/// vence o último na ordem de iteração do `BTreeMap` (por id); no Node venceria
/// o último na ordem do manifesto. Para o manifesto real não há colisões.
pub fn invert_tool_map(tool_by_capability: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    tool_by_capability
        .iter()
        .map(|(capability_id, tool_name)| (tool_name.clone(), capability_id.clone()))
        .collect()
}

/// Dica de risco da declaração (mesmos textos de `riskHint` no Node).
///
/// Recebe `undoable` porque o texto de `write` depende disso no Node.
pub fn risk_hint(risk: RiskLevel, undoable: bool) -> &'static str {
    match risk {
        RiskLevel::Read => "Somente leitura.",
        RiskLevel::Write if undoable => "Escrita reversível; o sistema registra undo.",
        RiskLevel::Write => "Escrita sem undo; exige aprovação humana.",
        RiskLevel::Destructive => {
            "Ação destrutiva; exige aprovação humana e não deve ser anunciada como concluída antes da aprovação."
        }
        RiskLevel::External => {
            "Ação externa; exige aprovação humana e não deve ser anunciada como concluída antes da aprovação."
        }
    }
}

/// Descrição da declaração: `"{title}. {description} {risk_hint}"`, trim, 1024.
fn declaration_description(capability: &CapabilityDescriptor) -> String {
    let raw = format!(
        "{}. {} {}",
        capability.title,
        capability.description,
        capability.risk_hint()
    );
    raw.trim()
        .chars()
        .take(MAX_DECLARATION_DESCRIPTION)
        .collect()
}

/// Porte de `sanitizeToolName`: só `[a-zA-Z0-9_]`, pontas sem `_`, máx. 64.
fn sanitize_tool_name(capability_id: &str) -> String {
    let mut sanitized = String::with_capacity(capability_id.len());
    let mut in_invalid_run = false;
    for character in capability_id.chars() {
        if character.is_ascii_alphanumeric() || character == '_' {
            sanitized.push(character);
            in_invalid_run = false;
        } else if !in_invalid_run {
            // `[^a-zA-Z0-9_]+` → um único `_` por sequência.
            sanitized.push('_');
            in_invalid_run = true;
        }
    }
    sanitized
        .trim_matches('_')
        .chars()
        .take(MAX_TOOL_NAME)
        .collect()
}

/// Porte de `buildToolNameMap`, iterando os ids na ordem recebida.
fn build_tool_name_map<'a>(ids: impl IntoIterator<Item = &'a str>) -> BTreeMap<String, String> {
    let mut used: HashSet<String> = HashSet::new();
    let mut result: BTreeMap<String, String> = BTreeMap::new();
    for id in ids {
        if result.contains_key(id) {
            continue;
        }
        let mut name = sanitize_tool_name(id);
        if name.is_empty() {
            name = "tool".to_owned();
        }
        if used.contains(&name) {
            let suffix = format!("_{}", hex_prefix(id, 3));
            let base_len = MAX_TOOL_NAME.saturating_sub(suffix.chars().count());
            let base: String = name.chars().take(base_len).collect();
            name = format!("{base}{suffix}");
        }
        used.insert(name.clone());
        result.insert(id.to_owned(), name);
    }
    result
}

/// Primeiros `bytes` bytes do id em hex (UTF-8), como
/// `Buffer.from(id).toString('hex').slice(0, 6)`.
fn hex_prefix(id: &str, bytes: usize) -> String {
    id.as_bytes()
        .iter()
        .take(bytes)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST_JSON: &str = include_str!("../routes/control_plane_manifest.json");
    const TOOL_NAMES_GOLDEN: &str = include_str!("../../tests/golden/tool_names.golden.json");
    const TOOL_DECLARATIONS_GOLDEN: &str =
        include_str!("../../tests/golden/tool_declarations.golden.json");

    fn manifesto_ids() -> Vec<String> {
        let manifest: ManifestFile = serde_json::from_str(MANIFEST_JSON).expect("manifesto válido");
        manifest
            .capabilities
            .into_iter()
            .map(|capability| capability.id)
            .collect()
    }

    fn registry_from(capabilities: Value) -> CapabilityRegistry {
        let manifest = serde_json::json!({ "capabilities": capabilities });
        CapabilityRegistry::from_manifest_json(&manifest.to_string())
            .expect("manifesto sintético válido")
    }

    fn capability_json(
        id: &str,
        namespace: &str,
        title: &str,
        description: &str,
        risk: &str,
    ) -> Value {
        serde_json::json!({
            "id": id,
            "namespace": namespace,
            "title": title,
            "description": description,
            "risk": risk,
            "undoable": true,
            "requiresApproval": false,
            "scopes": ["studio:read"],
            "inputSchema": {
                "type": "object",
                "properties": { "module_id": { "type": "string" } },
                "required": ["module_id"],
                "additionalProperties": false
            },
            "tags": ["teste"]
        })
    }

    #[test]
    fn manifesto_embutido_carrega_as_83_capabilities() {
        let registry = CapabilityRegistry::embedded();
        assert_eq!(registry.len(), 83);
        assert!(!registry.is_empty());
        assert_eq!(registry.list().len(), 83);
    }

    #[test]
    fn ids_do_manifesto_sao_unicos() {
        let registry = CapabilityRegistry::embedded();
        let unique: HashSet<&str> = registry.ids().collect();
        assert_eq!(unique.len(), registry.len());
    }

    #[test]
    fn ordem_do_manifesto_e_preservada() {
        let registry = CapabilityRegistry::embedded();
        let expected = manifesto_ids();
        let ids: Vec<&str> = registry.ids().collect();
        let expected: Vec<&str> = expected.iter().map(String::as_str).collect();
        assert_eq!(ids, expected);
    }

    #[test]
    fn golden_de_nomes_de_ferramenta() {
        // Golden gerado pelo algoritmo real extraído de assistantTools.ts.
        let registry = CapabilityRegistry::embedded();
        let expected: BTreeMap<String, String> =
            serde_json::from_str(TOOL_NAMES_GOLDEN).expect("golden válido");
        assert_eq!(expected.len(), 83);
        assert_eq!(registry.tool_name_map(), expected);
    }

    #[test]
    fn capacidades_declaradas_com_orcamento_de_latencia() {
        let registry = CapabilityRegistry::embedded();
        let with_budget = registry
            .list()
            .iter()
            .filter_map(|capability| {
                capability
                    .latency_budget_ms
                    .map(|budget| (capability.id.as_str(), budget))
            })
            .collect::<Vec<_>>();
        assert_eq!(
            with_budget,
            vec![
                ("studio.creative.generate_image", 800),
                ("studio.creative.generate_video", 800),
                ("studio.creative.generate_music", 800),
                ("studio.creative.generate_slides", 800),
                ("studio.app_builder.create_blueprint", 3_000),
                ("live.interrupt", 150),
            ]
        );
    }

    #[test]
    fn golden_de_declaracoes_de_ferramenta() {
        // Golden gerado pelo algoritmo real extraído de assistantTools.ts
        // (`buildToolNameMap` + `riskHint` + a linha da declaração neutra).
        let registry = CapabilityRegistry::embedded();
        let expected: Vec<ToolDeclaration> =
            serde_json::from_str(TOOL_DECLARATIONS_GOLDEN).expect("golden válido");
        assert_eq!(expected.len(), 83 - MODEL_EXCLUDED_CAPABILITIES.len());
        assert_eq!(registry.tool_declarations(&[]), expected);
    }

    #[test]
    fn nomes_de_ferramenta_casam_com_o_padrao_do_provedor() {
        let registry = CapabilityRegistry::embedded();
        for name in registry.tool_name_map().values() {
            let len = name.chars().count();
            assert!(
                (1..=MAX_TOOL_NAME).contains(&len),
                "tamanho inválido: {name}"
            );
            assert!(
                name.chars()
                    .all(|character| character.is_ascii_alphanumeric() || character == '_'),
                "nome inválido: {name}"
            );
        }
    }

    #[test]
    fn colisoes_apos_sanitizacao_seguem_o_algoritmo_js() {
        // Valores conferidos com o mesmo script Node que extrai o algoritmo
        // verbatim de assistantTools.ts: sanitização, fallback `tool`, sufixo
        // hex dos 3 primeiros bytes UTF-8, truncamento em 64 e id duplicado.
        let long = "a".repeat(64);
        let ids: Vec<String> = vec![
            "a.b".to_owned(),
            "a_b".to_owned(),
            long.clone(),
            format!("{long}.z"),
            "...".to_owned(),
            "!!!".to_owned(),
            "x.y".to_owned(),
            "x.y".to_owned(),
        ];
        let map = build_tool_name_map(ids.iter().map(String::as_str));

        assert_eq!(map.get("a.b").map(String::as_str), Some("a_b"));
        assert_eq!(map.get("a_b").map(String::as_str), Some("a_b_615f62"));
        assert_eq!(map.get(&long).map(String::as_str), Some(long.as_str()));

        let truncated = map.get(&format!("{long}.z")).expect("id longo presente");
        assert_eq!(truncated.chars().count(), MAX_TOOL_NAME);
        assert_eq!(truncated, &format!("{}_616161", "a".repeat(57)));

        assert_eq!(map.get("...").map(String::as_str), Some("tool"));
        assert_eq!(map.get("!!!").map(String::as_str), Some("tool_212121"));
        assert_eq!(map.get("x.y").map(String::as_str), Some("x_y"));
        // O id duplicado entra uma única vez.
        assert_eq!(map.len(), 7);
    }

    #[test]
    fn capacidades_de_auto_elevacao_ficam_fora_das_declaracoes() {
        let registry = CapabilityRegistry::embedded();
        let names = registry.tool_name_map();
        let declarations = registry.tool_declarations(&[]);
        assert_eq!(
            declarations.len(),
            registry.len() - MODEL_EXCLUDED_CAPABILITIES.len()
        );
        for id in MODEL_EXCLUDED_CAPABILITIES {
            assert!(is_model_excluded(id));
            let name = names.get(id).expect("nome da capability excluída");
            assert!(
                !declarations
                    .iter()
                    .any(|declaration| &declaration.name == name),
                "{id} não deveria estar no catálogo do modelo"
            );
        }
        assert!(!is_model_excluded("studio.navigation.list"));
    }

    #[test]
    fn declaracao_usa_o_input_schema_do_manifesto() {
        let registry = CapabilityRegistry::embedded();
        let capability = registry
            .get("studio.navigation.open")
            .expect("capability no manifesto");
        let name = registry
            .tool_name_map()
            .get("studio.navigation.open")
            .cloned()
            .expect("nome da ferramenta");
        let declarations = registry.tool_declarations(&[]);
        let declaration = declarations
            .iter()
            .find(|declaration| declaration.name == name)
            .expect("declaração presente");
        assert_eq!(declaration.parameters, capability.input_schema);
        assert_eq!(
            declaration.description,
            format!(
                "{}. {} {}",
                capability.title,
                capability.description,
                capability.risk_hint()
            )
            .trim()
        );
    }

    #[test]
    fn descricao_da_declaracao_e_truncada_em_1024_chars() {
        let long_description = "x".repeat(2_000);
        let registry = registry_from(serde_json::json!([capability_json(
            "teste.longo",
            "teste",
            "Título",
            &long_description,
            "read"
        )]));
        let declarations = registry.tool_declarations(&[]);
        let declaration = declarations.first().expect("declaração presente");
        assert_eq!(declaration.description.chars().count(), 1_024);
        assert!(declaration.description.starts_with("Título. xxx"));
    }

    #[test]
    fn filtro_por_namespace_segue_o_manifesto() {
        let registry = CapabilityRegistry::embedded();

        let navigation = registry.list_by_namespace("studio.navigation");
        assert_eq!(navigation.len(), 6);
        assert!(navigation.iter().all(|capability| {
            capability.namespace == "studio.navigation"
                && capability.id.starts_with("studio.navigation.")
        }));

        // Como no Node, o namespace também casa por prefixo do id.
        let studio = registry.list_by_namespace("studio");
        let expected = manifesto_ids()
            .iter()
            .filter(|id| id.starts_with("studio."))
            .count();
        assert_eq!(studio.len(), expected);
        assert!(studio
            .iter()
            .all(|capability| capability.id.starts_with("studio.")));

        assert!(registry.list_by_namespace("nao.existe").is_empty());
    }

    #[test]
    fn exclusao_do_chamador_e_limite_de_ferramentas() {
        let registry = CapabilityRegistry::embedded();
        let name = registry
            .tool_name_map()
            .get("studio.navigation.list")
            .cloned()
            .expect("nome da ferramenta");

        let declarations = registry.tool_declarations(&["studio.navigation.list"]);
        assert_eq!(
            declarations.len(),
            83 - MODEL_EXCLUDED_CAPABILITIES.len() - 1
        );
        assert!(!declarations
            .iter()
            .any(|declaration| declaration.name == name));

        assert_eq!(registry.tool_declarations_with_limit(&[], 5).len(), 5);
        // Limite zero cai para o padrão de 128, como no Node.
        assert_eq!(
            registry.tool_declarations_with_limit(&[], 0).len(),
            83 - MODEL_EXCLUDED_CAPABILITIES.len()
        );
    }

    #[test]
    fn risco_produz_os_textos_do_node() {
        assert_eq!(risk_hint(RiskLevel::Read, false), "Somente leitura.");
        assert_eq!(
            risk_hint(RiskLevel::Write, true),
            "Escrita reversível; o sistema registra undo."
        );
        assert_eq!(
            risk_hint(RiskLevel::Write, false),
            "Escrita sem undo; exige aprovação humana."
        );
        assert_eq!(
            risk_hint(RiskLevel::Destructive, false),
            "Ação destrutiva; exige aprovação humana e não deve ser anunciada como concluída antes da aprovação."
        );
        assert_eq!(
            risk_hint(RiskLevel::External, false),
            "Ação externa; exige aprovação humana e não deve ser anunciada como concluída antes da aprovação."
        );
    }

    #[test]
    fn consulta_por_id_e_inversao_do_mapa() {
        let registry = CapabilityRegistry::embedded();
        let capability = registry
            .get("studio.navigation.list")
            .expect("capability existe");
        assert_eq!(capability.namespace, "studio.navigation");
        assert!(registry.get("nao.existe").is_none());

        let tool_by_capability = registry.tool_name_map();
        let inverted = invert_tool_map(&tool_by_capability);
        assert_eq!(inverted.len(), 83);
        for (id, name) in &tool_by_capability {
            assert_eq!(inverted.get(name), Some(id));
        }
    }

    #[test]
    fn descritor_aceita_campos_opcionais_ausentes() {
        let registry = registry_from(serde_json::json!([{
            "id": "minimo.x",
            "namespace": "minimo",
            "title": "Mínimo",
            "description": "Sem campos opcionais.",
            "risk": "read"
        }]));
        let capability = registry.get("minimo.x").expect("capability existe");
        assert!(!capability.undoable);
        assert!(!capability.requires_approval);
        assert!(capability.scopes.is_empty());
        assert!(capability.tags.is_empty());
        assert_eq!(
            capability.input_schema,
            serde_json::json!({ "type": "object" })
        );
    }

    #[test]
    fn id_duplicado_mantem_posicao_e_ultima_definicao() {
        // Mesma semântica do `Map` do Node: posição da primeira inserção,
        // valor da última definição.
        let registry = registry_from(serde_json::json!([
            capability_json("dup.x", "dup", "Primeiro", "Primeira definição.", "read"),
            capability_json("outro.y", "outro", "Outro", "Outra definição.", "read"),
            capability_json("dup.x", "dup", "Segundo", "Segunda definição.", "write"),
        ]));
        assert_eq!(registry.len(), 2);
        let ids: Vec<&str> = registry.ids().collect();
        assert_eq!(ids, vec!["dup.x", "outro.y"]);
        assert_eq!(
            registry.get("dup.x").expect("capability existe").title,
            "Segundo"
        );
    }

    #[test]
    fn manifesto_invalido_vira_erro_sem_panic() {
        assert!(CapabilityRegistry::from_manifest_json("{").is_err());
        assert!(
            CapabilityRegistry::from_manifest_json(r#"{"capabilities":[{"id":"x"}]}"#).is_err()
        );
        assert!(CapabilityRegistry::from_manifest_json("{}").is_err());
    }
}
