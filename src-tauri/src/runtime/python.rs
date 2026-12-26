//! Resolução do runtime Python empacotado no instalador (ADR-007).
//!
//! O instalador inclui um Python standalone 3.12 em `resource_dir()/python`
//! (gerado por `scripts/desktop/prepare-sidecar.mjs`; o binário nunca é
//! versionado). Em produção o shell injeta `CALMON_PYTHON_HOME` no processo
//! Node **somente** quando o usuário não definiu `CALMON_PYTHON_HOME` nem
//! `PYTHON_BIN`: a precedência do ADR-007 continua valendo, com o env do
//! usuário na frente. O supervisor Node segue com os próprios fallbacks
//! (`.venv` do `appRoot` e `PATH`).
//!
//! Nada aqui inicia processos nem instala dependências: apenas decide qual
//! runtime usar e quais variáveis precisam ser injetadas.

use std::path::{Path, PathBuf};

/// Prefixo/venv do usuário (precedência máxima).
pub const PYTHON_HOME_ENV: &str = "CALMON_PYTHON_HOME";
/// Binário explícito do usuário (segunda precedência).
pub const PYTHON_BIN_ENV: &str = "PYTHON_BIN";
/// Subdiretório de `resource_dir()` com o runtime empacotado.
pub const BUNDLED_PYTHON_DIR: &str = "python";

/// De onde veio o runtime Python resolvido.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PythonSource {
    /// `CALMON_PYTHON_HOME` definido pelo usuário.
    UserHome,
    /// `PYTHON_BIN` definido pelo usuário.
    UserBin,
    /// Runtime embutido no instalador (`resource_dir()/python`).
    Bundled,
    /// Nada resolvido: o Node tenta `.venv` e `PATH` por conta própria.
    None,
}

/// Resultado da resolução (sem efeitos colaterais).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PythonRuntime {
    pub source: PythonSource,
    /// Prefixo Python (só para `UserHome` e `Bundled`).
    pub home: Option<PathBuf>,
    /// Interpretador encontrado/declarado, quando conhecido.
    pub binary: Option<PathBuf>,
}

impl PythonRuntime {
    /// Variáveis que o shell precisa **injetar** no Node.
    ///
    /// Vazio quando o usuário já decidiu (o env herdado é preservado) ou
    /// quando não há runtime empacotado: nunca sobrescrevemos o env do
    /// usuário nem inventamos `PYTHON_BIN`.
    pub fn env_pairs(&self) -> Vec<(String, String)> {
        match (self.source, self.home.as_deref()) {
            (PythonSource::Bundled, Some(home)) => vec![(
                PYTHON_HOME_ENV.to_string(),
                home.to_string_lossy().into_owned(),
            )],
            _ => Vec::new(),
        }
    }

    pub fn is_bundled(&self) -> bool {
        self.source == PythonSource::Bundled
    }
}

fn non_empty(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|value| !value.is_empty())
}

/// Executáveis candidatos dentro de um prefixo Python, na mesma ordem do
/// supervisor Node (`pythonExecutableCandidates`): layout de venv
/// (`Scripts`/`bin`) primeiro, depois a raiz do prefixo (layout do
/// python-build-standalone).
pub fn interpreter_candidates(home: &Path, windows: bool) -> Vec<PathBuf> {
    if windows {
        vec![
            home.join("Scripts").join("python.exe"),
            home.join("python.exe"),
        ]
    } else {
        vec![
            home.join("bin").join("python3"),
            home.join("bin").join("python"),
        ]
    }
}

/// `resource_dir()/python` quando o diretório contém um interpretador.
pub fn bundled_python_home(resource_dir: &Path) -> Option<PathBuf> {
    let home = resource_dir.join(BUNDLED_PYTHON_DIR);
    let found = interpreter_candidates(&home, cfg!(windows))
        .into_iter()
        .any(|candidate| candidate.is_file());
    found.then_some(home)
}

/// Resolve a fonte do runtime com um predicado de existência injetável
/// (fake de filesystem nos testes).
///
/// Precedência (ADR-007): `CALMON_PYTHON_HOME` do usuário → `PYTHON_BIN` do
/// usuário → runtime empacotado → nada (o Node tenta `.venv` e `PATH`).
/// Valores vazios ou só com espaços contam como ausentes.
pub fn resolve_with(
    env_home: Option<&str>,
    env_bin: Option<&str>,
    bundled_home: Option<&Path>,
    windows: bool,
    exists: impl Fn(&Path) -> bool,
) -> PythonRuntime {
    if let Some(raw) = non_empty(env_home) {
        let home = PathBuf::from(raw);
        let binary = interpreter_candidates(&home, windows)
            .into_iter()
            .find(|candidate| exists(candidate));
        return PythonRuntime {
            source: PythonSource::UserHome,
            home: Some(home),
            binary,
        };
    }
    if let Some(raw) = non_empty(env_bin) {
        return PythonRuntime {
            source: PythonSource::UserBin,
            home: None,
            binary: Some(PathBuf::from(raw)),
        };
    }
    if let Some(home) = bundled_home {
        let binary = interpreter_candidates(home, windows)
            .into_iter()
            .find(|candidate| exists(candidate));
        return PythonRuntime {
            source: PythonSource::Bundled,
            home: Some(home.to_path_buf()),
            binary,
        };
    }
    PythonRuntime {
        source: PythonSource::None,
        home: None,
        binary: None,
    }
}

