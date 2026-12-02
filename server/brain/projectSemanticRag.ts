/**
 * Pilar 1 — RAG Semântico Vetorial + Extração Direta de PDF / DOCX nos Projetos do Estúdio:
 * - Extração segura de texto de `.docx` (via JSZip com limite anti zip-bomb), `.pdf` (parser
 *   nativo de fluxos PDF + FlateDecode, com fallback multimodal via Gemini para PDFs escaneados)
 *   e arquivos texto/código (`.md`, `.txt`, `.csv`, `.json`, etc.).
 * - Chunking semântico com sobreposição (overlap) preservando parágrafos.
 * - Embeddings vetoriais via Gemini `gemini-embedding-2` (server-side), Ollama local ou
 *   vetorização híbrida determinística local (256 dimensões) para uso 100% offline.
 * - Ranqueamento híbrido (Cosine Similarity + BM25/Lexical) gerando citações numeradas [1][2].
 */

import zlib from 'node:zlib';
import JSZip from 'jszip';
import { GoogleGenAI } from '@google/genai';
import type { ProjectCitation } from '../studios/chatStudioLogic.ts';

export const MAX_PROJECT_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DOCX_XML_UNCOMPRESSED_BYTES = 5 * 1024 * 1024; // 5 MB anti zip-bomb
const MAX_EXTRACTED_TEXT_CHARS = 200_000;
export const LOCAL_EMBEDDING_DIMS = 256;

const ALLOWED_TEXT_EXTS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.sql',
  '.yaml',
  '.yml',
  '.html',
  '.xml',
]);

export interface ProjectDocumentExtractionResult {
  title: string;
  sourceType: 'pdf' | 'docx' | 'markdown' | 'text';
  content: string;
  extractor: 'pdf-native' | 'pdf-gemini-ocr' | 'docx-xml' | 'text-utf8';
  sizeBytes: number;
}

export interface StoredProjectChunk {
  id: string;
  doc_id: string;
  doc_title: string;
  source_type: string;
  chunk_index: number;
  content: string;
  embedding: number[];
  embedding_model: string;
}

function getFileExtension(filename: string): string {
  const clean = String(filename || '').trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx) : '';
}

function stripDataUrlPrefix(raw: string): string {
  const trimmed = String(raw || '').trim();
  const idx = trimmed.indexOf('base64,');
  return idx >= 0 ? trimmed.slice(idx + 'base64,'.length).trim() : trimmed;
}

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

/**
 * Extrai texto estruturado de um arquivo `.docx` (OOXML) usando JSZip com limite anti zip-bomb.
 */
export async function extractTextFromDocxBuffer(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) {
    throw new Error('Arquivo DOCX inválido: word/document.xml não encontrado.');
  }

  const rawXmlBuf = await docEntry.async('nodebuffer');
  if (rawXmlBuf.byteLength > MAX_DOCX_XML_UNCOMPRESSED_BYTES) {
    throw new Error('Arquivo DOCX excede o limite seguro de descompressão (5 MB).');
  }

  const xml = rawXmlBuf.toString('utf8');
  // Preserva quebras de parágrafo (<w:p>) e tabs (<w:tab/>) antes de remover tags XML
  const withBreaks = xml
    .replace(/<w:tab\b[^>]*\/>/gi, '\t')
    .replace(/<w:br\b[^>]*\/>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n\n')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:tc>/gi, ' | ');

  const stripped = decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ''));
  return stripped
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_TEXT_CHARS);
}

function unescapePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') { out += '\n'; i += 1; continue; }
      if (next === 'r') { out += '\r'; i += 1; continue; }
      if (next === 't') { out += '\t'; i += 1; continue; }
      if (next === 'b') { out += '\b'; i += 1; continue; }
      if (next === 'f') { out += '\f'; i += 1; continue; }
      if (next === '(' || next === ')' || next === '\\') { out += next; i += 1; continue; }
      if (/[0-7]/.test(next)) {
        const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] || next;
        out += String.fromCharCode(parseInt(oct, 8));
        i += oct.length;
        continue;
      }
      if (next === '\n' || next === '\r') {
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function decodePdfHexString(hexRaw: string): string {
  const hex = hexRaw.replace(/\s+/g, '');
  if (hex.length < 2) return '';
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    const pair = hex.slice(i, i + 2).padEnd(2, '0');
    const val = parseInt(pair, 16);
    if (!Number.isNaN(val)) bytes.push(val);
  }
  // UTF-16BE BOM (FE FF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let text = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return text;
  }
  return Buffer.from(bytes).toString('latin1');
}

function extractTextOperatorsFromPdfStream(streamText: string): string[] {
  const pieces: string[] = [];
  const btRegex = /BT([\s\S]*?)ET/g;
  let btMatch: RegExpExecArray | null;

  while ((btMatch = btRegex.exec(streamText)) !== null) {
    const block = btMatch[1];
    const lineParts: string[] = [];

    // Captura literais (...) seguidos de Tj ou ' ou " ou dentro de arrays [...] TJ
    const tokenRegex = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")|\[((?:\\.|[^\]])*)\]\s*TJ|<([0-9A-Fa-f\s]+)>\s*Tj/g;
    let tok: RegExpExecArray | null;
    while ((tok = tokenRegex.exec(block)) !== null) {
      if (tok[1] !== undefined) {
        lineParts.push(unescapePdfLiteralString(tok[1]));
      } else if (tok[2] !== undefined) {
        const inner = tok[2];
        const innerRegex = /\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>/g;
        let innerMatch: RegExpExecArray | null;
        while ((innerMatch = innerRegex.exec(inner)) !== null) {
          if (innerMatch[1] !== undefined) {
            lineParts.push(unescapePdfLiteralString(innerMatch[1]));
          } else if (innerMatch[2] !== undefined) {
            lineParts.push(decodePdfHexString(innerMatch[2]));
          }
        }
      } else if (tok[3] !== undefined) {
        lineParts.push(decodePdfHexString(tok[3]));
      }
    }

    const joined = lineParts.join('').replace(/\s+/g, ' ').trim();
    if (joined) pieces.push(joined);
  }

  return pieces;
}

/**
 * Parser nativo de texto em PDF (suporta streams sem compressão e streams FlateDecode via zlib).
 * Não invoca shell nem executáveis externos.
 */
