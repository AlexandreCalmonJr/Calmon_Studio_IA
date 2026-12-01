import crypto from 'node:crypto';

export interface SqliteDbLike {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: Array<string | number | null>): { changes?: number | bigint };
    get(...params: Array<string | number | null>): unknown;
    all(...params: Array<string | number | null>): unknown[];
  };
}

export type FolderSourceType = 'pdf' | 'texto' | 'planilha' | 'link' | 'audio' | 'codigo';

export type FolderDeliverableKind =
  | 'audio_overview'
  | 'plano_aula'
  | 'mapa_mental'
  | 'flashcards'
  | 'quiz'
  | 'slides'
  | 'pdf'
  | 'planilha'
  | 'programa';

export interface AssistantFolder {
  id: string;
  user_id: string;
  name: string;
  color_hex: string;
  icon: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface AssistantFolderSource {
  id: string;
  folder_id: string;
  user_id: string;
  title: string;
  source_type: FolderSourceType;
  content: string;
  selected: boolean;
  created_at: string;
}

export interface AssistantFolderDeliverable {
  id: string;
  folder_id: string;
  user_id: string;
  kind: FolderDeliverableKind;
  title: string;
  content: string;
  created_at: string;
}

export interface FolderCitationHit {
  citationIndex: number;
  sourceId: string;
  sourceTitle: string;
  sourceType: FolderSourceType;
  excerpt: string;
  rrfScore: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function tokenize(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

function computeSparseScore(queryTokens: string[], docTokens: string[]): number {
  if (queryTokens.length === 0 || docTokens.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const tok of docTokens) {
    freq.set(tok, (freq.get(tok) || 0) + 1);
  }
  const k1 = 1.5;
  const b = 0.75;
  const avgDl = 120;
  const dl = docTokens.length;
  let score = 0;
  for (const q of queryTokens) {
    const tf = freq.get(q) || 0;
    if (tf > 0) {
      score += (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * dl) / avgDl));
    }
  }
  return score;
}

function computeTrigramVector(text: string): Map<string, number> {
  const clean = ` ${text.toLowerCase().replace(/\s+/g, ' ').trim()} `;
  const vec = new Map<string, number>();
  for (let i = 0; i <= clean.length - 3; i++) {
    const tri = clean.slice(i, i + 3);
    vec.set(tri, (vec.get(tri) || 0) + 1);
  }
  return vec;
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [, val] of a) normA += val * val;
  for (const [, val] of b) normB += val * val;
  for (const [key, valA] of a) {
    const valB = b.get(key);
    if (valB) dot += valA * valB;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function ensureNotebookSchema(db: SqliteDbLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      color_hex TEXT NOT NULL DEFAULT '#38bdf8',
      icon TEXT NOT NULL DEFAULT 'folder',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_folders_user ON assistant_folders(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS assistant_folder_sources (
      id TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'texto',
      content TEXT NOT NULL,
      selected INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (folder_id) REFERENCES assistant_folders(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_sources_folder ON assistant_folder_sources(folder_id, user_id);

    CREATE TABLE IF NOT EXISTS assistant_folder_deliverables (
      id TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (folder_id) REFERENCES assistant_folders(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_deliv_folder ON assistant_folder_deliverables(folder_id, user_id, created_at DESC);
  `);
}

export class NotebookEngine {
  constructor(private readonly db: SqliteDbLike) {
    ensureNotebookSchema(this.db);
  }

  public listFolders(userId: string): AssistantFolder[] {
    return this.db
      .prepare(
        `SELECT id, user_id, name, color_hex, icon, description, created_at, updated_at
         FROM assistant_folders WHERE user_id = ? ORDER BY updated_at DESC`
      )
      .all(userId) as AssistantFolder[];
  }

  public createFolder(
    userId: string,
    input: { name: string; color_hex?: string; icon?: string; description?: string }
  ): AssistantFolder {
    const id = `fld_${crypto.randomUUID().slice(0, 12)}`;
    const now = nowIso();
    const name = String(input.name || 'Nova Pasta').trim().slice(0, 80) || 'Nova Pasta';
    const colorHex = /^#[0-9a-fA-F]{6}$/.test(input.color_hex || '')
      ? String(input.color_hex)
      : '#38bdf8';
    const icon = String(input.icon || 'folder').trim().slice(0, 32) || 'folder';
    const description = String(input.description || '').trim().slice(0, 300);

    this.db
      .prepare(
        `INSERT INTO assistant_folders (id, user_id, name, color_hex, icon, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, userId, name, colorHex, icon, description, now, now);

    return {
      id,
      user_id: userId,
      name,
      color_hex: colorHex,
      icon,
      description,
      created_at: now,
      updated_at: now,
    };
  }

  public deleteFolder(userId: string, folderId: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM assistant_folders WHERE id = ? AND user_id = ?`)
      .run(folderId, userId);
    return Number(res.changes || 0) > 0;
  }

  public listSources(userId: string, folderId: string): AssistantFolderSource[] {
    const rows = this.db
      .prepare(
        `SELECT id, folder_id, user_id, title, source_type, content, selected, created_at
         FROM assistant_folder_sources
         WHERE folder_id = ? AND user_id = ?
         ORDER BY created_at ASC`
      )
      .all(folderId, userId) as Array<Omit<AssistantFolderSource, 'selected'> & { selected: number }>;

    return rows.map((r) => ({ ...r, selected: r.selected === 1 }));
  }

  public addSource(
    userId: string,
    folderId: string,
    input: { title: string; source_type?: FolderSourceType; content: string; selected?: boolean }
  ): AssistantFolderSource {
    const folder = this.db
      .prepare(`SELECT id FROM assistant_folders WHERE id = ? AND user_id = ?`)
      .get(folderId, userId);
    if (!folder) {
      throw new Error('Pasta não encontrada ou sem permissão.');
    }

    const id = `src_${crypto.randomUUID().slice(0, 12)}`;
    const now = nowIso();
    const title = String(input.title || 'Fonte sem título').trim().slice(0, 120);
    const sourceType = input.source_type || 'texto';
    const content = String(input.content || '').slice(0, 120_000);
    const selected = input.selected !== false;

    this.db
      .prepare(
        `INSERT INTO assistant_folder_sources (id, folder_id, user_id, title, source_type, content, selected, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, folderId, userId, title, sourceType, content, selected ? 1 : 0, now);

    this.db
      .prepare(`UPDATE assistant_folders SET updated_at = ? WHERE id = ? AND user_id = ?`)
      .run(now, folderId, userId);

    return {
      id,
      folder_id: folderId,
      user_id: userId,
      title,
      source_type: sourceType,
      content,
      selected,
      created_at: now,
    };
  }

  public toggleSourceSelected(
    userId: string,
    folderId: string,
    sourceId: string,
    selected: boolean
  ): boolean {
    const res = this.db
      .prepare(
        `UPDATE assistant_folder_sources SET selected = ? WHERE id = ? AND folder_id = ? AND user_id = ?`
      )
      .run(selected ? 1 : 0, sourceId, folderId, userId);
    return Number(res.changes || 0) > 0;
  }

  public deleteSource(userId: string, folderId: string, sourceId: string): boolean {
    const res = this.db
      .prepare(
        `DELETE FROM assistant_folder_sources WHERE id = ? AND folder_id = ? AND user_id = ?`
      )
      .run(sourceId, folderId, userId);
    return Number(res.changes || 0) > 0;
  }

  /**
   * Busca híbrida (BM25 esparso + similaridade de trigramas + Reciprocal Rank Fusion k=60)
   * estritamente isolada por usuário e pasta.
   */
  public searchSourcesHybrid(
    userId: string,
    folderId: string,
    query: string,
    limit = 5
  ): FolderCitationHit[] {
    const sources = this.listSources(userId, folderId).filter((s) => s.selected);
    if (sources.length === 0) return [];

    const queryTokens = tokenize(query);
    const queryVec = computeTrigramVector(query);

    interface ChunkCandidate {
      source: AssistantFolderSource;
      excerpt: string;
      bm25: number;
      dense: number;
    }

    const candidates: ChunkCandidate[] = [];
    for (const src of sources) {
      const paragraphs = src.content
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
      const chunks = paragraphs.length > 0 ? paragraphs : [src.content.slice(0, 600)];
      for (const chunk of chunks) {
        const excerpt = chunk.slice(0, 480);
        const bm25 = computeSparseScore(queryTokens, tokenize(`${src.title} ${excerpt}`));
        const dense = cosineSimilarity(queryVec, computeTrigramVector(`${src.title} ${excerpt}`));
        candidates.push({ source: src, excerpt, bm25, dense });
      }
    }

    const byBm25 = [...candidates].sort((a, b) => b.bm25 - a.bm25);
    const byDense = [...candidates].sort((a, b) => b.dense - a.dense);

    const k = 60;
    const scored = candidates.map((c) => {
      const rankBm25 = byBm25.indexOf(c) + 1;
      const rankDense = byDense.indexOf(c) + 1;
      const rrfScore = 1 / (k + rankBm25) + 1 / (k + rankDense);
      return { ...c, rrfScore };
    });

    scored.sort((a, b) => b.rrfScore - a.rrfScore);
    return scored.slice(0, limit).map((item, idx) => ({
      citationIndex: idx + 1,
      sourceId: item.source.id,
      sourceTitle: item.source.title,
      sourceType: item.source.source_type,
      excerpt: item.excerpt,
      rrfScore: Number(item.rrfScore.toFixed(5)),
    }));
  }

  public queryFolderWithCitations(
    userId: string,
    folderId: string,
    question: string
  ): { answer: string; citations: FolderCitationHit[] } {
    const citations = this.searchSourcesHybrid(userId, folderId, question, 4);
    if (citations.length === 0) {
      return {
        answer:
          'Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda.',
        citations: [],
      };
    }

    const bullets = citations
      .map((c) => `- ${c.excerpt.slice(0, 180).trim()} [${c.citationIndex}]`)
      .join('\n');

    return {
      answer: `Com base nas fontes selecionadas desta pasta sobre "${question}":\n\n${bullets}`,
      citations,
    };
  }

  public listDeliverables(userId: string, folderId: string): AssistantFolderDeliverable[] {
    return this.db
      .prepare(
        `SELECT id, folder_id, user_id, kind, title, content, created_at
         FROM assistant_folder_deliverables
         WHERE folder_id = ? AND user_id = ?
         ORDER BY created_at DESC`
      )
      .all(folderId, userId) as AssistantFolderDeliverable[];
  }

  public generateDeliverable(
    userId: string,
    folderId: string,
    kind: FolderDeliverableKind,
    customTitle?: string
  ): AssistantFolderDeliverable {
    const sources = this.listSources(userId, folderId).filter((s) => s.selected);
    const sourceTitles = sources.map((s) => s.title).join(', ') || 'Fontes gerais';
    const snippet = sources
      .slice(0, 3)
      .map((s, i) => `[${i + 1}] ${s.title}: ${s.content.slice(0, 160)}`)
      .join('\n');

    const titleMap: Record<FolderDeliverableKind, string> = {
      audio_overview: 'Resumo em Áudio',
      plano_aula: 'Plano de Aula Estruturado',
      mapa_mental: 'Mapa Mental de Tópicos',
      flashcards: 'Cartões de Revisão',
      quiz: 'Quiz Interativo',
      slides: 'Roteiro de Slides',
      pdf: 'Documento Resumo (PDF)',
      planilha: 'Tabela Estruturada (Planilha)',
      programa: 'Programa / Script Gerado',
    };

    const title = (customTitle || titleMap[kind] || 'Entrega da Pasta').trim().slice(0, 120);
    const content =
      kind === 'audio_overview'
        ? `Roteiro conversacional gerado a partir de (${sourceTitles}):\n\nOlá! Separei os principais pontos das suas fontes:\n${snippet}`
        : `${title} baseado em (${sourceTitles}):\n\n${snippet || 'Adicione fontes para enriquecer esta entrega.'}`;

    const id = `del_${crypto.randomUUID().slice(0, 12)}`;
    const now = nowIso();

    this.db
      .prepare(
        `INSERT INTO assistant_folder_deliverables (id, folder_id, user_id, kind, title, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, folderId, userId, kind, title, content, now);

    return {
      id,
      folder_id: folderId,
      user_id: userId,
      kind,
      title,
      content,
      created_at: now,
    };
  }
}

export function isSafePublicWebUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function extractReadableTextFromHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function extractTextFromUploadedFile(
  filename: string,
  buffer: Buffer
): Promise<{ sourceType: FolderSourceType; content: string }> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const ExcelJS = await import('exceljs');
    const WorkbookCtor =
      (ExcelJS as unknown as { Workbook?: new () => any; default?: { Workbook?: new () => any } }).Workbook ||
      (ExcelJS as unknown as { default?: { Workbook?: new () => any } }).default?.Workbook;
    if (WorkbookCtor) {
      const wb = new WorkbookCtor();
      await wb.xlsx.load(buffer);
      const lines: string[] = [];
      wb.eachSheet((sheet: any) => {
        lines.push(`## Planilha: ${sheet.name}`);
        sheet.eachRow((row: any) => {
          const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
          const rowText = vals.map((v: unknown) => String(v ?? '').trim()).filter(Boolean).join(' | ');
          if (rowText) lines.push(rowText);
        });
      });
      return { sourceType: 'planilha', content: lines.join('\n').slice(0, 120_000) };
    }
  }
  if (lower.endsWith('.docx')) {
    // Extrai texto XML interno de word/document.xml em pacotes .docx ZIP sem dependências extras
    const raw = buffer.toString('utf8');
    const xmlMatches = raw.match(/<w:t[^>]*>([^<]+)<\/w:t>/g);
    if (xmlMatches && xmlMatches.length > 0) {
      const text = xmlMatches.map((m) => m.replace(/<[^>]+>/g, '')).join(' ').replace(/\s+/g, ' ').trim();
      return { sourceType: 'texto', content: text.slice(0, 120_000) };
    }
  }
  if (lower.endsWith('.pdf')) {
    const rawLatin = buffer.toString('latin1');
    const parenMatches = rawLatin.match(/\(([^()]{3,160})\)/g);
    const extracted = parenMatches
      ? parenMatches
          .map((m) => m.slice(1, -1).replace(/\\[nrt]/g, ' '))
          .filter((s) => /[a-zA-ZÀ-ÿ0-9]{2,}/.test(s))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
    return {
      sourceType: 'pdf',
      content: (extracted || `Documento PDF anexado: ${filename} (${buffer.byteLength} bytes).`).slice(0, 120_000),
    };
  }
  if (lower.endsWith('.mp3') || lower.endsWith('.wav') || lower.endsWith('.ogg') || lower.endsWith('.m4a')) {
    if (process.env.OPENAI_API_KEY) {
      try {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(buffer)]), filename);
        form.append('model', 'whisper-1');
        form.append('language', 'pt');
        const trResp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
          body: form,
          signal: AbortSignal.timeout(15_000),
        });
        if (trResp.ok) {
          const trData = (await trResp.json()) as { text?: string };
          if (trData.text?.trim()) {
            return {
              sourceType: 'audio',
              content: `Transcrição automática (${filename}):\n\n${trData.text.trim().slice(0, 115_000)}`,
            };
          }
        }
      } catch {
        // fallback para metadados abaixo
      }
    }
    return {
      sourceType: 'audio',
      content: `Áudio anexado: ${filename} (${Math.round(buffer.byteLength / 1024)} KB). Pronto para transcrição e resumo.`,
    };
  }
  const sourceType: FolderSourceType = lower.endsWith('.csv')
    ? 'planilha'
    : lower.endsWith('.ts') || lower.endsWith('.py') || lower.endsWith('.json')
      ? 'codigo'
      : 'texto';
  return { sourceType, content: buffer.toString('utf8').slice(0, 120_000) };
}
