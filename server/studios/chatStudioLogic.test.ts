import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateMultimodalAttachments,
  estimateInferenceTelemetry,
  buildProjectRagContext,
  extractPromptVariables,
  renderPromptTemplate,
  computeSimpleLineDiff,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from './chatStudioLogic';
import { LocalSqliteBrainStore } from '../brain/sqliteBrainStore';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('validateMultimodalAttachments accepts valid PNG, PDF and text, and rejects invalid MIME, oversize and excess count', () => {
  const validRes = validateMultimodalAttachments([
    { name: 'print.png', mimeType: 'image/png', dataBase64: `data:image/png;base64,${TINY_PNG_B64}` },
    { name: 'contrato.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4\n').toString('base64') },
    { name: 'notes.md', mimeType: 'text/markdown', textContent: '# Titulo\nConteudo' },
  ]);
  assert.equal(validRes.errors.length, 0);
  assert.equal(validRes.valid.length, 3);
  assert.equal(validRes.valid[0].kind, 'image');
  assert.equal(validRes.valid[1].kind, 'pdf');
  assert.equal(validRes.valid[2].kind, 'text');

  // Rejeita MIME não permitido (ex.: executável)
  const badMime = validateMultimodalAttachments([
    { name: 'malware.exe', mimeType: 'application/x-msdownload', dataBase64: 'AAAA' },
  ]);
  assert.equal(badMime.valid.length, 0);
  assert.equal(badMime.errors.length, 1);

  // Rejeita imagem > 10 MB
  const hugeBase64 = 'A'.repeat(15 * 1024 * 1024);
  const oversize = validateMultimodalAttachments([
    { name: 'gigante.png', mimeType: 'image/png', dataBase64: hugeBase64 },
  ]);
  assert.equal(oversize.valid.length, 0);
  assert.ok(oversize.errors.some((e) => e.includes('10 MB')));

  // Sinaliza excesso de quantidade (> MAX_ATTACHMENTS_PER_MESSAGE)
  const tooMany = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 2 }, (_, idx) => ({
    name: `f${idx}.txt`,
    mimeType: 'text/plain',
    textContent: 'ok',
  }));
  const countRes = validateMultimodalAttachments(tooMany);
  assert.equal(countRes.valid.length, MAX_ATTACHMENTS_PER_MESSAGE);
  assert.ok(countRes.errors.some((e) => e.includes(String(MAX_ATTACHMENTS_PER_MESSAGE))));
});

test('estimateInferenceTelemetry computes TTFT, tok/s, token totals and cloud vs local USD cost', () => {
  const cloud = estimateInferenceTelemetry({
    model: 'gemini-4-neon',
    provider: 'gemini',
    promptChars: 2000,
    completionChars: 1200,
    latencyMs: 1800,
    ttftMs: 420,
  });
  assert.equal(cloud.ttft_ms, 420);
  assert.equal(cloud.latency_ms, 1800);
  assert.equal(cloud.prompt_tokens, 500);
  assert.equal(cloud.completion_tokens, 300);
  assert.equal(cloud.total_tokens, 800);
  assert.ok(cloud.tokens_per_sec > 0);
  assert.ok(cloud.estimated_cost_usd > 0);

  const local = estimateInferenceTelemetry({
    model: 'qwen2.5-coder:7b',
    provider: 'ollama',
    promptChars: 2000,
    completionChars: 1200,
    latencyMs: 1500,
  });
  assert.equal(local.estimated_cost_usd, 0);
  assert.ok(local.ttft_ms > 0);
});

test('buildProjectRagContext ranks relevant chunks and produces numbered [1][2] citations', () => {
  const empty = buildProjectRagContext([], 'arquitetura');
  assert.equal(empty.contextBlock, '');
  assert.deepEqual(empty.citations, []);

  const docs = [
    {
      id: 'd1',
      title: 'Guia de Deploy',
      content: 'Use Docker Compose para subir o serviço de fila Redis.\n\nA porta padrão é 6379.',
      source_type: 'markdown',
    },
    {
      id: 'd2',
      title: 'Política SQLite WAL',
      content: 'O banco usa SQLite em modo WAL com isolamento estrito por owner_user_id.\n\nConsultas devem ser 100% parametrizadas.',
      source_type: 'policy',
    },
  ];

  const rag = buildProjectRagContext(docs, 'isolamento SQLite WAL owner_user_id', 2);
  assert.equal(rag.citations.length, 2);
  assert.equal(rag.citations[0].index, 1);
  assert.equal(rag.citations[0].doc_id, 'd2');
  assert.ok(rag.citations[0].excerpt.includes('SQLite'));
  assert.ok(rag.contextBlock.includes('[1] Política SQLite WAL'));
  assert.ok(rag.contextBlock.includes('[2] Guia de Deploy'));
});