export function extractTextFromPdfBuffer(buffer: Buffer): string {
  const header = buffer.subarray(0, 8).toString('latin1');
  if (!header.includes('%PDF')) {
    throw new Error('Arquivo PDF inválido (assinatura %PDF ausente).');
  }

  const rawLatin1 = buffer.toString('latin1');
  const extractedParts: string[] = [];

  // 1) Fluxos diretos (sem compressão) no documento
  extractedParts.push(...extractTextOperatorsFromPdfStream(rawLatin1));

  // 2) Fluxos comprimidos FlateDecode entre `stream` e `endstream`
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match: RegExpExecArray | null;
  let streamCount = 0;

  while ((match = streamRegex.exec(rawLatin1)) !== null && streamCount < 150) {
    streamCount += 1;
    const rawSlice = match[1];
    if (!rawSlice || rawSlice.length > 4 * 1024 * 1024) continue;

    const streamBuf = Buffer.from(rawSlice, 'latin1');
    let inflated: Buffer | null = null;
    try {
      inflated = zlib.inflateSync(streamBuf, { maxOutputLength: 4 * 1024 * 1024 });
    } catch {
      try {
        inflated = zlib.inflateRawSync(streamBuf, { maxOutputLength: 4 * 1024 * 1024 });
      } catch {
        inflated = null;
      }
    }

    if (inflated) {
      const text = inflated.toString('latin1');
      if (text.includes('BT') && text.includes('ET')) {
        extractedParts.push(...extractTextOperatorsFromPdfStream(text));
      }
    }
  }

  const deduped = Array.from(new Set(extractedParts.map((p) => p.trim()).filter(Boolean)));
  return deduped
    .join('\n\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_TEXT_CHARS);
}

/**
 * Extrai texto de um arquivo enviado para a base RAG de um Projeto do Estúdio (PDF, DOCX ou texto).
 */
export async function extractProjectDocumentText(input: {
  filename: string;
  mimeType?: string;
  dataBase64: string;
  geminiApiKey?: string;
}): Promise<ProjectDocumentExtractionResult> {
  const safeName = String(input.filename || 'documento.txt')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .slice(0, 140) || 'documento.txt';
  const ext = getFileExtension(safeName);
  const mime = String(input.mimeType || '').trim().toLowerCase().split(';')[0];

  const b64 = stripDataUrlPrefix(input.dataBase64 || '');
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) {
    throw new Error('Conteúdo base64 inválido para o documento enviado.');
  }

  const buffer = Buffer.from(b64, 'base64');
  if (buffer.byteLength <= 0 || buffer.byteLength > MAX_PROJECT_UPLOAD_BYTES) {
    throw new Error('O documento excede o limite de 10 MB.');
  }

  // DOCX
  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const content = await extractTextFromDocxBuffer(buffer);
    if (!content) {
      throw new Error('Não foi possível extrair texto legível deste arquivo DOCX.');
    }
    return {
      title: safeName,
      sourceType: 'docx',
      content,
      extractor: 'docx-xml',
      sizeBytes: buffer.byteLength,
    };
  }

  // PDF
  if (ext === '.pdf' || mime === 'application/pdf') {
    let content = extractTextFromPdfBuffer(buffer);
    let extractor: 'pdf-native' | 'pdf-gemini-ocr' = 'pdf-native';

    // Se o PDF for escaneado (sem camada textual) e houver chave Gemini no servidor, usa extração multimodal
    if (content.length < 40 && input.geminiApiKey) {
      try {
        const ai = new GoogleGenAI({
          apiKey: input.geminiApiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              { inlineData: { mimeType: 'application/pdf', data: b64 } },
              {
                text: 'Extraia todo o texto legível deste PDF em português/idioma original preservando títulos, listas e tabelas em Markdown limpo. Retorne apenas o conteúdo extraído.',
              },
            ],
          },
        });
        const ocrText = String(response.text || '').trim().slice(0, MAX_EXTRACTED_TEXT_CHARS);
        if (ocrText.length > content.length) {
          content = ocrText;
          extractor = 'pdf-gemini-ocr';
        }
      } catch {
        // Mantém fallback nativo caso o OCR online falhe
      }
    }

    if (!content) {
      throw new Error(
        'PDF sem camada de texto extraível. Envie um PDF com texto selecionável ou configure o Gemini para extração OCR automática.'
      );
    }

    return {
      title: safeName,
      sourceType: 'pdf',
      content,
      extractor,
      sizeBytes: buffer.byteLength,
    };
  }

  // Texto / Markdown / Código
  if (ALLOWED_TEXT_EXTS.has(ext) || mime.startsWith('text/') || mime === 'application/json') {
    const content = buffer.toString('utf8').replace(/\0/g, '').trim().slice(0, MAX_EXTRACTED_TEXT_CHARS);
    if (!content) {
      throw new Error('O arquivo de texto enviado está vazio.');
    }
    return {
      title: safeName,
      sourceType: ext === '.md' || ext === '.markdown' ? 'markdown' : 'text',
      content,
      extractor: 'text-utf8',
      sizeBytes: buffer.byteLength,
    };
  }

  throw new Error(`Formato não suportado (${ext || mime || 'desconhecido'}). Use PDF, DOCX, MD, TXT, CSV ou JSON.`);
}

/**
 * Divide um documento em chunks semânticos com sobreposição (overlap) preservando parágrafos.
 */
