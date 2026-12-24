/** Contrato dos artefatos determinísticos gerados pelo worker Python (sem IA). */
import { apiJson } from './api';

export interface PythonArtifactFile {
  filename: string;
  mime_type: string;
  size_bytes: number;
  data_base64: string;
}

export interface PythonArtifactsStatus {
  available: boolean;
  url: string;
  kind: string | null;
  artifacts: Record<string, boolean> | null;
  tts: { kokoro_onnx?: boolean; piper?: boolean } | null;
}

export interface SpreadsheetArtifactInput {
  title: string;
  columns: string[];
  rows?: unknown[][];
  format?: 'xlsx' | 'csv';
  sheet_name?: string;
}

export interface SlideArtifactInput {
  title: string;
  bullets?: string[];
  notes?: string;
}

export interface SlidesArtifactInput {
  title: string;
  subtitle?: string;
  slides?: SlideArtifactInput[];
}

export interface PdfArtifactInput {
  title: string;
  sections?: Array<{ title: string; bullets?: string[] }>;
}

export interface ImageRenderInput {
  title?: string;
  subtitle?: string;
  items?: string[];
  width?: number;
  height?: number;
  background?: string;
  accent?: string;
  text_color?: string;
}

export interface AnimationFrameInput {
  title?: string;
  subtitle?: string;
  items?: string[];
}

export interface AnimationRenderInput {
  frames: AnimationFrameInput[];
  fps?: number;
  width?: number;
  height?: number;
  background?: string;
  accent?: string;
  text_color?: string;
}

export interface NotebookCellInput {
  type?: 'markdown' | 'code';
  source: string;
}

export interface NotebookArtifactInput {
  title: string;
  cells?: NotebookCellInput[];
}

export interface ChartRenderInput {
  title?: string;
  labels: string[];
  values: number[];
  kind?: 'bar' | 'line';
  width?: number;
  height?: number;
  accent?: string;
  background?: string;
  text_color?: string;
}

export interface DashboardArtifactInput {
  title: string;
  kpis?: Array<{ label: string; value: string }>;
  columns?: string[];
  rows?: unknown[][];
}

export interface DocumentSectionInput {
  title?: string;
  body?: string;
  bullets?: string[];
}

export interface DocumentArtifactInput {
  title: string;
  sections?: DocumentSectionInput[];
}

export const fetchPythonArtifactsStatus = (): Promise<PythonArtifactsStatus> =>
  apiJson<PythonArtifactsStatus>('/python/artifacts/status');

const postArtifact = <T,>(path: string, input: T): Promise<PythonArtifactFile> =>
  apiJson<PythonArtifactFile>(path, { method: 'POST', body: JSON.stringify(input) });

export const generatePythonSpreadsheet = (
  input: SpreadsheetArtifactInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/spreadsheet', input);

export const generatePythonSlides = (
  input: SlidesArtifactInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/slides', input);

export const generatePythonPdf = (input: PdfArtifactInput): Promise<PythonArtifactFile> =>
  postArtifact('/python/artifacts/pdf', input);

export const generatePythonImage = (input: ImageRenderInput): Promise<PythonArtifactFile> =>
  postArtifact('/python/artifacts/image', input);

export const generatePythonAnimation = (
  input: AnimationRenderInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/animation', input);

export const generatePythonNotebook = (
  input: NotebookArtifactInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/notebook', input);

export const generatePythonChart = (
  input: ChartRenderInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/chart', input);

export const generatePythonDashboard = (
  input: DashboardArtifactInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/dashboard', input);

export const generatePythonDocument = (
  input: DocumentArtifactInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/document', input);

export const generatePythonVideo = (
  input: AnimationRenderInput
): Promise<PythonArtifactFile> => postArtifact('/python/artifacts/video', input);

export const artifactDataUrl = (file: PythonArtifactFile): string =>
  `data:${file.mime_type};base64,${file.data_base64}`;

export function artifactSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Dispara o download do arquivo base64 gerado pelo worker Python. */
export function downloadPythonArtifact(file: PythonArtifactFile): void {
  const anchor = document.createElement('a');
  anchor.href = artifactDataUrl(file);
  anchor.download = file.filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** Rota indisponível neste runtime (worker desligado ou router ausente). */
export function isPythonArtifactsUnavailable(reason: unknown): boolean {
  const status = (reason as { status?: number } | null)?.status;
  return status === 404 || status === 405 || status === 503;
}
