//! Hash canônico da entrada de uma ferramenta (fatia 3c do ADR-017).
//!
//! Porte de `canonicalize` + `hashToolInput` de `server/control-plane/toolGateway.ts`.
//! O hash vincula uma aprovação humana à capacidade e aos argumentos exatos,
//! sem depender da ordem das chaves no objeto JSON.
//!
//! Contrato:
//!
//! - [`canonicalize`] reproduz `canonicalize(value)` do Node: objetos com chaves
//!   ordenadas, arrays na ordem original, strings/bool/null/números como
//!   `JSON.stringify`, sem espaços. Chaves são ordenadas como
//!   `Object.keys(record).sort()` do JS, isto é, por unidades UTF-16 (para
//!   chaves ASCII isso equivale à comparação de `str` do Rust; a diferença
//!   aparece só quando um par substituto, ex.: emoji, é comparado com um
//!   caractere do bloco U+E000..U+FFFF).
//! - [`hash_tool_input`] é o SHA-256 em hexadecimal minúsculo do texto canônico.
//! - Números seguem `Number::toString` do ECMAScript (o que `JSON.stringify`
//!   usa), não o `Display` do serde_json: `-0` vira `"0"`, inteiros sem `.0`,
//!   notação decimal para `1e-6 <= |x| < 1e21` e exponencial (`1e+21`, `1e-7`)
//!   fora dessa faixa. Os dígitos são os mais curtos que fazem round-trip,
//!   iguais aos do `{:e}` do Rust; a re-renderização segue as regras do spec.
//! - [`stringify_like_js`] (uso interno) é o `JSON.stringify` compacto com a
//!   ordem de inserção das chaves preservada (feature `preserve_order` do
//!   serde_json), usado pelo resumo da aprovação em `approvals`.
//!
//! Diferença declarada: JSON não tem `undefined`; `Value::Null` vira `"null"`,
//! exatamente como `JSON.stringify(null)` (que é o que `canonicalize(null)` do
//! Node devolve). O ramo `undefined` do Node não tem contraparte no Value.
//! Strings não contêm surrogates soltos em Rust, então o escape de surrogates
//! do `JSON.stringify` não se aplica.
//!
//! Nota de integração (parser): o hash opera sobre o `Value` já parseado.
//! Literais inteiros fora da faixa `i64`/`u64` (ex.: `123456789012345680000`)
//! sofrem dupla arredondagem no parser do serde_json sem a feature
//! `float_roundtrip` (fica 1 ULP abaixo do `JSON.parse` do Node); na forma
//! exponencial equivalente (`1.2345678901234568e+20`) o parse é exato. Por isso
//! o golden escreve esses literais em notação exponencial. Quando o gateway
//! (fatia 3d) passar a parsear o corpo HTTP, vale habilitar `float_roundtrip`
//! para paridade total com o Node nesses valores raros.

use std::cmp::Ordering;

use serde_json::Value;
use sha2::{Digest, Sha256};

/// JSON canônico com chaves ordenadas (equivalente a `canonicalize` do Node).
///
/// O resultado não tem espaços: `{"a":1,"b":[true,null]}`.
pub fn canonicalize(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

/// Hash SHA-256 (hex minúsculo) de [`canonicalize`].
///
/// Equivale a `hashToolInput` de `toolGateway.ts`.
pub fn hash_tool_input(value: &Value) -> String {
    let canonical = canonicalize(value);
    let mut hasher = Sha256::new();
    hasher.update(canonical.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

/// `JSON.stringify` compacto com números no formato do ECMAScript.
///
/// Diferença declarada em relação ao Node: a ordem das chaves é a do mapa do
/// serde_json (com `preserve_order`, a ordem de inserção; sem a feature, seria
/// lexicográfica). Em [`canonicalize`] a ordem é sempre ordenada, então o hash
/// não depende dessa feature.
pub(crate) fn stringify_like_js(value: &Value) -> String {
    let mut out = String::new();
    write_stringify(value, &mut out);
    out
}

/// Serializa uma string como literal JSON, igual ao `JSON.stringify` do JS.
///
/// `serde_json` escapa `"`, `\` e controles (< 0x20) com as mesmas formas
/// (`\b`, `\t`, `\n`, `\f`, `\r`, `\u00XX`) e mantém o restante em UTF-8, como
/// o `JSON.stringify`.
fn push_json_string(text: &str, out: &mut String) {
    match serde_json::to_string(text) {
        Ok(escaped) => out.push_str(&escaped),
        // Inalcançável para `&str` (só falha em I/O); mantém a função sem panic.
        Err(_) => out.push_str("\"\""),
    }
}

/// Ordena chaves por unidades UTF-16, como `Array.prototype.sort` do JS.
fn utf16_cmp(left: &str, right: &str) -> Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(number) => out.push_str(&format_number(number)),
        Value::String(text) => push_json_string(text, out),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|left, right| utf16_cmp(left, right));
            out.push('{');
            for (index, key) in keys.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_json_string(key, out);
                out.push(':');
                if let Some(inner) = map.get(key.as_str()) {
                    write_canonical(inner, out);
                }
            }
            out.push('}');
        }
    }
}

