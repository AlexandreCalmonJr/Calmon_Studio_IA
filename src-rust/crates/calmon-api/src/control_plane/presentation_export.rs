//! Materialização binária dos artefatos de apresentação (PPTX e PDF).
//!
//! A rota `POST /api/v1/presentations/:id/export` devolve o artefato
//! ESTRUTURADO (`{artifact}`) do motor de artefatos; este módulo gera o
//! ARQUIVO de verdade a partir do deck persistido, sem IA e sem dependências
//! novas:
//!
//! - **PPTX**: pacote OOXML mínimo montado com o [`ZipWriter`] do control
//!   plane: tipos de conteúdo, relationships do pacote, apresentação,
//!   slide master/layout/tema mínimos e um slide por slide do deck com título
//!   e bullets. Fontes e cores neutras; nenhum asset externo é embutido.
//! - **PDF**: PDF 1.4 escrito à mão, uma página por slide, fonte Helvetica
//!   (Type1 padrão, sem embutir fonte), título e bullets, com tabela xref e
//!   trailer corretos.
//!
//! PNG não é materializado aqui (não há rasterizador): a rota responde 501 e
//! o artefato SVG do export estruturado continua sendo o caminho do PNG.
//!
//! ## Diferenças declaradas
//!
//! - O texto é normalizado antes de ir para os arquivos: quebras de linha e
//!   tabs viram espaço (uma linha de texto por parágrafo) e caracteres de
//!   controle são descartados, porque não são válidos nem em XML 1.0 nem em
//!   literais PDF.
//! - No PDF, caracteres fora do WinAnsiEncoding (o conjunto do Helvetica com
//!   `/Encoding /WinAnsiEncoding`) viram `?`; acentos e pontuação tipográfica
//!   comum em português são preservados.
//! - No PDF, o corpo encolhe a fonte (12→8 pt) para caber na página; se nem em
//!   8 pt couber, as linhas excedentes são cortadas com reticências.
//! - Deck sem slides (dado semeado) gera um slide/página de fallback com o
//!   título do deck, para nunca produzir um PPTX sem slide nem um PDF sem
//!   página.

use calmon_storage::js_string;
use serde_json::Value;

use crate::control_plane::zip::{ZipError, ZipWriter};

// ---------------------------------------------------------------------------
// Tipo do arquivo exportado.
// ---------------------------------------------------------------------------

/// Formato binário materializado pela rota de export de arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresentationFileKind {
    /// Apresentação OOXML (`.pptx`).
    Pptx,
    /// Documento PDF 1.4 (`.pdf`).
    Pdf,
}

impl PresentationFileKind {
    /// Converte o rótulo já normalizado (`pptx`/`pdf`); `None` para o resto.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "pptx" => Some(Self::Pptx),
            "pdf" => Some(Self::Pdf),
            _ => None,
        }
    }

    /// Rótulo usado no nome do arquivo (`<slug>-<kind>.<ext>`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pptx => "pptx",
            Self::Pdf => "pdf",
        }
    }

    /// Extensão do arquivo.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Pptx => "pptx",
            Self::Pdf => "pdf",
        }
    }

    /// `Content-Type` do arquivo.
    pub fn content_type(self) -> &'static str {
        match self {
            Self::Pptx => {
                "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            }
            Self::Pdf => "application/pdf",
        }
    }
}

// ---------------------------------------------------------------------------
// Leitura do deck.
// ---------------------------------------------------------------------------

/// Slide já normalizado para a materialização.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ExportSlide {
    title: String,
    bullets: Vec<String>,
}

/// Texto de um campo JSON com o `String(value)` do JS.
fn text_field(value: Option<&Value>) -> String {
    value.map(js_string).unwrap_or_default()
}

/// Remove quebras de linha, tabs e controles que não são válidos em XML/PDF.
fn clean_text(raw: &str) -> String {
    raw.chars()
        .map(|character| match character {
            '\r' | '\n' | '\t' => ' ',
            character if (character as u32) < 0x20 => ' ',
            character => character,
        })
        .collect()
}

/// Título do deck (fallback `Apresentação` quando vazio).
fn deck_title(deck: &Value) -> String {
    let title = clean_text(&text_field(deck.get("title")));
    if title.trim().is_empty() {
        "Apresentação".to_owned()
    } else {
        title
    }
}

/// Slides do deck com título e bullets já normalizados.
///
/// Deck sem slides ganha um slide de fallback com o título do deck: um PPTX
/// sem slide e um PDF sem página seriam arquivos degenerados.
fn deck_slides(deck: &Value) -> Vec<ExportSlide> {
    let mut slides: Vec<ExportSlide> = deck
        .get("slides")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .enumerate()
                .map(|(index, slide)| {
                    let title = clean_text(&text_field(slide.get("title")));
                    let title = if title.trim().is_empty() {
                        format!("Slide {}", index + 1)
                    } else {
                        title
                    };
                    let bullets = slide
                        .get("bullets")
                        .and_then(Value::as_array)
                        .map(|items| {
                            items
                                .iter()
                                .map(|item| clean_text(&js_string(item)))
                                .filter(|item| !item.trim().is_empty())
                                .collect()
                        })
                        .unwrap_or_default();
                    ExportSlide { title, bullets }
                })
                .collect()
        })
        .unwrap_or_default();
    if slides.is_empty() {
        slides.push(ExportSlide {
            title: deck_title(deck),
            bullets: Vec::new(),
        });
    }
    slides
}

