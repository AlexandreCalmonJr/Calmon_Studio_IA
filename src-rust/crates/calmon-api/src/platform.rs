//! Execução no SO do `remote-control` (Windows nativo, sem shell genérico).
//!
//! As rotas migradas de `server/routes/remoteControlRouter.ts` executam
//! operações no host (teclas de mídia, mouse/teclado, clipboard, captura de
//! tela). Este módulo isola essas operações atrás de [`HostControl`]:
//!
//! - [`NativeHost`] usa as APIs Win32 (`keybd_event`, `mouse_event`,
//!   `SendInput`, `SetCursorPos`/`GetCursorPos`, clipboard via
//!   `OpenClipboard`/`GetClipboardData`/`SetClipboardData`) pelo crate
//!   `windows-sys`, sem interpolar entrada do usuário em script algum.
//!   A única exceção é a captura de tela: o script PowerShell é FIXO (sem
//!   nenhum valor do corpo da requisição) porque o workspace não tem encoder
//!   JPEG em Rust; o mesmo script do Express é executado com timeout de 6 s.
//! - Em SO não-Windows as operações de controle respondem
//!   [`HostError::Unsupported`] com a mesma mensagem do Express
//!   ("Controle Win32 disponível apenas no Windows.").
//!
//! O trait permite que os testes dos handlers injetem um host gravador
//! ([`crate::routes::remote_control`]) sem tocar no SO real: nenhum teste
//! envia tecla, mexe no clipboard ou captura a tela da máquina.

use std::fmt;
use std::sync::Mutex;

/// Mensagem do Express quando `process.platform !== 'win32'`.
pub const UNSUPPORTED_DETAIL: &str = "Controle Win32 disponível apenas no Windows.";

/// Falha de uma operação no SO (nunca carrega entrada do usuário).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostError {
    /// SO sem a API (não-Windows): mesmo texto do Express.
    Unsupported,
    /// Falha da API/processo, com mensagem legível.
    Failed(String),
}

impl fmt::Display for HostError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsupported => f.write_str(UNSUPPORTED_DETAIL),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

/// Cache de clipboard do processo (o `latestClipboardText`/`UpdatedAt` do
/// router Express, que eram variáveis de módulo).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ClipboardSnapshot {
    pub text: String,
    pub updated_at: Option<String>,
}

/// Operações no SO expostas às rotas do domínio.
///
/// O host real é [`NativeHost`]; os testes injetam um dublê que registra as
/// chamadas em vez de executá-las.
pub trait HostControl: fmt::Debug + Send + Sync {
    /// Envia uma tecla de mídia (VK já validado pela allowlist).
    fn media_key(&self, vk: u8) -> Result<(), HostError>;
    /// Move o cursor em `dx`/`dy` pixels (já limitados a ±250).
    fn mouse_move(&self, dx: i32, dy: i32) -> Result<(), HostError>;
    /// Roda a roda do mouse em `delta` (já limitado a ±600).
    fn mouse_wheel(&self, delta: i32) -> Result<(), HostError>;
    /// Clique esquerdo (`right = false`) ou direito.
    fn mouse_click(&self, right: bool) -> Result<(), HostError>;
    /// Digita texto literal via `SendInput`/`KEYEVENTF_UNICODE`.
    fn send_text(&self, text: &str) -> Result<(), HostError>;
    /// Envia uma tecla fixa (`SendKeys` do slides: F5/←/→/ESC).
    fn send_keys(&self, vk: u8) -> Result<(), HostError>;
    /// Lê o clipboard como texto Unicode (string vazia se não houver texto).
    fn clipboard_read(&self) -> Result<String, HostError>;
    /// Escreve texto Unicode no clipboard.
    fn clipboard_write(&self, text: &str) -> Result<(), HostError>;
    /// Captura a tela primária como JPEG em base64.
    fn screen_jpeg_base64(&self) -> Result<String, HostError>;
    /// `os.hostname()`.
    fn hostname(&self) -> String;
    /// `os.platform()` (`win32`, `linux`, `darwin`, ...).
    fn platform(&self) -> String;
    /// `os.arch()` (`x64`, `arm64`, `ia32`, ...).
    fn arch(&self) -> String;
    /// `Math.round(os.uptime())` em segundos.
    fn uptime_seconds(&self) -> u64;
}

