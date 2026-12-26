//! Guarda de caminhos recebidos do frontend.
//!
//! Regras (todas verificadas antes de qualquer spawn/abertura):
//! - absoluto, não vazio, sem NUL e sem componente `..`;
//! - precisa existir;
//! - o caminho canônico não pode escapar do pai canônico (symlink/junction no
//!   último componente é recusado);
//! - precisa estar dentro de uma das raízes permitidas (também canônicas).
//!
//! `canonicalize` resolve symlinks/junctions em qualquer componente, então um
//! link intermediário que aponte para fora simplesmente deixa de casar com as
//! raízes permitidas.

use std::path::{Component, Path, PathBuf};

#[cfg(windows)]
use std::path::Prefix;

/// Motivo tipado da recusa de um caminho.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathError {
    Empty,
    ContainsNul,
    NotAbsolute,
    Traversal,
    UnsupportedPrefix,
    NotFound,
    OutsideAllowedRoots,
    SymlinkEscape,
    NoAllowedRoots,
    NotAFile,
}

impl PathError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Empty => "path_empty",
            Self::ContainsNul => "path_contains_nul",
            Self::NotAbsolute => "path_not_absolute",
            Self::Traversal => "path_traversal",
            Self::UnsupportedPrefix => "path_prefix_unsupported",
            Self::NotFound => "path_not_found",
            Self::OutsideAllowedRoots => "path_outside_allowed_roots",
            Self::SymlinkEscape => "path_symlink_escape",
            Self::NoAllowedRoots => "path_no_allowed_roots",
            Self::NotAFile => "path_not_a_file",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Empty => "Caminho vazio.",
            Self::ContainsNul => "Caminho contém byte NUL.",
            Self::NotAbsolute => "Caminho precisa ser absoluto.",
            Self::Traversal => "Caminho bloqueado por proteção contra path traversal.",
            Self::UnsupportedPrefix => "Prefixo de caminho não suportado (dispositivo/verbatim).",
            Self::NotFound => "Caminho não existe ou não pôde ser resolvido.",
            Self::OutsideAllowedRoots => "Caminho fora das raízes permitidas.",
            Self::SymlinkEscape => "Caminho aponta para fora via symlink/junction.",
            Self::NoAllowedRoots => "Nenhuma raiz permitida disponível.",
            Self::NotAFile => "Caminho não é um arquivo regular.",
        }
    }
}

impl std::fmt::Display for PathError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for PathError {}

/// Conjunto imutável de raízes permitidas (já canônicas).
#[derive(Debug, Clone, Default)]
pub struct PathGuard {
    roots: Vec<PathBuf>,
}

impl PathGuard {
    /// Canonicaliza as raízes existentes; raízes inexistentes são ignoradas.
    pub fn new<I>(roots: I) -> Self
    where
        I: IntoIterator<Item = PathBuf>,
    {
        let mut canonical = Vec::new();
        for root in roots {
            if let Ok(resolved) = std::fs::canonicalize(&root) {
                if resolved.is_dir() && !canonical.contains(&resolved) {
                    canonical.push(resolved);
                }
            }
        }
        Self { roots: canonical }
    }

    #[cfg(test)]
    pub fn roots(&self) -> &[PathBuf] {
        &self.roots
    }

    /// Valida um caminho existente (arquivo ou diretório) e o devolve canônico.
    pub fn validate(&self, raw: &str) -> Result<PathBuf, PathError> {
        if self.roots.is_empty() {
            return Err(PathError::NoAllowedRoots);
        }

        let raw = raw.trim();
        if raw.is_empty() {
            return Err(PathError::Empty);
        }
        if raw.contains('\0') {
            return Err(PathError::ContainsNul);
        }

        let path = Path::new(raw);
        if !path.is_absolute() {
            return Err(PathError::NotAbsolute);
        }

        // Normalização lexical: `..` é recusado em vez de resolvido.
        let mut normalized = PathBuf::new();
        for component in path.components() {
            match component {
                Component::ParentDir => return Err(PathError::Traversal),
                Component::CurDir => {}
                Component::Prefix(prefix) => {
                    #[cfg(windows)]
                    {
                        match prefix.kind() {
                            Prefix::Disk(_) | Prefix::UNC(_, _) => {
                                normalized.push(prefix.as_os_str())
                            }
                            _ => return Err(PathError::UnsupportedPrefix),
                        }
                    }
                    #[cfg(not(windows))]
                    {
                        let _ = prefix;
                        return Err(PathError::UnsupportedPrefix);
                    }
                }
                Component::RootDir | Component::Normal(_) => normalized.push(component.as_os_str()),
            }
        }

        let resolved = std::fs::canonicalize(&normalized).map_err(|_| PathError::NotFound)?;
        let parent = normalized.parent().ok_or(PathError::NotAbsolute)?;
        let parent_resolved = std::fs::canonicalize(parent).map_err(|_| PathError::NotFound)?;
        let file_name = normalized.file_name().ok_or(PathError::NotAbsolute)?;

        // O último componente não pode ser um link: o canônico tem que ser
        // exatamente pai-canônico + nome informado.
        if resolved != parent_resolved.join(file_name) {
            return Err(PathError::SymlinkEscape);
        }

        if !self.roots.iter().any(|root| resolved.starts_with(root)) {
            return Err(PathError::OutsideAllowedRoots);
        }

        Ok(resolved)
    }

