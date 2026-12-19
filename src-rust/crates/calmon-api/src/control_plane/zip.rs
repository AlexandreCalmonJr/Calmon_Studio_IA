//! ZIP mínimo sem dependências (escrita/leitura de entradas armazenadas).
//!
//! Desbloqueia os downloads `.zip` do Node (pacote de agente, export do
//! workspace, bundle, diagnóstico e apps) sem crates externas: só `std`.
//!
//! # Escrita
//!
//! [`ZipWriter`] grava entradas **armazenadas** (método 0, sem deflate):
//! cabeçalho local, dados, diretório central e EOCD. Nomes vão em UTF-8 com o
//! bit 11 do general purpose flag ligado; as datas DOS vêm do timestamp
//! injetado em [`ZipWriter::add_entry`], convertido por [`dos_date_time`].
//! Entradas de diretório são nomes terminando em `/` com zero bytes
//! ([`ZipWriter::add_directory`] acrescenta a barra).
//!
//! # Leitura
//!
//! [`read_zip`] localiza o EOCD varrendo o fim do buffer, percorre o diretório
//! central e os cabeçalhos locais e devolve as entradas com os dados já
//! validados pelo CRC32. Entradas com *data descriptor* (bit 3) são aceitas: os
//! tamanhos e o CRC vêm do diretório central.
//!
//! # Limites declarados
//!
//! - só o método *stored* (0): entradas deflate ou de qualquer outro método
//!   são rejeitadas com [`ZipError::UnsupportedCompression`];
//! - sem ZIP64: entradas acima de `u32::MAX - 1` bytes, offsets fora de `u32`
//!   ou mais de 65534 entradas são recusados ([`ZipError::TooLarge`],
//!   [`ZipError::TooManyEntries`]); sentinelas ZIP64 na leitura viram
//!   [`ZipError::Zip64Unsupported`];
//! - sem criptografia ([`ZipError::Encrypted`]) e sem multi-volume;
//! - nomes precisam ser UTF-8: o ZIP legado usa CP437, então entradas sem o
//!   bit 11 são aceitas apenas quando os bytes são UTF-8 válido (o que as
//!   ferramentas modernas gravam);
//! - entradas duplicadas são recusadas ([`ZipError::DuplicateEntry`]): o
//!   `jszip` do Node sobrescreve pelo último nome, aqui o ZIP ambíguo é erro;
//! - [`read_zip`] não extrai para disco: quem chama deve sanitizar `name`
//!   (caminho absoluto, `..`) antes de usá-lo como caminho.

use std::collections::HashSet;
use std::fmt;

/// Assinatura do cabeçalho local de arquivo.
const ASSINATURA_LOCAL: u32 = 0x0403_4b50;
/// Assinatura do cabeçalho do diretório central.
const ASSINATURA_CENTRAL: u32 = 0x0201_4b50;
/// Assinatura do fim do diretório central (EOCD).
const ASSINATURA_EOCD: u32 = 0x0605_4b50;

/// Método de compressão *stored* (sem compressão).
const METODO_ARMAZENADO: u16 = 0;
/// Bit 0 do general purpose flag: entrada criptografada.
const FLAG_CRIPTOGRAFADA: u16 = 0x0001;
/// Bit 3 do general purpose flag: tamanhos/CRC em data descriptor.
const FLAG_DESCRITOR_DADOS: u16 = 0x0008;
/// Bit 11 do general purpose flag: nome em UTF-8.
const FLAG_UTF8: u16 = 0x0800;
/// Id do campo extra com os tamanhos/offset ZIP64.
const CAMPO_EXTRA_ZIP64: u16 = 0x0001;
/// Tamanho fixo do cabeçalho local.
const TAMANHO_CABECALHO_LOCAL: usize = 30;
/// Tamanho fixo do cabeçalho central.
const TAMANHO_CABECALHO_CENTRAL: usize = 46;
/// Tamanho fixo do EOCD sem comentário.
const TAMANHO_EOCD: usize = 22;

/// Erros tipados de escrita/leitura de ZIP.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ZipError {
    /// Bytes acabaram antes do campo esperado ou offset fora do buffer.
    Truncated,
    /// Assinatura de cabeçalho local/central/EOCD inválida.
    InvalidSignature,
    /// Estrutura inconsistente (diretório central, cabeçalho local etc.).
    InvalidFormat(String),
    /// CRC32 dos dados diverge do gravado no ZIP.
    CrcMismatch {
        /// Nome da entrada.
        name: String,
        /// CRC gravado no ZIP.
        expected: u32,
        /// CRC calculado sobre os dados lidos.
        actual: u32,
    },
    /// Método de compressão diferente de 0 (*stored*).
    UnsupportedCompression(u16),
    /// ZIP64 (sentinelas `0xFFFF`/`0xFFFFFFFF` ou campo extra `0x0001`).
    Zip64Unsupported,
    /// Entrada criptografada (bit 0 do general purpose flag).
    Encrypted,
    /// Nome repetido no arquivo.
    DuplicateEntry(String),
    /// Nome vazio, com NUL ou não UTF-8.
    InvalidName(String),
    /// Tamanho/offset não cabe em `u32` (sem ZIP64).
    TooLarge,
    /// Mais de 65534 entradas (os contadores do EOCD são `u16`).
    TooManyEntries,
}

