//! Política do updater assinado (Fase 8), sem I/O.
//!
//! - Configuração: lê `plugins.updater` (`pubkey`/`endpoints`) e decide se o
//!   updater está habilitado. Sem chave pública, ele fica **desligado** em
//!   runtime (nada de panic): o app abre normalmente e apenas loga o motivo.
//! - Versões: parsing tolerante ao prefixo `v` e decisão "só atualiza se for
//!   mais novo" (nunca downgrade).
//! - Manifest: valida o `latest.json` (formato estático por `platforms`) ou o
//!   formato dinâmico (`url`/`signature` no topo) antes de baixar qualquer byte.
//!
//! Tudo aqui é puro e testável; quem fala com a rede/instalador é o comando em
//! `commands::updater`.

use std::collections::BTreeMap;
use std::fmt;

use semver::Version;
use serde::Deserialize;

/// Chave do plugin em `tauri.conf.json` (`plugins.updater`).
pub const UPDATER_PLUGIN_CONFIG_KEY: &str = "updater";

/// Chave usada no manifest para o artefato do formato dinâmico.
pub const DYNAMIC_TARGET: &str = "<dynamic>";

/// Limite de caracteres das notas de versão exibidas no diálogo de consentimento.
pub const MAX_NOTES_CHARS: usize = 800;

/// Recorte relevante da configuração `plugins.updater`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdaterSettings {
    pub pubkey: String,
    pub endpoints: Vec<String>,
}

impl UpdaterSettings {
    /// Extrai `pubkey`/`endpoints` do JSON do plugin (tolerante a ausência).
    pub fn from_plugin_config(config: Option<&serde_json::Value>) -> Self {
        let Some(config) = config else {
            return Self::default();
        };
        let pubkey = config
            .get("pubkey")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        let endpoints = config
            .get("endpoints")
            .and_then(serde_json::Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|endpoint| !endpoint.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        Self { pubkey, endpoints }
    }

    /// Habilitado apenas com chave pública real **e** ao menos um endpoint.
    ///
    /// A chave vazia é o placeholder versionado: mantém o updater desligado
    /// até alguém configurar a pública gerada por `tauri signer generate`.
    pub fn is_enabled(&self) -> bool {
        !self.pubkey.is_empty() && !self.endpoints.is_empty()
    }
}

/// Falha ao interpretar uma versão.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VersionError {
    Empty,
    Invalid { raw: String },
}

impl fmt::Display for VersionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("versão vazia"),
            Self::Invalid { raw } => write!(f, "versão inválida: '{raw}'"),
        }
    }
}

impl std::error::Error for VersionError {}

/// Aceita `1.2.3`, `v1.2.3`, espaços e pré-release do semver (`1.0.0-beta.1`).
pub fn parse_version(raw: &str) -> Result<Version, VersionError> {
    let trimmed = raw.trim();
    let normalized = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    if normalized.is_empty() {
        return Err(VersionError::Empty);
    }
    Version::parse(normalized).map_err(|_| VersionError::Invalid {
        raw: trimmed.to_string(),
    })
}

/// Resultado da comparação entre a versão local e a anunciada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateDecision {
    Available,
    UpToDate,
}

/// Só oferece atualização quando a anunciada é estritamente maior.
pub fn decide_update(current: &Version, latest: &Version) -> UpdateDecision {
    if latest > current {
        UpdateDecision::Available
    } else {
        UpdateDecision::UpToDate
    }
}

/// Artefato de uma plataforma no manifest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateArtifact {
    pub signature: String,
    pub url: String,
}

/// Manifest validado (`latest.json` estático ou resposta dinâmica).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateManifest {
    pub version: Version,
    pub notes: Option<String>,
    pub artifacts: BTreeMap<String, UpdateArtifact>,
}

/// Manifest inválido: nunca seguimos para download com dados incompletos.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestError {
    InvalidJson,
    MissingVersion,
    InvalidVersion(VersionError),
    NoArtifacts,
    IncompleteArtifact { target: String },
}

impl fmt::Display for ManifestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidJson => f.write_str("JSON inválido"),
            Self::MissingVersion => f.write_str("campo 'version' ausente"),
            Self::InvalidVersion(err) => write!(f, "{err}"),
            Self::NoArtifacts => f.write_str("nenhum artefato para a plataforma atual"),
            Self::IncompleteArtifact { target } => {
                write!(f, "artefato '{target}' sem url ou assinatura")
            }
        }
    }
}