export function chunkDocumentForRag(text: string, chunkSize = 650, overlap = 100): string[] {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const paragraphs = clean
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = '';

  const flushLong = (block: string) => {
    let cursor = 0;
    const step = Math.max(120, chunkSize - overlap);
    while (cursor < block.length) {
      const piece = block.slice(cursor, cursor + chunkSize).trim();
      if (piece) chunks.push(piece);
      if (cursor + chunkSize >= block.length) break;
      cursor += step;
    }
  };

  for (const para of paragraphs) {
    if (para.length > chunkSize) {
      if (buffer.trim()) {
        chunks.push(buffer.trim());
        buffer = '';
      }
      flushLong(para);
      continue;
    }

    const candidate = buffer ? `${buffer}\n\n${para}` : para;
    if (candidate.length <= chunkSize) {
      buffer = candidate;
    } else {
      if (buffer.trim()) chunks.push(buffer.trim());
      const tail = overlap > 0 ? buffer.slice(-overlap).trim() : '';
      buffer = tail ? `${tail}\n\n${para}` : para;
    }
  }

  if (buffer.trim()) {
    chunks.push(buffer.trim());
  }

  return chunks.slice(0, 120);
}

function normalizeForVector(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fnv1aHash(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Embedding vetorial determinístico local (256 dimensões, L2-normalizado) combinando
 * unigramas, bigramas e trigramas de caracteres — permite busca vetorial cosseno 100% offline.
 */
export function computeLocalHashEmbedding(text: string, dims = LOCAL_EMBEDDING_DIMS): number[] {
  const vec = new Float64Array(dims);
  const norm = normalizeForVector(text);
  if (!norm) return Array.from(vec);

  const tokens = norm.split(' ').filter((t) => t.length >= 2);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const h1 = fnv1aHash(`w:${tok}`);
    const sign1 = (h1 & 1) === 0 ? 1 : -1;
    vec[h1 % dims] += sign1 * 2.0;

    // Bigrama de palavras
    if (i + 1 < tokens.length) {
      const bi = `${tok}_${tokens[i + 1]}`;
      const hBi = fnv1aHash(`b:${bi}`);
      vec[hBi % dims] += ((hBi & 1) === 0 ? 1 : -1) * 1.4;
    }

    // Trigramas de caracteres capturam variações morfológicas (ex: "vetor" vs "vetorial", "pagar" vs "pagamento")
    const padded = `^${tok}$`;
    for (let c = 0; c <= padded.length - 3; c += 1) {
      const tri = padded.slice(c, c + 3);
      const hTri = fnv1aHash(`c:${tri}`);
      vec[hTri % dims] += ((hTri & 1) === 0 ? 1 : -1) * 0.45;
    }
  }

  let mag = 0;
  for (let i = 0; i < dims; i += 1) mag += vec[i] * vec[i];
  const normFactor = Math.sqrt(mag) || 1;
  return Array.from(vec, (v) => Number((v / normFactor).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Gera embedding semântico usando Gemini `gemini-embedding-2` (server-side), Ollama `/api/embeddings`
 * quando conectado localmente, ou o vetor híbrido local de 256 dimensões como fallback garantido.
 */
export async function computeSemanticEmbedding(
  text: string,
  options: {
    geminiApiKey?: string;
    ollamaBaseUrl?: string;
    ollamaConnected?: boolean;
    ollamaEmbedModel?: string;
  } = {}
): Promise<{ vector: number[]; model: string }> {
  const clipped = String(text || '').trim().slice(0, 6000);
  if (!clipped) {
    return { vector: computeLocalHashEmbedding(''), model: 'local-hybrid-256' };
  }

  // 1) Gemini Embedding 2 (server-side @google/genai)
  if (options.geminiApiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey: options.geminiApiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const res = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: [clipped],
      });
      const values = res.embeddings?.[0]?.values;
      if (Array.isArray(values) && values.length >= 64) {
        return { vector: values.map((v) => Number(v)), model: 'gemini-embedding-2' };
      }
    } catch {
      // Cai para Ollama ou vetor local sem interromper indexação
    }
  }

  // 2) Ollama local embeddings
  if (options.ollamaConnected && options.ollamaBaseUrl) {
    try {
      const base = options.ollamaBaseUrl.replace(/\/+$/, '');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(`${base}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: options.ollamaEmbedModel || 'nomic-embed-text',
          prompt: clipped,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.ok) {
        const json = (await resp.json()) as { embedding?: number[] };
        if (Array.isArray(json.embedding) && json.embedding.length >= 64) {
          return { vector: json.embedding, model: `ollama:${options.ollamaEmbedModel || 'nomic-embed-text'}` };
        }
      }
    } catch {
      // Cai para vetor local determinístico
    }
  }

  return { vector: computeLocalHashEmbedding(clipped), model: 'local-hybrid-256' };
}

/**
 * Ranqueamento híbrido (Vetorial Cosseno + Lexical) sobre os chunks indexados de um Projeto do Estúdio.
 */
export function rankProjectChunksHybrid(
  chunks: StoredProjectChunk[],
  query: string,
  queryEmbedding: number[],
  maxCitations = 4
): { contextBlock: string; citations: ProjectCitation[]; embeddingMode: string } {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { contextBlock: '', citations: [], embeddingMode: 'none' };
  }

  const queryTokens = Array.from(
    new Set(
      normalizeForVector(query)
        .split(' ')
        .filter((t) => t.length >= 2)
    )
  );
  const localQueryVec =
    queryEmbedding.length === LOCAL_EMBEDDING_DIMS ? queryEmbedding : computeLocalHashEmbedding(query);

  const scored = chunks.map((chunk) => {
    const chunkNorm = normalizeForVector(chunk.content);
    const titleNorm = normalizeForVector(chunk.doc_title);

    // Similaridade vetorial cosseno (compatibiliza dimensões caso parte dos chunks seja local-hybrid)
    const vecSim =
      chunk.embedding.length === queryEmbedding.length
        ? cosineSimilarity(queryEmbedding, chunk.embedding)
        : chunk.embedding.length === LOCAL_EMBEDDING_DIMS
          ? cosineSimilarity(localQueryVec, chunk.embedding)
          : cosineSimilarity(localQueryVec, computeLocalHashEmbedding(chunk.content));

    let lexicalHits = 0;
    for (const token of queryTokens) {
      if (chunkNorm.includes(token)) lexicalHits += 1;
      if (titleNorm.includes(token)) lexicalHits += 0.5;
    }
    const lexicalScore = queryTokens.length > 0 ? Math.min(1, lexicalHits / queryTokens.length) : 0;

    // Fusão híbrida: 65% similaridade vetorial + 35% correspondência lexical exata
    const combinedScore = Number((Math.max(0, vecSim) * 0.65 + lexicalScore * 0.35).toFixed(4));
    return { chunk, score: combinedScore };
  });

  scored.sort((a, b) => b.score - a.score);

  // Evita repetir o mesmo documento mais de 2 vezes para diversidade nas citações
  const perDocCount = new Map<string, number>();
  const selected: typeof scored = [];
  const cap = Math.max(1, Math.min(8, maxCitations));

  for (const item of scored) {
    const seen = perDocCount.get(item.chunk.doc_id) || 0;
    if (seen >= 2) continue;
    perDocCount.set(item.chunk.doc_id, seen + 1);
    selected.push(item);
    if (selected.length >= cap) break;
  }

  const citations: ProjectCitation[] = selected.map((item, idx) => ({
    index: idx + 1,
    doc_id: item.chunk.doc_id,
    title: item.chunk.doc_title,
    source_type: item.chunk.source_type,
    excerpt: item.chunk.content.slice(0, 720),
    score: item.score,
  }));

  const embeddingMode = selected[0]?.chunk.embedding_model || 'local-hybrid-256';
  const lines = citations.map(
    (c) => `[${c.index}] ${c.title} (${c.source_type} · relevância ${Math.round(c.score * 100)}%):\n${c.excerpt}`
  );
  const contextBlock =
    `FONTES VETORIAIS DO PROJETO ATIVO (cite usando [1], [2], etc. sempre que utilizar informações destes documentos):\n\n` +
    lines.join('\n\n---\n\n');

  return { contextBlock, citations, embeddingMode };
}