impl fmt::Display for ZipError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ZipError::Truncated => write!(f, "ZIP truncado: bytes insuficientes"),
            ZipError::InvalidSignature => {
                write!(
                    f,
                    "assinatura ZIP inválida (não é um ZIP ou está corrompido)"
                )
            }
            ZipError::InvalidFormat(motivo) => write!(f, "ZIP inválido: {motivo}"),
            ZipError::CrcMismatch {
                name,
                expected,
                actual,
            } => write!(
                f,
                "CRC32 divergente em {name:?}: gravado {expected:08x}, calculado {actual:08x}"
            ),
            ZipError::UnsupportedCompression(metodo) => write!(
                f,
                "compressão não suportada (método {metodo}); só armazenado (método 0)"
            ),
            ZipError::Zip64Unsupported => write!(f, "ZIP64 não suportado"),
            ZipError::Encrypted => write!(f, "entrada criptografada não suportada"),
            ZipError::DuplicateEntry(nome) => write!(f, "entrada duplicada: {nome:?}"),
            ZipError::InvalidName(nome) => write!(
                f,
                "nome de entrada inválido (vazio, com NUL ou não UTF-8): {nome:?}"
            ),
            ZipError::TooLarge => write!(
                f,
                "arquivo/entrada acima do limite de 4 GiB (ZIP64 não suportado)"
            ),
            ZipError::TooManyEntries => {
                write!(f, "mais de 65534 entradas (ZIP64 não suportado)")
            }
        }
    }
}

impl std::error::Error for ZipError {}

/// Data e hora no formato DOS usadas pelos cabeçalhos ZIP.
///
/// `time` e `date` são os campos de 16 bits gravados no cabeçalho local e no
/// central; a granularidade dos segundos é de 2 s e o calendário começa em
/// 1980, como no formato.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DosDateTime {
    /// Campo `last mod time`: hora (5 bits), minuto (6 bits) e segundo/2 (5 bits).
    pub time: u16,
    /// Campo `last mod date`: ano - 1980 (7 bits), mês (4 bits) e dia (5 bits).
    pub date: u16,
}

/// Converte um timestamp Unix em milissegundos para data/hora DOS (UTC).
///
/// Valores fora da faixa representável saturam: antes de 1980 vira
/// `1980-01-01 00:00:00`; depois de 2107 vira `2107-12-31 23:59:58`.
pub fn dos_date_time(now_ms: i64) -> DosDateTime {
    let segundos = now_ms.div_euclid(1000);
    let dias = segundos.div_euclid(86_400);
    let segundos_do_dia = segundos.rem_euclid(86_400);
    let (mut ano, mut mes, mut dia) = civil_from_days(dias);
    let mut hora = (segundos_do_dia / 3_600) as u32;
    let mut minuto = ((segundos_do_dia % 3_600) / 60) as u32;
    let mut segundo = (segundos_do_dia % 60) as u32;
    if ano < 1980 {
        ano = 1980;
        mes = 1;
        dia = 1;
        hora = 0;
        minuto = 0;
        segundo = 0;
    } else if ano > 2107 {
        ano = 2107;
        mes = 12;
        dia = 31;
        hora = 23;
        minuto = 59;
        segundo = 58;
    }
    DosDateTime {
        time: ((hora as u16) << 11) | ((minuto as u16) << 5) | (segundo as u16 / 2),
        date: (((ano - 1980) as u16) << 9) | ((mes as u16) << 5) | dia as u16,
    }
}

/// Data civil (ano, mês, dia) a partir de dias desde 1970-01-01 (algoritmo de
/// Howard Hinnant), válido também para dias negativos.
fn civil_from_days(dias: i64) -> (i64, u32, u32) {
    let z = dias + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let ano = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let dia = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
    let mes = if mp < 10 { mp + 3 } else { mp - 9 } as u32; // [1, 12]
    (ano + i64::from(mes <= 2), mes, dia)
}

/// Tabela do CRC32 (polinômio refletido 0xEDB88320), montada em tempo de
/// compilação.
const TABELA_CRC32: [u32; 256] = monta_tabela_crc32();

const fn monta_tabela_crc32() -> [u32; 256] {
    let mut tabela = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
            bit += 1;
        }
        tabela[i] = crc;
        i += 1;
    }
    tabela
}

/// CRC32 (IEEE 802.3, o mesmo do ZIP e do PNG).
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in data {
        let indice = ((crc ^ u32::from(byte)) & 0xFF) as usize;
        crc = (crc >> 8) ^ TABELA_CRC32[indice];
    }
    !crc
}

/// Uma entrada lida de um ZIP.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipEntry {
    /// Nome da entrada (UTF-8), com `/` final quando for diretório.
    pub name: String,
    /// Conteúdo descomprimido (vazio para diretórios).
    pub data: Vec<u8>,
    /// `true` quando o nome termina em `/`.
    pub is_dir: bool,
}

/// Registro do diretório central acumulado durante a escrita.
#[derive(Debug, Clone)]
struct RegistroCentral {
    nome: String,
    flags: u16,
    crc: u32,
    tamanho: u32,
    offset_local: u32,
    data_hora: DosDateTime,
    eh_diretorio: bool,
}

