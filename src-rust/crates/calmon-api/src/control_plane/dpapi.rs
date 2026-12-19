//! DPAPI do Windows para segredos locais
//! (`protectSecretWithWindowsDpapi`/`unprotectSecretWithWindowsDpapi`).
//!
//! Origem Node: `server/system/itTechEngine.ts`. As duas funções executam um
//! script PowerShell fixo que chama
//! `[System.Security.Cryptography.ProtectedData]::Protect/Unprotect` com
//! `DataProtectionScope.CurrentUser` e entropy `$null`. O resultado protegido
//! é guardado como base64 padrão (com padding) do blob DPAPI cru, sem prefixo
//! nem versão — é o que a coluna `assistant_pin_vault.dpapi_blob` recebe em
//! `server/routes/assistantRouter.ts` (`/assistant/security/pin`).
//!
//! Cadeia portada: [`protect_secret`] (blob DPAPI → base64) e
//! [`unprotect_secret`] (base64 → blob DPAPI → bytes). O DPAPI é chamado
//! direto por `CryptProtectData`/`CryptUnprotectData` (`windows-sys`,
//! feature `Win32_Security_Cryptography`), no mesmo escopo de usuário do Node
//! (`CurrentUser`, sem `CRYPTPROTECT_LOCAL_MACHINE`) e com
//! `CRYPTPROTECT_UI_FORBIDDEN` (o .NET não exibe UI, como o Node). Logo, os
//! blobs são interoperáveis: um `dpapi_blob` gravado pelo Node abre aqui e
//! vice-versa, no mesmo usuário/máquina.
//!
//! # Diferenças declaradas
//!
//! - O Node sobe um processo PowerShell por chamada; aqui o DPAPI é chamado
//!   em processo, sem script e sem interpolar o segredo em linha de comando.
//! - Fora do Windows o Node devolve `{ok: false}` em protect e `null` em
//!   unprotect; o Rust devolve o erro tipado [`DpapiError::Unsupported`].
//! - Entrada vazia é recusada explicitamente ([`DpapiError::EmptySecret`]/
//!   [`DpapiError::EmptyProtected`]). O Node só barra o unprotect vazio
//!   (devolve `null`); o protect vazio era delegado ao PowerShell/.NET.
//! - [`unprotect_secret`] devolve os bytes crus; a conversão UTF-8 que o Node
//!   faz no fim fica para o chamador (o PIN é texto, mas o blob não garante
//!   UTF-8 válido).
//! - O blob é sanitizado com a mesma regex do Node
//!   (`[^A-Za-z0-9+/=]` removidos) e decodificado de forma estrita, como o
//!   `Convert.FromBase64String` do script Node (comprimento múltiplo de 4 e
//!   padding só no fim) — em vez do base64 tolerante do `Buffer`.
//! - O buffer devolvido pelo DPAPI é zerado e liberado com `LocalFree` sempre
//!   (inclusive nos caminhos de erro), via guarda de drop.

/// Erros da proteção de segredos com DPAPI.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DpapiError {
    /// Fora do Windows não há DPAPI (o Node devolve `{ok:false}`/`null`).
    #[error("DPAPI disponível apenas no Windows.")]
    Unsupported,
    /// Segredo vazio: o DPAPI não tem o que proteger.
    #[error("segredo vazio não pode ser protegido com DPAPI")]
    EmptySecret,
    /// Blob protegido vazio (ou só espaços): nada a abrir.
    #[error("blob protegido vazio")]
    EmptyProtected,
    /// O texto protegido não é base64 válido depois da sanitização.
    #[error("blob protegido não é base64 válido")]
    InvalidBase64,
    /// O segredo não cabe no `cbData` (`u32`) do `DATA_BLOB`.
    #[error("segredo grande demais para o DPAPI (limite de 4 GiB)")]
    InputTooLarge,
    /// `CryptProtectData` falhou, com o código Win32.
    #[error("falha ao proteger o segredo com DPAPI (erro Win32 {code})")]
    ProtectFailed { code: u32 },
    /// `CryptUnprotectData` falhou, com o código Win32.
    #[error("falha ao abrir o segredo com DPAPI (erro Win32 {code})")]
    UnprotectFailed { code: u32 },
}

