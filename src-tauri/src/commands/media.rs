//! Controle de mídia/volume: enums fechados e scripts PowerShell FIXOS.
//!
//! Nenhum valor do frontend entra no script: o enum escolhe uma constante.

use serde::Serialize;
use tauri::WebviewWindow;

use crate::commands::error::DesktopError;
use crate::commands::spawn_fixed_powershell;
use crate::security::ipc_guard;
#[cfg(target_os = "linux")]
use std::process::Stdio;

/// Direções de volume aceitas (paridade com `calmon:set-system-volume`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeDirection {
    Up,
    Down,
    Mute,
}

impl VolumeDirection {
    pub fn parse(raw: &str) -> Result<Self, DesktopError> {
        // Sem trim: o enum é exato (nada de valores "quase" válidos).
        match raw {
            "up" => Ok(Self::Up),
            "down" => Ok(Self::Down),
            "mute" => Ok(Self::Mute),
            _ => Err(DesktopError::new(
                "invalid_direction",
                "Direção de volume inválida (use up, down ou mute).",
            )),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Mute => "mute",
        }
    }

    /// Script fixo: VK_VOLUME_UP=175, VK_VOLUME_DOWN=174, VK_VOLUME_MUTE=173.
    pub const fn script(self) -> &'static str {
        match self {
            Self::Up => "(New-Object -ComObject WScript.Shell).SendKeys([char]175)",
            Self::Down => "(New-Object -ComObject WScript.Shell).SendKeys([char]174)",
            Self::Mute => "(New-Object -ComObject WScript.Shell).SendKeys([char]173)",
        }
    }
}

/// Teclas de mídia aceitas (paridade com `calmon:media-key`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKey {
    Next,
    Prev,
    PlayPause,
}

impl MediaKey {
    pub fn parse(raw: &str) -> Result<Self, DesktopError> {
        match raw {
            "next" => Ok(Self::Next),
            "prev" => Ok(Self::Prev),
            "play_pause" => Ok(Self::PlayPause),
            _ => Err(DesktopError::new(
                "invalid_media_key",
                "Tecla de mídia inválida (use next, prev ou play_pause).",
            )),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Next => "next",
            Self::Prev => "prev",
            Self::PlayPause => "play_pause",
        }
    }

    /// Script fixo: VK_MEDIA_NEXT_TRACK=176, PREV=177, PLAY_PAUSE=179.
    pub const fn script(self) -> &'static str {
        match self {
            Self::Next => "(New-Object -ComObject WScript.Shell).SendKeys([char]176)",
            Self::Prev => "(New-Object -ComObject WScript.Shell).SendKeys([char]177)",
            Self::PlayPause => "(New-Object -ComObject WScript.Shell).SendKeys([char]179)",
        }
    }

    /// Comandos fixos do playerctl, que controla players Linux via MPRIS/DBus.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub const fn playerctl_command(self) -> &'static str {
        match self {
            Self::Next => "next",
            Self::Prev => "previous",
            Self::PlayPause => "play-pause",
        }
    }
}

