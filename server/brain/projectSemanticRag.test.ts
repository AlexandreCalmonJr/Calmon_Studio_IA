import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import {
  extractTextFromDocxBuffer,
  extractTextFromPdfBuffer,
  extractProjectDocumentText,
  chunkDocumentForRag,
  computeLocalHashEmbedding,
  cosineSimilarity,
  rankProjectChunksHybrid,
  MAX_PROJECT_UPLOAD_BYTES,
  type StoredProjectChunk,
} from './projectSemanticRag.ts';

async function buildSampleDocxBuffer(paragraphs: string[]): Promise<Buffer> {
  const zip = new JSZip();
  const bodyXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`)
    .join('');
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

function buildMinimalPdfBuffer(text: string, compressed = false): Buffer {
  const contentStream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const streamPayload = compressed
    ? zlib.deflateSync(Buffer.from(contentStream, 'latin1'))
    : Buffer.from(contentStream, 'latin1');

  const header = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${streamPayload.length}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`,
    'latin1'
  );
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  return Buffer.concat([header, streamPayload, footer]);
}

test('extractTextFromDocxBuffer extracts real OOXML paragraphs and decodes XML entities', async () => {
  const docxBuf = await buildSampleDocxBuffer([
    'Arquitetura Calmon Studio &amp; RAG Vetorial',
    'Política de retenção: 90 dias em SQLite WAL.',
  ]);
  const text = await extractTextFromDocxBuffer(docxBuf);
  assert.match(text, /Arquitetura Calmon Studio & RAG Vetorial/);
  assert.match(text, /Política de retenção: 90 dias em SQLite WAL\./);
});

test('extractTextFromPdfBuffer extracts both uncompressed and FlateDecode PDF streams', () => {
  const plainPdf = buildMinimalPdfBuffer('Especificacao Tecnica Calmon Studio 2026', false);
  const plainText = extractTextFromPdfBuffer(plainPdf);
  assert.match(plainText, /Especificacao Tecnica Calmon Studio 2026/);

  const flatePdf = buildMinimalPdfBuffer('Fluxo Comprimido FlateDecode Vetorial', true);
  const flateText = extractTextFromPdfBuffer(flatePdf);
  assert.match(flateText, /Fluxo Comprimido FlateDecode Vetorial/);
});

test('extractProjectDocumentText handles DOCX, PDF, Markdown and rejects invalid/oversized payloads', async () => {
  const docxBuf = await buildSampleDocxBuffer(['Contrato SLA 99.9% de disponibilidade']);
  const docxRes = await extractProjectDocumentText({
    filename: 'contrato_sla.docx',
    dataBase64: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${docxBuf.toString('base64')}`,
  });
  assert.equal(docxRes.sourceType, 'docx');
  assert.equal(docxRes.extractor, 'docx-xml');
  assert.match(docxRes.content, /Contrato SLA 99\.9%/);

  const pdfBuf = buildMinimalPdfBuffer('Relatorio Financeiro Trimestral Q4', true);
  const pdfRes = await extractProjectDocumentText({
    filename: 'relatorio_q4.pdf',
    dataBase64: pdfBuf.toString('base64'),
  });
  assert.equal(pdfRes.sourceType, 'pdf');
  assert.equal(pdfRes.extractor, 'pdf-native');
  assert.match(pdfRes.content, /Relatorio Financeiro Trimestral Q4/);

  await assert.rejects(
    () =>
      extractProjectDocumentText({
        filename: 'malware.exe',
        dataBase64: Buffer.from('MZ9000').toString('base64'),
      }),
    /Formato não suportado/
  );

  // Oversize check (> 10 MB)
  const huge = Buffer.alloc(MAX_PROJECT_UPLOAD_BYTES + 16, 65).toString('base64');
  await assert.rejects(
    () =>
      extractProjectDocumentText({
        filename: 'gigante.txt',
        dataBase64: huge,
      }),
    /excede o limite de 10 MB/
  );
});

test('chunkDocumentForRag splits paragraphs with overlap and hybrid vector ranking prioritizes semantic match', () => {
  const longText = [
    'Parágrafo 1 sobre autenticação OAuth2, cookies HttpOnly e rotação segura de sessões.',
    'Parágrafo 2 sobre PostgreSQL com extensão pgvector e índices HNSW para busca vetorial rápida.',
    'Parágrafo 3 sobre receita financeira, margem EBITDA e planejamento orçamentário anual.',
  ].join('\n\n');

  const chunks = chunkDocumentForRag(longText, 110, 25);
  assert.ok(chunks.length >= 2);

  const vecAuth = computeLocalHashEmbedding('autenticação OAuth2 sessões seguras');
  const vecPg = computeLocalHashEmbedding('PostgreSQL pgvector busca vetorial HNSW');
  const vecQuery = computeLocalHashEmbedding('Como configurar busca vetorial com pgvector no PostgreSQL?');

  assert.ok(cosineSimilarity(vecQuery, vecPg) > cosineSimilarity(vecQuery, vecAuth));

  const stored: StoredProjectChunk[] = [
    {
      id: 'c1',
      doc_id: 'd1',
      doc_title: 'Seguranca.md',
      source_type: 'markdown',
      chunk_index: 0,
      content: 'Autenticação OAuth2, cookies HttpOnly e rotação segura de sessões.',
      embedding: computeLocalHashEmbedding('Autenticação OAuth2, cookies HttpOnly e rotação segura de sessões.'),
      embedding_model: 'local-hybrid-256',
    },
    {
      id: 'c2',
      doc_id: 'd2',
      doc_title: 'BancoVetorial.pdf',
      source_type: 'pdf',
      chunk_index: 0,
      content: 'PostgreSQL com extensão pgvector e índices HNSW para busca vetorial rápida em escala.',
      embedding: computeLocalHashEmbedding(
        'PostgreSQL com extensão pgvector e índices HNSW para busca vetorial rápida em escala.'
      ),
      embedding_model: 'local-hybrid-256',
    },
  ];

  const ranked = rankProjectChunksHybrid(stored, 'pgvector HNSW busca vetorial', vecQuery, 2);
  assert.equal(ranked.citations.length, 2);
  assert.equal(ranked.citations[0].title, 'BancoVetorial.pdf');
  assert.equal(ranked.citations[0].index, 1);
  assert.match(ranked.contextBlock, /\[1\] BancoVetorial\.pdf/);
});
