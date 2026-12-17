//! Validador do subconjunto de JSON Schema do catálogo (fatia 3d do ADR-017).
//!
//! Contraparte do `capability.inputSchema.safeParse(...)` de
//! `server/control-plane/toolGateway.ts` (`invokeCapability`), onde o schema é
//! um `ZodTypeAny` do zod v4. O manifesto embutido
//! (`control_plane_manifest.json`) traz o JSON Schema gerado por
//! `z.toJSONSchema`, então este módulo implementa apenas o subconjunto usado
//! pelo catálogo:
//!
//! - `type`: `object`, `string`, `boolean`, `integer`, `number`, `array` e
//!   uniões (`["string", "number"]`, `["string", "number", "boolean", "null"]`);
//! - `properties`, `required`, `additionalProperties` (`false` ou schema),
//!   `propertyNames` (ignorado: chaves JSON são sempre strings), `items`;
//! - `enum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `minimum`,
//!   `maximum` (todos inclusivos);
//! - schema vazio `{}` (o `z.unknown()` do `response_body`).
//!
//! # Comportamentos do zod v4 reproduzidos
//!
//! - `z.object` **remove** chaves desconhecidas (não rejeita), apesar do
//!   `additionalProperties: false` do JSON Schema gerado; os dados parseados
//!   saem na ordem das `properties` do schema.
//! - `z.record` preserva as chaves do input (na ordem recebida) e valida os
//!   valores contra `additionalProperties`; um não-objeto (inclusive array)
//!   recebe `expected record, received <tipo>`.
//! - Comprimentos de string contam **pontos de código** (o zod v4 usa
//!   `Array.from(value).length`, não `String.length`: 121 emojis passam em
//!   `max(240)`) e a mensagem de `enum` lista as opções entre aspas separadas
//!   por `|`.
//! - Checks abortam no primeiro que falha e rodam na ordem da cadeia do zod:
//!   número `int` → `minimum` → `maximum`; string `minLength` → `maxLength`;
//!   array `minItems`/`maxItems` **antes** dos itens (um array fora do
//!   comprimento não reporta erros dos itens).
//! - Uma união que não casa com nenhuma variante gera **uma** issue
//!   `invalid_union` com a mensagem `Invalid input`.
//! - Objetos e registros validam todas as propriedades e acumulam todas as
//!   issues, na ordem do schema (para objetos) ou do input (para registros).
//!
//! # Diferença declarada
//!
//! [`format_issues`] corta em 500 unidades UTF-16 como `String.prototype.slice`,
//! mas nunca parte um par substituto: o Node pode devolver um surrogate solto,
//! o Rust para antes do par completo para continuar sendo UTF-8 válido.

use serde_json::{Map, Value};

use crate::control_plane::hash::format_f64_js;

/// Tamanho máximo da mensagem formatada (`slice(0, 500)` do Node).
pub const ISSUES_MAX_UTF16: usize = 500;

/// Maior inteiro representável com exatidão (`Number.MAX_SAFE_INTEGER`).
/// Comparado como `f64` (2^53 − 1 é exato em ponto flutuante duplo).
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Uma issue de validação no formato do zod v4.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaIssue {
    /// Código do zod: `invalid_type`, `too_small`, `too_big`, `invalid_value`
    /// ou `invalid_union`.
    pub code: String,
    /// Caminho até o campo; índices de array como string decimal.
    pub path: Vec<String>,
    /// Mensagem exata do zod v4 (em inglês, como o Node devolve).
    pub message: String,
}

impl SchemaIssue {
    fn new(code: &str, path: &[String], message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            path: path.to_vec(),
            message: message.into(),
        }
    }
}

/// Valida `input` contra o JSON Schema de uma capability.
///
/// Em sucesso devolve os dados parseados como o zod faz: chaves extras de
/// objetos removidas e a ordem das chaves de objeto igual à do schema. Em erro
/// devolve todas as issues acumuladas, na ordem do zod.
pub fn validate(schema: &Value, input: &Value) -> Result<Value, Vec<SchemaIssue>> {
    let mut issues = Vec::new();
    let parsed = validate_value(schema, input, &mut Vec::new(), &mut issues);
    match (parsed, issues.is_empty()) {
        (Some(value), true) => Ok(value),
        _ => Err(issues),
    }
}

/// Formata as issues como o gateway Node:
/// ``issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ').slice(0, 500)``.
pub fn format_issues(issues: &[SchemaIssue]) -> String {
    let joined = issues
        .iter()
        .map(|issue| {
            let path = if issue.path.is_empty() {
                "input".to_owned()
            } else {
                issue.path.join(".")
            };
            format!("{path}: {}", issue.message)
        })
        .collect::<Vec<_>>()
        .join("; ");
    slice_utf16(&joined, ISSUES_MAX_UTF16)
}

