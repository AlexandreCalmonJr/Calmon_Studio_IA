import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import express from 'express';
import JSZip from 'jszip';
import type { AddressInfo } from 'node:net';

/**
 * Rotas de pacote do agente (PR 08): leitura, edição, restauração, referências,
 * exportação e importação `.zip`, com os códigos de erro do contrato.
 */
test('rotas de pacote: GET/PUT/restore, referências e import/export', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agent-package-routes-'));
  const { createAgentsRouter } = await import('./agentsRouter.ts');
  const { createLocalSqliteBrainStore } = await import('../brain/sqliteBrainStore.ts');
  const { users, sessions, makeAccount } = await import('../state/authSessionManager.ts');

  const store = createLocalSqliteBrainStore({
    dataDir: tempDir,
    brainName: 'Brain Teste Pacotes',
    assistantName: 'calmon',
  });

  users.set('admin', makeAccount('admin', 'Administrador', 'Pacotes#Teste2026', 'admin', false));
  const adminUser = users.get('admin')!;
  adminUser.must_change_password = false;
  const sessionId = `test_agent_package_session_${Date.now()}`;
  sessions.set(sessionId, {
    session_id: sessionId,
    username: 'admin',
    role: 'admin',
    kind: 'human',
    created_at: Date.now(),
  });

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/v1', createAgentsRouter({ store }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const headers = { 'x-calmon-session': sessionId, 'Content-Type': 'application/json' };
  const role = 'english_tutor';

  try {
    await t.test('1. exige sessão (401)', async () => {
      const res = await fetch(`${baseUrl}/agents/${role}/package`);
      assert.equal(res.status, 401);
    });

    await t.test('2. GET /package devolve SOUL, MEMORY, SKILL, referências e prontidão', async () => {
      const res = await fetch(`${baseUrl}/agents/${role}/package`, { headers });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.agent.role, role);
      assert.match(json.soul_markdown, /^# SOUL/);
      assert.match(json.memory_markdown, /^# MEMORY/);
      assert.match(json.skill_markdown, /^---\nname:/);
      assert.ok(json.references.length >= 1);
      assert.match(json.references[0].content_hash, /^sha256:[0-9a-f]{64}$/);
      assert.equal(json.readiness.hasSoul, true);
      assert.equal(json.readiness.referencesCount, json.references.length);
      assert.equal(json.blueprint.version, 1);
      assert.equal(json.readiness.outdated, false);

      const missing = await fetch(`${baseUrl}/agents/agente_inexistente/package`, { headers });
      assert.equal(missing.status, 404);
    });

    await t.test('3. referências: lista, leitura por caminho e caminho inválido', async () => {
      const list = await fetch(`${baseUrl}/agents/${role}/references`, { headers });
      assert.equal(list.status, 200);
      const listJson = await list.json();
      const firstPath = listJson.references[0].path;

      const single = await fetch(
        `${baseUrl}/agents/${role}/references/${encodeURIComponent(firstPath)}`,
        { headers }
      );
      assert.equal(single.status, 200);
      const singleJson = await single.json();
      assert.match(singleJson.content_markdown, /^# /);

      const invalid = await fetch(
        `${baseUrl}/agents/${role}/references/${encodeURIComponent('references/Bad Name.md')}`,
        { headers }
      );
      assert.equal(invalid.status, 400);

      const missing = await fetch(
        `${baseUrl}/agents/${role}/references/${encodeURIComponent('references/nao_existe.md')}`,
        { headers }
      );
      assert.equal(missing.status, 404);
    });

    await t.test('4. PUT /package valida campos, tamanho e segredo', async () => {
      const empty = await fetch(`${baseUrl}/agents/${role}/package`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ change_summary: 'nada' }),
      });
      assert.equal(empty.status, 400);

      const tooBig = await fetch(`${baseUrl}/agents/${role}/package`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ soul_markdown: 'x'.repeat(24_001) }),
      });
      assert.equal(tooBig.status, 413);

      const invalidSkill = await fetch(`${baseUrl}/agents/${role}/package`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ skill_markdown: '# sem frontmatter\n\nTexto qualquer.\n' }),
      });
      assert.equal(invalidSkill.status, 400);
      assert.equal((await invalidSkill.json()).detail, 'SKILL.md inválido.');

      const secret = await fetch(`${baseUrl}/agents/${role}/package`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ memory_markdown: '# MEMORY\n\nchave: sk-abcdefghijklmnopqrstuvwx1234\n' }),
      });
      assert.equal(secret.status, 422);
      assert.ok(Array.isArray((await secret.json()).findings));
    });

    await t.test('5. PUT grava edição, restore sem force dá 409 e com force volta ao blueprint', async () => {
      const editedSoul = '# SOUL — Edição local\n\n## Identidade\nTexto alterado pelo usuário no editor.\n';
      const put = await fetch(`${baseUrl}/agents/${role}/package`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ soul_markdown: editedSoul, change_summary: 'Tom mais curto' }),
      });
      assert.equal(put.status, 200);
      const putJson = await put.json();
      assert.equal(putJson.soul_markdown, editedSoul);
      assert.equal(putJson.readiness.customized, true);

      const conflict = await fetch(`${baseUrl}/agents/${role}/package/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ confirm: true }),
      });
      assert.equal(conflict.status, 409);
      const conflictJson = await conflict.json();
      assert.ok(conflictJson.customized_sections.includes('soul'));

      const missingConfirm = await fetch(`${baseUrl}/agents/${role}/package/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sections: ['soul'] }),
      });
      assert.equal(missingConfirm.status, 400);

      const restored = await fetch(`${baseUrl}/agents/${role}/package/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ confirm: true, force: true }),
      });
      assert.equal(restored.status, 200);
      const restoredJson = await restored.json();
      assert.match(restoredJson.soul_markdown, /^# SOUL/);
      assert.notEqual(restoredJson.soul_markdown, editedSoul);
      assert.equal(restoredJson.readiness.customized, false);
      assert.equal(restoredJson.readiness.outdated, false);
    });

    await t.test('6. PUT/DELETE de referência: criação, conflito, limite, segredo e remoção', async () => {
      const newPath = 'references/rotina_de_estudo.md';
      const url = `${baseUrl}/agents/${role}/references/${encodeURIComponent(newPath)}`;

      const created = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ content_markdown: '# Rotina\n\n## Passo\nEstude 25 minutos.\n' }),
      });
      assert.equal(created.status, 201);
      const createdJson = await created.json();
      assert.equal(createdJson.title, 'Rotina');
      assert.match(createdJson.content_hash, /^sha256:/);

      const duplicated = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ content_markdown: '# Rotina\n\nagain\n', create_only: true }),
      });
      assert.equal(duplicated.status, 409);

      const secret = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ content_markdown: '# X\n\nghp_abcdefghijklmnopqrstuvwx1234\n' }),
      });
      assert.equal(secret.status, 422);

      const tooLarge = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ content_markdown: 'y'.repeat(257 * 1024) }),
      });
      assert.equal(tooLarge.status, 413);

      const updated = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ content_markdown: '# Rotina v2\n\n## Passo\nEstude 50 minutos.\n' }),
      });
      assert.equal(updated.status, 200);
      assert.equal((await updated.json()).title, 'Rotina');

      const removed = await fetch(url, { method: 'DELETE', headers });
      assert.equal(removed.status, 200);
      assert.equal((await removed.json()).deleted, true);

      const removedAgain = await fetch(url, { method: 'DELETE', headers });
      assert.equal(removedAgain.status, 404);
    });

    await t.test('7. export gera .zip com manifesto e hashes válidos', async () => {
      const res = await fetch(`${baseUrl}/agents/${role}/package/export`, { headers });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/zip');
      assert.match(String(res.headers.get('content-disposition')), /attachment; filename="english_tutor-package-v\d+\.zip"/);

      const buffer = Buffer.from(await res.arrayBuffer());
      const zip = await JSZip.loadAsync(buffer);
      const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
      assert.equal(manifest.format, 'calmon-agent-package');
      assert.equal(manifest.version, 1);
      assert.equal(manifest.agent.role, role);
      assert.ok(manifest.files.length >= 4);

      for (const item of manifest.files) {
        const content = await zip.file(item.path)!.async('nodebuffer');
        assert.equal(content.byteLength, item.bytes);
      }
      const soul = await zip.file('SOUL.md')!.async('string');
      assert.match(soul, /^# SOUL/);
    });

    await t.test('8. import aceita pacote válido e rejeita corpo inválido', async () => {
      const exported = await fetch(`${baseUrl}/agents/${role}/package/export`, { headers });
      const zipBuffer = Buffer.from(await exported.arrayBuffer());

      const imported = await fetch(`${baseUrl}/agents/${role}/package/import`, {
        method: 'POST',
        headers: { 'x-calmon-session': sessionId, 'Content-Type': 'application/zip' },
        body: zipBuffer,
      });
      assert.equal(imported.status, 201);
      const importedJson = await imported.json();
      assert.equal(importedJson.imported, true);
      assert.ok(importedJson.references.length >= 1);
      assert.match(importedJson.skill_markdown, /^---\nname:/);

      // SKILL.md inválido é recusado com 400 antes de gravar, como no PUT.
      const brokenZip = await JSZip.loadAsync(zipBuffer);
      const brokenSkill = '# sem frontmatter\n\nTexto qualquer.\n';
      brokenZip.file('SKILL.md', brokenSkill);
      const brokenManifest = JSON.parse(await brokenZip.file('manifest.json')!.async('string'));
      brokenManifest.files = brokenManifest.files.map((item: any) =>
        item.path === 'SKILL.md'
          ? {
              ...item,
              sha256: createHash('sha256').update(brokenSkill, 'utf8').digest('hex'),
              bytes: Buffer.byteLength(brokenSkill, 'utf8'),
            }
          : item
      );
      brokenZip.file('manifest.json', JSON.stringify(brokenManifest));
      const invalidSkillImport = await fetch(`${baseUrl}/agents/${role}/package/import`, {
        method: 'POST',
        headers: { 'x-calmon-session': sessionId, 'Content-Type': 'application/zip' },
        body: await brokenZip.generateAsync({ type: 'nodebuffer' }),
      });
      assert.equal(invalidSkillImport.status, 400);
      assert.equal((await invalidSkillImport.json()).detail, 'SKILL.md inválido.');

      // Papel inexistente: 404 antes de ler o corpo, como no PUT.
      const unknownRole = await fetch(`${baseUrl}/agents/agente_inexistente/package/import`, {
        method: 'POST',
        headers: { 'x-calmon-session': sessionId, 'Content-Type': 'application/zip' },
        body: Buffer.from('qualquer coisa'),
      });
      assert.equal(unknownRole.status, 404);

      const garbage = await fetch(`${baseUrl}/agents/${role}/package/import`, {
        method: 'POST',
        headers: { 'x-calmon-session': sessionId, 'Content-Type': 'application/zip' },
        body: Buffer.from('isto nao e um zip'),
      });
      assert.equal(garbage.status, 400);
    });

    await t.test('9. limite de escrita aplica 429', async () => {
      let sawRateLimit = false;
      for (let i = 0; i < 25 && !sawRateLimit; i += 1) {
        const res = await fetch(`${baseUrl}/agents/${role}/package`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ memory_markdown: `# MEMORY\n\n## Nota ${i}\nConteúdo curto.\n` }),
        });
        if (res.status === 429) sawRateLimit = true;
      }
      assert.equal(sawRateLimit, true);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    sessions.delete(sessionId);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
