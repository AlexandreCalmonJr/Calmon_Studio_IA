//! Hash e verificação de senha com scrypt (porte de `server/state/authSessionManager.ts`).
//!
//! Origem Node: `hashPassword(password, salt)` é
//! `crypto.scryptSync(password, salt, 64).toString('hex')` — o salt entra como
//! string UTF-8, com os padrões do Node (N=16384, r=8, p=1) e saída de 64 bytes
//! em hexadecimal. `verifyPassword` decodifica o hash guardado com
//! `Buffer.from(storedHash, 'hex')` e compara com `crypto.timingSafeEqual`.
//! O salt nasce em `makeAccount` como `crypto.randomBytes(16).toString('hex')`
//! (16 bytes → 32 caracteres hex).
//!
//! O Node guarda salt e hash em colunas separadas (`auth_users.salt` e
//! `auth_users.password_hash`); este módulo usa o formato combinado
//! `salt:hash` (ambos hex), que carrega a mesma dupla de valores em uma string.
//!
//! Portado: PBKDF2-HMAC-SHA256, Salsa20/8, `scryptBlockMix` e `scryptROMix` do
//! scrypt (RFC 7914), além de `hash_password`/`verify_password`.
//!
//! # Diferenças declaradas
//!
//! - O scrypt é implementado aqui mesmo (sem crate), usando só `sha2` para o
//!   HMAC-SHA256; não há dependência de `ring`/OpenSSL.
//! - O `maxmem` padrão do Node (32 MiB) vira o limite [`MAX_SCRYPT_MEMORY`]:
//!   parâmetros acima disso retornam erro em vez de tentar alocar.
//! - `Buffer.from(texto, 'hex')` do Node para no primeiro par inválido e ignora
//!   um nibble final ímpar; [`verify_password`] reproduz essa tolerância para
//!   aceitar valores legados. O salt continua sendo usado como string UTF-8,
//!   exatamente como no Node (salt que não seja hex também funciona).
//! - Um salt legado contendo `:` não é representável no formato combinado
//!   (no Node ele seria aceito, já que salt e hash ficam em campos separados).
//! - `pbkdf2_hmac_sha256` recebe `iterations: u32`; zero é tratado como 1 e
//!   `out_len = 0` devolve vazio (o Node lança `RangeError` nos dois casos,
//!   mas a assinatura pedida não retorna `Result`).

use sha2::{Digest, Sha256};

/// Tamanho do salt gerado, em bytes (mesmo `crypto.randomBytes(16)` do Node).
pub const SALT_BYTES: usize = 16;
/// Tamanho do hash de senha, em bytes (mesmo `scryptSync(..., 64)` do Node).
pub const HASH_BYTES: usize = 64;
/// Custo N do scrypt (padrão do Node).
pub const SCRYPT_N: u32 = 16_384;
/// Custo r do scrypt (padrão do Node).
pub const SCRYPT_R: u32 = 8;
/// Custo p do scrypt (padrão do Node).
pub const SCRYPT_P: u32 = 1;
/// Separador do formato combinado `salt:hash`.
pub const STORED_SEPARATOR: char = ':';
/// Limite de memória do scrypt, espelhando o `maxmem` padrão do Node (32 MiB).
pub const MAX_SCRYPT_MEMORY: usize = 32 * 1024 * 1024;

/// Erros do hash de senha.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PasswordHashError {
    /// Parâmetro do scrypt fora do contrato do RFC 7914.
    #[error("parâmetro inválido do scrypt: {0}")]
    InvalidParams(&'static str),
    /// Multiplicação/soma de tamanhos estourou `usize`.
    #[error("estouro aritmético ao calcular a memória do scrypt")]
    MemoryOverflow,
    /// Parâmetros válidos, mas acima do limite de memória declarado.
    #[error("memória pedida pelo scrypt acima do limite de 32 MiB")]
    MemoryLimitExceeded,
    /// O sistema operacional não forneceu entropia.
    #[error("falha ao obter entropia do sistema operacional")]
    Entropy,
}

// ---------------------------------------------------------------------------
// Hex (mesma semântica do Buffer do Node)
// ---------------------------------------------------------------------------