impl std::error::Error for ManifestError {}

#[derive(Debug, Deserialize)]
struct RawManifest {
    version: Option<String>,
    notes: Option<String>,
    #[serde(default)]
    platforms: BTreeMap<String, RawArtifact>,
    url: Option<String>,
    signature: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawArtifact {
    #[serde(default)]
    signature: String,
    #[serde(default)]
    url: String,
}

/// Valida o manifest antes do download/instalação.
///
/// O plugin já parseia o manifest para montar o `Update`; esta checagem é uma
/// defesa extra (versão legível, artefato com url e assinatura não vazias).
pub fn parse_manifest(raw: &str) -> Result<UpdateManifest, ManifestError> {
    let raw: RawManifest = serde_json::from_str(raw).map_err(|_| ManifestError::InvalidJson)?;

    let version_raw = raw.version.ok_or(ManifestError::MissingVersion)?;
    let version = parse_version(&version_raw).map_err(ManifestError::InvalidVersion)?;

    let mut artifacts: BTreeMap<String, UpdateArtifact> = raw
        .platforms
        .into_iter()
        .map(|(target, artifact)| {
            (
                target,
                UpdateArtifact {
                    signature: artifact.signature,
                    url: artifact.url,
                },
            )
        })
        .collect();

    if let (Some(url), Some(signature)) = (raw.url, raw.signature) {
        artifacts.insert(
            DYNAMIC_TARGET.to_string(),
            UpdateArtifact { signature, url },
        );
    }

    if artifacts.is_empty() {
        return Err(ManifestError::NoArtifacts);
    }
    if let Some((target, _)) = artifacts.iter().find(|(_, artifact)| {
        artifact.url.trim().is_empty() || artifact.signature.trim().is_empty()
    }) {
        return Err(ManifestError::IncompleteArtifact {
            target: target.clone(),
        });
    }

    Ok(UpdateManifest {
        version,
        notes: raw.notes,
        artifacts,
    })
}

/// Mensagem do diálogo de consentimento (nunca instala silenciosamente).
pub fn format_update_message(current: &Version, latest: &Version, notes: Option<&str>) -> String {
    let mut message = format!("Nova versão {latest} disponível (você está na {current}).");
    if let Some(notes) = notes.map(str::trim).filter(|notes| !notes.is_empty()) {
        message.push_str("\n\n");
        message.extend(notes.chars().take(MAX_NOTES_CHARS));
        if notes.chars().count() > MAX_NOTES_CHARS {
            message.push('…');
        }
    }
    message.push_str(
        "\n\nO app será reiniciado para instalar. Seus dados, banco e configurações são preservados.",
    );
    message
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn updater_is_disabled_without_config() {
        assert_eq!(
            UpdaterSettings::from_plugin_config(None),
            UpdaterSettings::default()
        );
        assert!(!UpdaterSettings::from_plugin_config(None).is_enabled());
    }

    #[test]
    fn updater_is_disabled_with_empty_or_blank_pubkey() {
        for pubkey in ["", "   "] {
            let config =
                json!({ "pubkey": pubkey, "endpoints": ["https://example.invalid/latest.json"] });
            let settings = UpdaterSettings::from_plugin_config(Some(&config));
            assert!(!settings.is_enabled(), "pubkey {pubkey:?} deveria desligar");
        }
    }

    #[test]
    fn updater_is_disabled_without_endpoints() {
        let config = json!({ "pubkey": "RWQf...chave", "endpoints": [] });
        assert!(!UpdaterSettings::from_plugin_config(Some(&config)).is_enabled());
        let config = json!({ "pubkey": "RWQf...chave" });
        assert!(!UpdaterSettings::from_plugin_config(Some(&config)).is_enabled());
    }

    #[test]
    fn updater_is_enabled_with_pubkey_and_endpoint() {
        let config = json!({
            "pubkey": "  RWQf...chave  ",
            "endpoints": [" https://example.invalid/latest.json ", ""]
        });
        let settings = UpdaterSettings::from_plugin_config(Some(&config));
        assert_eq!(settings.pubkey, "RWQf...chave");
        assert_eq!(
            settings.endpoints,
            vec!["https://example.invalid/latest.json".to_string()]
        );
        assert!(settings.is_enabled());
    }

    #[test]
    fn parses_plain_and_prefixed_versions() {
        assert_eq!(parse_version("1.2.3").unwrap(), Version::new(1, 2, 3));
        assert_eq!(parse_version(" v1.2.3 ").unwrap(), Version::new(1, 2, 3));
        assert_eq!(
            parse_version("1.2.3-beta.1").unwrap(),
            Version::parse("1.2.3-beta.1").unwrap()
        );
    }

    #[test]
    fn rejects_empty_or_invalid_versions() {
        assert_eq!(parse_version(""), Err(VersionError::Empty));
        assert_eq!(parse_version("   "), Err(VersionError::Empty));
        assert!(matches!(
            parse_version("1.2"),
            Err(VersionError::Invalid { .. })
        ));
        assert!(matches!(
            parse_version("abc"),
            Err(VersionError::Invalid { .. })
        ));
    }

    #[test]
    fn decides_update_only_when_newer() {
        let current = Version::new(1, 0, 0);
        assert_eq!(
            decide_update(&current, &Version::new(1, 0, 1)),
            UpdateDecision::Available
        );
        assert_eq!(
            decide_update(&current, &Version::new(2, 0, 0)),
            UpdateDecision::Available
        );
        assert_eq!(
            decide_update(&current, &Version::new(1, 0, 0)),
            UpdateDecision::UpToDate
        );
        assert_eq!(
            decide_update(&current, &Version::new(0, 9, 9)),
            UpdateDecision::UpToDate
        );
        assert_eq!(
            decide_update(
                &Version::new(1, 0, 0),
                &Version::parse("1.0.0-beta.1").unwrap()
            ),
            UpdateDecision::UpToDate
        );
    }

    #[test]
    fn parses_static_latest_json() {
        let raw = json!({
            "version": "0.2.0",
            "notes": "correções",
            "pub_date": "2026-12-16T00:00:00Z",
            "platforms": {
                "windows-x86_64": {
                    "signature": "assinatura",
                    "url": "https://example.invalid/Calmon_0.2.0_x64-setup.exe"
                }
            }
        })
        .to_string();
        let manifest = parse_manifest(&raw).unwrap();
        assert_eq!(manifest.version, Version::new(0, 2, 0));
        assert_eq!(manifest.notes.as_deref(), Some("correções"));
        assert!(manifest.artifacts.contains_key("windows-x86_64"));
    }

    #[test]
    fn parses_dynamic_manifest() {
        let raw = json!({
            "version": "v0.3.0",
            "notes": "dinâmico",
            "url": "https://example.invalid/app.exe",
            "signature": "assinatura"
        })
        .to_string();
        let manifest = parse_manifest(&raw).unwrap();
        assert_eq!(manifest.version, Version::new(0, 3, 0));
        assert!(manifest.artifacts.contains_key(DYNAMIC_TARGET));
    }

    #[test]
    fn rejects_invalid_manifests() {
        assert_eq!(
            parse_manifest("não é json"),
            Err(ManifestError::InvalidJson)
        );
        assert_eq!(
            parse_manifest(&json!({ "platforms": {} }).to_string()),
            Err(ManifestError::MissingVersion)
        );
        assert!(matches!(
            parse_manifest(&json!({ "version": "abc", "platforms": {} }).to_string()),
            Err(ManifestError::InvalidVersion(_))
        ));
        assert_eq!(
            parse_manifest(&json!({ "version": "1.0.0", "platforms": {} }).to_string()),
            Err(ManifestError::NoArtifacts)
        );
        assert_eq!(
            parse_manifest(
                &json!({
                    "version": "1.0.0",
                    "platforms": { "windows-x86_64": { "signature": "", "url": "https://example.invalid/app.exe" } }
                })
                .to_string()
            ),
            Err(ManifestError::IncompleteArtifact {
                target: "windows-x86_64".to_string()
            })
        );
    }

    #[test]
    fn formats_consent_message_and_truncates_notes() {
        let message = format_update_message(
            &Version::new(1, 0, 0),
            &Version::new(1, 1, 0),
            Some(&"a".repeat(MAX_NOTES_CHARS + 10)),
        );
        assert!(message.contains("1.1.0"));
        assert!(message.contains("1.0.0"));
        assert!(message.ends_with("preservados."));
        assert!(message.contains('…'));
        assert!(!message.contains(&"a".repeat(MAX_NOTES_CHARS + 1)));
    }
}