/// Script fixo de ducking: atenua (2x 174) ou restaura (2x 175).
pub const fn ducking_script(enabled: bool) -> &'static str {
    if enabled {
        "$w = New-Object -ComObject WScript.Shell; $w.SendKeys([char]174); $w.SendKeys([char]174)"
    } else {
        "$w = New-Object -ComObject WScript.Shell; $w.SendKeys([char]175); $w.SendKeys([char]175)"
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemVolumeResult {
    pub ok: bool,
    pub direction: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaKeyResult {
    pub ok: bool,
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioDuckingResult {
    pub ok: bool,
    pub active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[tauri::command]
pub async fn set_system_volume(
    window: WebviewWindow,
    direction: String,
) -> Result<SystemVolumeResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let direction = VolumeDirection::parse(&direction)?;

    if !cfg!(target_os = "windows") {
        return Ok(SystemVolumeResult {
            ok: false,
            direction: direction.as_str().to_string(),
            reason: Some("Controle de volume nativo disponível apenas no Windows.".to_string()),
        });
    }

    spawn_fixed_powershell(direction.script()).await?;
    Ok(SystemVolumeResult {
        ok: true,
        direction: direction.as_str().to_string(),
        reason: None,
    })
}

#[cfg(target_os = "linux")]
async fn run_mpris_media_key(key: MediaKey) -> MediaKeyResult {
    use std::time::Duration;
    use tokio::process::Command;

    let result = tokio::time::timeout(
        Duration::from_secs(3),
        Command::new("playerctl")
            .arg(key.playerctl_command())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await;

    match result {
        Ok(Ok(output)) if output.status.success() => MediaKeyResult {
            ok: true,
            key: key.as_str().to_string(),
            reason: None,
        },
        Ok(Ok(_)) => MediaKeyResult {
            ok: false,
            key: key.as_str().to_string(),
            reason: Some(
                "Nenhum player MPRIS disponível ou o player recusou o comando.".to_string(),
            ),
        },
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => MediaKeyResult {
            ok: false,
            key: key.as_str().to_string(),
            reason: Some(
                "playerctl não está instalado. Instale o pacote playerctl para habilitar MPRIS."
                    .to_string(),
            ),
        },
        Ok(Err(error)) => MediaKeyResult {
            ok: false,
            key: key.as_str().to_string(),
            reason: Some(format!("Falha ao comunicar com o player MPRIS: {error}")),
        },
        Err(_) => MediaKeyResult {
            ok: false,
            key: key.as_str().to_string(),
            reason: Some("Tempo limite ao enviar comando ao player MPRIS.".to_string()),
        },
    }
}

#[tauri::command]
pub async fn media_key(window: WebviewWindow, key: String) -> Result<MediaKeyResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;
    let key = MediaKey::parse(&key)?;

    #[cfg(target_os = "windows")]
    {
        spawn_fixed_powershell(key.script()).await?;
        return Ok(MediaKeyResult {
            ok: true,
            key: key.as_str().to_string(),
            reason: None,
        });
    }

    #[cfg(target_os = "linux")]
    {
        return Ok(run_mpris_media_key(key).await);
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        Ok(MediaKeyResult {
            ok: false,
            key: key.as_str().to_string(),
            reason: Some(
                "Controle de mídia nativo ainda não disponível neste sistema.".to_string(),
            ),
        })
    }
}

#[tauri::command]
pub async fn set_audio_ducking(
    window: WebviewWindow,
    active: bool,
) -> Result<AudioDuckingResult, DesktopError> {
    ipc_guard::ensure_main_window(window.label())?;

    if !cfg!(target_os = "windows") {
        return Ok(AudioDuckingResult {
            ok: false,
            active,
            reason: Some("Atenuação de áudio disponível apenas no Windows.".to_string()),
        });
    }

    spawn_fixed_powershell(ducking_script(active)).await?;
    Ok(AudioDuckingResult {
        ok: true,
        active,
        reason: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volume_accepts_only_the_closed_enum() {
        for (raw, expected) in [
            ("up", VolumeDirection::Up),
            ("down", VolumeDirection::Down),
            ("mute", VolumeDirection::Mute),
        ] {
            assert_eq!(VolumeDirection::parse(raw), Ok(expected));
        }
        for raw in ["", "UP", "louder", "up; calc.exe", "175", "up\n", " up "] {
            assert!(
                VolumeDirection::parse(raw).is_err(),
                "{raw:?} deveria falhar"
            );
        }
    }

    #[test]
    fn media_accepts_only_the_closed_enum() {
        for raw in ["next", "prev", "play_pause"] {
            assert!(MediaKey::parse(raw).is_ok());
        }
        for raw in ["", "NEXT", "stop", "play_pause; whoami", "179"] {
            assert!(MediaKey::parse(raw).is_err(), "{raw:?} deveria falhar");
        }
    }

    #[test]
    fn playerctl_commands_are_fixed_mpris_operations() {
        assert_eq!(MediaKey::Next.playerctl_command(), "next");
        assert_eq!(MediaKey::Prev.playerctl_command(), "previous");
        assert_eq!(MediaKey::PlayPause.playerctl_command(), "play-pause");
    }

    #[test]
    fn scripts_are_fixed_constants_without_interpolation() {
        assert_eq!(
            VolumeDirection::Up.script(),
            "(New-Object -ComObject WScript.Shell).SendKeys([char]175)"
        );
        assert_eq!(
            MediaKey::PlayPause.script(),
            "(New-Object -ComObject WScript.Shell).SendKeys([char]179)"
        );
        assert!(ducking_script(true).contains("[char]174"));
        assert!(ducking_script(false).contains("[char]175"));
        for script in [
            VolumeDirection::Up.script(),
            VolumeDirection::Down.script(),
            VolumeDirection::Mute.script(),
            MediaKey::Next.script(),
            MediaKey::Prev.script(),
            MediaKey::PlayPause.script(),
            ducking_script(true),
            ducking_script(false),
        ] {
            assert!(
                !script.contains('{'),
                "script não deve ter placeholder: {script}"
            );
            assert!(
                !script.contains('}'),
                "script não deve ter placeholder: {script}"
            );
        }
    }
}