/// Slug ASCII do nome do arquivo: minúsculas, acentos dobrados, runs de
/// separadores viram `-`, limite de 60 caracteres e fallback `apresentacao`.
pub fn presentation_file_slug(title: &str) -> String {
    let mut slug = String::new();
    let mut pending_dash = false;
    for character in title.to_lowercase().chars() {
        match fold_slug_char(character) {
            Some(folded) => {
                if pending_dash && !slug.is_empty() {
                    slug.push('-');
                }
                pending_dash = false;
                slug.push(folded);
            }
            None => pending_dash = true,
        }
    }
    let limited: String = slug.chars().take(60).collect();
    let limited = limited.trim_matches('-');
    if limited.is_empty() {
        "apresentacao".to_owned()
    } else {
        limited.to_owned()
    }
}

/// Caractere ASCII equivalente (ou ele mesmo) para o slug do arquivo.
fn fold_slug_char(character: char) -> Option<char> {
    if character.is_ascii_alphanumeric() {
        return Some(character);
    }
    let folded = match character {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'ç' => 'c',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        _ => return None,
    };
    Some(folded)
}

// ---------------------------------------------------------------------------
// PPTX (OOXML mínimo).
// ---------------------------------------------------------------------------

const XML_DECL: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const NS_A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_OFFICE_DOCUMENT: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const REL_SLIDE_MASTER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster";
const REL_SLIDE_LAYOUT: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout";
const REL_SLIDE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";
const REL_THEME: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";

/// `p:spTree` vazio (group shape properties obrigatórias).
const EMPTY_SP_TREE: &str = r#"<p:spTree>
  <p:nvGrpSpPr>
    <p:cNvPr id="1" name=""/>
    <p:cNvGrpSpPr/>
    <p:nvPr/>
  </p:nvGrpSpPr>
  <p:grpSpPr>
    <a:xfrm>
      <a:off x="0" y="0"/>
      <a:ext cx="0" cy="0"/>
      <a:chOff x="0" y="0"/>
      <a:chExt cx="0" cy="0"/>
    </a:xfrm>
  </p:grpSpPr>
</p:spTree>"#;

/// Escapa texto para XML (`&` primeiro, como o `escapeXml` do Node).
fn escape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for character in raw.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            character => out.push(character),
        }
    }
    out
}

/// `[Content_Types].xml` com um Override por slide.
fn content_types_xml(slide_count: usize) -> String {
    let mut slide_overrides = String::new();
    for index in 1..=slide_count {
        slide_overrides.push_str(&format!(
            r#"<Override PartName="/ppt/slides/slide{index}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#
        ));
    }
    format!(
        r#"{XML_DECL}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  {slide_overrides}
</Types>"#
    )
}

/// `_rels/.rels`: o documento principal é `ppt/presentation.xml`.
fn package_rels_xml() -> String {
    format!(
        r#"{XML_DECL}
<Relationships xmlns="{NS_REL}">
  <Relationship Id="rId1" Type="{REL_OFFICE_DOCUMENT}" Target="ppt/presentation.xml"/>
</Relationships>"#
    )
}

