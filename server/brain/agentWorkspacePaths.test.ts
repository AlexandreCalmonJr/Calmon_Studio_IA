import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ownerWorkspaceKey,
  relocateLegacyAgentWorkspaces,
  resolveAgentPackageFilePaths,
  resolveAgentWorkspaceDir,
} from './agentWorkspacePaths';

function makeTempWorkspaces(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ws-'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function seedLegacyWorkspace(root: string, name: string, content = '# SOUL'): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SOUL.md'), content, 'utf8');
  return dir;
}

test('ownerWorkspaceKey é estável, curta e distinta por dono', () => {
  assert.equal(ownerWorkspaceKey('admin'), 'u_admin');
  assert.equal(ownerWorkspaceKey('admin'), ownerWorkspaceKey('admin'));
  assert.equal(ownerWorkspaceKey('Admin'), 'u_admin');
  assert.match(ownerWorkspaceKey('alice'), /^u_[a-f0-9]{12}$/);
  assert.notEqual(ownerWorkspaceKey('alice'), ownerWorkspaceKey('bob'));
  assert.equal(ownerWorkspaceKey(''), 'u_admin');
});

test('resolveAgentWorkspaceDir confina o caminho ao diretório do dono', () => {
  const root = makeTempWorkspaces();
  const dir = resolveAgentWorkspaceDir(root, 'alice', 'agent_architect');
  assert.ok(dir.startsWith(path.join(root, ownerWorkspaceKey('alice')) + path.sep));

  const traversal = resolveAgentWorkspaceDir(root, 'alice', '../../etc/passwd');
  assert.ok(traversal.startsWith(path.join(root, ownerWorkspaceKey('alice')) + path.sep));
  assert.ok(!traversal.includes('..'));
});

test('resolveAgentPackageFilePaths monta SOUL, MEMORY, SKILL e references', () => {
  const root = makeTempWorkspaces();
  const paths = resolveAgentPackageFilePaths(root, 'admin', 'agent_chef');
  assert.equal(path.basename(paths.soulPath), 'SOUL.md');
  assert.equal(path.basename(paths.memoryPath), 'MEMORY.md');
  assert.equal(path.basename(paths.skillPath), 'SKILL.md');
  assert.equal(path.basename(paths.referencesDir), 'references');
  assert.equal(path.dirname(paths.soulPath), paths.dir);
});

test('migração move workspace legado de um único dono', () => {
  const root = makeTempWorkspaces();
  seedLegacyWorkspace(root, 'agent_architect', '# SOUL Atlas');

  const result = relocateLegacyAgentWorkspaces({
    workspacesDir: root,
    findOwnersBySlug: (slug) => (slug === 'agent_architect' ? ['admin'] : []),
  });

  assert.equal(result.moved, 1);
  assert.equal(result.skipped, 0);
  assert.equal(fs.existsSync(path.join(root, 'agent_architect')), false);
  const migrated = path.join(root, 'u_admin', 'agent_architect', 'SOUL.md');
  assert.equal(fs.existsSync(migrated), true);
  assert.match(fs.readFileSync(migrated, 'utf8'), /Atlas/);
});

test('migração é idempotente após mover', () => {
  const root = makeTempWorkspaces();
  seedLegacyWorkspace(root, 'agent_architect');

  relocateLegacyAgentWorkspaces({
    workspacesDir: root,
    findOwnersBySlug: () => ['admin'],
  });
  const second = relocateLegacyAgentWorkspaces({
    workspacesDir: root,
    findOwnersBySlug: () => ['admin'],
  });

  assert.equal(second.moved, 0);
  assert.equal(second.copied, 0);
  assert.equal(second.skipped, 0);
});

test('migração copia workspace compartilhado para cada dono e remove o legado', () => {
  const root = makeTempWorkspaces();
  seedLegacyWorkspace(root, 'agent_qa_engineer');

  const result = relocateLegacyAgentWorkspaces({
    workspacesDir: root,
    findOwnersBySlug: () => ['admin', 'alice'],
  });

  assert.equal(result.copied, 2);
  assert.equal(fs.existsSync(path.join(root, 'agent_qa_engineer')), false);
  assert.equal(fs.existsSync(path.join(root, 'u_admin', 'agent_qa_engineer', 'SOUL.md')), true);
  assert.equal(
    fs.existsSync(path.join(root, ownerWorkspaceKey('alice'), 'agent_qa_engineer', 'SOUL.md')),
    true
  );
});

test('migração mantém legado quando não há dono ou quando o destino já existe', () => {
  const root = makeTempWorkspaces();
  seedLegacyWorkspace(root, 'agent_sem_dono');
  seedLegacyWorkspace(root, 'agent_com_conflito');
  fs.mkdirSync(path.join(root, 'u_admin', 'agent_com_conflito'), { recursive: true });

  const result = relocateLegacyAgentWorkspaces({
    workspacesDir: root,
    findOwnersBySlug: (slug) => (slug === 'agent_com_conflito' ? ['admin'] : []),
  });

  assert.equal(result.skipped, 2);
  assert.equal(fs.existsSync(path.join(root, 'agent_sem_dono')), true);
  assert.equal(fs.existsSync(path.join(root, 'agent_com_conflito')), true);
});

test('migração ignora diretórios que não são workspaces de agente', () => {
  const root = makeTempWorkspaces();
  fs.mkdirSync(path.join(root, 'outro_dir'), { recursive: true });

  const result = relocateLegacyAgentWorkspaces({
    workspacesDir: root,
    findOwnersBySlug: () => ['admin'],
  });

  assert.deepEqual(result, { moved: 0, copied: 0, skipped: 0, details: [] });
});
