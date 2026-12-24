import { useState } from 'react';
import {
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Presentation,
  Table2,
} from 'lucide-react';
import {
  downloadPythonArtifact,
  generatePythonDocument,
  generatePythonPdf,
  generatePythonSlides,
} from '../lib/pythonArtifacts';
import { Badge, Button, Table, TableBody, TableHead, TableRow, Td, Th } from './ui';

type Payload = Record<string, unknown>;

const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

const objectList = (value: unknown): Payload[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Payload => Boolean(item) && typeof item === 'object' && !Array.isArray(item)
      )
    : [];

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : [];

/**
 * Prévia rica de um artefato do chat (`artifact_payload`): poster PNG/SVG,
 * slides de PPTX, seções de PDF e tabelas de planilha — em vez de despejar o
 * JSON no texto.
 */
export function ArtifactPreview({ payload }: { payload: Payload }) {
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const kind = text(payload.kind) || 'documento';
  const title = text(payload.title) || 'Artefato gerado';
  const subtitle = text(payload.subtitle);
  const svg = text(payload.svg_markup);
  const slides = objectList(payload.slides);
  const sections = objectList(payload.sections);
  const columns = stringList(payload.columns);
  const rows = Array.isArray(payload.rows) ? (payload.rows as unknown[][]) : [];
  // O backend pode passar a incluir a mídia do turno: o preview já a exibe.
  const imageUrl =
    text(payload.image_url) || text(payload.imageUrl) || text(payload.data_url);
  const videoUrl = text(payload.video_url) || text(payload.videoUrl);
  const audioUrl = text(payload.audio_url) || text(payload.audioUrl);

  const Icon =
    kind === 'png' ? ImageIcon : kind === 'pptx' ? Presentation : kind === 'pdf' ? FileText : Table2;

  const download = () => {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${kind}-${title
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'artefato'}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard indisponível
    }
  };

  /** Exporta o conteúdo do artefato em arquivo real pelo worker Python. */
  const exportFile = async (target: 'pptx' | 'pdf' | 'docx' | 'svg') => {
    setExporting(target);
    setExportError(null);
    try {
      if (target === 'svg') {
        const blob = new Blob([svg], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50) || 'poster'}.svg`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        return;
      }
      const sectionInput = sections.map((section) => ({
        title: text(section.heading) || text(section.title),
        body: text(section.body),
        bullets: stringList(section.highlights),
      }));
      const file =
        target === 'pptx'
          ? await generatePythonSlides({
              title,
              subtitle,
              slides: slides.map((slide) => ({
                title: text(slide.title),
                bullets: stringList(slide.bullets),
                notes: text(slide.speakerNotes),
              })),
            })
          : target === 'pdf'
            ? await generatePythonPdf({ title, sections: sectionInput })
            : await generatePythonDocument({ title, sections: sectionInput });
      downloadPythonArtifact(file);
    } catch (reason) {
      setExportError(
        reason instanceof Error && reason.message
          ? reason.message
          : 'Falha ao exportar o artefato.'
      );
    } finally {
      setExporting(null);
    }
  };

  return (
    <section
      aria-label={`Artefato ${title}`}
      className="mt-2 overflow-hidden rounded-xl border border-[#EAE6DF] bg-[#FDFBF7]"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-[#EAE6DF] px-3 py-2">
        <Icon size={14} aria-hidden="true" className="text-[#8C877E]" />
        <span className="text-[12px] font-medium text-[#1E1D1B]">{title}</span>
        <Badge tone="accent">{kind}</Badge>
        <div className="ml-auto flex items-center gap-1.5">
          {slides.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void exportFile('pptx')}
              disabled={exporting !== null}
              icon={<Presentation size={12} aria-hidden="true" />}
            >
              {exporting === 'pptx' ? 'Gerando…' : 'Baixar PPTX'}
            </Button>
          ) : null}
          {sections.length > 0 ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void exportFile('pdf')}
                disabled={exporting !== null}
                icon={<FileText size={12} aria-hidden="true" />}
              >
                {exporting === 'pdf' ? 'Gerando…' : 'Baixar PDF'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void exportFile('docx')}
                disabled={exporting !== null}
                icon={<FileText size={12} aria-hidden="true" />}
              >
                {exporting === 'docx' ? 'Gerando…' : 'Baixar DOCX'}
              </Button>
            </>
          ) : null}
          {svg ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void exportFile('svg')}
              icon={<ImageIcon size={12} aria-hidden="true" />}
            >
              Baixar SVG
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void copy()}
            icon={<Copy size={12} aria-hidden="true" />}
          >
            {copied ? 'Copiado' : 'Copiar'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={download}
            icon={<Download size={12} aria-hidden="true" />}
          >
            JSON
          </Button>
        </div>
      </header>

      {exportError ? (
        <p role="alert" className="m-0 border-b border-[#EAE6DF] px-3 py-2 text-[11.5px] text-[#B4473A]">
          {exportError}
        </p>
      ) : null}

      {subtitle ? (
        <p className="m-0 px-3 pt-2 text-[11.5px] text-[#7A756C]">{subtitle}</p>
      ) : null}

      {imageUrl ? (
        <img
          src={imageUrl}
          alt={title}
          className="block w-full bg-white object-contain"
        />
      ) : null}
      {videoUrl ? (
        <video controls src={videoUrl} className="block w-full bg-black" />
      ) : null}
      {audioUrl ? <audio controls src={audioUrl} className="block w-full p-3" /> : null}

      {svg ? (
        <img
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
          alt={title}
          className="block w-full bg-white"
        />
      ) : null}

      {slides.length > 0 ? (
        <ol className="m-0 flex list-none flex-col gap-2 p-3">
          {slides.map((slide, index) => (
            <li
              key={index}
              className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2"
            >
              <p className="m-0 flex items-center gap-1.5 text-[12px] font-medium text-[#1E1D1B]">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[#EFECE5] text-[10px] text-[#57534E]">
                  {index + 1}
                </span>
                {text(slide.title) || `Slide ${index + 1}`}
              </p>
              {text(slide.subtitle) ? (
                <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">{text(slide.subtitle)}</p>
              ) : null}
              {stringList(slide.bullets).length > 0 ? (
                <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                  {stringList(slide.bullets).map((bullet) => (
                    <li key={bullet} className="flex items-start gap-1.5 text-[11.5px] text-[#4A4640]">
                      <span
                        className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#D98A6C]"
                        aria-hidden="true"
                      />
                      {bullet}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}

      {sections.length > 0 ? (
        <div className="flex flex-col gap-2 p-3">
          {sections.map((section, index) => (
            <article key={index} className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2">
              <h3 className="m-0 text-[12px] font-semibold text-[#1E1D1B]">
                {text(section.heading) || text(section.title) || `Seção ${index + 1}`}
              </h3>
              {text(section.body) ? (
                <p className="m-0 mt-0.5 text-[11.5px] leading-relaxed text-[#4A4640]">
                  {text(section.body)}
                </p>
              ) : null}
              {stringList(section.highlights).length > 0 ? (
                <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                  {stringList(section.highlights).map((highlight) => (
                    <li key={highlight} className="text-[11px] text-[#6E6A63]">
                      • {highlight}
                    </li>
                  ))}
                </ul>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {columns.length > 0 && rows.length > 0 ? (
        <div className="overflow-x-auto p-3">
          <Table className="text-[11.5px]">
            <TableHead>
              <TableRow>
                {columns.map((column) => (
                  <Th key={column}>{column}</Th>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row, index) => (
                <TableRow key={index}>
                  {columns.map((column, columnIndex) => (
                    <Td key={column}>{text(row?.[columnIndex]) || '—'}</Td>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {!svg && slides.length === 0 && sections.length === 0 && columns.length === 0 ? (
        <pre className="m-0 max-h-[260px] overflow-auto px-3 py-2 text-[10.5px] leading-relaxed text-[#4A4640] thin-scroll">
          {JSON.stringify(payload, null, 2).slice(0, 4000)}
        </pre>
      ) : null}
    </section>
  );
}