/// `ppt/presentation.xml`: tamanho 16:9, master e um `p:sldId` por slide.
fn presentation_xml(slide_count: usize) -> String {
    let slide_ids: String = (1..=slide_count)
        .map(|index| format!(r#"<p:sldId id="{}" r:id="rId{}"/>"#, index + 255, index + 1))
        .collect();
    format!(
        r#"{XML_DECL}
<p:presentation xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>{slide_ids}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>"#
    )
}

/// `ppt/_rels/presentation.xml.rels`: master + um slide por `rId`.
fn presentation_rels_xml(slide_count: usize) -> String {
    let mut slides = String::new();
    for index in 1..=slide_count {
        slides.push_str(&format!(
            r#"<Relationship Id="rId{}" Type="{REL_SLIDE}" Target="slides/slide{index}.xml"/>"#,
            index + 1
        ));
    }
    format!(
        r#"{XML_DECL}
<Relationships xmlns="{NS_REL}">
  <Relationship Id="rId1" Type="{REL_SLIDE_MASTER}" Target="slideMasters/slideMaster1.xml"/>
  {slides}
</Relationships>"#
    )
}

/// `ppt/slideMasters/slideMaster1.xml` mínimo (um layout, tema e clrMap).
fn slide_master_xml() -> String {
    format!(
        r#"{XML_DECL}
<p:sldMaster xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">
  <p:cSld>
    <p:bg>
      <p:bgRef idx="1001">
        <a:schemeClr val="bg1"/>
      </p:bgRef>
    </p:bg>
    {EMPTY_SP_TREE}
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>
      <a:lvl1pPr>
        <a:defRPr sz="3200" b="1">
          <a:solidFill><a:schemeClr val="tx1"/></a:solidFill>
          <a:latin typeface="Calibri Light"/>
        </a:defRPr>
      </a:lvl1pPr>
    </p:titleStyle>
    <p:bodyStyle>
      <a:lvl1pPr>
        <a:defRPr sz="1800">
          <a:solidFill><a:schemeClr val="tx1"/></a:solidFill>
          <a:latin typeface="Calibri"/>
        </a:defRPr>
      </a:lvl1pPr>
    </p:bodyStyle>
    <p:otherStyle>
      <a:lvl1pPr>
        <a:defRPr sz="1800">
          <a:solidFill><a:schemeClr val="tx1"/></a:solidFill>
          <a:latin typeface="Calibri"/>
        </a:defRPr>
      </a:lvl1pPr>
    </p:otherStyle>
  </p:txStyles>
</p:sldMaster>"#
    )
}

/// `ppt/slideMasters/_rels/slideMaster1.xml.rels`: layout + tema.
fn slide_master_rels_xml() -> String {
    format!(
        r#"{XML_DECL}
<Relationships xmlns="{NS_REL}">
  <Relationship Id="rId1" Type="{REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="{REL_THEME}" Target="../theme/theme1.xml"/>
</Relationships>"#
    )
}

/// `ppt/slideLayouts/slideLayout1.xml`: layout branco (sem placeholders).
fn slide_layout_xml() -> String {
    format!(
        r#"{XML_DECL}
<p:sldLayout xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}" type="blank" preserve="1">
  <p:cSld name="Branco">
    {EMPTY_SP_TREE}
  </p:cSld>
  <p:clrMapOvr>
    <a:masterClrMapping/>
  </p:clrMapOvr>
</p:sldLayout>"#
    )
}

/// `ppt/slideLayouts/_rels/slideLayout1.xml.rels`: volta para o master.
fn slide_layout_rels_xml() -> String {
    format!(
        r#"{XML_DECL}
<Relationships xmlns="{NS_REL}">
  <Relationship Id="rId1" Type="{REL_SLIDE_MASTER}" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>"#
    )
}

/// `ppt/theme/theme1.xml`: esquema de cores/fontes e fmtScheme completos.
fn theme_xml() -> String {
    format!(
        r#"{XML_DECL}
<a:theme xmlns:a="{NS_A}" name="Calmon Studio">
  <a:themeElements>
    <a:clrScheme name="Calmon Studio">
      <a:dk1><a:srgbClr val="1F2937"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="111827"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="F97316"/></a:accent1>
      <a:accent2><a:srgbClr val="FB923C"/></a:accent2>
      <a:accent3><a:srgbClr val="2563EB"/></a:accent3>
      <a:accent4><a:srgbClr val="10B981"/></a:accent4>
      <a:accent5><a:srgbClr val="8B5CF6"/></a:accent5>
      <a:accent6><a:srgbClr val="EF4444"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Calmon Studio">
      <a:majorFont>
        <a:latin typeface="Calibri Light"/>
        <a:ea typeface=""/>
        <a:cs typeface=""/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface=""/>
        <a:cs typeface=""/>
      </a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Calmon Studio">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>"#
    )
}

/// `ppt/slides/slideN.xml`: caixa de título e caixa de bullets (layout branco).
fn slide_xml(slide: &ExportSlide) -> String {
    let mut paragraphs = String::new();
    for bullet in &slide.bullets {
        paragraphs.push_str(&format!(
            r#"<a:p>
  <a:pPr marL="285750" indent="-285750">
    <a:buFont typeface="Arial"/>
    <a:buChar char="•"/>
  </a:pPr>
  <a:r>
    <a:rPr lang="pt-BR" sz="1800">
      <a:solidFill><a:srgbClr val="374151"/></a:solidFill>
      <a:latin typeface="Calibri"/>
    </a:rPr>
    <a:t>{}</a:t>
  </a:r>
  <a:endParaRPr lang="pt-BR" sz="1800"/>
</a:p>"#,
            escape_xml(bullet)
        ));
    }
    if paragraphs.is_empty() {
        paragraphs.push_str(r#"<a:p><a:endParaRPr lang="pt-BR"/></a:p>"#);
    }
    let title = escape_xml(&slide.title);
    format!(
        r#"{XML_DECL}
<p:sld xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Título"/>
          <p:cNvSpPr>
            <a:spLocks noGrp="1"/>
          </p:cNvSpPr>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="457200" y="274320"/>
            <a:ext cx="11277600" cy="1188720"/>
          </a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr anchor="b"><a:normAutofit/></a:bodyPr>
          <a:lstStyle/>
          <a:p>
            <a:r>
              <a:rPr lang="pt-BR" sz="3200" b="1">
                <a:solidFill><a:srgbClr val="1F2937"/></a:solidFill>
                <a:latin typeface="Calibri Light"/>
              </a:rPr>
              <a:t>{title}</a:t>
            </a:r>
            <a:endParaRPr lang="pt-BR" sz="3200"/>
          </a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="3" name="Conteúdo"/>
          <p:cNvSpPr>
            <a:spLocks noGrp="1"/>
          </p:cNvSpPr>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="457200" y="1600200"/>
            <a:ext cx="11277600" cy="4800600"/>
          </a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr anchor="t"><a:normAutofit/></a:bodyPr>
          <a:lstStyle/>
          {paragraphs}
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr>
    <a:masterClrMapping/>
  </p:clrMapOvr>
</p:sld>"#
    )
}

/// `ppt/slides/_rels/slideN.xml.rels`: cada slide aponta para o layout.
fn slide_rels_xml() -> String {
    format!(
        r#"{XML_DECL}
<Relationships xmlns="{NS_REL}">
  <Relationship Id="rId1" Type="{REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>"#
    )
}

/// Materializa o deck como PPTX (pacote OOXML com entradas armazenadas).
///
/// `modified_ms` é o timestamp Unix em milissegundos gravado nas datas DOS
/// das entradas do ZIP.
pub fn build_presentation_pptx(deck: &Value, modified_ms: i64) -> Result<Vec<u8>, ZipError> {
    let slides = deck_slides(deck);
    let mut zip = ZipWriter::new();
    zip.add_entry(
        "[Content_Types].xml",
        content_types_xml(slides.len()).as_bytes(),
        modified_ms,
    )?;
    zip.add_entry("_rels/.rels", package_rels_xml().as_bytes(), modified_ms)?;
    zip.add_entry(
        "ppt/presentation.xml",
        presentation_xml(slides.len()).as_bytes(),
        modified_ms,
    )?;
    zip.add_entry(
        "ppt/_rels/presentation.xml.rels",
        presentation_rels_xml(slides.len()).as_bytes(),
        modified_ms,
    )?;
    zip.add_entry(
        "ppt/slideMasters/slideMaster1.xml",
        slide_master_xml().as_bytes(),
        modified_ms,
    )?;
    zip.add_entry(
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        slide_master_rels_xml().as_bytes(),
        modified_ms,
    )?;
    zip.add_entry(
        "ppt/slideLayouts/slideLayout1.xml",
        slide_layout_xml().as_bytes(),
        modified_ms,
    )?;
    zip.add_entry(
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        slide_layout_rels_xml().as_bytes(),
        modified_ms,
    )?;
    zip.add_entry("ppt/theme/theme1.xml", theme_xml().as_bytes(), modified_ms)?;
    for (index, slide) in slides.iter().enumerate() {
        let number = index + 1;
        zip.add_entry(
            &format!("ppt/slides/slide{number}.xml"),
            slide_xml(slide).as_bytes(),
            modified_ms,
        )?;
        zip.add_entry(
            &format!("ppt/slides/_rels/slide{number}.xml.rels"),
            slide_rels_xml().as_bytes(),
            modified_ms,
        )?;
    }
    zip.finish()
}

// ---------------------------------------------------------------------------
// PDF 1.4 escrito à mão.
// ---------------------------------------------------------------------------

/// Largura da página em pontos (10 in, 16:9).
const PAGE_WIDTH: i64 = 720;
/// Altura da página em pontos.
const PAGE_HEIGHT: i64 = 405;
/// Margem horizontal do texto.
const MARGIN_X: i64 = 48;
/// Largura útil do texto.
const TEXT_WIDTH: i64 = PAGE_WIDTH - 2 * MARGIN_X;
/// Tamanho do título do slide.
const TITLE_SIZE: u32 = 22;
/// Linhas máximas do título.
const MAX_TITLE_LINES: usize = 3;
/// Tamanhos tentados para o corpo, do maior ao menor.
const BODY_SIZES: [u32; 5] = [12, 11, 10, 9, 8];
/// Tamanho do rodapé.
const FOOTER_SIZE: u32 = 8;
/// Cor do título (cinza-azulado escuro).
const TITLE_COLOR: (f64, f64, f64) = (0.122, 0.161, 0.220);
/// Cor do corpo.
const BODY_COLOR: (f64, f64, f64) = (0.216, 0.255, 0.314);
/// Cor do rodapé.
const FOOTER_COLOR: (f64, f64, f64) = (0.478, 0.502, 0.545);

/// Acumulador de objetos PDF com a tabela de offsets do xref.
struct PdfWriter {
    out: Vec<u8>,
    offsets: Vec<usize>,
}

impl PdfWriter {
    /// Cabeçalho `%PDF-1.4` + comentário binário recomendado pela especificação.
    fn new() -> Self {
        let mut out = b"%PDF-1.4\n".to_vec();
        out.extend_from_slice(b"%\xE2\xE3\xCF\xD3\n");
        Self {
            out,
            offsets: Vec::new(),
        }
    }

    /// Grava `id 0 obj ... endobj` (ids em ordem crescente).
    fn object(&mut self, id: usize, body: &[u8]) {
        debug_assert_eq!(self.offsets.len() + 1, id, "objetos PDF fora de ordem");
        self.offsets.push(self.out.len());
        self.out
            .extend_from_slice(format!("{id} 0 obj\n").as_bytes());
        self.out.extend_from_slice(body);
        self.out.extend_from_slice(b"\nendobj\n");
    }

    /// Grava um objeto de stream com `/Length` exato.
    fn stream_object(&mut self, id: usize, stream: &[u8]) {
        let mut body = format!("<< /Length {} >>\nstream\n", stream.len()).into_bytes();
        body.extend_from_slice(stream);
        body.extend_from_slice(b"\nendstream");
        self.object(id, &body);
    }

    /// Fecha com a tabela xref, o trailer e `%%EOF`.
    fn finish(mut self, root_id: usize) -> Vec<u8> {
        let xref_offset = self.out.len();
        let size = self.offsets.len() + 1;
        self.out
            .extend_from_slice(format!("xref\n0 {size}\n").as_bytes());
        self.out.extend_from_slice(b"0000000000 65535 f \n");
        for offset in &self.offsets {
            self.out
                .extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        self.out.extend_from_slice(
            format!(
                "trailer\n<< /Size {size} /Root {root_id} 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
            )
            .as_bytes(),
        );
        self.out
    }
}

/// Materializa o deck como PDF 1.4: uma página por slide, Helvetica.
pub fn build_presentation_pdf(deck: &Value) -> Vec<u8> {
    let title = deck_title(deck);
    let slides = deck_slides(deck);
    let total = slides.len();
    // Ids: 1 catálogo, 2 páginas, 3+2i página, 4+2i conteúdo, depois as fontes.
    let bold_id = 3 + 2 * total;
    let regular_id = bold_id + 1;

    let mut writer = PdfWriter::new();
    writer.object(1, b"<< /Type /Catalog /Pages 2 0 R >>");
    let kids = (0..total)
        .map(|index| format!("{} 0 R", 3 + 2 * index))
        .collect::<Vec<_>>()
        .join(" ");
    writer.object(
        2,
        format!("<< /Type /Pages /Kids [{kids}] /Count {total} >>").as_bytes(),
    );
    for (index, slide) in slides.iter().enumerate() {
        let page_id = 3 + 2 * index;
        let content_id = page_id + 1;
        writer.object(
            page_id,
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_WIDTH} {PAGE_HEIGHT}] \
                 /Resources << /Font << /F1 {bold_id} 0 R /F2 {regular_id} 0 R >> >> \
                 /Contents {content_id} 0 R >>"
            )
            .as_bytes(),
        );
        let content = page_content(&title, slide, index + 1, total);
        writer.stream_object(content_id, &content);
    }
    writer.object(
        bold_id,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    );
    writer.object(
        regular_id,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    );
    writer.finish(1)
}