/// Corta em no máximo `max_units` unidades UTF-16 sem partir um par substituto.
fn slice_utf16(text: &str, max_units: usize) -> String {
    let mut units = 0;
    let mut end = 0;
    for (index, character) in text.char_indices() {
        let length = character.len_utf16();
        if units + length > max_units {
            return text.get(..index).unwrap_or_default().to_owned();
        }
        units += length;
        end = index + character.len_utf8();
    }
    text.get(..end).unwrap_or_default().to_owned()
}

/// Nome do tipo recebido nas mensagens do zod (`typeof`/`Array.isArray`).
fn received_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn invalid_type(path: &[String], expected: &str, received: &str) -> SchemaIssue {
    SchemaIssue::new(
        "invalid_type",
        path,
        format!("Invalid input: expected {expected}, received {received}"),
    )
}

/// Valida um valor presente e devolve o dado parseado, se válido.
///
/// Issues são acrescentadas em `issues` mesmo quando o resultado é `None`; o
/// chamador só considera sucesso quando a lista continua vazia.
fn validate_value(
    schema: &Value,
    value: &Value,
    path: &mut Vec<String>,
    issues: &mut Vec<SchemaIssue>,
) -> Option<Value> {
    let Some(object) = schema.as_object() else {
        // Schema fora do formato esperado: aceita o valor (falha aberta só na
        // validação estrutural; a política e as aprovações continuam valendo).
        return Some(value.clone());
    };

    // `enum` vem antes do tipo: o JSON Schema do `z.enum` é `type: string` +
    // `enum`, e um valor fora do conjunto recebe `invalid_value` mesmo quando
    // o tipo também está errado (zod valida o enum como um todo).
    if let Some(options) = object.get("enum").and_then(Value::as_array) {
        if !options.iter().any(|option| json_equal(option, value)) {
            let listed = options
                .iter()
                .map(json_inline)
                .collect::<Vec<_>>()
                .join("|");
            issues.push(SchemaIssue::new(
                "invalid_value",
                path,
                format!("Invalid option: expected one of {listed}"),
            ));
            return None;
        }
    }

    match object.get("type") {
        Some(Value::Array(types)) => {
            return validate_union(object, types, value, path, issues);
        }
        Some(Value::String(kind)) => {
            return validate_typed(kind, object, value, path, issues);
        }
        Some(_) => {}
        None => {
            // Sem `type`: objeto de propriedades (não acontece no manifesto) ou
            // schema vazio/`unknown`, que aceita qualquer valor.
            if object.contains_key("properties") {
                return validate_object(object, value, path, issues);
            }
            return Some(value.clone());
        }
    }
    Some(value.clone())
}

/// Valida uma união `type: [..]`, tentando cada variante em ordem.
fn validate_union(
    object: &Map<String, Value>,
    types: &[Value],
    value: &Value,
    path: &mut Vec<String>,
    issues: &mut Vec<SchemaIssue>,
) -> Option<Value> {
    for kind in types {
        let Some(kind) = kind.as_str() else {
            continue;
        };
        let mut variant = object.clone();
        variant.insert("type".to_owned(), Value::String(kind.to_owned()));
        let mut scratch = Vec::new();
        if let Some(parsed) = validate_value(&Value::Object(variant), value, path, &mut scratch) {
            return Some(parsed);
        }
    }
    issues.push(SchemaIssue::new("invalid_union", path, "Invalid input"));
    None
}