/// Escritor de ZIP com entradas armazenadas (método 0, sem compressão).
///
/// Uso:
///
/// ```
/// # use calmon_api::control_plane::zip::ZipWriter;
/// let mut writer = ZipWriter::new();
/// writer.add_entry("ola.txt", b"Ola", 0).unwrap();
/// writer.add_directory("pasta", 0).unwrap();
/// let bytes = writer.finish().unwrap();
/// assert_eq!(&bytes[..4], b"PK\x03\x04");
/// ```
#[derive(Debug)]
pub struct ZipWriter {
    buffer: Vec<u8>,
    registros: Vec<RegistroCentral>,
    nomes: HashSet<String>,
}

impl ZipWriter {
    /// Cria um escritor vazio.
    pub fn new() -> Self {
        Self {
            buffer: Vec::new(),
            registros: Vec::new(),
            nomes: HashSet::new(),
        }
    }

    /// Adiciona uma entrada armazenada.
    ///
    /// `name` deve ser UTF-8, não vazio, sem NUL e com no máximo
    /// `u16::MAX` bytes. Nomes terminando em `/` são entradas de diretório e
    /// exigem `data` vazia. `modified_ms` é o timestamp Unix em milissegundos
    /// convertido para a data DOS (ver [`dos_date_time`]).
    ///
    /// Entradas com o mesmo nome são recusadas com
    /// [`ZipError::DuplicateEntry`] (o `jszip` do Node sobrescreveria).
    pub fn add_entry(&mut self, name: &str, data: &[u8], modified_ms: i64) -> Result<(), ZipError> {
        if name.is_empty() || name.contains('\0') || name.len() > u16::MAX as usize {
            return Err(ZipError::InvalidName(name.to_string()));
        }
        let eh_diretorio = name.ends_with('/');
        if eh_diretorio && !data.is_empty() {
            return Err(ZipError::InvalidFormat(
                "entrada de diretório deve ter dados vazios".into(),
            ));
        }
        // `u32::MAX` é a sentinela de ZIP64 nos campos de tamanho.
        if data.len() >= u32::MAX as usize {
            return Err(ZipError::TooLarge);
        }
        if !self.nomes.insert(name.to_string()) {
            return Err(ZipError::DuplicateEntry(name.to_string()));
        }
        let offset_local = u32::try_from(self.buffer.len()).map_err(|_| ZipError::TooLarge)?;
        let nome = name.as_bytes();
        let crc = crc32(data);
        let tamanho = data.len() as u32;
        let data_hora = dos_date_time(modified_ms);
        let flags = FLAG_UTF8;

        push_u32(&mut self.buffer, ASSINATURA_LOCAL);
        push_u16(&mut self.buffer, 20); // versão necessária: 2.0
        push_u16(&mut self.buffer, flags);
        push_u16(&mut self.buffer, METODO_ARMAZENADO);
        push_u16(&mut self.buffer, data_hora.time);
        push_u16(&mut self.buffer, data_hora.date);
        push_u32(&mut self.buffer, crc);
        push_u32(&mut self.buffer, tamanho);
        push_u32(&mut self.buffer, tamanho);
        push_u16(&mut self.buffer, nome.len() as u16);
        push_u16(&mut self.buffer, 0); // sem campo extra
        self.buffer.extend_from_slice(nome);
        self.buffer.extend_from_slice(data);

        self.registros.push(RegistroCentral {
            nome: name.to_string(),
            flags,
            crc,
            tamanho,
            offset_local,
            data_hora,
            eh_diretorio,
        });
        Ok(())
    }

    /// Adiciona uma entrada de diretório (acrescenta `/` se faltar).
    pub fn add_directory(&mut self, name: &str, modified_ms: i64) -> Result<(), ZipError> {
        if name.ends_with('/') {
            self.add_entry(name, &[], modified_ms)
        } else {
            self.add_entry(&format!("{name}/"), &[], modified_ms)
        }
    }

    /// Fecha o ZIP e devolve os bytes completos (local headers, central
    /// directory e EOCD).
    pub fn finish(self) -> Result<Vec<u8>, ZipError> {
        // 0xFFFF é a sentinela de ZIP64 para a contagem de entradas.
        if self.registros.len() >= u16::MAX as usize {
            return Err(ZipError::TooManyEntries);
        }
        let mut out = self.buffer;
        let offset_central = u32::try_from(out.len()).map_err(|_| ZipError::TooLarge)?;
        for registro in &self.registros {
            let nome = registro.nome.as_bytes();
            push_u32(&mut out, ASSINATURA_CENTRAL);
            push_u16(&mut out, 20); // versão que criou: 2.0 (MS-DOS)
            push_u16(&mut out, 20); // versão necessária: 2.0
            push_u16(&mut out, registro.flags);
            push_u16(&mut out, METODO_ARMAZENADO);
            push_u16(&mut out, registro.data_hora.time);
            push_u16(&mut out, registro.data_hora.date);
            push_u32(&mut out, registro.crc);
            push_u32(&mut out, registro.tamanho);
            push_u32(&mut out, registro.tamanho);
            push_u16(&mut out, nome.len() as u16);
            push_u16(&mut out, 0); // sem campo extra
            push_u16(&mut out, 0); // sem comentário
            push_u16(&mut out, 0); // disco inicial
            push_u16(&mut out, 0); // atributos internos
                                   // Atributo MS-DOS de diretório (0x10) para nomes com `/`.
            push_u32(&mut out, if registro.eh_diretorio { 0x10 } else { 0 });
            push_u32(&mut out, registro.offset_local);
            out.extend_from_slice(nome);
        }
        let tamanho_central =
            u32::try_from(out.len() - offset_central as usize).map_err(|_| ZipError::TooLarge)?;
        let total = self.registros.len() as u16;

        push_u32(&mut out, ASSINATURA_EOCD);
        push_u16(&mut out, 0); // número do disco
        push_u16(&mut out, 0); // disco do diretório central
        push_u16(&mut out, total); // entradas neste disco
        push_u16(&mut out, total); // total de entradas
        push_u32(&mut out, tamanho_central);
        push_u32(&mut out, offset_central);
        push_u16(&mut out, 0); // sem comentário
        Ok(out)
    }
}