fn write_stringify(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(number) => out.push_str(&format_number(number)),
        Value::String(text) => push_json_string(text, out),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_stringify(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (index, (key, inner)) in map.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_json_string(key, out);
                out.push(':');
                write_stringify(inner, out);
            }
            out.push('}');
        }
    }
}

/// Formata um número do serde_json como `JSON.stringify` faria no JS.
fn format_number(number: &serde_json::Number) -> String {
    match number.as_f64() {
        Some(value) => format_f64_js(value),
        // Inalcançável sem `arbitrary_precision`: todo Number vira f64 finito.
        None => "null".to_owned(),
    }
}

/// `Number::toString` do ECMAScript (spec 7.1.12.1) para um `f64`.
///
/// Passos: obtém os dígitos significativos mais curtos que fazem round-trip
/// (`{:e}` do Rust imprime exatamente isso, em notação científica); seja `s`
/// esses dígitos (`k` deles) e `valor = s × 10^(n-k)`:
///
/// - `k <= n <= 21`: dígitos seguidos de `n - k` zeros (`1e20` → `100...0`);
/// - `0 < n <= 21` (com `n < k`): ponto decimal após `n` dígitos (`1.5`);
/// - `-6 < n <= 0`: `0.` + `-n` zeros + dígitos (`1e-6` → `0.000001`);
/// - fora disso: exponencial com um dígito antes do ponto (`1e+21`, `1e-7`,
///   `1.7976931348623157e+308`), sinal explícito e sem zeros à esquerda.
///
/// `-0` vira `"0"`. Valores não finitos (impossíveis em `serde_json::Value`)
/// viram `"null"`, como `JSON.stringify(NaN)`.
pub(crate) fn format_f64_js(value: f64) -> String {
    if !value.is_finite() {
        return "null".to_owned();
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let magnitude = value.abs();
    let scientific = format!("{magnitude:e}");
    let Some((mantissa, exponent_text)) = scientific.split_once('e') else {
        // Defensivo: `{:e}` de f64 sempre tem 'e'.
        return format!("{sign}{scientific}");
    };
    let Ok(exponent) = exponent_text.parse::<i32>() else {
        return format!("{sign}{scientific}");
    };
    let raw_digits: String = mantissa
        .chars()
        .filter(|character| *character != '.')
        .collect();
    let digits = raw_digits.trim_end_matches('0');
    let digits = if digits.is_empty() { "0" } else { digits };
    let k = digits.len() as i32;
    let n = exponent.saturating_add(1);

    if k <= n && n <= 21 {
        let mut out = String::from(sign);
        out.push_str(digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
        out
    } else if 0 < n && n <= 21 {
        let mut out = String::from(sign);
        let split = n as usize;
        out.push_str(&digits[..split]);
        out.push('.');
        out.push_str(&digits[split..]);
        out
    } else if -6 < n && n <= 0 {
        let mut out = String::from(sign);
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(digits);
        out
    } else {
        let mut out = String::from(sign);
        let mut chars = digits.chars();
        if let Some(first) = chars.next() {
            out.push(first);
        }
        let rest: String = chars.collect();
        if !rest.is_empty() {
            out.push('.');
            out.push_str(&rest);
        }
        out.push('e');
        let adjusted = n - 1;
        if adjusted >= 0 {
            out.push('+');
        } else {
            out.push('-');
        }
        out.push_str(&adjusted.abs().to_string());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::json;

    const TOOL_INPUT_HASH_GOLDEN: &str =
        include_str!("../../tests/golden/tool_input_hash.golden.json");

    #[derive(Debug, Deserialize)]
    struct GoldenEntry {
        input: Value,
        canonical: String,
        hash: String,
    }

    fn canonical_of(number: f64) -> String {
        let value = serde_json::Number::from_f64(number)
            .map(Value::Number)
            .unwrap_or(Value::Null);
        canonicalize(&value)
    }

    #[test]
    fn golden_de_hash_canonico_casa_com_o_node() {
        let entries: Vec<GoldenEntry> =
            serde_json::from_str(TOOL_INPUT_HASH_GOLDEN).expect("golden válido");
        assert_eq!(entries.len(), 50);
        for (index, entry) in entries.iter().enumerate() {
            assert_eq!(
                canonicalize(&entry.input),
                entry.canonical,
                "canonical divergente na entrada {index}: {}",
                entry.input
            );
            assert_eq!(
                hash_tool_input(&entry.input),
                entry.hash,
                "hash divergente na entrada {index}: {}",
                entry.input
            );
        }
    }

    #[test]
    fn numeros_seguem_number_to_string_do_js() {
        // Valores conferidos com `JSON.stringify` do Node (golden acima).
        let cases: &[(f64, &str)] = &[
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (1.5, "1.5"),
            (0.1, "0.1"),
            (100.0, "100"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1e100, "1e+100"),
            (123456789012345680000.0, "123456789012345680000"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (-1.25, "-1.25"),
            (2.5e-10, "2.5e-10"),
            (-2.5e-10, "-2.5e-10"),
        ];
        for (value, expected) in cases {
            assert_eq!(canonical_of(*value), *expected, "{value:e}");
        }
    }

    #[test]
    fn zero_negativo_vira_zero_e_tem_o_mesmo_hash() {
        let negative_zero = json!(-0.0);
        assert_eq!(canonicalize(&negative_zero), "0");
        assert_eq!(hash_tool_input(&negative_zero), hash_tool_input(&json!(0)));
        assert_eq!(
            hash_tool_input(&negative_zero),
            hash_tool_input(&json!(0.0))
        );
    }

    #[test]
    fn null_e_igual_ao_json_stringify() {
        assert_eq!(canonicalize(&Value::Null), "null");
        // SHA-256 de "null".
        assert_eq!(
            hash_tool_input(&Value::Null),
            "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b"
        );
    }

    #[test]
    fn chaves_sao_ordenadas_por_unidades_utf16() {
        // Em UTF-16, o par substituto de 😀 (D83D DE00) vem antes de U+FFFF,
        // embora o code point U+1F600 seja maior; o JS ordena assim.
        let value: Value =
            serde_json::from_str("{\"\\uffff\":1,\"😀\":2,\"z\":3,\"A\":4}").expect("json válido");
        assert_eq!(canonicalize(&value), "{\"A\":4,\"z\":3,\"😀\":2,\"￿\":1}");
    }

    #[test]
    fn ordem_de_chaves_nao_muda_o_hash() {
        let first: Value =
            serde_json::from_str(r#"{"b":1,"a":{"y":[1,{"q":2,"p":3}],"x":null},"c":"ação"}"#)
                .expect("json válido");
        let second: Value =
            serde_json::from_str(r#"{"c":"ação","a":{"x":null,"y":[1,{"p":3,"q":2}]},"b":1}"#)
                .expect("json válido");
        assert_eq!(canonicalize(&first), canonicalize(&second));
        assert_eq!(hash_tool_input(&first), hash_tool_input(&second));
        let different: Value =
            serde_json::from_str(r#"{"b":2,"a":{"y":[1,{"q":2,"p":3}],"x":null},"c":"ação"}"#)
                .expect("json válido");
        assert_ne!(hash_tool_input(&first), hash_tool_input(&different));
    }

    #[test]
    fn hash_e_sha256_hex_minusculo_de_cem_bytes() {
        let hash = hash_tool_input(&json!({}));
        assert_eq!(hash.len(), 64);
        assert!(hash
            .chars()
            .all(|character| character.is_ascii_hexdigit() && !character.is_ascii_uppercase()));
        // SHA-256 de "{}" conhecido.
        assert_eq!(
            hash,
            "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
        );
    }

    #[test]
    fn stringify_like_js_preserva_ordem_de_insercao_e_numero_js() {
        let value: Value = serde_json::from_str(r#"{"b":1e21,"a":[-0.0,1.0,true,null,"x"]}"#)
            .expect("json válido");
        assert_eq!(
            stringify_like_js(&value),
            "{\"b\":1e+21,\"a\":[0,1,true,null,\"x\"]}"
        );
    }
}
