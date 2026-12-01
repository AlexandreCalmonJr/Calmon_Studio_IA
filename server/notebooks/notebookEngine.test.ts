import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  NotebookEngine,
  extractReadableTextFromHtml,
  extractTextFromUploadedFile,
  isSafePublicWebUrl,
} from './notebookEngine.ts';

test('NotebookEngine isola pastas e RAG híbrido BM25+RRF por usuário e pasta', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const engine = new NotebookEngine(db);

  const aulaFolder = engine.createFolder('alice', {
    name: 'Aulas de Biologia',
    color_hex: '#10b981',
  });
  const bobFolder = engine.createFolder('bob', {
    name: 'Finanças',
    color_hex: '#8b5cf6',
  });

  const s1 = engine.addSource('alice', aulaFolder.id, {
    title: 'Apostila Fotossíntese',
    source_type: 'pdf',
    content:
      'A fotossíntese ocorre nos cloroplastos das células vegetais usando luz solar.\n\nA clorofila absorve luz azul e vermelha.',
  });
  engine.addSource('alice', aulaFolder.id, {
    title: 'Anotação de Física',
    source_type: 'texto',
    content: 'Leis de Newton descrevem força, massa e aceleração.',
  });
  engine.addSource('bob', bobFolder.id, {
    title: 'Planilha Secreta do Bob',
    source_type: 'planilha',
    content: 'Fotossíntese não deveria vazar para Alice.',
  });

  const resultAlice = engine.queryFolderWithCitations(
    'alice',
    aulaFolder.id,
    'cloroplastos fotossíntese'
  );
  assert.ok(resultAlice.citations.length >= 1);
  assert.equal(resultAlice.citations[0].sourceId, s1.id);
  assert.ok(resultAlice.answer.includes('[1]'));
  assert.ok(!resultAlice.citations.some((c) => c.sourceTitle.includes('Bob')));

  // Desmarcar fonte exclui do contexto
  engine.toggleSourceSelected('alice', aulaFolder.id, s1.id, false);
  const afterUncheck = engine.queryFolderWithCitations('alice', aulaFolder.id, 'cloroplastos');
  assert.ok(!afterUncheck.citations.some((c) => c.sourceId === s1.id));

  // Gerar entrega na pasta
  engine.toggleSourceSelected('alice', aulaFolder.id, s1.id, true);
  const deliv = engine.generateDeliverable('alice', aulaFolder.id, 'plano_aula');
  assert.equal(deliv.folder_id, aulaFolder.id);
  assert.ok(deliv.content.includes('Apostila Fotossíntese'));
  assert.equal(engine.listDeliverables('alice', aulaFolder.id).length, 1);

  db.close();
});

test('isSafePublicWebUrl bloqueia localhost/IPs privados e extractReadableTextFromHtml limpa HTML', () => {
  assert.equal(isSafePublicWebUrl('https://pt.wikipedia.org/wiki/Fotossintese'), true);
  assert.equal(isSafePublicWebUrl('http://127.0.0.1:3000/admin'), false);
  assert.equal(isSafePublicWebUrl('http://192.168.1.10/painel'), false);
  assert.equal(isSafePublicWebUrl('file:///etc/passwd'), false);

  const clean = extractReadableTextFromHtml(
    '<html><head><script>alert(1)</script></head><body><h1>Título</h1><p>Conteúdo &amp; texto.</p></body></html>'
  );
  assert.equal(clean, 'Título Conteúdo & texto.');
});

test('extractTextFromUploadedFile processa DOCX XML, PDF, áudio e CSV', async () => {
  const docx = await extractTextFromUploadedFile(
    'aula.docx',
    Buffer.from('<w:document><w:body><w:p><w:r><w:t>Resumo de História</w:t></w:r></w:p></w:body></w:document>')
  );
  assert.equal(docx.sourceType, 'texto');
  assert.ok(docx.content.includes('Resumo de História'));

  const audio = await extractTextFromUploadedFile('gravacao.mp3', Buffer.alloc(2048));
  assert.equal(audio.sourceType, 'audio');
  assert.ok(audio.content.includes('gravacao.mp3'));

  const pdf = await extractTextFromUploadedFile('apostila.pdf', Buffer.from('%PDF-1.4 (Biologia Celular)'));
  assert.equal(pdf.sourceType, 'pdf');
  assert.ok(pdf.content.includes('Biologia Celular'));
});
