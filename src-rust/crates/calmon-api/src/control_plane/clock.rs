//! Relógio e fonte de ids injetáveis do control plane (fatia 3c do ADR-017).
//!
//! Os módulos de aprovações, undo e auditoria nunca leem o relógio global nem
//! geram ids por conta própria: recebem um [`Clock`] e um [`IdSource`]. Isso
//! mantém TTL, expiração e formato de id determinísticos nos testes, sem
//! variáveis de ambiente nem estado compartilhado entre testes paralelos.
//!
//! O formato de data é o mesmo de `new Date().toISOString()` do Node
//! (`YYYY-MM-DDTHH:mm:ss.sssZ`), calculado aqui sem dependência de crate de
//! data/hora.

use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const MS_PER_DAY: i64 = 86_400_000;
const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";

/// Fonte de tempo do control plane.
pub trait Clock: Send + Sync {
    /// Instante atual em milissegundos desde a epoch (pode ser negativo).
    fn now_ms(&self) -> i64;

    /// Instante atual no formato ISO-8601 com milissegundos e `Z`.
    fn now_iso(&self) -> String {
        format_iso_ms(self.now_ms())
    }
}

/// Relógio real do sistema.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        system_now_ms()
    }
}

/// Relógio fixo, controlado pelo teste (`AtomicI64` para ser `Sync`).
#[derive(Debug)]
pub struct FixedClock {
    ms: AtomicI64,
}

impl FixedClock {
    /// Cria o relógio parado em `ms`.
    pub fn new(ms: i64) -> Self {
        Self {
            ms: AtomicI64::new(ms),
        }
    }

    /// Avança o relógio em `delta` milissegundos (aceita negativo).
    pub fn advance(&self, delta: i64) {
        self.ms.fetch_add(delta, Ordering::SeqCst);
    }

    /// Fixa o relógio em `ms`.
    pub fn set(&self, ms: i64) {
        self.ms.store(ms, Ordering::SeqCst);
    }
}

impl Clock for FixedClock {
    fn now_ms(&self) -> i64 {
        self.ms.load(Ordering::SeqCst)
    }
}

/// Instante atual em milissegundos desde a epoch.
///
/// Relógio anterior à epoch (ou erro de sistema) devolve `0`, como o Node faria
/// com `Date.now()` limitado a valores não negativos na prática.
pub fn system_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0)
}

/// Formata milissegundos desde a epoch como `YYYY-MM-DDTHH:mm:ss.sssZ`.
///
/// Igual a `new Date(ms).toISOString()` para anos de 0000 a 9999. Fora dessa
/// faixa o Node usa o formato estendido (`+010000-...`); aqui o ano continua com
/// quatro dígitos e sinal, diferença declarada e sem uso no produto.
pub fn format_iso_ms(ms: i64) -> String {
    let days = ms.div_euclid(MS_PER_DAY);
    let ms_of_day = ms.rem_euclid(MS_PER_DAY);
    let (year, month, day) = civil_from_days(days);
    let millis = ms_of_day % 1_000;
    let seconds = ms_of_day / 1_000;
    let hours = seconds / 3_600;
    let minutes = (seconds / 60) % 60;
    let secs = seconds % 60;
    format!("{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{secs:02}.{millis:03}Z")
}

/// Lê `YYYY-MM-DDTHH:mm:ss.sssZ` (o formato que este módulo escreve).
///
/// Devolve `None` para qualquer string fora do formato, como `Date.parse`
/// devolveria `NaN` para uma data inválida. Frações de segundo são opcionais;
/// o fuso aceito é apenas `Z` (o Node grava sempre UTC).
pub fn parse_iso_ms(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    // Mínimo: "1970-01-01T00:00:00Z" (20 bytes); máximo com ".sss" (24 bytes).
    if bytes.len() < 20 || bytes.len() > 24 {
        return None;
    }
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[bytes.len() - 1] != b'Z'
    {
        return None;
    }
    let year: i64 = parse_digits(&bytes[0..4])?;
    let month: i64 = parse_digits(&bytes[5..7])?;
    let day: i64 = parse_digits(&bytes[8..10])?;
    let hour: i64 = parse_digits(&bytes[11..13])?;
    let minute: i64 = parse_digits(&bytes[14..16])?;
    let second: i64 = parse_digits(&bytes[17..19])?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let millis = if bytes.len() > 20 {
        if bytes[19] != b'.' || bytes.len() != 24 {
            return None;
        }
        parse_digits(&bytes[20..23])?
    } else {
        0
    };
    let days = days_from_civil(year, month, day);
    Some(days * MS_PER_DAY + ((hour * 3_600 + minute * 60 + second) * 1_000 + millis))
}

/// Lê exatamente `digits` bytes ASCII numéricos.
fn parse_digits(bytes: &[u8]) -> Option<i64> {
    let mut value: i64 = 0;
    for &byte in bytes {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + i64::from(byte - b'0');
    }
    Some(value)
}

/// Converte `(ano, mês, dia)` em dias desde 1970-01-01 (inverso de Hinnant).
pub(crate) fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Converte dias desde 1970-01-01 em `(ano, mês, dia)` (algoritmo de Hinnant).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_prime + 2) / 5 + 1) as u32;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

/// Base 36 minúscula, como `Date.now().toString(36)`.
pub fn base36(mut value: u128) -> String {
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).unwrap_or_default()
}

/// Monta um id no formato do Node: `"{prefix}_{base36(ms)}_{hex}"`.
pub fn make_id(prefix: &str, now_ms: i64, random_hex: &str) -> String {
    format!("{prefix}_{}_{random_hex}", base36(now_ms.max(0) as u128))
}