/// Host real do processo.
#[derive(Debug, Default)]
pub struct NativeHost;

impl HostControl for NativeHost {
    fn media_key(&self, vk: u8) -> Result<(), HostError> {
        imp::media_key(vk)
    }

    fn mouse_move(&self, dx: i32, dy: i32) -> Result<(), HostError> {
        imp::mouse_move(dx, dy)
    }

    fn mouse_wheel(&self, delta: i32) -> Result<(), HostError> {
        imp::mouse_wheel(delta)
    }

    fn mouse_click(&self, right: bool) -> Result<(), HostError> {
        imp::mouse_click(right)
    }

    fn send_text(&self, text: &str) -> Result<(), HostError> {
        imp::send_text(text)
    }

    fn send_keys(&self, vk: u8) -> Result<(), HostError> {
        imp::send_keys(vk)
    }

    fn clipboard_read(&self) -> Result<String, HostError> {
        imp::clipboard_read()
    }

    fn clipboard_write(&self, text: &str) -> Result<(), HostError> {
        imp::clipboard_write(text)
    }

    fn screen_jpeg_base64(&self) -> Result<String, HostError> {
        imp::screen_jpeg_base64()
    }

    fn hostname(&self) -> String {
        imp::hostname()
    }

    fn platform(&self) -> String {
        node_platform(std::env::consts::OS)
    }

    fn arch(&self) -> String {
        node_arch(std::env::consts::ARCH)
    }

    fn uptime_seconds(&self) -> u64 {
        imp::uptime_seconds()
    }
}

/// `os.platform()` a partir do `std::env::consts::OS`.
pub fn node_platform(os: &str) -> String {
    match os {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    }
    .to_owned()
}

/// `os.arch()` a partir do `std::env::consts::ARCH` do Rust.
pub fn node_arch(arch: &str) -> String {
    match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        other => other,
    }
    .to_owned()
}

/// Cache compartilhado das rotas de clipboard/status.
pub type SharedClipboard = std::sync::Arc<Mutex<ClipboardSnapshot>>;

#[cfg(windows)]
mod imp {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{GlobalFree, POINT};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows_sys::Win32::System::Ole::CF_UNICODETEXT;
    use windows_sys::Win32::System::SystemInformation::{
        GetComputerNameExW, GetTickCount64, ComputerNameDnsHostname,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, mouse_event, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
        KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};

    use super::HostError;

    /// Timeout do script fixo de captura (o `execFile` do Express usa 6000 ms).
    const POWERSHELL_TIMEOUT: Duration = Duration::from_secs(6);

    /// Script FIXO de captura: idêntico ao do Express, sem interpolação de
    /// nenhum valor da requisição.
    pub const SCREEN_CAPTURE_SCRIPT: &str = r#"
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()
[Convert]::ToBase64String($ms.ToArray())
"#;

    pub fn media_key(vk: u8) -> Result<(), HostError> {
        key_press(vk)
    }

    pub fn send_keys(vk: u8) -> Result<(), HostError> {
        key_press(vk)
    }

    fn key_press(vk: u8) -> Result<(), HostError> {
        unsafe {
            keybd_event(vk, 0, 0, 0);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
        }
        Ok(())
    }

    pub fn mouse_move(dx: i32, dy: i32) -> Result<(), HostError> {
        let mut point = POINT { x: 0, y: 0 };
        unsafe {
            if GetCursorPos(&mut point) == 0 {
                return Err(HostError::Failed(
                    "Falha ao ler a posição do cursor.".to_owned(),
                ));
            }
            if SetCursorPos(point.x.saturating_add(dx), point.y.saturating_add(dy)) == 0 {
                return Err(HostError::Failed(
                    "Falha ao mover o cursor.".to_owned(),
                ));
            }
        }
        Ok(())
    }