/// Conteúdo de uma página: título, filete, bullets e rodapé.
fn page_content(deck_title: &str, slide: &ExportSlide, page: usize, total: usize) -> Vec<u8> {
    let mut out = Vec::new();

    // Título do slide (no máximo 3 linhas).
    let title_capacity = line_capacity(TITLE_SIZE, true);
    let mut title_lines = wrap_text(&slide.title, title_capacity);
    if title_lines.len() > MAX_TITLE_LINES {
        title_lines.truncate(MAX_TITLE_LINES);
        if let Some(last) = title_lines.last_mut() {
            while last.chars().count() + 1 > title_capacity {
                last.pop();
            }
            last.push('…');
        }
    }

    let mut cursor = PAGE_HEIGHT - 50;
    for line in &title_lines {
        push_text_line(
            &mut out,
            "F1",
            TITLE_SIZE,
            MARGIN_X,
            cursor,
            TITLE_COLOR,
            line,
        );
        cursor -= 26;
    }
    let rule_y = cursor + 10;
    out.extend_from_slice(
        format!(
            "0.850 0.870 0.900 RG 1 w {MARGIN_X} {rule_y} m {} {rule_y} l S\n",
            PAGE_WIDTH - MARGIN_X
        )
        .as_bytes(),
    );
    let body_top = rule_y - 20;
    let body_bottom = 40;

    // Corpo: maior tamanho em que todas as linhas cabem.
    let mut chosen: Option<(u32, Vec<String>)> = None;
    for size in BODY_SIZES {
        let lines = body_lines(slide, size);
        let height = lines.len() as i64 * i64::from(size + 4);
        if body_top - height >= body_bottom {
            chosen = Some((size, lines));
            break;
        }
    }
    let (size, mut lines) = match chosen {
        Some(chosen) => chosen,
        None => {
            let size = BODY_SIZES[BODY_SIZES.len() - 1];
            let mut lines = body_lines(slide, size);
            let max_lines = ((body_top - body_bottom) / i64::from(size + 4)).max(1) as usize;
            if lines.len() > max_lines {
                lines.truncate(max_lines);
                if let Some(last) = lines.last_mut() {
                    last.push('…');
                }
            }
            (size, lines)
        }
    };
    let mut y = body_top;
    for line in lines.drain(..) {
        push_text_line(&mut out, "F2", size, MARGIN_X, y, BODY_COLOR, &line);
        y -= i64::from(size + 4);
    }

    // Rodapé: título do deck e paginação.
    let footer_capacity = line_capacity(FOOTER_SIZE, false);
    let mut footer = format!("{deck_title} · {page}/{total}");
    if footer.chars().count() > footer_capacity {
        footer = footer
            .chars()
            .take(footer_capacity.saturating_sub(1))
            .collect();
        footer.push('…');
    }
    push_text_line(
        &mut out,
        "F2",
        FOOTER_SIZE,
        MARGIN_X,
        22,
        FOOTER_COLOR,
        &footer,
    );
    out
}