/// Fonte de bytes aleatórios para ids.
pub trait IdSource: Send + Sync {
    /// Devolve `bytes` bytes em hexadecimal minúsculo (2 caracteres por byte).
    fn random_hex(&self, bytes: usize) -> String;

    /// Monta um id com prefixo, instante e `bytes` aleatórios.
    fn make_id(&self, prefix: &str, now_ms: i64, bytes: usize) -> String {
        make_id(prefix, now_ms, &self.random_hex(bytes))
    }
}

/// Fonte real, baseada em `getrandom` (mesma entropia do `crypto` do Node).
#[derive(Debug, Clone, Copy, Default)]
pub struct OsIdSource;

impl IdSource for OsIdSource {
    fn random_hex(&self, bytes: usize) -> String {
        let mut buffer = vec![0_u8; bytes];
        if getrandom::getrandom(&mut buffer).is_err() {
            // Sem entropia o id precisa continuar único: usa o relógio e um
            // contador atômico como último recurso (nunca devolve id vazio).
            return fallback_hex(bytes);
        }
        buffer.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}

/// Fonte determinística para testes: hex sequencial (`0000`, `0001`, ...).
#[derive(Debug, Default)]
pub struct SequentialIdSource {
    next: AtomicI64,
}

impl SequentialIdSource {
    /// Cria a fonte começando em `start`.
    pub fn new(start: i64) -> Self {
        Self {
            next: AtomicI64::new(start),
        }
    }
}

impl IdSource for SequentialIdSource {
    fn random_hex(&self, bytes: usize) -> String {
        let value = self.next.fetch_add(1, Ordering::SeqCst).max(0) as u64;
        let width = bytes.saturating_mul(2).max(1);
        format!("{value:0width$x}").chars().take(width).collect()
    }
}

/// Hex de último recurso quando o SO não entrega entropia.
fn fallback_hex(bytes: usize) -> String {
    static COUNTER: AtomicI64 = AtomicI64::new(0);
    let mut out = String::with_capacity(bytes * 2);
    let mut state = (system_now_ms() as u64)
        ^ ((COUNTER.fetch_add(1, Ordering::SeqCst) as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    for _ in 0..bytes {
        // xorshift64*: não é criptográfico, mas mantém ids distintos.
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        let byte = (state.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 56) as u8;
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formata_iso_como_o_node() {
        // Valores conferidos com `new Date(ms).toISOString()`.
        assert_eq!(format_iso_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(format_iso_ms(1), "1970-01-01T00:00:00.001Z");
        assert_eq!(format_iso_ms(1_700_000_000_000), "2023-11-14T22:13:20.000Z");
        assert_eq!(format_iso_ms(1_735_689_599_999), "2024-12-31T23:59:59.999Z");
        // Ano bissexto e virada de mês.
        assert_eq!(format_iso_ms(1_709_164_800_000), "2024-02-29T00:00:00.000Z");
        assert_eq!(format_iso_ms(1_735_689_600_000), "2025-01-01T00:00:00.000Z");
    }

    #[test]
    fn base36_igual_ao_js() {
        assert_eq!(base36(0), "0");
        assert_eq!(base36(35), "z");
        assert_eq!(base36(36), "10");
        // Date.now() de referência: 1766000000000 → "mjaeswzk" no Node.
        assert_eq!(base36(1_766_000_000_000), "mjaeswzk");
    }

    #[test]
    fn relogio_fixo_avanca_e_formata() {
        let clock = FixedClock::new(1_700_000_000_000);
        assert_eq!(clock.now_iso(), "2023-11-14T22:13:20.000Z");
        clock.advance(1_500);
        assert_eq!(clock.now_iso(), "2023-11-14T22:13:21.500Z");
        clock.set(0);
        assert_eq!(clock.now_iso(), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn parse_iso_aceita_o_proprio_formato() {
        for ms in [
            0,
            1_700_000_000_000,
            1_735_689_599_999,
            1_709_164_800_000,
            1_766_000_000_123,
        ] {
            assert_eq!(parse_iso_ms(&format_iso_ms(ms)), Some(ms), "{ms}");
        }
        // Fração opcional.
        assert_eq!(
            parse_iso_ms("2023-11-14T22:13:20Z"),
            Some(1_700_000_000_000)
        );
        // Formatos inválidos devolvem None, como o `NaN` do Date.parse.
        for invalid in [
            "",
            "2023-11-14",
            "2023-11-14T22:13:20",
            "2023-11-14T22:13:20.000",
            "2023-11-14 22:13:20.000Z",
            "2023-13-01T00:00:00.000Z",
            "2023-11-32T00:00:00.000Z",
            "2023-11-14T24:00:00.000Z",
            "2023-11-14T22:13:20.000+00:00",
            "abcd-11-14T22:13:20.000Z",
        ] {
            assert_eq!(parse_iso_ms(invalid), None, "{invalid}");
        }
    }

    #[test]
    fn ids_seguem_o_formato_do_node() {
        let ids = SequentialIdSource::new(0);
        assert_eq!(ids.random_hex(3), "000000");
        assert_eq!(ids.random_hex(3), "000001");
        let id = ids.make_id("undo", 1_700_000_000_000, 3);
        assert!(id.starts_with("undo_loyw3v28_"), "{id}");
        assert_eq!(id.len(), "undo_".len() + "loyw3v28".len() + 1 + 6);
        // OsIdSource devolve sempre o dobro de caracteres do pedido.
        assert_eq!(OsIdSource.random_hex(4).len(), 8);
        assert!(OsIdSource
            .random_hex(8)
            .chars()
            .all(|character| character.is_ascii_hexdigit() && !character.is_ascii_uppercase()));
    }
}