/// Valida um valor presente contra um `type` simples.
fn validate_typed(
    kind: &str,
    object: &Map<String, Value>,
    value: &Value,
    path: &mut Vec<String>,
    issues: &mut Vec<SchemaIssue>,
) -> Option<Value> {
    match kind {
        "object" => {
            if is_record_schema(object) {
                validate_record(object, value, path, issues)
            } else {
                validate_object(object, value, path, issues)
            }
        }
        "array" => validate_array(object, value, path, issues),
        "string" => {
            let Some(text) = value.as_str() else {
                issues.push(invalid_type(path, "string", received_type(value)));
                return None;
            };
            if let Some(min) = object.get("minLength").and_then(Value::as_u64) {
                if char_count(text) < min as usize {
                    issues.push(SchemaIssue::new(
                        "too_small",
                        path,
                        format!("Too small: expected string to have >={min} characters"),
                    ));
                    return None;
                }
            }
            if let Some(max) = object.get("maxLength").and_then(Value::as_u64) {
                if char_count(text) > max as usize {
                    issues.push(SchemaIssue::new(
                        "too_big",
                        path,
                        format!("Too big: expected string to have <={max} characters"),
                    ));
                    return None;
                }
            }
            Some(value.clone())
        }
        "boolean" => {
            if !value.is_boolean() {
                issues.push(invalid_type(path, "boolean", received_type(value)));
                return None;
            }
            Some(value.clone())
        }
        "number" | "integer" => {
            let Some(number) = value.as_f64() else {
                issues.push(invalid_type(path, "number", received_type(value)));
                return None;
            };
            let mut valid = true;
            if kind == "integer" {
                if !number.is_finite() || number.fract() != 0.0 {
                    issues.push(invalid_type(path, "int", "number"));
                    return None;
                }
                // O `.int()` do zod v4 exige inteiro seguro e NÃO aborta: um
                // inteiro fora de ±(2^53 − 1) recebe também as checagens de
                // mínimo/máximo do schema (probe do Node).
                if number > MAX_SAFE_INTEGER {
                    issues.push(SchemaIssue::new(
                        "too_big",
                        path,
                        format!("Too big: expected int to be <={MAX_SAFE_INTEGER}"),
                    ));
                    valid = false;
                } else if number < -MAX_SAFE_INTEGER {
                    issues.push(SchemaIssue::new(
                        "too_small",
                        path,
                        format!("Too small: expected int to be >=-{MAX_SAFE_INTEGER}"),
                    ));
                    valid = false;
                }
            }
            if let Some(minimum) = object.get("minimum").and_then(Value::as_f64) {
                // O `toJSONSchema` materializa o limite seguro do `.int()` em
                // `minimum`/`maximum`; quando a issue do int já foi emitida na
                // mesma direção, o zod não repete a checagem de número.
                let duplicated_int =
                    kind == "integer" && number < -MAX_SAFE_INTEGER && minimum == -MAX_SAFE_INTEGER;
                if number < minimum && !duplicated_int {
                    issues.push(SchemaIssue::new(
                        "too_small",
                        path,
                        format!(
                            "Too small: expected number to be >={}",
                            format_f64_js(minimum)
                        ),
                    ));
                    valid = false;
                }
            }
            if let Some(maximum) = object.get("maximum").and_then(Value::as_f64) {
                let duplicated_int =
                    kind == "integer" && number > MAX_SAFE_INTEGER && maximum == MAX_SAFE_INTEGER;
                if number > maximum && !duplicated_int {
                    issues.push(SchemaIssue::new(
                        "too_big",
                        path,
                        format!(
                            "Too big: expected number to be <={}",
                            format_f64_js(maximum)
                        ),
                    ));
                    valid = false;
                }
            }
            if valid {
                Some(value.clone())
            } else {
                None
            }
        }
        "null" => {
            if !value.is_null() {
                issues.push(invalid_type(path, "null", received_type(value)));
                return None;
            }
            Some(value.clone())
        }
        other => {
            // Tipo desconhecido: não arrisca rejeitar uma entrada válida.
            let _ = other;
            Some(value.clone())
        }
    }
}

/// `true` se o schema é um `z.record` achatado pelo `toJSONSchema`.
fn is_record_schema(object: &Map<String, Value>) -> bool {
    if object.contains_key("properties") {
        return false;
    }
    object.contains_key("propertyNames")
        || object
            .get("additionalProperties")
            .is_some_and(Value::is_object)
}

/// Valida um objeto (`z.object`): remove extras e respeita `required`.
fn validate_object(
    object: &Map<String, Value>,
    value: &Value,
    path: &mut Vec<String>,
    issues: &mut Vec<SchemaIssue>,
) -> Option<Value> {
    let Value::Object(input) = value else {
        issues.push(invalid_type(path, "object", received_type(value)));
        return None;
    };
    let properties = object.get("properties").and_then(Value::as_object);
    let required = required_list(object);
    let mut output = Map::new();

    if let Some(properties) = properties {
        for (name, property_schema) in properties {
            path.push(name.clone());
            match input.get(name) {
                Some(property_value) => {
                    if let Some(parsed) =
                        validate_value(property_schema, property_value, path, issues)
                    {
                        output.insert(name.clone(), parsed);
                    }
                }
                None if required.contains(&name.as_str()) => {
                    issues.push(missing_issue(property_schema, path));
                }
                None => {}
            }
            path.pop();
        }
    }

    // `required` sem `properties` correspondente (não acontece no manifesto).
    if let Some(required) = object.get("required").and_then(Value::as_array) {
        for name in required.iter().filter_map(Value::as_str) {
            if properties.is_some_and(|properties| properties.contains_key(name)) {
                continue;
            }
            if input.get(name).is_none() {
                path.push(name.to_owned());
                issues.push(missing_issue(&Value::Object(Map::new()), path));
                path.pop();
            }
        }
    }

    match object.get("additionalProperties") {
        Some(Value::Bool(false)) => {}
        Some(Value::Object(catchall)) => {
            for (name, extra) in input {
                if properties.is_some_and(|properties| properties.contains_key(name)) {
                    continue;
                }
                path.push(name.clone());
                if let Some(parsed) =
                    validate_value(&Value::Object(catchall.clone()), extra, path, issues)
                {
                    output.insert(name.clone(), parsed);
                }
                path.pop();
            }
        }
        // `z.object` padrão remove extras.
        _ => {}
    }

    if issues.is_empty() {
        Some(Value::Object(output))
    } else {
        None
    }
}

