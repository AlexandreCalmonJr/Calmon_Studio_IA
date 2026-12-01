import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveConfinedWorkspaceFile,
  buildGeminiFunctionDeclarations,
  buildOpenAiToolDeclarations,
  executeNativeToolCall,
} from './nativeToolCalling';

test('resolveConfinedWorkspaceFile allows valid workspace paths and blocks traversal and protected segments', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-tool-root-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');

  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const valid = resolveConfinedWorkspaceFile(root, 'src/index.ts');
  assert.equal(valid, path.join(root, 'src', 'index.ts'));

  assert.throws(() => resolveConfinedWorkspaceFile(root, '../../etc/passwd'), /fora do diretório/);
  assert.throws(() => resolveConfinedWorkspaceFile(root, '.env'), /segmento protegido/);
  assert.throws(() => resolveConfinedWorkspaceFile(root, '.env.local'), /segmento protegido/);
  assert.throws(() => resolveConfinedWorkspaceFile(root, '.git/config'), /segmento protegido/);
  assert.throws(() => resolveConfinedWorkspaceFile(root, 'node_modules/pkg/index.js'), /segmento protegido/);
  assert.throws(() => resolveConfinedWorkspaceFile(root, 'src/\0evil.ts'), /byte nulo/);
});

test('buildGeminiFunctionDeclarations and buildOpenAiToolDeclarations expose optional project RAG and sandbox tools', () => {
  const baseGemini = buildGeminiFunctionDeclarations();
  assert.deepEqual(
    baseGemini.map((d) => d.name),
    ['list_workspace_files', 'read_workspace_file', 'search_brain_memory']
  );

  const fullGemini = buildGeminiFunctionDeclarations({ includeProjectRag: true, includeSandbox: true });
  assert.deepEqual(
    fullGemini.map((d) => d.name),
    ['list_workspace_files', 'read_workspace_file', 'search_brain_memory', 'search_project_rag', 'run_sandbox_command']
  );

  const fullOpenAi = buildOpenAiToolDeclarations({ includeProjectRag: true, includeSandbox: true });
  assert.equal(fullOpenAi.length, 5);
  assert.equal(fullOpenAi[0].type, 'function');
  assert.equal(fullOpenAi[3].function.name, 'search_project_rag');
});

test('executeNativeToolCall executes confined list, read, RAG search, memory search and rejects secrets', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-tool-exec-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'guide.md'), '# Calmon Studio\nGuia técnico.\n', 'utf8');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=12345\n', 'utf8');

  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ctx = {
    ownerUserId: 'admin',
    workspaceRoot: root,
    searchProjectRag: (q: string) =>
      q.includes('arquitetura') ? [{ index: 1, title: 'Doc 1', excerpt: 'Resumo de arquitetura' }] : [],
    searchBrainMemory: (q: string) => [{ source: 'memory', snippet: `Hit para ${q}` }],
  };

  const listed = await executeNativeToolCall('list_workspace_files', { relative_path: '.' }, ctx);
  assert.equal(listed.ok, true);
  const entries = (listed.data.entries as Array<{ name: string; type: string }>) || [];
  assert.ok(entries.some((e) => e.name === 'docs' && e.type === 'dir'));
  assert.ok(!entries.some((e) => e.name === '.env'));

  const readOk = await executeNativeToolCall('read_workspace_file', { relative_path: 'docs/guide.md' }, ctx);
  assert.equal(readOk.ok, true);
  assert.ok(String(readOk.data.content).includes('Guia técnico.'));

  const readBlocked = await executeNativeToolCall('read_workspace_file', { relative_path: '.env' }, ctx);
  assert.equal(readBlocked.ok, false);

  const ragRes = await executeNativeToolCall('search_project_rag', { query: 'arquitetura' }, ctx);
  assert.equal(ragRes.ok, true);
  assert.equal((ragRes.data.hits as unknown[]).length, 1);

  const memRes = await executeNativeToolCall('search_brain_memory', { query: 'sqlite' }, ctx);
  assert.equal(memRes.ok, true);
  assert.equal((memRes.data.hits as unknown[]).length, 1);

  const unknown = await executeNativeToolCall('rm_rf_everything', {}, ctx);
  assert.equal(unknown.ok, false);
});