    pub fn mouse_wheel(delta: i32) -> Result<(), HostError> {
        unsafe { mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, 0) };
        Ok(())
    }

    pub fn mouse_click(right: bool) -> Result<(), HostError> {
        let (down, up) = if right {
            (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        } else {
            (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
        };
        unsafe {
            mouse_event(down, 0, 0, 0, 0);
            mouse_event(up, 0, 0, 0, 0);
        }
        Ok(())
    }

    pub fn send_text(text: &str) -> Result<(), HostError> {
        for unit in text.encode_utf16() {
            for flags in [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP] {
                let input = INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: 0,
                            wScan: unit,
                            dwFlags: flags,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                let sent = unsafe {
                    SendInput(1, &input, std::mem::size_of::<INPUT>() as i32)
                };
                if sent != 1 {
                    return Err(HostError::Failed(
                        "Falha ao injetar texto no SO.".to_owned(),
                    ));
                }
            }
        }
        Ok(())
    }

    pub fn clipboard_read() -> Result<String, HostError> {
        for _ in 0..5 {
            unsafe {
                if OpenClipboard(std::ptr::null_mut()) != 0 {
                    let handle = GetClipboardData(u32::from(CF_UNICODETEXT));
                    let mut text = String::new();
                    if !handle.is_null() {
                        let ptr = GlobalLock(handle) as *const u16;
                        if !ptr.is_null() {
                            let mut len = 0usize;
                            while *ptr.add(len) != 0 {
                                len += 1;
                            }
                            text = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
                            GlobalUnlock(handle);
                        }
                    }
                    CloseClipboard();
                    return Ok(text);
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Err(HostError::Failed(
            "Não foi possível abrir o clipboard.".to_owned(),
        ))
    }

    pub fn clipboard_write(text: &str) -> Result<(), HostError> {
        let units: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = units.len() * std::mem::size_of::<u16>();
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE, bytes);
            if handle.is_null() {
                return Err(HostError::Failed(
                    "Falha ao alocar memória do clipboard.".to_owned(),
                ));
            }
            let ptr = GlobalLock(handle) as *mut u16;
            if ptr.is_null() {
                GlobalFree(handle);
                return Err(HostError::Failed(
                    "Falha ao travar memória do clipboard.".to_owned(),
                ));
            }
            std::ptr::copy_nonoverlapping(units.as_ptr(), ptr, units.len());
            GlobalUnlock(handle);

            if OpenClipboard(std::ptr::null_mut()) == 0 {
                GlobalFree(handle);
                return Err(HostError::Failed(
                    "Não foi possível abrir o clipboard.".to_owned(),
                ));
            }
            if EmptyClipboard() == 0 {
                CloseClipboard();
                GlobalFree(handle);
                return Err(HostError::Failed(
                    "Falha ao esvaziar o clipboard.".to_owned(),
                ));
            }
            if SetClipboardData(u32::from(CF_UNICODETEXT), handle).is_null() {
                CloseClipboard();
                GlobalFree(handle);
                return Err(HostError::Failed(
                    "Falha ao gravar no clipboard.".to_owned(),
                ));
            }
            CloseClipboard();
        }
        Ok(())
    }

    /// Executa um script PowerShell FIXO (sem entrada do usuário) com
    /// timeout, devolvendo o stdout aparado como o `execFile` do Express.
    fn run_powershell(script: &str) -> Result<String, HostError> {
        let mut child = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                HostError::Failed(format!("Falha ao executar comando de controle: {err}"))
            })?;
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => {
                    let mut stdout = String::new();
                    let mut stderr = String::new();
                    if let Some(mut out) = child.stdout.take() {
                        let _ = out.read_to_string(&mut stdout);
                    }
                    if let Some(mut err) = child.stderr.take() {
                        let _ = err.read_to_string(&mut stderr);
                    }
                    let status = child.wait().map_err(|err| {
                        HostError::Failed(format!("Falha ao executar comando de controle: {err}"))
                    })?;
                    if !status.success() {
                        let message = stderr.trim();
                        return Err(HostError::Failed(if message.is_empty() {
                            "Falha ao executar comando de controle.".to_owned()
                        } else {
                            message.to_owned()
                        }));
                    }
                    return Ok(stdout.trim().to_owned());
                }
                Ok(None) if started.elapsed() >= POWERSHELL_TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(HostError::Failed(
                        "Tempo limite ao executar comando de controle.".to_owned(),
                    ));
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(25)),
                Err(err) => {
                    let _ = child.kill();
                    return Err(HostError::Failed(format!(
                        "Falha ao executar comando de controle: {err}"
                    )));
                }
            }
        }
    }

    pub fn screen_jpeg_base64() -> Result<String, HostError> {
        run_powershell(SCREEN_CAPTURE_SCRIPT)
    }

    pub fn hostname() -> String {
        let mut buffer = [0u16; 256];
        let mut size = buffer.len() as u32;
        unsafe {
            if GetComputerNameExW(ComputerNameDnsHostname, buffer.as_mut_ptr(), &mut size) != 0 {
                return String::from_utf16_lossy(&buffer[..size as usize]);
            }
        }
        std::env::var("COMPUTERNAME").unwrap_or_else(|_| "unknown".to_owned())
    }

    pub fn uptime_seconds() -> u64 {
        unsafe { GetTickCount64() / 1000 }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::HostError;

    fn unsupported<T>() -> Result<T, HostError> {
        Err(HostError::Unsupported)
    }

    pub fn media_key(_vk: u8) -> Result<(), HostError> {
        unsupported()
    }

    pub fn send_keys(_vk: u8) -> Result<(), HostError> {
        unsupported()
    }

    pub fn mouse_move(_dx: i32, _dy: i32) -> Result<(), HostError> {
        unsupported()
    }

    pub fn mouse_wheel(_delta: i32) -> Result<(), HostError> {
        unsupported()
    }

    pub fn mouse_click(_right: bool) -> Result<(), HostError> {
        unsupported()
    }

    pub fn send_text(_text: &str) -> Result<(), HostError> {
        unsupported()
    }

    pub fn clipboard_read() -> Result<String, HostError> {
        unsupported()
    }

    pub fn clipboard_write(_text: &str) -> Result<(), HostError> {
        unsupported()
    }

    pub fn screen_jpeg_base64() -> Result<String, HostError> {
        unsupported()
    }

    pub fn hostname() -> String {
        std::env::var("HOSTNAME")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                std::fs::read_to_string("/etc/hostname")
                    .ok()
                    .map(|value| value.trim().to_owned())
                    .filter(|value| !value.is_empty())
            })
            .unwrap_or_else(|| "unknown".to_owned())
    }

    pub fn uptime_seconds() -> u64 {
        // /proc/uptime (Linux): "12345.67 8901.23".
        std::fs::read_to_string("/proc/uptime")
            .ok()
            .and_then(|raw| {
                raw.split_whitespace()
                    .next()
                    .and_then(|value| value.parse::<f64>().ok())
            })
            .map(|seconds| seconds.round() as u64)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::{node_arch, node_platform, HostError, UNSUPPORTED_DETAIL};

    #[test]
    fn mapeia_os_e_arch_como_o_node() {
        assert_eq!(node_platform("windows"), "win32");
        assert_eq!(node_platform("macos"), "darwin");
        assert_eq!(node_platform("linux"), "linux");
        assert_eq!(node_arch("x86_64"), "x64");
        assert_eq!(node_arch("aarch64"), "arm64");
        assert_eq!(node_arch("x86"), "ia32");
        assert_eq!(node_arch("riscv64"), "riscv64");
    }

    #[test]
    fn erro_de_nao_suportado_tem_o_texto_do_express() {
        assert_eq!(HostError::Unsupported.to_string(), UNSUPPORTED_DETAIL);
        assert_eq!(
            HostError::Failed("falhou".to_owned()).to_string(),
            "falhou"
        );
    }
}
