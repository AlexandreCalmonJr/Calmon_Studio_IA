//! Utilitários de texto com a semântica do JavaScript.
//!
//! `String.prototype.length`/`slice` contam unidades UTF-16; Rust conta bytes
//! ou pontos de código. Onde o Node corta texto (contexto, resumo), estas
//! funções reproduzem o corte por UTF-16 sem nunca produzir UTF-8 inválido: um
//! par substituto cortado ao meio é descartado inteiro (o Node deixaria um
//! surrogate solto).

/// Comprimento em unidades UTF-16 (`String.prototype.length`).
pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Corta em no máximo `max_units` unidades UTF-16 (`String.prototype.slice`).
pub fn slice_utf16(text: &str, max_units: usize) -> String {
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

/// `true` para os caracteres que o `\s` do JavaScript casa.
pub fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        '\t' | '\n' | '\u{0b}' | '\u{0c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// Troca cada sequência de espaços do JS por um único espaço (`\s+` → `' '`).
pub fn collapse_whitespace(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut in_space = false;
    for character in text.chars() {
        if is_js_whitespace(character) {
            if !in_space {
                output.push(' ');
                in_space = true;
            }
        } else {
            output.push(character);
            in_space = false;
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corta_por_unidades_utf16_sem_partir_par() {
        assert_eq!(utf16_len("abc"), 3);
        assert_eq!(utf16_len("😀"), 2);
        assert_eq!(slice_utf16("abc", 2), "ab");
        assert_eq!(slice_utf16("😀x", 2), "😀");
        // 1 unidade pedida cairia no meio do par: descarta o par inteiro.
        assert_eq!(slice_utf16("😀x", 1), "");
        assert_eq!(slice_utf16("😀x", 3), "😀x");
        assert_eq!(slice_utf16("abc", 10), "abc");
    }

    #[test]
    fn colapsa_espacos_como_o_js() {
        assert_eq!(collapse_whitespace("  a\t\n b  "), " a b ");
        assert_eq!(collapse_whitespace("a\u{a0}b"), "a b");
        assert_eq!(collapse_whitespace("sem"), "sem");
    }
}