const HEX_DIGITS: &[u8; 16] = b"0123456789abcdef";

/// Codifica em hex minúsculo (como `Buffer#toString('hex')`).
fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(HEX_DIGITS[usize::from(byte >> 4)] as char);
        out.push(HEX_DIGITS[usize::from(byte & 0x0f)] as char);
    }
    out
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decodifica hex como `Buffer.from(texto, 'hex')` do Node: aceita
/// maiúsculas, para no primeiro par inválido e ignora um nibble final ímpar.
fn decode_hex_lenient(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut index = 0;
    while index + 1 < bytes.len() {
        let (Some(high), Some(low)) = (hex_value(bytes[index]), hex_value(bytes[index + 1])) else {
            break;
        };
        out.push((high << 4) | low);
        index += 2;
    }
    out
}

/// Comparação em tempo constante (conteúdo e comprimento dobrados no mesmo
/// acumulador, sem saída antecipada).
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    let mut diff = (left.len() ^ right.len()) as u64;
    let len = left.len().max(right.len());
    for index in 0..len {
        let a = left.get(index).copied().unwrap_or(0);
        let b = right.get(index).copied().unwrap_or(0);
        diff |= u64::from(a ^ b);
    }
    std::hint::black_box(diff) == 0
}

// ---------------------------------------------------------------------------
// PBKDF2-HMAC-SHA256
// ---------------------------------------------------------------------------