/// Protege `secret` com DPAPI no escopo do usuário atual e devolve o blob em
/// base64 padrão (formato guardado pelo Node).
pub fn protect_secret(secret: &[u8]) -> Result<String, DpapiError> {
    if secret.is_empty() {
        return Err(DpapiError::EmptySecret);
    }
    imp::protect(secret)
}

/// Abre um blob DPAPI em base64 (o formato guardado pelo Node) e devolve os
/// bytes originais.
pub fn unprotect_secret(protected: &str) -> Result<Vec<u8>, DpapiError> {
    if protected.trim().is_empty() {
        return Err(DpapiError::EmptyProtected);
    }
    imp::unprotect(protected)
}

// ---------------------------------------------------------------------------
// Base64 padrão (RFC 4648) com a semântica do script Node
// ---------------------------------------------------------------------------

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Codifica como `Buffer#toString('base64')`/`Convert.ToBase64String`
/// (alfabeto padrão, com padding).
fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        out.push(BASE64_ALPHABET[usize::from(first >> 2)] as char);
        out.push(BASE64_ALPHABET[usize::from(((first & 0x03) << 4) | (second >> 4))] as char);
        if chunk.len() > 1 {
            out.push(BASE64_ALPHABET[usize::from(((second & 0x0f) << 2) | (third >> 6))] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_ALPHABET[usize::from(third & 0x3f)] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Decodifica base64 padrão de forma estrita, como o
/// `Convert.FromBase64String` do script Node: comprimento múltiplo de 4,
/// padding (`=`) apenas nas duas últimas posições do último bloco.
fn base64_decode_strict(text: &str) -> Result<Vec<u8>, DpapiError> {
    let bytes = text.as_bytes();
    if bytes.is_empty() {
        // `Convert.FromBase64String("")` devolve um array vazio.
        return Ok(Vec::new());
    }
    if bytes.len() % 4 != 0 {
        return Err(DpapiError::InvalidBase64);
    }
    let total_chunks = bytes.len() / 4;
    let mut out = Vec::with_capacity(total_chunks * 3);
    for (index, chunk) in bytes.chunks(4).enumerate() {
        let mut values = [0u8; 4];
        let mut padding = 0usize;
        for (position, &byte) in chunk.iter().enumerate() {
            if byte == b'=' {
                // Padding só no último bloco e só nas posições 2/3.
                if index + 1 != total_chunks || position < 2 {
                    return Err(DpapiError::InvalidBase64);
                }
                padding += 1;
            } else {
                if padding > 0 {
                    return Err(DpapiError::InvalidBase64);
                }
                values[position] = base64_value(byte).ok_or(DpapiError::InvalidBase64)?;
            }
        }
        out.push((values[0] << 2) | (values[1] >> 4));
        if padding < 2 {
            out.push((values[1] << 4) | (values[2] >> 2));
        }
        if padding < 1 {
            out.push((values[2] << 6) | values[3]);
        }
    }
    Ok(out)
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;

    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    use super::{base64_decode_strict, base64_encode, DpapiError};

    /// Blob devolvido pelo DPAPI: a memória pertence ao `LocalAlloc` do
    /// sistema e precisa ser zerada e liberada com `LocalFree` uma única vez.
    struct LocalBlob(CRYPT_INTEGER_BLOB);

    impl LocalBlob {
        fn empty() -> Self {
            Self(CRYPT_INTEGER_BLOB {
                cbData: 0,
                pbData: std::ptr::null_mut(),
            })
        }

        /// Bytes válidos do blob (vazio quando o DPAPI devolveu ponteiro nulo).
        fn bytes(&self) -> &[u8] {
            if self.0.pbData.is_null() || self.0.cbData == 0 {
                &[]
            } else {
                // SAFETY: o DPAPI garante `cbData` bytes legíveis em `pbData`
                // até o `LocalFree`.
                unsafe { std::slice::from_raw_parts(self.0.pbData, self.0.cbData as usize) }
            }
        }
    }

    impl Drop for LocalBlob {
        fn drop(&mut self) {
            if self.0.pbData.is_null() {
                return;
            }
            // SAFETY: o ponteiro veio do DPAPI (LocalAlloc) e ainda não foi
            // liberado; zerar antes de liberar evita deixar plaintext/ciphertext
            // na memória do processo.
            unsafe {
                zero_bytes(self.0.pbData, self.0.cbData as usize);
                LocalFree(self.0.pbData.cast());
            }
            self.0.pbData = std::ptr::null_mut();
            self.0.cbData = 0;
        }
    }

    /// Zera `len` bytes com escrita volátil (o compilador não remove).
    unsafe fn zero_bytes(pointer: *mut u8, len: usize) {
        for index in 0..len {
            std::ptr::write_volatile(pointer.add(index), 0);
        }
        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    }

    fn input_blob(data: &[u8]) -> Result<CRYPT_INTEGER_BLOB, DpapiError> {
        let len = u32::try_from(data.len()).map_err(|_| DpapiError::InputTooLarge)?;
        Ok(CRYPT_INTEGER_BLOB {
            cbData: len,
            pbData: data.as_ptr().cast_mut(),
        })
    }

    fn last_error() -> u32 {
        std::io::Error::last_os_error()
            .raw_os_error()
            .unwrap_or(0) as u32
    }

    pub fn protect(secret: &[u8]) -> Result<String, DpapiError> {
        let input = input_blob(secret)?;
        let mut output = LocalBlob::empty();
        // SAFETY: `input` aponta para `secret` durante a chamada; entropy,
        // reserved e prompt são nulos como no script Node (`$null`); o blob de
        // saída é liberado pela guarda `LocalBlob`.
        let ok = unsafe {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null::<c_void>(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        };
        if ok == 0 {
            return Err(DpapiError::ProtectFailed { code: last_error() });
        }
        Ok(base64_encode(output.bytes()))
    }

    pub fn unprotect(protected: &str) -> Result<Vec<u8>, DpapiError> {
        // Mesma sanitização do Node antes do FromBase64String.
        let clean: String = protected
            .chars()
            .filter(|&ch| ch.is_ascii_alphanumeric() || ch == '+' || ch == '/' || ch == '=')
            .collect();
        let sealed = base64_decode_strict(&clean)?;
        let input = input_blob(&sealed)?;
        let mut output = LocalBlob::empty();
        // SAFETY: `input` aponta para `sealed` durante a chamada; descrição de
        // saída nula (nada extra a liberar); entropy/reserved/prompt nulos como
        // no Node; o blob de saída é liberado pela guarda `LocalBlob`.
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null::<c_void>(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        };
        if ok == 0 {
            return Err(DpapiError::UnprotectFailed { code: last_error() });
        }
        Ok(output.bytes().to_vec())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::DpapiError;

    pub fn protect(_secret: &[u8]) -> Result<String, DpapiError> {
        Err(DpapiError::Unsupported)
    }

    pub fn unprotect(_protected: &str) -> Result<Vec<u8>, DpapiError> {
        Err(DpapiError::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::{base64_decode_strict, base64_encode, protect_secret, unprotect_secret, DpapiError};

    #[test]
    fn base64_ida_e_volta() {
        let cases: [&[u8]; 5] = [b"", b"f", b"fo", b"foo", b"segredo com bytes: \x00\xff\x10"];
        for case in cases {
            let encoded = base64_encode(case);
            assert_eq!(base64_decode_strict(&encoded).as_deref(), Ok(case));
        }
    }

    #[test]
    fn base64_conhecido() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn base64_invalido() {
        for bad in ["abc", "abcde", "====", "A===", "AA=A", "QUJD=QUJD"] {
            assert_eq!(
                base64_decode_strict(bad),
                Err(DpapiError::InvalidBase64),
                "deveria recusar {bad:?}"
            );
        }
    }

    #[test]
    fn rejeita_entrada_vazia() {
        assert_eq!(protect_secret(b""), Err(DpapiError::EmptySecret));
        assert_eq!(unprotect_secret(""), Err(DpapiError::EmptyProtected));
        assert_eq!(unprotect_secret("  \r\n "), Err(DpapiError::EmptyProtected));
    }

    #[cfg(windows)]
    mod windows {
        use super::*;

        #[test]
        fn roundtrip_protect_unprotect() {
            let secrets: [&[u8]; 3] = [
                b"1234",
                "segredo com acentos: ação e emoji 🔒".as_bytes(),
                &[0u8, 1, 2, 0xfe, 0xff, 0x7f],
            ];
            for secret in secrets {
                let protected = protect_secret(secret).expect("proteger com DPAPI");
                assert!(
                    protected
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric()
                            || matches!(byte, b'+' | b'/' | b'=')),
                    "blob protegido deve ser base64 padrão: {protected}"
                );
                let opened = unprotect_secret(&protected).expect("abrir com DPAPI");
                assert_eq!(opened.as_slice(), secret);
            }
        }

        #[test]
        fn aceita_o_mesmo_texto_com_lixo_fora_do_alfabeto() {
            // O Node remove tudo fora de [A-Za-z0-9+/=] antes de decodificar.
            let protected = protect_secret(b"pin-9876").expect("proteger com DPAPI");
            let dirty = format!(" {protected}\n");
            assert_eq!(
                unprotect_secret(&dirty).expect("abrir com DPAPI"),
                b"pin-9876"
            );
        }

        #[test]
        fn recusa_base64_invalido() {
            // Após a sanitização: "nob64" tem 5 caracteres e "====" é só padding.
            assert_eq!(
                unprotect_secret("não-é-b64!"),
                Err(DpapiError::InvalidBase64)
            );
            assert_eq!(unprotect_secret("abc"), Err(DpapiError::InvalidBase64));
            assert_eq!(unprotect_secret("===="), Err(DpapiError::InvalidBase64));
            // "não-é-base64" sanitiza para "nobase64" (base64 válido): o Node
            // também seguiria para o DPAPI e falharia.
            assert!(matches!(
                unprotect_secret("não-é-base64"),
                Err(DpapiError::UnprotectFailed { .. })
            ));
        }

        #[test]
        fn recusa_blob_corrompido() {
            let protected = protect_secret(b"segredo integro").expect("proteger com DPAPI");
            let mut blob = base64_decode_strict(&protected).expect("base64 válido");
            // Corrompe o meio do blob: a integridade do DPAPI precisa falhar.
            let middle = blob.len() / 2;
            blob[middle] ^= 0xff;
            assert!(matches!(
                unprotect_secret(&base64_encode(&blob)),
                Err(DpapiError::UnprotectFailed { .. })
            ));
            // Blob truncado também falha.
            blob.truncate(middle);
            assert!(matches!(
                unprotect_secret(&base64_encode(&blob)),
                Err(DpapiError::UnprotectFailed { .. })
            ));
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn fora_do_windows_devolve_unsupported() {
        assert_eq!(protect_secret(b"segredo"), Err(DpapiError::Unsupported));
        assert_eq!(unprotect_secret("QUJD"), Err(DpapiError::Unsupported));
        assert_eq!(
            DpapiError::Unsupported.to_string(),
            "DPAPI disponível apenas no Windows."
        );
    }
}
