use crate::StorageError;

/// Parâmetro vinculado a uma query read-only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Param {
    Text(String),
    Int(i64),
    Null,
}

impl From<&str> for Param {
    fn from(value: &str) -> Self {
        Self::Text(value.to_owned())
    }
}

impl From<String> for Param {
    fn from(value: String) -> Self {
        Self::Text(value)
    }
}

impl From<i64> for Param {
    fn from(value: i64) -> Self {
        Self::Int(value)
    }
}

/// Palavras que nunca podem aparecer em uma query do lado Rust, mesmo dentro
/// de um `SELECT` (por exemplo, um CTE que tenta escrever).
const FORBIDDEN_KEYWORDS: &[&str] = &[
    "INSERT",
    "UPDATE",
    "DELETE",
    "PRAGMA",
    "ATTACH",
    "DETACH",
    "CREATE",
    "DROP",
    "ALTER",
    "REPLACE",
    "VACUUM",
    "REINDEX",
    "ANALYZE",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "SAVEPOINT",
    "RELEASE",
];

/// Valida que `sql` é uma única instrução `SELECT` sem palavras de escrita.
///
/// É a primeira camada da garantia "somente leitura"; a segunda é a conexão
/// SQLite aberta com `read_only(true)` + `query_only`.
pub fn validate_read_query(sql: &str) -> Result<(), StorageError> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(reject("<vazia>"));
    }

    let statement = trimmed.trim_end_matches(';').trim_end();
    if statement.contains(';') {
        return Err(reject("múltiplas instruções"));
    }

    let first = statement.split_whitespace().next().unwrap_or("");
    if !first.eq_ignore_ascii_case("SELECT") {
        return Err(reject(&first.to_ascii_uppercase()));
    }

    let upper = statement.to_ascii_uppercase();
    if let Some(keyword) = FORBIDDEN_KEYWORDS
        .iter()
        .find(|keyword| contains_word(&upper, keyword))
    {
        return Err(reject(keyword));
    }

    Ok(())
}

fn reject(keyword: &str) -> StorageError {
    StorageError::WriteQueryRejected {
        keyword: keyword.to_owned(),
    }
}

fn contains_word(haystack: &str, needle: &str) -> bool {
    haystack.match_indices(needle).any(|(index, _)| {
        let before = haystack[..index].chars().next_back();
        let after = haystack[index + needle.len()..].chars().next();
        !is_word_char(before) && !is_word_char(after)
    })
}

fn is_word_char(value: Option<char>) -> bool {
    value
        .map(|c| c.is_ascii_alphanumeric() || c == '_')
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::validate_read_query;
    use crate::StorageError;

    #[test]
    fn aceita_select_com_parametros_e_tabela_parecida_com_palavra_proibida() {
        assert!(validate_read_query(
            "SELECT session_id FROM auth_sessions WHERE expires_at > ?1 LIMIT 1"
        )
        .is_ok());
        // `pragma_table_info` não é a palavra PRAGMA isolada.
        assert!(validate_read_query("SELECT * FROM pragma_table_info('auth_users')").is_ok());
        assert!(validate_read_query("  select 1;  ").is_ok());
    }

    #[test]
    fn rejeita_insert_update_delete() {
        for sql in [
            "INSERT INTO auth_users (username) VALUES ('x')",
            "UPDATE auth_sessions SET expires_at = 0",
            "DELETE FROM auth_sessions",
        ] {
            assert!(
                matches!(
                    validate_read_query(sql),
                    Err(StorageError::WriteQueryRejected { .. })
                ),
                "{sql}"
            );
        }
    }

    #[test]
    fn rejeita_pragma_attach_e_ddl() {
        for sql in [
            "PRAGMA journal_mode = DELETE",
            "ATTACH DATABASE 'outro.db' AS outro",
            "CREATE TABLE x (id INTEGER)",
            "DROP TABLE auth_users",
        ] {
            assert!(
                matches!(
                    validate_read_query(sql),
                    Err(StorageError::WriteQueryRejected { .. })
                ),
                "{sql}"
            );
        }
    }

    #[test]
    fn rejeita_instrucoes_empilhadas() {
        assert!(matches!(
            validate_read_query("SELECT 1; DELETE FROM auth_sessions"),
            Err(StorageError::WriteQueryRejected { .. })
        ));
    }

    #[test]
    fn rejeita_query_vazia() {
        assert!(matches!(
            validate_read_query("   "),
            Err(StorageError::WriteQueryRejected { .. })
        ));
    }
}
