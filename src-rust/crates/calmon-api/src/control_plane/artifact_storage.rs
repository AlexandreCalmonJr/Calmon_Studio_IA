//! Object storage local confinado dos artefatos de run.
//!
//! Porte de `LocalConfinedStorageAdapter` e das funções de chave/caminho de
//! `server/infra/storageAdapter.ts`: mesma sanitização de segmento, mesma chave
//! `{user}/{run}/{base36 ms}_{arquivo}`, mesma defesa contra escape do
//! diretório-base e mesmo recibo (`driver`, `storageKey`, `sizeBytes`,
//! `sha256`, `mimeType`). O adaptador S3/MinIO/GCS fica para a fatia de rede;
//! aqui só existe o disco local confinado (`local_confined`), que é o default
//! do Node quando não há provedor de objeto configurado.
//!
//! # Diferenças declaradas
//!
//! - `slice(0, 72)` do JS corta unidades UTF-16; como o segmento sanitizado só
//!   tem ASCII (`[a-zA-Z0-9._-]`), o corte por `char` coincide.
//! - `path.resolve` do Node é reproduzido por normalização lexical dos
//!   componentes (o caminho pode não existir ainda); caminho absoluto na chave
//!   relativa é rejeitado, como o `startsWith(base + sep)` do Node faria fora
//!   da base.

use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use calmon_storage::StorageError;
use sha2::{Digest, Sha256};

/// Corte de cada segmento da chave (`slice(0, 72)`).
pub const SEGMENT_MAX: usize = 72;

/// Recibo de `putObject` (`StoredObjectReceipt`, só o que é persistido).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredObjectReceipt {
    /// Driver usado (`local_confined`).
    pub driver: String,
    /// Chave relativa gravada no banco.
    pub storage_key: String,
    /// Tamanho em bytes.
    pub size_bytes: u64,
    /// SHA-256 hexadecimal do conteúdo.
    pub sha256: String,
    /// MIME efetivo (default `application/octet-stream`).
    pub mime_type: String,
}

/// Disco local confinado em `base_dir` (equivalente ao `artifactsDir`).
#[derive(Debug, Clone)]
pub struct LocalConfinedStorage {
    base_dir: PathBuf,
}

impl LocalConfinedStorage {
    /// Cria o diretório-base (como o construtor do Node) e resolve o caminho.
    pub fn new(base_dir: impl Into<PathBuf>) -> Result<Self, StorageError> {
        let base_dir = base_dir.into();
        std::fs::create_dir_all(&base_dir).map_err(|source| StorageError::Io {
            path: base_dir.clone(),
            source,
        })?;
        Ok(Self { base_dir })
    }

    /// Diretório-base absoluto dos artefatos.
    pub fn base_dir(&self) -> &Path {
        &self.base_dir
    }

    /// Rótulo do driver (`local_confined`).
    pub fn driver(&self) -> &'static str {
        "local_confined"
    }

    /// `putObject`: grava o conteúdo e devolve o recibo com SHA-256.
    pub fn put_object(
        &self,
        user_id: &str,
        run_id: &str,
        filename: &str,
        content: &[u8],
        mime_type: &str,
    ) -> Result<StoredObjectReceipt, StorageError> {
        let user_seg = sanitize_segment(user_id, "user");
        let run_seg = sanitize_segment(run_id, "run");
        let file_seg = sanitize_segment(filename, "artifact.txt");
        let storage_key = format!("{user_seg}/{run_seg}/{}_{file_seg}", base36_now());
        let full_path = resolve_safe_storage_path(&self.base_dir, &storage_key)?;
        if let Some(parent) = full_path.parent() {
            std::fs::create_dir_all(parent).map_err(|source| StorageError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }

        let sha256 = sha256_hex(content);
        std::fs::write(&full_path, content).map_err(|source| StorageError::Io {
            path: full_path.clone(),
            source,
        })?;

        Ok(StoredObjectReceipt {
            driver: self.driver().to_owned(),
            storage_key,
            size_bytes: content.len() as u64,
            sha256,
            mime_type: if mime_type.is_empty() {
                "application/octet-stream".to_owned()
            } else {
                mime_type.to_owned()
            },
        })
    }

    /// `getObject`: `None` quando o objeto não existe.
    pub fn get_object(&self, storage_key: &str) -> Result<Option<Vec<u8>>, StorageError> {
        let full_path = resolve_safe_storage_path(&self.base_dir, storage_key)?;
        if !full_path.exists() {
            return Ok(None);
        }
        std::fs::read(&full_path)
            .map(Some)
            .map_err(|source| StorageError::Io {
                path: full_path,
                source,
            })
    }

    /// `deleteObject`: `true` quando removeu algo.
    pub fn delete_object(&self, storage_key: &str) -> Result<bool, StorageError> {
        let full_path = resolve_safe_storage_path(&self.base_dir, storage_key)?;
        if !full_path.exists() {
            return Ok(false);
        }
        std::fs::remove_file(&full_path).map_err(|source| StorageError::Io {
            path: full_path,
            source,
        })?;
        Ok(true)
    }
}

/// `sanitizeSegment(raw, fallback)` do `storageAdapter.ts`.
///
/// Troca `[^a-zA-Z0-9._-]` por `_`, colapsa `.{2,}` em `_`, remove `[._-]`
/// iniciais, corta em 72 e cai no fallback quando vazio.
pub fn sanitize_segment(raw: &str, fallback: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut pending_dots = 0_usize;
    for character in raw.chars() {
        if character == '.' {
            pending_dots += 1;
            continue;
        }
        if pending_dots > 0 {
            if pending_dots >= 2 {
                cleaned.push('_');
            } else {
                cleaned.push('.');
            }
            pending_dots = 0;
        }
        if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
            cleaned.push(character);
        } else {
            cleaned.push('_');
        }
    }
    if pending_dots >= 2 {
        cleaned.push('_');
    } else if pending_dots == 1 {
        cleaned.push('.');
    }

    let trimmed = cleaned.trim_start_matches(['.', '_', '-']);
    let sliced: String = trimmed.chars().take(SEGMENT_MAX).collect();
    if sliced.is_empty() {
        fallback.to_owned()
    } else {
        sliced
    }
}