/// Linhas do corpo: cada bullet com prefixo `•`, continuações indentadas.
fn body_lines(slide: &ExportSlide, size: u32) -> Vec<String> {
    let capacity = line_capacity(size, false);
    let mut lines = Vec::new();
    for bullet in &slide.bullets {
        for (index, line) in wrap_text(&format!("• {bullet}"), capacity)
            .into_iter()
            .enumerate()
        {
            if index == 0 {
                lines.push(line);
            } else {
                lines.push(format!("  {line}"));
            }
        }
    }
    lines
}

/// Capacidade aproximada de caracteres por linha para um tamanho de fonte.
fn line_capacity(font_size: u32, bold: bool) -> usize {
    let per_char = f64::from(font_size) * if bold { 0.62 } else { 0.55 };
    ((TEXT_WIDTH as f64) / per_char).floor().max(1.0) as usize
}

/// Quebra `text` em linhas de no máximo `max_chars` caracteres.
///
/// Quebra por palavra; só corta uma palavra no meio quando ela sozinha não
/// cabe na linha inteira.
fn wrap_text(text: &str, max_chars: usize) -> Vec<String> {
    let max_chars = max_chars.max(1);
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_len = 0usize;

    for raw_word in text.split_whitespace() {
        let mut rest: Vec<char> = raw_word.chars().collect();
        while !rest.is_empty() {
            let separator = usize::from(!current.is_empty());
            let available = max_chars.saturating_sub(current_len + separator);
            let word_len = rest.len();
            if word_len <= available {
                if separator == 1 {
                    current.push(' ');
                }
                current.extend(rest.drain(..));
                current_len += separator + word_len;
            } else if !current.is_empty() {
                lines.push(std::mem::take(&mut current));
                current_len = 0;
            } else {
                // Palavra maior que a linha inteira: corta no limite.
                let take = max_chars.min(rest.len());
                current.extend(rest.drain(..take));
                lines.push(std::mem::take(&mut current));
                current_len = 0;
            }
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

/// Escreve uma linha de texto PDF (cor, fonte, tamanho e posição absoluta).
fn push_text_line(
    out: &mut Vec<u8>,
    font: &str,
    size: u32,
    x: i64,
    y: i64,
    color: (f64, f64, f64),
    text: &str,
) {
    out.extend_from_slice(
        format!(
            "{:.3} {:.3} {:.3} rg BT /{font} {size} Tf {x} {y} Td (",
            color.0, color.1, color.2
        )
        .as_bytes(),
    );
    push_pdf_literal(out, text);
    out.extend_from_slice(b") Tj ET\n");
}

/// Escreve um literal PDF escapando `\`, `(` e `)` e codificando em WinAnsi.
fn push_pdf_literal(out: &mut Vec<u8>, text: &str) {
    for character in text.chars() {
        match character {
            '\\' => out.extend_from_slice(b"\\\\"),
            '(' => out.extend_from_slice(b"\\("),
            ')' => out.extend_from_slice(b"\\)"),
            '\r' | '\n' | '\t' => out.push(b' '),
            character if (character as u32) < 0x20 => out.push(b' '),
            character => out.push(winansi_byte(character).unwrap_or(b'?')),
        }
    }
}

/// Byte do WinAnsiEncoding (CP1252) para o caractere, quando representável.
fn winansi_byte(character: char) -> Option<u8> {
    let code = character as u32;
    // ASCII imprimível e o trecho 0xA0..=0xFF são iguais em Latin-1/WinAnsi.
    if (0x20..=0x7E).contains(&code) || (0xA0..=0xFF).contains(&code) {
        return Some(code as u8);
    }
    let mapped = match character {
        '€' => 0x80,
        '‚' => 0x82,
        'ƒ' => 0x83,
        '„' => 0x84,
        '…' => 0x85,
        '†' => 0x86,
        '‡' => 0x87,
        'ˆ' => 0x88,
        '‰' => 0x89,
        'Š' => 0x8A,
        '‹' => 0x8B,
        'Œ' => 0x8C,
        'Ž' => 0x8E,
        '\u{2018}' => 0x91,
        '\u{2019}' => 0x92,
        '\u{201C}' => 0x93,
        '\u{201D}' => 0x94,
        '•' => 0x95,
        '–' => 0x96,
        '—' => 0x97,
        '˜' => 0x98,
        '™' => 0x99,
        'š' => 0x9A,
        '›' => 0x9B,
        'œ' => 0x9C,
        'ž' => 0x9E,
        'Ÿ' => 0x9F,
        _ => return None,
    };
    Some(mapped)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::zip::read_zip;
    use serde_json::json;

    /// 2023-11-14T22:13:20Z.
    const FIXO_MS: i64 = 1_700_000_000_000;

    fn deck() -> Value {
        json!({
            "id": "deck_1",
            "title": "Deck Semente",
            "subtitle": "Sub",
            "slides": [
                {
                    "id": "s1",
                    "title": "Abertura & Visão <Geral>",
                    "bullets": ["Primeiro ponto", "Segundo ponto com \"aspas\""],
                    "layout": "titulo"
                },
                {
                    "id": "s2",
                    "title": "Métrica",
                    "bullets": [],
                    "layout": "metrica"
                }
            ]
        })
    }

    #[test]
    fn pptx_reabre_com_os_entries_obrigatorios() {
        let bytes = build_presentation_pptx(&deck(), FIXO_MS).unwrap();
        let entries = read_zip(&bytes).expect("PPTX deve ser um ZIP válido");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        for required in [
            "[Content_Types].xml",
            "_rels/.rels",
            "ppt/presentation.xml",
            "ppt/_rels/presentation.xml.rels",
            "ppt/slideMasters/slideMaster1.xml",
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            "ppt/slideLayouts/slideLayout1.xml",
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            "ppt/theme/theme1.xml",
            "ppt/slides/slide1.xml",
            "ppt/slides/_rels/slide1.xml.rels",
            "ppt/slides/slide2.xml",
            "ppt/slides/_rels/slide2.xml.rels",
        ] {
            assert!(names.contains(&required), "faltou {required}: {names:?}");
        }

        // Todo XML é UTF-8 com declaração e fecha no último `>`.
        for entry in &entries {
            if entry.name.ends_with(".xml") || entry.name.ends_with(".rels") {
                let text = std::str::from_utf8(&entry.data).expect("XML em UTF-8");
                assert!(text.starts_with("<?xml"), "{}", entry.name);
                assert!(text.ends_with('>'), "{}", entry.name);
            }
        }

        // O [Content_Types].xml declara cada parte usada.
        let content_types = entries
            .iter()
            .find(|entry| entry.name == "[Content_Types].xml")
            .unwrap();
        let content_types = std::str::from_utf8(&content_types.data).unwrap();
        for part in [
            "/ppt/presentation.xml",
            "/ppt/slideMasters/slideMaster1.xml",
            "/ppt/slideLayouts/slideLayout1.xml",
            "/ppt/theme/theme1.xml",
            "/ppt/slides/slide1.xml",
            "/ppt/slides/slide2.xml",
        ] {
            assert!(
                content_types.contains(&format!("PartName=\"{part}\"")),
                "sem Override para {part}"
            );
        }

        // Texto escapado no slide e ids corretos na apresentação.
        let slide1 = entries
            .iter()
            .find(|entry| entry.name == "ppt/slides/slide1.xml")
            .unwrap();
        let slide1 = std::str::from_utf8(&slide1.data).unwrap();
        assert!(slide1.contains("Abertura &amp; Visão &lt;Geral&gt;"));
        assert!(slide1.contains("Segundo ponto com &quot;aspas&quot;"));
        let presentation = entries
            .iter()
            .find(|entry| entry.name == "ppt/presentation.xml")
            .unwrap();
        let presentation = std::str::from_utf8(&presentation.data).unwrap();
        assert!(presentation.contains(r#"<p:sldId id="256" r:id="rId2"/>"#));
        assert!(presentation.contains(r#"<p:sldId id="257" r:id="rId3"/>"#));
    }

    #[test]
    fn pptx_sem_slides_gera_slide_de_fallback() {
        let bytes = build_presentation_pptx(&json!({"title": "Vazio"}), FIXO_MS).unwrap();
        let entries = read_zip(&bytes).unwrap();
        assert!(entries
            .iter()
            .any(|entry| entry.name == "ppt/slides/slide1.xml"));
        let slide = entries
            .iter()
            .find(|entry| entry.name == "ppt/slides/slide1.xml")
            .unwrap();
        assert!(std::str::from_utf8(&slide.data).unwrap().contains("Vazio"));
    }

    /// Índice da última ocorrência de `needle` em `haystack`.
    fn last_index(haystack: &[u8], needle: &[u8]) -> usize {
        haystack
            .windows(needle.len())
            .rposition(|window| window == needle)
            .unwrap_or_else(|| panic!("{needle:?} ausente"))
    }

    #[test]
    fn pdf_tem_header_xref_e_eof() {
        let bytes = build_presentation_pdf(&deck());
        assert!(bytes.starts_with(b"%PDF-1.4"));

        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("/Type /Catalog"));
        assert!(text.contains("/BaseFont /Helvetica-Bold"));
        assert!(text.contains("/BaseFont /Helvetica"));
        assert!(text.contains("/Encoding /WinAnsiEncoding"));
        // Acentos viram bytes WinAnsi (não UTF-8), então o texto lossy só
        // preserva o trecho ASCII.
        assert!(text.contains("(Abertura & Vis"));
        // Exatamente uma página por slide (o "s" de /Pages não casa com o "/").
        assert_eq!(text.matches("/Type /Page /").count(), 2);

        // startxref aponta para a tabela xref...
        let startxref = last_index(&bytes, b"startxref");
        let digits: Vec<u8> = bytes[startxref + b"startxref".len()..]
            .iter()
            .copied()
            .skip_while(|byte| !byte.is_ascii_digit())
            .take_while(|byte| byte.is_ascii_digit())
            .collect();
        let offset: usize = std::str::from_utf8(&digits).unwrap().parse().unwrap();
        assert_eq!(&bytes[offset..offset + 4], b"xref");

        // ...e cada offset da tabela aponta para o `id 0 obj` correspondente.
        let trailer = last_index(&bytes, b"trailer");
        let xref_text = std::str::from_utf8(&bytes[offset..trailer]).unwrap();
        let mut lines = xref_text.lines();
        assert_eq!(lines.next(), Some("xref"));
        let size: usize = lines
            .next()
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(lines.next(), Some("0000000000 65535 f "));
        for id in 1..size {
            let entry = lines.next().unwrap();
            let object_offset: usize = entry[..10].parse().unwrap();
            let expected = format!("{id} 0 obj");
            assert!(
                bytes[object_offset..].starts_with(expected.as_bytes()),
                "xref do objeto {id} aponta para {object_offset}"
            );
        }

        assert!(bytes.ends_with(b"%%EOF\n"));
    }

    #[test]
    fn pdf_sem_slides_gera_uma_pagina_de_fallback() {
        let bytes = build_presentation_pdf(&json!({"title": "Vazio"}));
        let text = String::from_utf8_lossy(&bytes);
        assert_eq!(text.matches("/Type /Page /").count(), 1);
        assert!(bytes.ends_with(b"%%EOF\n"));
    }

    #[test]
    fn pdf_escapa_parenteses_e_barra_invertida() {
        let deck = json!({
            "title": "Deck",
            "slides": [{"id": "s", "title": "Fechamento (Q1) \\ ano", "bullets": ["a (b)"]}]
        });
        let bytes = build_presentation_pdf(&deck);
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains(r"(Fechamento \(Q1\) \\ ano)"), "{text}");
        // O bullet `•` é o byte WinAnsi 0x95: só os parênteses são checáveis
        // como texto UTF-8 após a conversão lossy.
        assert!(text.contains(r"a \(b\))"), "{text}");
    }

    #[test]
    fn slug_do_arquivo_e_ascii_e_limitado() {
        assert_eq!(presentation_file_slug("Deck Semente"), "deck-semente");
        assert_eq!(
            presentation_file_slug("Apresentação Estratégica"),
            "apresentacao-estrategica"
        );
        assert_eq!(presentation_file_slug("  "), "apresentacao");
        assert_eq!(presentation_file_slug("---"), "apresentacao");
        assert_eq!(presentation_file_slug("A/B\\C:D"), "a-b-c-d");
        let long = "a".repeat(200);
        assert_eq!(presentation_file_slug(&long).len(), 60);
    }

    #[test]
    fn quebra_de_linha_respeita_a_largura() {
        let lines = wrap_text("uma palavra grande demais para a linha", 10);
        assert!(lines.iter().all(|line| line.chars().count() <= 10));
        assert_eq!(wrap_text("", 10), vec![String::new()]);
        // Palavra maior que a linha é cortada em pedaços.
        let lines = wrap_text("aaaaaaaaaaaaaaa", 5);
        assert_eq!(lines, vec!["aaaaa", "aaaaa", "aaaaa"]);
    }

    #[test]
    fn texto_de_controle_e_normalizado() {
        assert_eq!(clean_text("a\nb\tc\u{7}d"), "a b c d");
    }
}