/// PBKDF2 com PRF HMAC-SHA256 (RFC 8018), saída de `out_len` bytes.
///
/// `iterations == 0` é tratado como 1 e `out_len == 0` devolve vazio (o Node
/// rejeita ambos com `RangeError`; ver a nota no cabeçalho do módulo).
pub fn pbkdf2_hmac_sha256(
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    out_len: usize,
) -> Vec<u8> {
    const BLOCK: usize = 64;
    const DIGEST: usize = 32;

    // Chave do HMAC: hash quando passa do bloco, senão zero-padding.
    let mut key = [0u8; BLOCK];
    if password.len() > BLOCK {
        key[..DIGEST].copy_from_slice(&Sha256::digest(password));
    } else {
        key[..password.len()].copy_from_slice(password);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for index in 0..BLOCK {
        ipad[index] ^= key[index];
        opad[index] ^= key[index];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    let mut outer = Sha256::new();
    outer.update(opad);

    let iterations = iterations.max(1);
    let mut out = Vec::with_capacity(out_len);
    let mut block_index: u32 = 1;
    while out.len() < out_len {
        // U1 = PRF(P, S || INT(i)).
        let mut mac = inner.clone();
        mac.update(salt);
        mac.update(&block_index.to_be_bytes());
        let inner_digest = mac.finalize();
        let mut mac = outer.clone();
        mac.update(&inner_digest);
        let mut u: [u8; DIGEST] = mac.finalize().into();
        let mut t = u;
        // U2..Uc e o XOR acumulado.
        for _ in 1..iterations {
            let mut mac = inner.clone();
            mac.update(&u);
            let inner_digest = mac.finalize();
            let mut mac = outer.clone();
            mac.update(&inner_digest);
            u = mac.finalize().into();
            for (acc, byte) in t.iter_mut().zip(u.iter()) {
                *acc ^= byte;
            }
        }
        let take = (out_len - out.len()).min(DIGEST);
        out.extend_from_slice(&t[..take]);
        block_index = block_index
            .checked_add(1)
            .expect("out_len limitado a 32 * u32::MAX bytes");
    }
    out
}

// ---------------------------------------------------------------------------
// scrypt (RFC 7914)
// ---------------------------------------------------------------------------

/// Bloco de 64 bytes do scrypt como 16 palavras little-endian.
pub type Block = [u32; 16];

/// Quarter-round do Salsa20 (opera em `x` por índices).
#[inline(always)]
fn quarter_round(x: &mut Block, a: usize, b: usize, c: usize, d: usize) {
    x[b] ^= x[a].wrapping_add(x[d]).rotate_left(7);
    x[c] ^= x[b].wrapping_add(x[a]).rotate_left(9);
    x[d] ^= x[c].wrapping_add(x[b]).rotate_left(13);
    x[a] ^= x[d].wrapping_add(x[c]).rotate_left(18);
}

/// Núcleo Salsa20/8 (RFC 7914 §3) sobre 16 palavras little-endian.
pub fn salsa20_8(input: &Block) -> Block {
    let mut x = *input;
    for _ in 0..4 {
        // Rodada por colunas.
        quarter_round(&mut x, 0, 4, 8, 12);
        quarter_round(&mut x, 5, 9, 13, 1);
        quarter_round(&mut x, 10, 14, 2, 6);
        quarter_round(&mut x, 15, 3, 7, 11);
        // Rodada por linhas.
        quarter_round(&mut x, 0, 1, 2, 3);
        quarter_round(&mut x, 5, 6, 7, 4);
        quarter_round(&mut x, 10, 11, 8, 9);
        quarter_round(&mut x, 15, 12, 13, 14);
    }
    let mut out = [0u32; 16];
    for index in 0..16 {
        out[index] = x[index].wrapping_add(input[index]);
    }
    out
}

/// `scryptBlockMix` (RFC 7914 §4) sobre `2*r` blocos de 64 bytes.
///
/// O número de blocos precisa ser par; `r` é `blocks.len() / 2`.
pub fn block_mix(blocks: &mut [Block]) {
    if blocks.is_empty() {
        return;
    }
    let mut scratch = vec![[0u32; 16]; blocks.len()];
    block_mix_into(blocks, &mut scratch);
}

fn block_mix_into(blocks: &mut [Block], scratch: &mut [Block]) {
    debug_assert_eq!(blocks.len() % 2, 0);
    let r = blocks.len() / 2;
    let mut x = blocks[blocks.len() - 1];
    for index in 0..blocks.len() {
        for (word, source) in x.iter_mut().zip(blocks[index].iter()) {
            *word ^= source;
        }
        x = salsa20_8(&x);
        // Saída entrelaçada: pares em 0..r, ímpares em r..2r.
        let destination = if index % 2 == 0 {
            index / 2
        } else {
            r + index / 2
        };
        scratch[destination] = x;
    }
    blocks.copy_from_slice(scratch);
}

/// Interpreta o último bloco como inteiro little-endian (só os 64 bits baixos
/// importam, pois N é potência de 2).
fn integerify(blocks: &[Block]) -> u64 {
    let last = blocks[blocks.len() - 1];
    u64::from(last[0]) | (u64::from(last[1]) << 32)
}

/// `scryptROMix` (RFC 7914 §5) sobre `2*r` blocos.
fn romix(blocks: &mut [Block], n: usize, r: usize) {
    let blocks_per_mix = 2 * r;
    let mut x = blocks.to_vec();
    let mut v = vec![[0u32; 16]; n * blocks_per_mix];
    let mut scratch = vec![[0u32; 16]; blocks_per_mix];
    for index in 0..n {
        v[index * blocks_per_mix..(index + 1) * blocks_per_mix].copy_from_slice(&x);
        block_mix_into(&mut x, &mut scratch);
    }
    for _ in 0..n {
        let j = (integerify(&x) & (n as u64 - 1)) as usize;
        let base = j * blocks_per_mix;
        for (block, other) in x.iter_mut().zip(v[base..base + blocks_per_mix].iter()) {
            for word in 0..16 {
                block[word] ^= other[word];
            }
        }
        block_mix_into(&mut x, &mut scratch);
    }
    blocks.copy_from_slice(&x);
}

/// scrypt (RFC 7914): KDF lenta em memória, com os mesmos parâmetros do Node.
///
/// Valida `n` (potência de 2 maior que 1), `r`/`p` (maiores que 0), o estouro
/// aritmético do tamanho das alocações e o teto [`MAX_SCRYPT_MEMORY`].
pub fn scrypt(
    password: &[u8],
    salt: &[u8],
    n: u32,
    r: u32,
    p: u32,
    out_len: usize,
) -> Result<Vec<u8>, PasswordHashError> {
    if n <= 1 || !n.is_power_of_two() {
        return Err(PasswordHashError::InvalidParams(
            "N precisa ser potência de 2 maior que 1",
        ));
    }
    if r == 0 {
        return Err(PasswordHashError::InvalidParams(
            "r precisa ser maior que 0",
        ));
    }
    if p == 0 {
        return Err(PasswordHashError::InvalidParams(
            "p precisa ser maior que 0",
        ));
    }

    let r_usize = r as usize;
    let p_usize = p as usize;
    let n_usize = n as usize;
    let block_bytes = 128usize
        .checked_mul(r_usize)
        .ok_or(PasswordHashError::MemoryOverflow)?;
    let v_bytes = block_bytes
        .checked_mul(n_usize)
        .ok_or(PasswordHashError::MemoryOverflow)?;
    let b_bytes = block_bytes
        .checked_mul(p_usize)
        .ok_or(PasswordHashError::MemoryOverflow)?;
    let total_bytes = v_bytes
        .checked_add(b_bytes)
        .and_then(|total| total.checked_add(block_bytes))
        .ok_or(PasswordHashError::MemoryOverflow)?;
    if total_bytes > MAX_SCRYPT_MEMORY {
        return Err(PasswordHashError::MemoryLimitExceeded);
    }

    // B = PBKDF2(P, S, 1, p * 128 * r) e ROMix em cada bloco de 128 * r bytes.
    let mut b = pbkdf2_hmac_sha256(password, salt, 1, b_bytes);
    let blocks_per_mix = 2 * r_usize;
    for chunk in b.chunks_exact_mut(block_bytes) {
        let mut blocks = vec![[0u32; 16]; blocks_per_mix];
        for (block_index, block) in blocks.iter_mut().enumerate() {
            for (word_index, word) in block.iter_mut().enumerate() {
                let offset = block_index * 64 + word_index * 4;
                *word = u32::from_le_bytes([
                    chunk[offset],
                    chunk[offset + 1],
                    chunk[offset + 2],
                    chunk[offset + 3],
                ]);
            }
        }
        romix(&mut blocks, n_usize, r_usize);
        for (block_index, block) in blocks.iter().enumerate() {
            for (word_index, word) in block.iter().enumerate() {
                let offset = block_index * 64 + word_index * 4;
                chunk[offset..offset + 4].copy_from_slice(&word.to_le_bytes());
            }
        }
    }

    Ok(pbkdf2_hmac_sha256(password, &b, 1, out_len))
}

// ---------------------------------------------------------------------------
// Hash/verificação de senha no formato do Node
// ---------------------------------------------------------------------------

/// Gera `salt:hash` (hex) para `password`, com salt aleatório de 16 bytes.
///
/// Equivale a `makeAccount`: `randomBytes(16).toString('hex')` como salt e
/// `scryptSync(password, salt, 64).toString('hex')` como hash.
pub fn hash_password(password: &str) -> Result<String, PasswordHashError> {
    let mut salt = [0u8; SALT_BYTES];
    getrandom::getrandom(&mut salt).map_err(|_| PasswordHashError::Entropy)?;
    let salt_hex = hex_encode(&salt);
    let hash = scrypt(
        password.as_bytes(),
        salt_hex.as_bytes(),
        SCRYPT_N,
        SCRYPT_R,
        SCRYPT_P,
        HASH_BYTES,
    )?;
    Ok(format!("{salt_hex}{STORED_SEPARATOR}{}", hex_encode(&hash)))
}

/// Verifica `password` contra uma string `salt:hash` em tempo constante.
///
/// Aceita o que o Node aceita em `verifyPassword`: salt como string UTF-8
/// (hex ou não) e hash decodificado como `Buffer.from(hex)` (maiúsculas,
/// parada no primeiro par inválido, nibble ímpar final ignorado). Qualquer
/// string malformada devolve `false`, nunca entra em panic.
pub fn verify_password(password: &str, stored: &str) -> bool {
    let Some((salt, hash_hex)) = stored.split_once(STORED_SEPARATOR) else {
        return false;
    };
    if salt.is_empty() {
        return false;
    }
    let stored_hash = decode_hex_lenient(hash_hex);
    // O scrypt roda mesmo quando o tamanho já não bate, como no Node (que
    // calcula o candidato antes de comparar): o tempo não revela o motivo.
    let candidate = scrypt(
        password.as_bytes(),
        salt.as_bytes(),
        SCRYPT_N,
        SCRYPT_R,
        SCRYPT_P,
        HASH_BYTES,
    )
    .unwrap_or_else(|_| vec![0u8; HASH_BYTES]);
    constant_time_eq(&candidate, &stored_hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        hex_encode(bytes)
    }

    // -- PBKDF2-HMAC-SHA256 ---------------------------------------------------

    #[test]
    fn pbkdf2_vetores_conhecidos() {
        // RFC 7914 §11 (passwd/salt e Password/NaCl).
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"passwd", b"salt", 1, 64)),
            "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc\
             49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783"
        );
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"Password", b"NaCl", 80_000, 64)),
            "4ddcd8f60b98be21830cee5ef22701f9641a4418d04c0414aeff08876b34ab56\
             a1d425a1225833549adb841b51c9b3176a272bdebba1d078478f62b397f33c8d"
        );
        // password/salt em 1, 2 e 4096 iterações (32 bytes).
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 1, 32)),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 2, 32)),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43"
        );
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 4096, 32)),
            "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a"
        );
    }

    #[test]
    fn pbkdf2_truncamento_e_chave_longa() {
        // out_len não múltiplo de 32: valores conferidos com o Node.
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 1, 40)),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b\
             4dbf3a2f3dad3377"
        );
        // Senha maior que o bloco do HMAC (força o hash da chave).
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(
                b"passwordPASSWORDpassword",
                b"saltSALTsaltSALTsaltSALTsaltSALTsalt",
                4096,
                40
            )),
            "348c89dbcbd32b2f32d814b8116e84cf2b17347ebc1800181c4e2a1fb8dd53e1\
             c635518c7dac47e9"
        );
        // Casos de borda da assinatura sem Result.
        assert_eq!(
            pbkdf2_hmac_sha256(b"x", b"y", 0, 16),
            pbkdf2_hmac_sha256(b"x", b"y", 1, 16)
        );
        assert!(pbkdf2_hmac_sha256(b"x", b"y", 1, 0).is_empty());
    }

    // -- scrypt --------------------------------------------------------------

    #[test]
    fn scrypt_vetores_rfc_7914() {
        assert_eq!(
            hex(&scrypt(b"", b"", 16, 1, 1, 64).expect("vetor 1")),
            "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442\
             fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906"
        );
        assert_eq!(
            hex(&scrypt(b"password", b"NaCl", 1024, 8, 16, 64).expect("vetor 2")),
            "fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b373162\
             2eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640"
        );
        assert_eq!(
            hex(&scrypt(b"pleaseletmein", b"SodiumChloride", 16_384, 8, 1, 64).expect("vetor 3")),
            "7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2\
             d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887"
        );
    }

    #[test]
    fn scrypt_parametros_invalidos() {
        for (n, r, p) in [(0, 8, 1), (1, 8, 1), (3, 8, 1), (16, 0, 1), (16, 8, 0)] {
            assert!(
                matches!(
                    scrypt(b"x", b"y", n, r, p, 32),
                    Err(PasswordHashError::InvalidParams(_))
                ),
                "N={n} r={r} p={p} deveria falhar"
            );
        }
        // Estouro aritmético: 128 * r * N não cabe em usize.
        assert_eq!(
            scrypt(b"x", b"y", 1 << 31, u32::MAX, 1, 32),
            Err(PasswordHashError::MemoryOverflow)
        );
        // Acima do teto de memória (1 GiB > 32 MiB), sem alocar.
        assert_eq!(
            scrypt(b"x", b"y", 1 << 20, 8, 1, 32),
            Err(PasswordHashError::MemoryLimitExceeded)
        );
    }

    #[test]
    fn scrypt_minimo_e_saida_vazia() {
        assert!(scrypt(b"", b"", 2, 1, 1, 32).is_ok());
        assert!(scrypt(b"", b"", 16, 1, 1, 0)
            .expect("saída vazia")
            .is_empty());
    }

    #[test]
    fn block_mix_permuta_entrelacado() {
        // r=2: a saída é Y[0], Y[2], Y[1], Y[3]; confere contra a definição
        // usando Salsa20/8 diretamente.
        let original = [[1u32; 16], [2u32; 16], [3u32; 16], [4u32; 16]];
        let mut blocks = original;
        block_mix(&mut blocks);
        let mut x = original[3];
        let mut y = [[0u32; 16]; 4];
        for index in 0..4 {
            for word in 0..16 {
                x[word] ^= original[index][word];
            }
            x = salsa20_8(&x);
            y[index] = x;
        }
        assert_eq!(blocks, [y[0], y[2], y[1], y[3]]);
    }

    // -- hash/verify ---------------------------------------------------------

    /// Par `salt:hash` gerado com o Node 26 (`scryptSync(senha, salt, 64)`),
    /// provando que o salt hex entra como string UTF-8 e que a saída é igual.
    const NODE_ADMIN_SALT: &str = "00112233445566778899aabbccddeeff";
    const NODE_ADMIN_HASH: &str =
        "2cb62130ff3181afc1e6eaa5e5bc60e90a4c8391a997a26cc8c312d17c978575\
                                  ac7547e274c0b9a2e228d50a77989f0253c4dcdbe7e7270e4f25a9f912da1bf9";

    #[test]
    fn hash_e_verify_roundtrip() {
        let stored = hash_password("SenhaForte@2026!Ok").expect("hash");
        let (salt, hash) = stored.split_once(STORED_SEPARATOR).expect("salt:hash");
        assert_eq!(salt.len(), SALT_BYTES * 2);
        assert_eq!(hash.len(), HASH_BYTES * 2);
        assert!(verify_password("SenhaForte@2026!Ok", &stored));
        assert!(!verify_password("SenhaForte@2026!Nao", &stored));
    }

    #[test]
    fn verify_compativel_com_o_node() {
        let stored = format!("{NODE_ADMIN_SALT}:{NODE_ADMIN_HASH}");
        assert!(verify_password("calmon@2026!Admin", &stored));
        assert!(!verify_password("calmon@2026!Admin2", &stored));
    }

    #[test]
    fn verify_aceita_formatos_legados_do_node() {
        // Maiúsculas no hash: Buffer.from(hex) aceita.
        assert!(verify_password(
            "calmon@2026!Admin",
            &format!("{NODE_ADMIN_SALT}:{}", NODE_ADMIN_HASH.to_uppercase())
        ));
        // Nibble ímpar final e lixo depois do hash: o Node ignora.
        assert!(verify_password(
            "calmon@2026!Admin",
            &format!("{NODE_ADMIN_SALT}:{NODE_ADMIN_HASH}a")
        ));
        assert!(verify_password(
            "calmon@2026!Admin",
            &format!("{NODE_ADMIN_SALT}:{NODE_ADMIN_HASH}zz")
        ));
        // Salt arbitrário (não hex) é usado como string UTF-8, como no Node.
        let salt = "sal-legado";
        let digest = scrypt(
            b"senha-legada",
            salt.as_bytes(),
            SCRYPT_N,
            SCRYPT_R,
            SCRYPT_P,
            HASH_BYTES,
        )
        .expect("scrypt legado");
        assert!(verify_password(
            "senha-legada",
            &format!("{salt}:{}", hex_encode(&digest))
        ));
    }

    #[test]
    fn verify_rejeita_string_corrompida() {
        assert!(!verify_password("x", ""));
        assert!(!verify_password("x", "sem-separador"));
        assert!(!verify_password("x", ":0011"));
        assert!(!verify_password("x", "salt:"));
        // Prefixo hex válido mas curto demais (uma rodada de scrypt cada).
        assert!(!verify_password("x", "salt:001122"));
        // Par inválido no meio: o Node pararia a decodificação ali.
        assert!(!verify_password(
            "x",
            &format!("{NODE_ADMIN_SALT}:0011g2{NODE_ADMIN_HASH}")
        ));
    }
}