/// `resolveSafeStoragePath(baseDir, relativeKey)` do `storageAdapter.ts`.
///
/// Rejeita chave vazia ou com NUL e qualquer caminho que escape da base
/// (inclusive absoluto ou com `..` acima da raiz).
pub fn resolve_safe_storage_path(
    base_dir: &Path,
    relative_key: &str,
) -> Result<PathBuf, StorageError> {
    if relative_key.is_empty() || relative_key.contains('\0') {
        return Err(invalid_key("Chave de armazenamento inválida."));
    }
    let normalized_base = normalize_lexical(base_dir).ok_or_else(|| {
        invalid_key(format!(
            "Diretório de artefatos inválido: {}",
            base_dir.display()
        ))
    })?;

    let key_path = Path::new(relative_key);
    let joined = normalized_base.join(key_path);
    let candidate = normalize_lexical(&joined).ok_or_else(|| {
        invalid_key(
            "Acesso bloqueado: tentativa de escape fora do diretório de artefatos.".to_owned(),
        )
    })?;
    if !candidate.starts_with(&normalized_base) || candidate == normalized_base {
        return Err(invalid_key(
            "Acesso bloqueado: tentativa de escape fora do diretório de artefatos.".to_owned(),
        ));
    }
    Ok(candidate)
}

fn invalid_key(detail: impl Into<String>) -> StorageError {
    StorageError::Io {
        path: PathBuf::from(detail.into()),
        source: std::io::Error::new(std::io::ErrorKind::InvalidInput, "chave inválida"),
    }
}

/// Normaliza o caminho lexicalmente (`path.resolve` sem tocar no disco).
///
/// `None` quando a normalização tenta subir acima da raiz do caminho.
fn normalize_lexical(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => out.push(std::path::MAIN_SEPARATOR.to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return None;
                }
            }
            Component::Normal(part) => out.push(part),
        }
    }
    Some(out)
}

/// `sha256Hex(data)` do Node (hexadecimal minúsculo).
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// `Date.now().toString(36)`.
pub fn base36_now() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    base36(millis)
}

fn base36(mut value: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segmento_sanitiza_como_o_node() {
        assert_eq!(sanitize_segment("ana", "user"), "ana");
        assert_eq!(sanitize_segment("../../etc/passwd", "user"), "etc_passwd");
        assert_eq!(sanitize_segment("..", "user"), "user");
        assert_eq!(sanitize_segment(".hidden", "user"), "hidden");
        assert_eq!(sanitize_segment("--a..b", "user"), "a_b");
        assert_eq!(sanitize_segment("a b", "user"), "a_b");
        assert_eq!(sanitize_segment("", "fallback"), "fallback");
        // `é` vira `_` e o `_` inicial é removido: cai no fallback.
        assert_eq!(sanitize_segment("é", "user"), "user");
        let long = "a".repeat(100);
        assert_eq!(sanitize_segment(&long, "user").len(), SEGMENT_MAX);
    }

    #[test]
    fn caminho_seguro_bloqueia_escape() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        assert!(resolve_safe_storage_path(base, "../fora.txt").is_err());
        assert!(resolve_safe_storage_path(base, "a/../../fora.txt").is_err());
        assert!(resolve_safe_storage_path(base, "a\0b").is_err());
        assert!(resolve_safe_storage_path(base, "").is_err());
        let ok = resolve_safe_storage_path(base, "ana/run_1/abc.txt").unwrap();
        assert!(ok.starts_with(base));
        assert!(ok.ends_with("abc.txt"));
    }

    #[test]
    fn grava_le_e_apaga_com_sha256() {
        let dir = tempfile::tempdir().unwrap();
        let storage = LocalConfinedStorage::new(dir.path().join("artifacts")).unwrap();
        let receipt = storage
            .put_object(
                "ana",
                "run_1",
                "relatório final.md",
                b"# titulo",
                "text/markdown",
            )
            .unwrap();
        assert_eq!(receipt.driver, "local_confined");
        assert!(receipt.storage_key.starts_with("ana/run_1/"));
        assert!(receipt.storage_key.ends_with("_relat_rio_final.md"));
        assert_eq!(receipt.size_bytes, 8);
        assert_eq!(
            receipt.sha256,
            "d6309179ba19d6f8c0e88c2afc93885c812605a15bd4a52e1e03cdaebe1a8d88"
        );
        assert_eq!(receipt.mime_type, "text/markdown");

        let content = storage.get_object(&receipt.storage_key).unwrap();
        assert_eq!(content.as_deref(), Some(b"# titulo".as_slice()));
        assert!(storage
            .get_object("ana/run_1/nao_existe.txt")
            .unwrap()
            .is_none());

        assert!(storage.delete_object(&receipt.storage_key).unwrap());
        assert!(!storage.delete_object(&receipt.storage_key).unwrap());
    }

    #[test]
    fn sha256_e_o_hex_do_node() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn base36_confere_com_o_js() {
        assert_eq!(base36(0), "0");
        assert_eq!(base36(35), "z");
        assert_eq!(base36(36), "10");
        assert_eq!(base36(1_700_000_000_000), "loyw3v28");
    }
}