impl Default for ZipWriter {
    fn default() -> Self {
        Self::new()
    }
}

/// Lê um ZIP com entradas armazenadas.
///
/// Percorre o diretório central, valida cada cabeçalho local e confere o CRC32
/// dos dados. A ordem devolvida é a do diretório central. Ver os limites
/// declarados na documentação do módulo.
pub fn read_zip(bytes: &[u8]) -> Result<Vec<ZipEntry>, ZipError> {
    let eocd = encontra_eocd(bytes)?;
    let disco = read_u16(bytes, eocd + 4)?;
    let disco_central = read_u16(bytes, eocd + 6)?;
    let entradas_disco = read_u16(bytes, eocd + 8)?;
    let total_entradas = read_u16(bytes, eocd + 10)?;
    let tamanho_central = read_u32(bytes, eocd + 12)?;
    let offset_central = read_u32(bytes, eocd + 16)?;

    if [disco, disco_central, entradas_disco, total_entradas].contains(&u16::MAX)
        || tamanho_central == u32::MAX
        || offset_central == u32::MAX
    {
        return Err(ZipError::Zip64Unsupported);
    }
    if disco != 0 || disco_central != 0 {
        return Err(ZipError::InvalidFormat(
            "ZIP multi-volume não suportado".into(),
        ));
    }
    if entradas_disco != total_entradas {
        return Err(ZipError::InvalidFormat(
            "contagem de entradas inconsistente entre disco e diretório central".into(),
        ));
    }
    let offset_central = offset_central as usize;
    let fim_central = offset_central
        .checked_add(tamanho_central as usize)
        .ok_or(ZipError::Truncated)?;
    if fim_central != eocd {
        return Err(ZipError::InvalidFormat(
            "diretório central não termina no EOCD".into(),
        ));
    }

    let mut entradas = Vec::with_capacity(total_entradas as usize);
    let mut nomes = HashSet::with_capacity(total_entradas as usize);
    let mut cursor = offset_central;
    for _ in 0..total_entradas {
        if cursor
            .checked_add(TAMANHO_CABECALHO_CENTRAL)
            .map_or(true, |fim| fim > fim_central)
        {
            return Err(ZipError::Truncated);
        }
        if read_u32(bytes, cursor)? != ASSINATURA_CENTRAL {
            return Err(ZipError::InvalidSignature);
        }
        let flags = read_u16(bytes, cursor + 8)?;
        let metodo = read_u16(bytes, cursor + 10)?;
        let crc_esperado = read_u32(bytes, cursor + 16)?;
        let tamanho_comprimido = read_u32(bytes, cursor + 20)?;
        let tamanho = read_u32(bytes, cursor + 24)?;
        let tamanho_nome = read_u16(bytes, cursor + 28)? as usize;
        let tamanho_extra = read_u16(bytes, cursor + 30)? as usize;
        let tamanho_comentario = read_u16(bytes, cursor + 32)? as usize;
        let disco_inicial = read_u16(bytes, cursor + 34)?;
        let offset_local = read_u32(bytes, cursor + 42)?;
        let fim_registro = cursor
            .checked_add(TAMANHO_CABECALHO_CENTRAL)
            .and_then(|v| v.checked_add(tamanho_nome))
            .and_then(|v| v.checked_add(tamanho_extra))
            .and_then(|v| v.checked_add(tamanho_comentario))
            .ok_or(ZipError::Truncated)?;
        if fim_registro > fim_central {
            return Err(ZipError::Truncated);
        }

        if flags & FLAG_CRIPTOGRAFADA != 0 {
            return Err(ZipError::Encrypted);
        }
        if metodo != METODO_ARMAZENADO {
            return Err(ZipError::UnsupportedCompression(metodo));
        }
        if tamanho_comprimido == u32::MAX || tamanho == u32::MAX || offset_local == u32::MAX {
            return Err(ZipError::Zip64Unsupported);
        }
        let extra = slice(
            bytes,
            cursor + TAMANHO_CABECALHO_CENTRAL + tamanho_nome,
            tamanho_extra,
        )?;
        if tem_campo_extra_zip64(extra) {
            return Err(ZipError::Zip64Unsupported);
        }
        if disco_inicial != 0 {
            return Err(ZipError::InvalidFormat(
                "entrada em disco diferente de zero".into(),
            ));
        }
        if tamanho_comprimido != tamanho {
            return Err(ZipError::InvalidFormat(
                "tamanho comprimido difere do não comprimido em entrada armazenada".into(),
            ));
        }

        let nome_bytes = slice(bytes, cursor + TAMANHO_CABECALHO_CENTRAL, tamanho_nome)?;
        let nome = decodifica_nome(nome_bytes)?;
        if !nomes.insert(nome.clone()) {
            return Err(ZipError::DuplicateEntry(nome));
        }

        let offset_local = offset_local as usize;
        if offset_local >= offset_central {
            return Err(ZipError::InvalidFormat(
                "cabeçalho local aponta para dentro do diretório central".into(),
            ));
        }
        if read_u32(bytes, offset_local)? != ASSINATURA_LOCAL {
            return Err(ZipError::InvalidSignature);
        }
        let flags_local = read_u16(bytes, offset_local + 6)?;
        let metodo_local = read_u16(bytes, offset_local + 8)?;
        let crc_local = read_u32(bytes, offset_local + 14)?;
        let tamanho_comprimido_local = read_u32(bytes, offset_local + 18)?;
        let tamanho_local = read_u32(bytes, offset_local + 22)?;
        let tamanho_nome_local = read_u16(bytes, offset_local + 26)? as usize;
        let tamanho_extra_local = read_u16(bytes, offset_local + 28)? as usize;
        if flags_local & FLAG_CRIPTOGRAFADA != 0 {
            return Err(ZipError::Encrypted);
        }
        if metodo_local != METODO_ARMAZENADO {
            return Err(ZipError::UnsupportedCompression(metodo_local));
        }
        if tamanho_comprimido_local == u32::MAX || tamanho_local == u32::MAX {
            return Err(ZipError::Zip64Unsupported);
        }
        let extra_local = slice(
            bytes,
            offset_local + TAMANHO_CABECALHO_LOCAL + tamanho_nome_local,
            tamanho_extra_local,
        )?;
        if tem_campo_extra_zip64(extra_local) {
            return Err(ZipError::Zip64Unsupported);
        }
        let nome_local = slice(
            bytes,
            offset_local + TAMANHO_CABECALHO_LOCAL,
            tamanho_nome_local,
        )?;
        if nome_local != nome_bytes {
            return Err(ZipError::InvalidFormat(
                "nome do cabeçalho local difere do diretório central".into(),
            ));
        }
        if flags & FLAG_DESCRITOR_DADOS == 0
            && (crc_local != crc_esperado
                || tamanho_comprimido_local != tamanho_comprimido
                || tamanho_local != tamanho)
        {
            return Err(ZipError::InvalidFormat(
                "cabeçalho local inconsistente com o diretório central".into(),
            ));
        }

        let inicio_dados = offset_local
            .checked_add(TAMANHO_CABECALHO_LOCAL)
            .and_then(|v| v.checked_add(tamanho_nome_local))
            .and_then(|v| v.checked_add(tamanho_extra_local))
            .ok_or(ZipError::Truncated)?;
        let fim_dados = inicio_dados
            .checked_add(tamanho as usize)
            .ok_or(ZipError::Truncated)?;
        if fim_dados > offset_central {
            return Err(ZipError::Truncated);
        }
        let dados = slice(bytes, inicio_dados, tamanho as usize)?;
        let crc_calculado = crc32(dados);
        if crc_calculado != crc_esperado {
            return Err(ZipError::CrcMismatch {
                name: nome.clone(),
                expected: crc_esperado,
                actual: crc_calculado,
            });
        }
        let eh_diretorio = nome.ends_with('/');
        entradas.push(ZipEntry {
            name: nome,
            data: dados.to_vec(),
            is_dir: eh_diretorio,
        });
        cursor = fim_registro;
    }
    if cursor != fim_central {
        return Err(ZipError::InvalidFormat(
            "registros do diretório central não batem com o tamanho declarado".into(),
        ));
    }
    Ok(entradas)
}