/// Valida um registro (`z.record`): mantém as chaves e valida os valores.
fn validate_record(
    object: &Map<String, Value>,
    value: &Value,
    path: &mut Vec<String>,
    issues: &mut Vec<SchemaIssue>,
) -> Option<Value> {
    let Value::Object(input) = value else {
        issues.push(invalid_type(path, "record", received_type(value)));
        return None;
    };
    let value_schema = object
        .get("additionalProperties")
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut output = Map::new();
    for (name, entry) in input {
        path.push(name.clone());
        if let Some(parsed) = validate_value(&value_schema, entry, path, issues) {
            output.insert(name.clone(), parsed);
        }
        path.pop();
    }
    if issues.is_empty() {
        Some(Value::Object(output))
    } else {
        None
    }
}

/// Valida um array: comprimento primeiro (aborta), depois os itens.
fn validate_array(
    object: &Map<String, Value>,
    value: &Value,
    path: &mut Vec<String>,
    issues: &mut Vec<SchemaIssue>,
) -> Option<Value> {
    let Value::Array(items) = value else {
        issues.push(invalid_type(path, "array", received_type(value)));
        return None;
    };
    if let Some(min) = object.get("minItems").and_then(Value::as_u64) {
        if (items.len() as u64) < min {
            issues.push(SchemaIssue::new(
                "too_small",
                path,
                format!("Too small: expected array to have >={min} items"),
            ));
            return None;
        }
    }
    if let Some(max) = object.get("maxItems").and_then(Value::as_u64) {
        if items.len() as u64 > max {
            issues.push(SchemaIssue::new(
                "too_big",
                path,
                format!("Too big: expected array to have <={max} items"),
            ));
            return None;
        }
    }
    let item_schema = object.get("items").cloned().unwrap_or(Value::Null);
    let mut output = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        path.push(index.to_string());
        match validate_value(&item_schema, item, path, issues) {
            Some(parsed) => output.push(parsed),
            None => output.push(Value::Null),
        }
        path.pop();
    }
    if issues.is_empty() {
        Some(Value::Array(output))
    } else {
        None
    }
}

/// Issue de propriedade obrigatória ausente (depende da schema da propriedade).
fn missing_issue(schema: &Value, path: &[String]) -> SchemaIssue {
    let object = schema.as_object();
    if let Some(options) = object
        .and_then(|object| object.get("enum"))
        .and_then(Value::as_array)
    {
        let listed = options
            .iter()
            .map(json_inline)
            .collect::<Vec<_>>()
            .join("|");
        return SchemaIssue::new(
            "invalid_value",
            path,
            format!("Invalid option: expected one of {listed}"),
        );
    }
    match object.and_then(|object| object.get("type")) {
        Some(Value::Array(_)) => SchemaIssue::new("invalid_union", path, "Invalid input"),
        Some(Value::String(kind)) => match kind.as_str() {
            "object" => {
                if object.is_some_and(is_record_schema) {
                    invalid_type(path, "record", "undefined")
                } else {
                    invalid_type(path, "object", "undefined")
                }
            }
            "array" => invalid_type(path, "array", "undefined"),
            "string" => invalid_type(path, "string", "undefined"),
            "boolean" => invalid_type(path, "boolean", "undefined"),
            "number" | "integer" => invalid_type(path, "number", "undefined"),
            "null" => invalid_type(path, "null", "undefined"),
            _ => invalid_type(path, kind, "undefined"),
        },
        // `z.unknown()` obrigatório: o zod v4 chama o valor ausente de
        // `nonoptional`.
        _ => invalid_type(path, "nonoptional", "undefined"),
    }
}

