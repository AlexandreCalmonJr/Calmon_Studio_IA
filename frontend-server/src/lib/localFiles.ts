/**
 * Contratos e helpers da aba Explorador de Arquivos (workspace real).
 *
 * Fontes no backend:
 * - GET  /workspace/projects                     → projetos ("pastas") do workspace;
 * - GET  /workspace/projects/:id/file?path=...   → conteúdo de um arquivo;
 * - POST /workspace/projects/:id/open-folder     → abrir a pasta no sistema;
 * - GET  /workspace/projects/:id/export-zip      → download do projeto em .zip;
 * - GET  /knowledge/documents                   → status RAG por basename.
 */
import { API_BASE, apiJson } from './api';

export interface WorkspaceProject {
  id: string;
  name?: string;
  path?: string;
  description?: string;
  files?: string[];
  file_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface WorkspaceFileContent {
  path: string;
  content: string;
  source?: string;
}

export interface OpenFolderResult {
  status?: string;
  path?: string;
  message?: string;
}

/** Campos usados do documento indexado; o backend pode devolver mais. */
export interface KnowledgeDocumentSummary {
  name: string;
  category?: string;
  chunks?: number;
  size_bytes?: number;
  file_type?: string;
  indexed_at?: string;
}

export const fetchWorkspaceProjectList = (): Promise<WorkspaceProject[]> =>
  apiJson<WorkspaceProject[]>('/workspace/projects');

export const fetchProjectFileContent = (
  projectId: string,
  filePath: string
): Promise<WorkspaceFileContent> =>
  apiJson<WorkspaceFileContent>(
    `/workspace/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(filePath)}`
  );

export const requestOpenProjectFolder = (projectId: string): Promise<OpenFolderResult> =>
  apiJson<OpenFolderResult>(`/workspace/projects/${encodeURIComponent(projectId)}/open-folder`, {
    method: 'POST',
  });

/** URL de download do .zip (mesma origem, sessão por cookie). */
export const projectZipUrl = (projectId: string): string =>
  `${API_BASE}/workspace/projects/${encodeURIComponent(projectId)}/export-zip`;

export const fetchKnowledgeDocumentList = (): Promise<KnowledgeDocumentSummary[]> =>
  apiJson<KnowledgeDocumentSummary[]>('/knowledge/documents');

// --- Classificação por tipo -------------------------------------------------

export type FileFilterId = 'todos' | 'documentos' | 'imagens' | 'codigo' | 'audio-video';

export type FileKind =
  | 'pdf'
  | 'md'
  | 'image'
  | 'csv'
  | 'video'
  | 'audio'
  | 'code'
  | 'doc'
  | 'other';

export type RagStatus = 'Indexado' | 'Não indexado' | 'Indisponível';

const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'tiff', 'tif',
]);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'wma']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v', 'wmv', 'ogv']);
const SPREADSHEET_EXTENSIONS = new Set(['csv', 'tsv', 'xls', 'xlsx']);
const DOCUMENT_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'pdf', 'doc', 'docx', 'csv', 'tsv', 'log', 'rtf', 'odt',
  'xls', 'xlsx', 'ppt', 'pptx',
]);
const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'py', 'java', 'go', 'rs',
  'rb', 'php', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'swift', 'kt', 'kts', 'css',
  'scss', 'sass', 'less', 'html', 'htm', 'vue', 'svelte', 'sh', 'bash', 'zsh', 'ps1',
  'sql', 'yaml', 'yml', 'xml', 'toml', 'ini', 'env', 'dockerfile', 'gradle', 'lua',
]);
const MEDIA_EXTENSIONS = new Set([...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS]);
const CODE_FILE_NAMES = new Set([
  'dockerfile', 'makefile', 'procfile', 'gemfile', 'rakefile', 'cmakelists.txt', 'justfile',
]);
const BINARY_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  ...MEDIA_EXTENSIONS,
  'pdf', 'zip', 'gz', 'tar', '7z', 'rar', 'exe', 'dll', 'so', 'dylib', 'bin', 'dat',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'sqlite', 'sqlite3', 'db', 'parquet',
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'class', 'jar', 'wasm', 'lock',
]);

/** Normaliza separadores (o workspace pode misturar `\` e `/`) e remove `./`. */
export function normalizeFilePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/{2,}/g, '/');
}

export function fileName(filePath: string): string {
  const segments = normalizeFilePath(filePath).split('/');
  return segments[segments.length - 1] || filePath;
}