/// Localiza a assinatura do EOCD varrendo do fim para o começo (o ZIP pode ter
/// comentário de até 65535 bytes depois dele).
fn encontra_eocd(bytes: &[u8]) -> Result<usize, ZipError> {
    if bytes.len() < TAMANHO_EOCD {
        return Err(ZipError::Truncated);
    }
    let ultimo = bytes.len() - TAMANHO_EOCD;
    let limite = ultimo.saturating_sub(0xFFFF);
    let mut pos = ultimo;
    loop {
        if read_u32(bytes, pos)? == ASSINATURA_EOCD {
            let comentario = read_u16(bytes, pos + 20)? as usize;
            if pos + TAMANHO_EOCD + comentario <= bytes.len() {
                return Ok(pos);
            }
        }
        if pos == limite {
            return Err(ZipError::InvalidSignature);
        }
        pos -= 1;
    }
}

/// `true` quando o campo extra contém o id ZIP64 (`0x0001`).
fn tem_campo_extra_zip64(extra: &[u8]) -> bool {
    let mut pos = 0;
    while pos + 4 <= extra.len() {
        let id = u16::from_le_bytes([extra[pos], extra[pos + 1]]);
        let tamanho = u16::from_le_bytes([extra[pos + 2], extra[pos + 3]]) as usize;
        if id == CAMPO_EXTRA_ZIP64 {
            return true;
        }
        pos += 4 + tamanho;
    }
    false
}

/// Decodifica o nome da entrada: UTF-8 estrito, sem NUL e não vazio.
fn decodifica_nome(bytes: &[u8]) -> Result<String, ZipError> {
    if bytes.is_empty() || bytes.contains(&0) {
        return Err(ZipError::InvalidName(
            String::from_utf8_lossy(bytes).into_owned(),
        ));
    }
    match std::str::from_utf8(bytes) {
        Ok(nome) => Ok(nome.to_string()),
        Err(_) => Err(ZipError::InvalidName(
            String::from_utf8_lossy(bytes).into_owned(),
        )),
    }
}