    /// Igual a [`Self::validate`], mas exige um arquivo regular.
    pub fn validate_file(&self, raw: &str) -> Result<PathBuf, PathError> {
        let path = self.validate(raw)?;
        if !path.is_file() {
            return Err(PathError::NotAFile);
        }
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempTree {
        root: PathBuf,
    }

    impl TempTree {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir()
                .join(format!("calmon-path-guard-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("allowed")).unwrap();
            fs::create_dir_all(root.join("outside")).unwrap();
            Self { root }
        }

        fn allowed(&self) -> PathBuf {
            self.root.join("allowed")
        }

        fn outside(&self) -> PathBuf {
            self.root.join("outside")
        }
    }

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn guard_for(tree: &TempTree) -> PathGuard {
        PathGuard::new([tree.allowed()])
    }

    #[test]
    fn accepts_existing_file_inside_root() {
        let tree = TempTree::new("accept");
        let file = tree.allowed().join("a.txt");
        fs::write(&file, b"ok").unwrap();

        let guard = guard_for(&tree);
        let resolved = guard.validate(&file.to_string_lossy()).unwrap();
        assert_eq!(resolved, fs::canonicalize(&file).unwrap());
        assert_eq!(
            guard.validate_file(&file.to_string_lossy()).unwrap(),
            resolved
        );
    }

    #[test]
    fn rejects_empty_relative_nul_and_traversal() {
        let tree = TempTree::new("lexical");
        let guard = guard_for(&tree);

        assert_eq!(guard.validate("   "), Err(PathError::Empty));
        assert_eq!(guard.validate("relative.txt"), Err(PathError::NotAbsolute));
        assert_eq!(
            guard.validate(&format!("{}\0x", tree.allowed().display())),
            Err(PathError::ContainsNul)
        );
        let traversal = tree.allowed().join("..").join("outside");
        assert_eq!(
            guard.validate(&traversal.to_string_lossy()),
            Err(PathError::Traversal)
        );
    }

    #[test]
    fn rejects_missing_paths() {
        let tree = TempTree::new("missing");
        let guard = guard_for(&tree);
        assert_eq!(
            guard.validate(&tree.allowed().join("nope.txt").to_string_lossy()),
            Err(PathError::NotFound)
        );
    }

    #[test]
    fn rejects_paths_outside_allowed_roots() {
        let tree = TempTree::new("outside");
        let file = tree.outside().join("b.txt");
        fs::write(&file, b"no").unwrap();

        assert_eq!(
            guard_for(&tree).validate(&file.to_string_lossy()),
            Err(PathError::OutsideAllowedRoots)
        );
    }

    #[test]
    fn rejects_when_no_roots_exist() {
        let guard = PathGuard::new([PathBuf::from("definitely-missing-root")]);
        assert!(guard.roots().is_empty());
        assert_eq!(guard.validate("C:/Windows"), Err(PathError::NoAllowedRoots));
    }

    #[test]
    fn validate_file_rejects_directories() {
        let tree = TempTree::new("dir");
        assert_eq!(
            guard_for(&tree).validate_file(&tree.allowed().to_string_lossy()),
            Err(PathError::NotAFile)
        );
    }

    #[test]
    fn rejects_symlink_escaping_the_root() {
        let tree = TempTree::new("symlink");
        let target = tree.outside().join("secret.txt");
        fs::write(&target, b"secret").unwrap();
        let link = tree.allowed().join("link.txt");

        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_file(&target, &link).is_ok();
        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(&target, &link).is_ok();
        #[cfg(not(any(windows, unix)))]
        let created = false;

        // Sem privilégio de symlink (Windows comum), o caso não se aplica.
        if !created {
            return;
        }

        assert_eq!(
            guard_for(&tree).validate(&link.to_string_lossy()),
            Err(PathError::SymlinkEscape)
        );
    }

    #[cfg(windows)]
    #[test]
    fn rejects_verbatim_device_prefixes() {
        let tree = TempTree::new("prefix");
        let file = tree.allowed().join("c.txt");
        fs::write(&file, b"x").unwrap();
        let verbatim = format!(r"\\?\{}", file.display());
        assert_eq!(
            guard_for(&tree).validate(&verbatim),
            Err(PathError::UnsupportedPrefix)
        );
    }
}