/// Lista de `required` como conjunto de nomes.
fn required_list(object: &Map<String, Value>) -> Vec<&str> {
    object
        .get("required")
        .and_then(Value::as_array)
        .map(|names| names.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

/// Comprimento em pontos de código (o zod v4 conta `Array.from(value).length`).
fn char_count(text: &str) -> usize {
    text.chars().count()
}

/// Comprimento em unidades UTF-16 (`String.length` do JS), usado só na
/// formatação das mensagens (o `slice(0, 500)` do gateway) e nos testes.
#[cfg(test)]
fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Igualdade de valores JSON como o `===` do JS para os tipos usados.
///
/// Strings, booleanos, null e objetos/arrays comparam por valor estrutural;
/// números comparam como `f64` (o `2.0` do JSON é o mesmo `2` do JS).
fn json_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => match (left.as_f64(), right.as_f64()) {
            (Some(left), Some(right)) => left == right,
            _ => left == right,
        },
        _ => left == right,
    }
}

/// Representação inline de um valor para mensagens (string JSON entre aspas).
fn json_inline(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::registry::CapabilityRegistry;
    use serde::Deserialize;

    const GOLDEN: &str = include_str!("../../tests/golden/schema_validation.golden.json");

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenCase {
        capability_id: String,
        input: Value,
        ok: bool,
        #[serde(default)]
        data: Option<Value>,
        #[serde(default)]
        issues: Vec<GoldenIssue>,
        #[serde(default)]
        message: Option<String>,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    struct GoldenIssue {
        code: String,
        path: Vec<String>,
        message: String,
    }

    #[test]
    fn valida_como_o_zod_do_node() {
        let cases: Vec<GoldenCase> =
            serde_json::from_str(GOLDEN).expect("golden de validação válido");
        assert!(cases.len() > 300, "corpus pequeno: {}", cases.len());
        let registry = CapabilityRegistry::embedded();
        let mut covered = std::collections::BTreeSet::new();
        for case in &cases {
            covered.insert(case.capability_id.clone());
            let capability = registry
                .get(&case.capability_id)
                .unwrap_or_else(|| panic!("capability do golden existe: {}", case.capability_id));
            let result = validate(&capability.input_schema, &case.input);
            match (case.ok, result) {
                (true, Ok(data)) => {
                    assert_eq!(
                        data,
                        case.data.clone().unwrap_or(Value::Null),
                        "{} {:?}",
                        case.capability_id,
                        case.input
                    );
                }
                (false, Err(issues)) => {
                    let expected = case
                        .issues
                        .iter()
                        .map(|issue| SchemaIssue {
                            code: issue.code.clone(),
                            path: issue.path.clone(),
                            message: issue.message.clone(),
                        })
                        .collect::<Vec<_>>();
                    assert_eq!(issues, expected, "{} {:?}", case.capability_id, case.input);
                    assert_eq!(
                        format_issues(&issues),
                        case.message.clone().unwrap_or_default(),
                        "mensagem: {} {:?}",
                        case.capability_id,
                        case.input
                    );
                }
                (expected_ok, result) => {
                    panic!(
                        "{} {:?}: esperava ok={expected_ok}, obteve {result:?}",
                        case.capability_id, case.input
                    );
                }
            }
        }
        assert_eq!(
            covered.len(),
            registry.len(),
            "todas as capabilities cobertas"
        );
    }

    #[test]
    fn format_issues_usa_o_caminho_e_corta_em_500_utf16() {
        let issues = vec![
            SchemaIssue::new(
                "invalid_type",
                &[],
                "Invalid input: expected object, received null",
            ),
            SchemaIssue::new(
                "too_small",
                &["rows".to_owned(), "0".to_owned()],
                "Too small: expected string to have >=1 characters",
            ),
        ];
        assert_eq!(
            format_issues(&issues),
            "input: Invalid input: expected object, received null; rows.0: Too small: expected string to have >=1 characters"
        );

        // Emojis têm 2 unidades UTF-16 cada: o prefixo "x: " (3) mais 248
        // pares fecha em 499; o próximo par passaria de 500, então o corte
        // para antes dele (o Node cortaria 500 deixando um surrogate solto).
        let long = vec![SchemaIssue::new(
            "too_big",
            &["x".to_owned()],
            "😀".repeat(300),
        )];
        let formatted = format_issues(&long);
        assert_eq!(formatted, format!("x: {}", "😀".repeat(248)));
        assert_eq!(utf16_len(&formatted), 499);
    }
}