fn push_u16(out: &mut Vec<u8>, valor: u16) {
    out.extend_from_slice(&valor.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, valor: u32) {
    out.extend_from_slice(&valor.to_le_bytes());
}

fn slice(bytes: &[u8], offset: usize, len: usize) -> Result<&[u8], ZipError> {
    let fim = offset.checked_add(len).ok_or(ZipError::Truncated)?;
    bytes.get(offset..fim).ok_or(ZipError::Truncated)
}

fn read_u16(bytes: &[u8], offset: usize) -> Result<u16, ZipError> {
    let fatia = slice(bytes, offset, 2)?;
    Ok(u16::from_le_bytes([fatia[0], fatia[1]]))
}

fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, ZipError> {
    let fatia = slice(bytes, offset, 4)?;
    Ok(u32::from_le_bytes([fatia[0], fatia[1], fatia[2], fatia[3]]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// 2023-11-14T22:13:20Z.
    const FIXO_MS: i64 = 1_700_000_000_000;

    /// ZIP externo pequeno, armazenado, gerado com o `zipfile` do Python
    /// (`ZIP_STORED`, data fixa 2024-05-06 07:08:10): `externo.txt`, o
    /// diretório `pasta/` e `pasta/acentuado-ção.txt`.
    const ZIP_EXTERNO_PYTHON_HEX: &str = concat!(
        "504b03041400000000000539a658b891b9371a0000001a0000000b00000065787465726e6f2e74787467657261646f20",
        "706f7220707974686f6e207a697066696c650a504b03041400000000000539a658000000000000000000000000060000",
        "0070617374612f504b03041400000800000539a6586b7ef80510000000100000001900000070617374612f6163656e74",
        "7561646f2dc3a7c3a36f2e747874636f6e746575646f2065787465726e6f504b010214001400000000000539a658b891",
        "b9371a0000001a0000000b000000000000000000000080010000000065787465726e6f2e747874504b01021400140000",
        "0000000539a65800000000000000000000000006000000000000000000100000004300000070617374612f504b010214",
        "001400000800000539a6586b7ef805100000001000000019000000000000000000000080016700000070617374612f61",
        "63656e747561646f2dc3a7c3a36f2e747874504b05060000000003000300b4000000ae0000000000",
    );

    fn zip_de_exemplo() -> Vec<u8> {
        let mut writer = ZipWriter::new();
        writer
            .add_entry("ola.txt", "Olá, mundo!".as_bytes(), FIXO_MS)
            .unwrap();
        writer
            .add_entry("binario.bin", &[0u8, 1, 2, 0xFE, 0xFF], FIXO_MS)
            .unwrap();
        writer.add_entry("vazio.bin", &[], FIXO_MS).unwrap();
        writer
            .add_entry("acento/ção-🚀.txt", "emoji e acento".as_bytes(), FIXO_MS)
            .unwrap();
        writer.add_directory("pasta", FIXO_MS).unwrap();
        writer.finish().unwrap()
    }

    fn hex_decodifica(hex: &str) -> Vec<u8> {
        let limpo: String = hex.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(limpo.len() % 2, 0, "hex com número ímpar de dígitos");
        (0..limpo.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&limpo[i..i + 2], 16).unwrap())
            .collect()
    }

    /// Entrada crua para montar ZIPs "à mão" nos testes de erro.
    struct EntradaCrua<'a> {
        nome: &'a str,
        dados: &'a [u8],
        metodo: u16,
        flags: u16,
        extra_central: &'a [u8],
    }

    impl<'a> EntradaCrua<'a> {
        fn nova(nome: &'a str, dados: &'a [u8]) -> Self {
            Self {
                nome,
                dados,
                metodo: METODO_ARMAZENADO,
                flags: 0,
                extra_central: &[],
            }
        }
    }

    /// Monta um ZIP com cabeçalhos locais/central sob medida, para exercitar
    /// caminhos que o [`ZipWriter`] recusa por construção.
    fn monta_zip_cru(entradas: &[EntradaCrua<'_>]) -> Vec<u8> {
        let data_hora = dos_date_time(FIXO_MS);
        let mut out = Vec::new();
        let mut central = Vec::new();
        for entrada in entradas {
            let offset = out.len() as u32;
            let crc = crc32(entrada.dados);
            let tamanho = entrada.dados.len() as u32;
            let nome = entrada.nome.as_bytes();
            let com_descritor = entrada.flags & FLAG_DESCRITOR_DADOS != 0;
            let (crc_local, tamanho_local) = if com_descritor {
                (0, 0)
            } else {
                (crc, tamanho)
            };

            push_u32(&mut out, ASSINATURA_LOCAL);
            push_u16(&mut out, 20);
            push_u16(&mut out, entrada.flags);
            push_u16(&mut out, entrada.metodo);
            push_u16(&mut out, data_hora.time);
            push_u16(&mut out, data_hora.date);
            push_u32(&mut out, crc_local);
            push_u32(&mut out, tamanho_local);
            push_u32(&mut out, tamanho_local);
            push_u16(&mut out, nome.len() as u16);
            push_u16(&mut out, 0);
            out.extend_from_slice(nome);
            out.extend_from_slice(entrada.dados);
            if com_descritor {
                push_u32(&mut out, 0x0807_4b50);
                push_u32(&mut out, crc);
                push_u32(&mut out, tamanho);
                push_u32(&mut out, tamanho);
            }

            push_u32(&mut central, ASSINATURA_CENTRAL);
            push_u16(&mut central, 20);
            push_u16(&mut central, 20);
            push_u16(&mut central, entrada.flags);
            push_u16(&mut central, entrada.metodo);
            push_u16(&mut central, data_hora.time);
            push_u16(&mut central, data_hora.date);
            push_u32(&mut central, crc);
            push_u32(&mut central, tamanho);
            push_u32(&mut central, tamanho);
            push_u16(&mut central, nome.len() as u16);
            push_u16(&mut central, entrada.extra_central.len() as u16);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u32(&mut central, 0);
            push_u32(&mut central, offset);
            central.extend_from_slice(nome);
            central.extend_from_slice(entrada.extra_central);
        }
        let offset_central = out.len() as u32;
        out.extend_from_slice(&central);
        let tamanho_central = central.len() as u32;
        push_u32(&mut out, ASSINATURA_EOCD);
        push_u16(&mut out, 0);
        push_u16(&mut out, 0);
        push_u16(&mut out, entradas.len() as u16);
        push_u16(&mut out, entradas.len() as u16);
        push_u32(&mut out, tamanho_central);
        push_u32(&mut out, offset_central);
        push_u16(&mut out, 0);
        out
    }

    #[test]
    fn crc32_vetor_conhecido() {
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(
            crc32(b"The quick brown fox jumps over the lazy dog"),
            0x414F_A339
        );
    }

    #[test]
    fn dos_date_time_converte_e_satura() {
        // 2026-12-19T12:34:56Z.
        let dos = dos_date_time(1_797_683_696_000);
        assert_eq!(dos.time, (12 << 11) | (34 << 5) | (56 / 2));
        assert_eq!(dos.date, ((2026 - 1980) << 9) | (12 << 5) | 19);
        // Antes de 1980 satura no mínimo representável.
        let dos = dos_date_time(0);
        assert_eq!(dos.time, 0);
        assert_eq!(dos.date, (1 << 5) | 1);
        // Depois de 2107 satura no máximo representável.
        let dos = dos_date_time(i64::MAX);
        assert_eq!(dos.date, (127 << 9) | (12 << 5) | 31);
        assert_eq!(dos.time, (23 << 11) | (59 << 5) | (58 / 2));
    }

    #[test]
    fn roundtrip_multiplas_entradas() {
        let zip = zip_de_exemplo();
        let entradas = read_zip(&zip).expect("ZIP escrito deve ser lido");
        let esperado: Vec<(&str, Vec<u8>, bool)> = vec![
            ("ola.txt", "Olá, mundo!".as_bytes().to_vec(), false),
            ("binario.bin", vec![0u8, 1, 2, 0xFE, 0xFF], false),
            ("vazio.bin", Vec::new(), false),
            (
                "acento/ção-🚀.txt",
                "emoji e acento".as_bytes().to_vec(),
                false,
            ),
            ("pasta/", Vec::new(), true),
        ];
        assert_eq!(entradas.len(), esperado.len());
        for (entrada, (nome, dados, eh_diretorio)) in entradas.iter().zip(&esperado) {
            assert_eq!(entrada.name, *nome);
            assert_eq!(entrada.data, *dados);
            assert_eq!(entrada.is_dir, *eh_diretorio);
            assert_eq!(crc32(&entrada.data), crc32(dados));
        }
    }

    #[test]
    fn roundtrip_zip_vazio() {
        let zip = ZipWriter::new().finish().unwrap();
        assert_eq!(zip.len(), TAMANHO_EOCD);
        assert!(read_zip(&zip).unwrap().is_empty());
    }

    #[test]
    fn le_zip_externo_gerado_pelo_python() {
        let bytes = hex_decodifica(ZIP_EXTERNO_PYTHON_HEX);
        let entradas = read_zip(&bytes).expect("fixture externa deve ser lida");
        let nomes: Vec<&str> = entradas.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(nomes, ["externo.txt", "pasta/", "pasta/acentuado-ção.txt"]);
        assert_eq!(entradas[0].data, b"gerado por python zipfile\n");
        assert!(!entradas[0].is_dir);
        assert!(entradas[1].is_dir);
        assert!(entradas[1].data.is_empty());
        assert_eq!(entradas[2].data, b"conteudo externo");
    }

    #[test]
    fn le_entrada_com_data_descriptor() {
        let zip = monta_zip_cru(&[EntradaCrua {
            flags: FLAG_DESCRITOR_DADOS,
            ..EntradaCrua::nova("descritor.txt", b"dados com descritor")
        }]);
        let entradas = read_zip(&zip).expect("data descriptor é suportado na leitura");
        assert_eq!(entradas[0].name, "descritor.txt");
        assert_eq!(entradas[0].data, b"dados com descritor");
    }

    #[test]
    fn zip_escrito_e_aceito_pelo_tar_do_sistema() {
        // Validação externa com `tar -tf`. No Windows o tar é o bsdtar e lê
        // ZIP; se o tar não existir (ou for o GNU tar, que não lê ZIP), o
        // teste é ignorado.
        let zip = zip_de_exemplo();
        let unico = format!(
            "calmon-zip-{}-{}.zip",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let caminho = std::env::temp_dir().join(unico);
        std::fs::write(&caminho, &zip).expect("grava ZIP temporário");
        let saida = Command::new("tar").arg("-tf").arg(&caminho).output();
        let _ = std::fs::remove_file(&caminho);
        let Ok(saida) = saida else {
            return; // tar ausente: nada a validar
        };
        if !saida.status.success() {
            return; // tar presente mas sem suporte a ZIP (GNU tar)
        }
        let listagem = String::from_utf8_lossy(&saida.stdout);
        for nome in ["ola.txt", "binario.bin", "vazio.bin", "pasta/"] {
            assert!(listagem.contains(nome), "tar não listou {nome}: {listagem}");
        }
    }

    #[test]
    fn rejeita_zip_truncado() {
        let zip = zip_de_exemplo();
        let truncado = &zip[..zip.len() - 4];
        assert!(matches!(
            read_zip(truncado),
            Err(ZipError::InvalidSignature) | Err(ZipError::Truncated)
        ));
        assert_eq!(read_zip(&[]).unwrap_err(), ZipError::Truncated);
        // Buffer pequeno demais para o cabeçalho local depois do EOCD.
        let mut cortado = zip.clone();
        cortado.truncate(20);
        assert!(read_zip(&cortado).is_err());
    }

    #[test]
    fn rejeita_crc_divergente() {
        let alvo = b"conteudo-unico-para-localizar";
        let mut writer = ZipWriter::new();
        writer.add_entry("dado.txt", alvo, FIXO_MS).unwrap();
        let mut bytes = writer.finish().unwrap();
        let pos = bytes
            .windows(alvo.len())
            .position(|janela| janela == alvo)
            .expect("dados presentes no ZIP");
        bytes[pos] ^= 0xFF;
        match read_zip(&bytes) {
            Err(ZipError::CrcMismatch { name, .. }) => assert_eq!(name, "dado.txt"),
            outro => panic!("esperava CrcMismatch, veio {outro:?}"),
        }
    }

    #[test]
    fn rejeita_metodo_deflate() {
        let zip = monta_zip_cru(&[EntradaCrua {
            metodo: 8,
            ..EntradaCrua::nova("x.txt", b"abc")
        }]);
        assert_eq!(
            read_zip(&zip).unwrap_err(),
            ZipError::UnsupportedCompression(8)
        );
    }

    #[test]
    fn rejeita_entrada_criptografada() {
        let zip = monta_zip_cru(&[EntradaCrua {
            flags: FLAG_CRIPTOGRAFADA,
            ..EntradaCrua::nova("x.txt", b"abc")
        }]);
        assert_eq!(read_zip(&zip).unwrap_err(), ZipError::Encrypted);
    }

    #[test]
    fn rejeita_zip64() {
        // Sentinela no EOCD (contagem de entradas).
        let mut zip = monta_zip_cru(&[EntradaCrua::nova("x.txt", b"abc")]);
        let eocd = zip.len() - TAMANHO_EOCD;
        zip[eocd + 10..eocd + 12].copy_from_slice(&u16::MAX.to_le_bytes());
        assert_eq!(read_zip(&zip).unwrap_err(), ZipError::Zip64Unsupported);
        // Campo extra 0x0001 no diretório central.
        let zip = monta_zip_cru(&[EntradaCrua {
            extra_central: &[0x01, 0x00, 0x00, 0x00],
            ..EntradaCrua::nova("x.txt", b"abc")
        }]);
        assert_eq!(read_zip(&zip).unwrap_err(), ZipError::Zip64Unsupported);
    }

    #[test]
    fn rejeita_entrada_duplicada() {
        let zip = monta_zip_cru(&[
            EntradaCrua::nova("x.txt", b"a"),
            EntradaCrua::nova("x.txt", b"b"),
        ]);
        assert_eq!(
            read_zip(&zip).unwrap_err(),
            ZipError::DuplicateEntry("x.txt".into())
        );
        let mut writer = ZipWriter::new();
        writer.add_entry("x.txt", b"a", FIXO_MS).unwrap();
        assert_eq!(
            writer.add_entry("x.txt", b"b", FIXO_MS).unwrap_err(),
            ZipError::DuplicateEntry("x.txt".into())
        );
    }

    #[test]
    fn rejeita_nome_invalido() {
        let mut writer = ZipWriter::new();
        assert!(matches!(
            writer.add_entry("", b"a", FIXO_MS),
            Err(ZipError::InvalidName(_))
        ));
        assert!(matches!(
            writer.add_entry("a\0b", b"a", FIXO_MS),
            Err(ZipError::InvalidName(_))
        ));
        let longo = "a".repeat(u16::MAX as usize + 1);
        assert!(matches!(
            writer.add_entry(&longo, b"a", FIXO_MS),
            Err(ZipError::InvalidName(_))
        ));
        // Nome não UTF-8 na leitura (bit 11 desligado na entrada crua).
        let mut zip = monta_zip_cru(&[EntradaCrua::nova("ok.txt", b"a")]);
        let mut i = 0;
        while i + 6 <= zip.len() {
            if &zip[i..i + 6] == b"ok.txt" {
                zip[i] = 0xFF;
            }
            i += 1;
        }
        assert!(matches!(read_zip(&zip), Err(ZipError::InvalidName(_))));
    }

    #[test]
    fn diretorio_exige_barra_e_dados_vazios() {
        let mut writer = ZipWriter::new();
        writer.add_entry("pasta/", &[], FIXO_MS).unwrap();
        assert!(matches!(
            writer.add_entry("outra/", b"x", FIXO_MS),
            Err(ZipError::InvalidFormat(_))
        ));
    }
}