/// Variante de produção: usa o filesystem real.
pub fn resolve(
    env_home: Option<&str>,
    env_bin: Option<&str>,
    bundled_home: Option<&Path>,
) -> PythonRuntime {
    resolve_with(env_home, env_bin, bundled_home, cfg!(windows), |path| {
        path.is_file()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn windows_home() -> PathBuf {
        PathBuf::from(r"C:\bundle\python")
    }

    /// Fake de filesystem: só o interpretador na raiz do prefixo existe.
    fn only_root_interpreter(candidate: &Path) -> bool {
        candidate.ends_with("python.exe") || candidate.ends_with("python3")
    }

    #[test]
    fn bundled_runtime_is_used_when_no_user_env_is_set() {
        let home = windows_home();
        let runtime = resolve_with(None, None, Some(&home), true, only_root_interpreter);
        assert_eq!(runtime.source, PythonSource::Bundled);
        assert!(runtime.is_bundled());
        assert_eq!(runtime.home.as_deref(), Some(home.as_path()));
        assert_eq!(
            runtime.env_pairs(),
            vec![(
                PYTHON_HOME_ENV.to_string(),
                home.to_string_lossy().into_owned()
            )]
        );
    }

    #[test]
    fn absent_bundled_runtime_injects_nothing() {
        let runtime = resolve_with(None, None, None, true, |_| false);
        assert_eq!(runtime.source, PythonSource::None);
        assert!(runtime.env_pairs().is_empty());
    }

    #[test]
    fn user_home_wins_and_is_never_overwritten() {
        let bundled = windows_home();
        let runtime = resolve_with(
            Some(r"C:\Users\me\AppData\Local\Calmon Studio\python"),
            None,
            Some(&bundled),
            true,
            only_root_interpreter,
        );
        assert_eq!(runtime.source, PythonSource::UserHome);
        // O env do usuário é herdado pelo filho: nada é injetado.
        assert!(runtime.env_pairs().is_empty());
    }

    #[test]
    fn user_bin_wins_over_bundled_without_injecting_home() {
        let bundled = windows_home();
        let runtime = resolve_with(
            None,
            Some("python"),
            Some(&bundled),
            true,
            only_root_interpreter,
        );
        assert_eq!(runtime.source, PythonSource::UserBin);
        assert_eq!(runtime.binary.as_deref(), Some(Path::new("python")));
        assert!(runtime.env_pairs().is_empty());
    }

    #[test]
    fn blank_user_values_count_as_absent() {
        let home = windows_home();
        let runtime = resolve_with(
            Some("  "),
            Some(""),
            Some(&home),
            true,
            only_root_interpreter,
        );
        assert_eq!(runtime.source, PythonSource::Bundled);
    }

    #[test]
    fn venv_layout_is_preferred_over_prefix_root() {
        let home = windows_home();
        let runtime = resolve_with(None, None, Some(&home), true, |_| true);
        assert_eq!(
            runtime.binary,
            Some(home.join("Scripts").join("python.exe"))
        );

        let runtime = resolve_with(None, None, Some(&home), false, |_| true);
        assert_eq!(runtime.binary, Some(home.join("bin").join("python3")));
    }

    #[test]
    fn bundled_home_requires_an_interpreter_on_disk() {
        let dir = std::env::temp_dir().join(format!(
            "calmon-python-resolve-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let python_dir = dir.join(BUNDLED_PYTHON_DIR);
        std::fs::create_dir_all(&python_dir).unwrap();
        assert_eq!(bundled_python_home(&dir), None);

        let interpreter = if cfg!(windows) {
            python_dir.join("python.exe")
        } else {
            python_dir.join("bin").join("python3")
        };
        std::fs::create_dir_all(interpreter.parent().unwrap()).unwrap();
        std::fs::write(&interpreter, b"fake").unwrap();
        assert_eq!(bundled_python_home(&dir), Some(python_dir));

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_resource_dir_resolves_to_nothing() {
        let bundled = None::<&Path>;
        let runtime = resolve(None, None, bundled);
        assert_eq!(runtime.source, PythonSource::None);
        assert!(runtime.env_pairs().is_empty());
    }
}