test('extractPromptVariables and renderPromptTemplate preserve order and handle missing values safely', () => {
  const tpl = 'Analise {{componente}} com foco em {{objetivo}} e revise {{componente}} para {{publico_alvo}}.';
  const vars = extractPromptVariables(tpl);
  assert.deepEqual(vars, ['componente', 'objetivo', 'publico_alvo']);

  const rendered = renderPromptTemplate(tpl, {
    componente: 'ChatMaster',
    objetivo: 'latência',
    publico_alvo: '',
  });
  assert.equal(
    rendered,
    'Analise ChatMaster com foco em latência e revise ChatMaster para {{publico_alvo}}.'
  );
});

test('computeSimpleLineDiff produces accurate equal, remove and add entries', () => {
  const diff = computeSimpleLineDiff('linha 1\nlinha antiga\nlinha 3', 'linha 1\nlinha nova\nlinha 3\nlinha 4');
  assert.deepEqual(
    diff.map((d) => [d.type, d.line]),
    [
      ['equal', 'linha 1'],
      ['remove', 'linha antiga'],
      ['add', 'linha nova'],
      ['equal', 'linha 3'],
      ['add', 'linha 4'],
    ]
  );
});

test('LocalSqliteBrainStore enforces strict per-user isolation across sessions, branches, folders, projects, prompts and artifact versions', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-studio-iso-'));
  const store = new LocalSqliteBrainStore({ dataDir: tempDir });

  t.after(() => {
    try {
      store.close();
    } catch {
      // ignore
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 1) Pastas isoladas por owner_user_id
  const aliceFolder = store.studioExtRepo.createFolder('alice', { name: 'Pasta da Alice', color: '#3b82f6' });
  const bobFolder = store.studioExtRepo.createFolder('bob', { name: 'Pasta do Bob', color: '#10b981' });
  assert.equal(store.studioExtRepo.listFolders('alice').length, 1);
  assert.equal(store.studioExtRepo.listFolders('bob').length, 1);
  assert.equal(store.studioExtRepo.updateFolder('bob', aliceFolder.id, { name: 'Hack' }), null);
  assert.equal(store.studioExtRepo.deleteFolder('bob', aliceFolder.id), false);

  // 2) Projetos do Estúdio + RAG isolados
  const aliceProject = store.studioExtRepo.createProject('alice', {
    name: 'Projeto Secreto Alice',
    system_instructions: 'Responda sempre em tópicos.',
  });
  const addedDoc = store.studioExtRepo.addProjectDocument('alice', aliceProject.id, {
    title: 'Especificação Interna',
    content: 'A chave interna do fluxo é WAL-ISOLADO-99.',
  });
  assert.ok(addedDoc);
  assert.equal(store.studioExtRepo.getProject('bob', aliceProject.id), null);
  assert.equal(store.studioExtRepo.addProjectDocument('bob', aliceProject.id, { title: 'x', content: 'y' }), null);
  assert.equal(store.studioExtRepo.deleteProject('bob', aliceProject.id), false);

  const ragAlice = store.studioExtRepo.searchProjectRag('alice', aliceProject.id, 'WAL-ISOLADO-99');
  assert.equal(ragAlice.citations.length, 1);
  const ragBob = store.studioExtRepo.searchProjectRag('bob', aliceProject.id, 'WAL-ISOLADO-99');
  assert.equal(ragBob.citations.length, 0);

  // 3) Sessões de Chat, Ramificações (Branches) e Fork isolados
  store.upsertChatSessionRecord({
    id: 'sess_alice_1',
    user_id: 'alice',
    title: 'Conversa Privada Alice',
    folder_id: aliceFolder.id,
    project_id: aliceProject.id,
    pinned: true,
  });
  const mUser = store.appendChatMessageRecord({
    id: 'm_u1',
    session_id: 'sess_alice_1',
    user_id: 'alice',
    role: 'user',
    content: 'Explique SQLite WAL',
  });
  assert.ok(mUser);

  const mAsst1 = store.appendChatMessageRecord({
    id: 'm_a1',
    session_id: 'sess_alice_1',
    user_id: 'alice',
    role: 'assistant',
    content: 'Resposta ramo 1 sobre WAL.',
    parent_message_id: 'm_u1',
  });
  const mAsst2 = store.appendChatMessageRecord({
    id: 'm_a2',
    session_id: 'sess_alice_1',
    user_id: 'alice',
    role: 'assistant',
    content: 'Resposta ramo 2 regenerada.',
    parent_message_id: 'm_u1',
  });
  assert.equal(mAsst1?.branch_index, 0);
  assert.equal(mAsst2?.branch_index, 1);

  // Bob não vê, não altera, não busca, não faz fork nem troca ramo da sessão da Alice
  assert.equal(store.listChatSessionsForUser('bob').length, 0);
  assert.equal(store.getChatSessionForUser('sess_alice_1', 'bob'), null);
  assert.equal(store.patchChatSessionForUser('sess_alice_1', 'bob', { title: 'Roubada' }), null);
  assert.equal(store.deleteChatSessionForUser('sess_alice_1', 'bob'), false);
  assert.equal(store.searchChatForUser('bob', 'SQLite').length, 0);
  assert.equal(store.forkChatSessionForUser('sess_alice_1', 'bob'), null);
  assert.equal(store.switchMessageBranchForUser('sess_alice_1', 'bob', 'm_a1'), false);

  // Busca da Alice cobre conteúdo e título, inclusive sessão ainda sem mensagens
  const aliceContentHits = store.searchChatForUser('alice', 'SQLite');
  assert.equal(aliceContentHits.length, 1);
  assert.equal(aliceContentHits[0].session_id, 'sess_alice_1');
  assert.ok(aliceContentHits[0].snippet.toLowerCase().includes('sqlite'));

  store.upsertChatSessionRecord({
    id: 'sess_alice_sem_mensagens',
    user_id: 'alice',
    title: 'Planejamento Trimestral Sem Mensagens',
  });
  const aliceTitleHits = store.searchChatForUser('alice', 'Trimestral');
  assert.equal(aliceTitleHits.length, 1);
  assert.equal(aliceTitleHits[0].session_id, 'sess_alice_sem_mensagens');
  assert.equal(aliceTitleHits[0].snippet, '');
  assert.equal(store.deleteChatSessionForUser('sess_alice_sem_mensagens', 'alice'), true);

  // Alice vê o ramo ativo mais recente (m_a2) com branch_count = 2 e pode alternar para m_a1
  const aliceSessBefore = store.getChatSessionForUser('sess_alice_1', 'alice');
  assert.ok(aliceSessBefore);
  assert.equal(aliceSessBefore.messages.length, 2);
  assert.equal(aliceSessBefore.messages[1].id, 'm_a2');
  assert.equal(aliceSessBefore.messages[1].branch_count, 2);
  assert.equal(aliceSessBefore.messages[1].branch_index, 1);

  assert.equal(store.switchMessageBranchForUser('sess_alice_1', 'alice', 'm_a1'), true);
  const aliceSessAfter = store.getChatSessionForUser('sess_alice_1', 'alice');
  assert.equal(aliceSessAfter?.messages[1].id, 'm_a1');
  assert.equal(aliceSessAfter?.messages[1].branch_index, 0);

  // Fork da Alice copia mensagens do ramo ativo
  const forked = store.forkChatSessionForUser('sess_alice_1', 'alice', 'm_a1', 'Fork da Alice');
  assert.ok(forked);
  assert.equal(forked.copied_messages, 2);
  assert.equal(store.listChatSessionsForUser('alice').length, 2);

  // 4) Biblioteca de Prompts versionada isolada
  const pAlice = store.studioExtRepo.createPrompt('alice', {
    title: 'Prompt Alice',
    content: 'Revise {{modulo}}',
  });
  const pAliceV2 = store.studioExtRepo.updatePrompt('alice', pAlice.id, {
    content: 'Revise {{modulo}} com foco em {{criterio}}',
    change_note: 'Adiciona critério',
  });
  assert.equal(pAliceV2?.version, 2);
  assert.deepEqual(pAliceV2?.variables, ['modulo', 'criterio']);
  assert.equal(store.studioExtRepo.listPromptVersions('alice', pAlice.id).length, 2);
  assert.equal(store.studioExtRepo.listPromptVersions('bob', pAlice.id).length, 0);
  assert.equal(store.studioExtRepo.deletePrompt('bob', pAlice.id), false);

  // 5) Versões de Artefatos isoladas
  const v1 = store.studioExtRepo.saveArtifactVersion('alice', 'art_demo', {
    session_id: 'sess_alice_1',
    title: 'Componente',
    content: 'const a = 1;',
  });
  const v2 = store.studioExtRepo.saveArtifactVersion('alice', 'art_demo', {
    session_id: 'sess_alice_1',
    title: 'Componente',
    content: 'const a = 2;',
  });
  assert.equal(v1.version_number, 1);
  assert.equal(v2.version_number, 2);
  assert.equal(store.studioExtRepo.listArtifactVersions('alice', 'art_demo').length, 2);
  assert.equal(store.studioExtRepo.listArtifactVersions('bob', 'art_demo').length, 0);

  // Limpeza de pasta do Bob não afeta Alice
  assert.equal(store.studioExtRepo.deleteFolder('bob', bobFolder.id), true);
  assert.equal(store.studioExtRepo.listFolders('alice').length, 1);
});