export function fileExtension(filePath: string): string {
  const name = fileName(filePath).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

/** Código/configuração: por extensão, nome conhecido ou dotfile (`.env`). */
export function isCodeLike(filePath: string): boolean {
  if (CODE_EXTENSIONS.has(fileExtension(filePath))) return true;
  const name = fileName(filePath).toLowerCase();
  return CODE_FILE_NAMES.has(name) || (name.startsWith('.') && name.length > 1);
}

export function fileKind(filePath: string): FileKind {
  const ext = fileExtension(filePath);
  if (ext === 'pdf') return 'pdf';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (SPREADSHEET_EXTENSIONS.has(ext)) return 'csv';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (isCodeLike(filePath)) return 'code';
  if (DOCUMENT_EXTENSIONS.has(ext)) return 'doc';
  return 'other';
}

export function fileMatchesFilter(filePath: string, filter: FileFilterId): boolean {
  const ext = fileExtension(filePath);
  switch (filter) {
    case 'documentos':
      return DOCUMENT_EXTENSIONS.has(ext);
    case 'imagens':
      return IMAGE_EXTENSIONS.has(ext);
    case 'codigo':
      return isCodeLike(filePath);
    case 'audio-video':
      return MEDIA_EXTENSIONS.has(ext);
    default:
      return true;
  }
}

/** Arquivos que não podem ser exibidos como texto no inspetor. */
export function isBinaryPath(filePath: string): boolean {
  return BINARY_EXTENSIONS.has(fileExtension(filePath));
}

/** Heurística para conteúdo retornado como texto mas binário na prática. */
export function looksBinaryContent(content: string): boolean {
  if (!content) return false;
  const sample = content.slice(0, 4096);
  if (sample.includes('\u0000')) return true;
  let control = 0;
  for (let index = 0; index < sample.length; index += 1) {
    const code = sample.charCodeAt(index);
    if (code < 9 || (code > 13 && code < 32)) control += 1;
  }
  return control / sample.length > 0.05;
}

// --- RAG --------------------------------------------------------------------

/** Nomes (basename) indexados no Knowledge, em minúsculas. */
export function indexedFileNames(documents: KnowledgeDocumentSummary[]): Set<string> {
  const names = new Set<string>();
  for (const doc of Array.isArray(documents) ? documents : []) {
    const name = (doc.name || '').trim();
    if (!name) continue;
    const normalized = normalizeFilePath(name).toLowerCase();
    names.add(normalized);
    names.add(fileName(normalized));
  }
  return names;
}

/** `null` quando o índice não pôde ser carregado: não inventamos "não indexado". */
export function ragStatusFor(filePath: string, indexed: Set<string> | null): RagStatus {
  if (!indexed) return 'Indisponível';
  return indexed.has(fileName(filePath).toLowerCase()) ? 'Indexado' : 'Não indexado';
}

// --- Projetos, pastas e filtros ---------------------------------------------

/** Arquivos mapeados: `file_count` quando presente, senão a lista de caminhos. */
export function countProjectFiles(project: WorkspaceProject | undefined | null): number {
  if (!project) return 0;
  if (typeof project.file_count === 'number' && Number.isFinite(project.file_count)) {
    return project.file_count;
  }
  return Array.isArray(project.files) ? project.files.length : 0;
}

export interface FolderNode {
  name: string;
  path: string;
  /** Arquivos sob esta pasta (recursivo). */
  count: number;
  children: FolderNode[];
}

interface MutableFolderNode {
  name: string;
  path: string;
  count: number;
  children: Map<string, MutableFolderNode>;
}

/** Árvore de diretórios derivada dos caminhos reais (até `maxDepth` níveis). */
export function buildFolderTree(files: string[], maxDepth = 2): FolderNode[] {
  const roots = new Map<string, MutableFolderNode>();
  for (const raw of files) {
    const segments = normalizeFilePath(raw).split('/').filter(Boolean);
    if (segments.length < 2) continue;
    let level = roots;
    const prefix: string[] = [];
    const depth = Math.min(segments.length - 1, maxDepth);
    for (let index = 0; index < depth; index += 1) {
      const name = segments[index];
      prefix.push(name);
      const nodePath = prefix.join('/');
      let node = level.get(name);
      if (!node) {
        node = { name, path: nodePath, count: 0, children: new Map() };
        level.set(name, node);
      }
      node.count += 1;
      level = node.children;
    }
  }
  const toArray = (nodes: Map<string, MutableFolderNode>): FolderNode[] =>
    [...nodes.values()]
      .map((node) => ({
        name: node.name,
        path: node.path,
        count: node.count,
        children: toArray(node.children),
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return toArray(roots);
}

export interface LocalFileFilters {
  query: string;
  filter: FileFilterId;
  /** Prefixo de pasta selecionada na árvore (ou `null`). */
  folder: string | null;
}

/** Busca por nome/caminho + filtro por extensão + pasta selecionada, em A-Z. */
export function filterProjectFiles(files: string[], filters: LocalFileFilters): string[] {
  const term = filters.query.trim().toLowerCase();
  return files
    .filter((file) => {
      const normalized = normalizeFilePath(file);
      if (filters.folder && !(normalized === filters.folder || normalized.startsWith(`${filters.folder}/`))) {
        return false;
      }
      if (!fileMatchesFilter(normalized, filters.filter)) return false;
      return !term || normalized.toLowerCase().includes(term);
    })
    .sort((a, b) => a.localeCompare(b));
}

// --- Conteúdo ---------------------------------------------------------------

/** O backend entrega no máximo 200 000 caracteres por arquivo. */
export const MAX_PREVIEW_CHARS = 80_000;

export interface PreviewExcerpt {
  text: string;
  truncated: boolean;
}

/** Limita o texto renderizado no inspetor para não travar o DOM. */
export function previewExcerpt(content: string, maxChars = MAX_PREVIEW_CHARS): PreviewExcerpt {
  if (content.length <= maxChars) return { text: content, truncated: false };
  return { text: content.slice(0, maxChars), truncated: true };
}

export function countLines(content: string): number {
  if (!content) return 0;
  return content.split('\n').length;
}

/** Tamanho real em bytes UTF-8 do conteúdo já carregado. */
export function utf8Size(content: string): number {
  return new TextEncoder().encode(content).length;
}

/** Data ISO legível; ausente ou inválida vira "—" (nunca uma data inventada). */
export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  return new Date(timestamp).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Rótulo humano da origem devolvida por `/workspace/projects/:id/file`. */
export function sourceLabel(source?: string): string {
  if (source === 'workspace_fs') return 'Sistema de arquivos';
  if (source === 'ide_store') return 'Editor IDE';
  return source || '—';
}
