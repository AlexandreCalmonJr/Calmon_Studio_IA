#!/usr/bin/env node
/**
 * Contrato único do domínio `skills` (8 rotas, Lote A da Fase 4).
 *
 * Migradas (leitura, estado do Node via header interno):
 *   GET /api/v1/skills
 *   GET /api/v1/skills/ponytail
 * Migradas sob `CALMON_RUST_WRITES=skills` (o Axum as expõe no processo do
 * contrato; o comportamento completo fica em rust-writes-skills.mjs):
 *   POST /api/v1/skills/:id/toggle
 *   POST /api/v1/skills/:id/assign-agents
 *   POST /api/v1/skills/ponytail
 *   POST /api/v1/skills/create
 *   POST /api/v1/skills/import-ecc
 *   DELETE /api/v1/skills/:id
 *
 * Para cada rota: sucesso autenticado, 401 sem credencial e 403 quando
 * aplicável. Nas migradas compara Express sem proxy × Express com proxy × Axum
 * direto; nas sob flag o Axum roda com a flag e o 401 é comparado (o fluxo
 * autenticado continua provado no Express). O guard CSRF do Express bloqueia
 * cookie-only sem X-CSRF-Token (403). Só campos voláteis são normalizados:
 * created_at/updated_at, content_hash e id de ECC.
 *
 * O 403 de troca de senha pendente não é reproduzível por API pública em uma
 * instalação nova (o flag só é marcado na rotação de senha legada); ele é
 * coberto pelos testes Rust (`skills_com_troca_de_senha_pendente_responde_403`
 * e os testes de auth).
 *
 * Sobe 2 Express (diretórios SQLite separados, o Axum lê o do proxy) + 1 Axum
 * em portas livres e encerra todos os processos no finally.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');

const SKILLS = '/api/v1/skills';
const PONYTAIL = '/api/v1/skills/ponytail';
const TOGGLE = '/api/v1/skills/skill_english_roleplay/toggle';
const ASSIGN = '/api/v1/skills/skill_english_roleplay/assign-agents';
const CREATE = '/api/v1/skills/create';
const IMPORT = '/api/v1/skills/import-ecc';
const DELETE = '/api/v1/skills/skill_contract_created';

const ECC_CONTENT = [
  '---',
  'name: Contrato ECC',
  'license: MIT',
  'version: 2.0.0',
  'description: Importada pelo contrato',
  'domain: qa',
  '---',
  '',
  'Instruções ECC do contrato.',
].join('\n');

const CREATE_BODY = {
  id: 'skill_contract_created',
  name: 'Habilidade de Contrato',
  description: 'Criada pelo contrato.',
  domain: 'qa',
  instructions: 'Instruções do contrato.',
  assigned_agents: ['english_tutor'],
};

const children = [];

const log = (message) => console.log(`[contract:axum:skills] ${message}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reserva N portas livres simultaneamente (garante que sejam distintas). */
async function freePorts(count) {
  const servers = [];
  const ports = new Set();
  try {
    while (ports.size < count) {
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      ports.add(server.address().port);
      servers.push(server);
    }
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  }
  return [...ports];
}

function spawnTracked(name, command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const lines = [];
  const record = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      lines.push(line);
      if (lines.length > 400) lines.shift();
    }
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);
  const entry = { name, child, lines };
  children.push(entry);
  return entry;
}

async function stopTracked(entry) {
  if (!entry) return;
  const { child, name } = entry;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  log(`encerrando ${name} (pid ${child.pid})`);
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
  await Promise.race([exited, delay(5000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([exited, delay(2000)]);
  }
}

async function stopAll() {
  for (const entry of [...children].reverse()) {
    await stopTracked(entry);
  }
}

async function waitForHttp(url, timeoutMs, entry) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (entry.child.exitCode !== null) {
      throw new Error(`${entry.name} encerrou antes de responder (code=${entry.child.exitCode})`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.status < 500) return;
    } catch {
      // ainda subindo
    }
    await delay(250);
  }
  throw new Error(`timeout esperando ${entry.name} responder em ${url}`);
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

/** Compila (incremental) e devolve o caminho do binário do Axum. */
function ensureAxumBinary() {
  log('cargo build -p calmon-api');
  const build = spawnSync(cargoCommand(), ['build', '--quiet', '-p', 'calmon-api'], {
    cwd: RUST_ROOT,
    stdio: 'inherit',
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'calmon-api.exe' : 'calmon-api';
  const binary = path.join(RUST_ROOT, 'target', 'debug', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

async function fetchJson(baseUrl, route, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json, text };
}

const ADMIN_PASSWORD = 'Contract@Admin#2026';
const ADMIN_PASSWORD_NEW = 'Contract@Admin#2026-Novo';

/** Cria uma sessão real pelo auto-login local (loopback) e guarda cookie+token. */
async function localSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/local`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `auth/local respondeu ${response.status}: ${text}`);
  const json = JSON.parse(text);
  assert.equal(json.status, 'authenticated', `auth/local inesperado: ${text}`);
  assert.ok(typeof json.session_token === 'string' && json.session_token.length > 0);
  const cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
  return { token: json.session_token, cookie };
}

/** Conclui a troca de senha obrigatória do primeiro login. */
async function changePassword(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
    method: 'POST',
    headers: { 'X-calmon-Session': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      current_password: ADMIN_PASSWORD,
      new_password: ADMIN_PASSWORD_NEW,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `change-password respondeu ${response.status}: ${text}`);
}

/** Header HTTP só aceita ASCII: escapa o resto como \uXXXX (JSON continua válido). */
function headerSafeJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/**
 * Campos voláteis entre processos: timestamps de seed/criação, hash aleatório e
 * o id de ECC (sufixo derivado de Date.now()). Todo o resto é comparado.
 */
function normalizeSkill(skill) {
  if (!skill || typeof skill !== 'object') return skill;
  const out = { ...skill };
  if ('created_at' in out) out.created_at = '<ts>';
  if ('updated_at' in out) out.updated_at = '<ts>';
  if ('content_hash' in out) out.content_hash = '<hash>';
  if (typeof out.id === 'string' && out.id.startsWith('ecc_')) out.id = '<ecc-id>';
  return out;
}

function normalizeSkills(value) {
  return Array.isArray(value) ? value.map(normalizeSkill) : value;
}

function normalizeSkillEnvelope(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'skill' in value) {
    return { ...value, skill: normalizeSkill(value.skill) };
  }
  return normalizeSkill(value);
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: esperado ${status}, veio ${response.status}: ${response.text}`
  );
}

function printDiagnostics() {
  for (const { name, lines } of children) {
    if (!lines.length) continue;
    console.error(`--- ${name} (últimas linhas) ---`);
    for (const line of lines.slice(-40)) console.error(line);
  }
}

function expressEnv(port, dataDir, extra) {
  return {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    SQLITE_DATA_DIR: dataDir,
    STATIC_DIST_DIR: path.join(dataDir, 'static'),
    CALMON_ENABLE_PYTHON_WORKER: '0',
    ADMIN_PASSWORD,
    ...extra,
  };
}

async function main() {
  const dataDirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-skills-off-'));
  const dataDirOn = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-axum-skills-on-'));

  try {
    const binary = ensureAxumBinary();
    const [expressOffPort, expressOnPort, axumPort] = await freePorts(3);
    const expressOffBase = `http://127.0.0.1:${expressOffPort}`;
    const expressOnBase = `http://127.0.0.1:${expressOnPort}`;
    const axumBase = `http://127.0.0.1:${axumPort}`;

    const expressOffEntry = spawnTracked(
      'express-sem-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOffPort)],
      { cwd: ROOT, env: expressEnv(expressOffPort, dataDirOff, { CALMON_USE_AXUM: '0' }) }
    );
    const expressOnEntry = spawnTracked(
      'express-com-proxy',
      process.execPath,
      ['--import', 'tsx', 'server.ts', '--port', String(expressOnPort)],
      {
        cwd: ROOT,
        env: expressEnv(expressOnPort, dataDirOn, {
          CALMON_USE_AXUM: '1',
          CALMON_AXUM_PORT: String(axumPort),
        }),
      }
    );
    // /livez não passa pelo proxy: nenhum aviso [axum-proxy] enquanto o Axum sobe.
    await Promise.all([
      waitForHttp(`${expressOffBase}/livez`, 90_000, expressOffEntry),
      waitForHttp(`${expressOnBase}/livez`, 90_000, expressOnEntry),
    ]);

    // Axum depois do Express com proxy: ele lê o mesmo SQLite (já criado) e
    // valida as mesmas sessões gravadas pelo Node.
    const axumEntry = spawnTracked('axum', binary, [], {
      cwd: RUST_ROOT,
      env: {
        ...process.env,
        CALMON_AXUM_PORT: String(axumPort),
        SQLITE_DATA_DIR: dataDirOn,
        CALMON_SQLITE_PATH: path.join(dataDirOn, 'brain.db'),
        // Expõe as escritas do domínio (o proxy segue sem a flag e o fluxo
        // autenticado continua no Express).
        CALMON_RUST_WRITES: 'skills',
      },
    });
    await waitForHttp(`${axumBase}/api/v1/system/update-check`, 30_000, axumEntry);

    const sessionOff = await localSession(expressOffBase);
    const sessionOn = await localSession(expressOnBase);
    const hOff = { 'X-calmon-Session': sessionOff.token };
    const hOn = { 'X-calmon-Session': sessionOn.token };

    // Defensivo: se o primeiro login exigir troca de senha, ela é concluída
    // aqui para liberar as rotas (o 403 em si é coberto pelos testes Rust).
    await changePassword(expressOffBase, sessionOff.token);
    await changePassword(expressOnBase, sessionOn.token);

    // --- 200 autenticado nas rotas migradas ---
    const offSkills = await fetchJson(expressOffBase, SKILLS, { headers: hOff });
    const onSkills = await fetchJson(expressOnBase, SKILLS, { headers: hOn });
    const axumSkills = await fetchJson(axumBase, SKILLS, {
      headers: { ...hOn, 'X-Calmon-Skills-List': headerSafeJson(offSkills.json) },
    });
    expectStatus(offSkills, 200, `Express sem proxy ${SKILLS}`);
    expectStatus(onSkills, 200, `Express com proxy ${SKILLS}`);
    expectStatus(axumSkills, 200, `Axum ${SKILLS}`);
    assert.ok(Array.isArray(offSkills.json) && offSkills.json.length > 0);
    assert.deepEqual(
      normalizeSkills(onSkills.json),
      normalizeSkills(offSkills.json),
      'lista de skills divergente (proxy × Express)'
    );
    assert.deepEqual(
      normalizeSkills(axumSkills.json),
      normalizeSkills(offSkills.json),
      'lista de skills divergente (Axum × Express)'
    );
    log(`PASS ${SKILLS} 200 → ${offSkills.json.length} habilidades (proxy e Axum idênticos)`);

    const offPonytailGet = await fetchJson(expressOffBase, PONYTAIL, { headers: hOff });
    const onPonytailGet = await fetchJson(expressOnBase, PONYTAIL, { headers: hOn });
    const axumPonytailGet = await fetchJson(axumBase, PONYTAIL, {
      headers: { ...hOn, 'X-Calmon-Ponytail-State': headerSafeJson(offPonytailGet.json) },
    });
    expectStatus(offPonytailGet, 200, `Express sem proxy ${PONYTAIL}`);
    expectStatus(onPonytailGet, 200, `Express com proxy ${PONYTAIL}`);
    expectStatus(axumPonytailGet, 200, `Axum ${PONYTAIL}`);
    assert.deepEqual(onPonytailGet.json, offPonytailGet.json, 'ponytail divergente (proxy × Express)');
    assert.deepEqual(axumPonytailGet.json, offPonytailGet.json, 'ponytail divergente (Axum × Express)');
    log(`PASS ${PONYTAIL} 200 → ${JSON.stringify(offPonytailGet.json)}`);

    // --- 401 sem credencial nas rotas migradas ---
    for (const route of [SKILLS, PONYTAIL]) {
      const off = await fetchJson(expressOffBase, route);
      const on = await fetchJson(expressOnBase, route);
      const axum = await fetchJson(axumBase, route);
      expectStatus(off, 401, `Express sem proxy ${route}`);
      assert.equal(on.status, off.status, `proxy alterou o 401 de ${route}`);
      assert.equal(axum.status, off.status, `Axum respondeu ${axum.status} em ${route}`);
      assert.deepEqual(on.json, off.json, `401 divergente (proxy × Express) em ${route}`);
      assert.deepEqual(axum.json, off.json, `401 divergente (Axum × Express) em ${route}`);
    }

    // --- Axum valida o header de estado ---
    const axumInvalid = await fetchJson(axumBase, SKILLS, {
      headers: { ...hOn, 'X-Calmon-Skills-List': '{nao-e-json' },
    });
    expectStatus(axumInvalid, 400, 'Axum header inválido');
    assert.equal(axumInvalid.json.code, 'invalid_skills_header');

    // --- Rotas migradas sob flag: fronteira 401/403/Axum ---
    const flagWrites = [
      { label: 'POST /skills/ponytail', method: 'POST', route: PONYTAIL, body: { level: 'pleno' } },
      { label: 'POST /skills/:id/toggle', method: 'POST', route: TOGGLE },
      {
        label: 'POST /skills/:id/assign-agents',
        method: 'POST',
        route: ASSIGN,
        body: { agent_roles: ['english_tutor', 'calmon_master'] },
      },
      { label: 'POST /skills/create', method: 'POST', route: CREATE, body: CREATE_BODY },
      { label: 'POST /skills/import-ecc', method: 'POST', route: IMPORT, body: { content: ECC_CONTENT } },
      { label: 'DELETE /skills/:id', method: 'DELETE', route: DELETE },
    ];

    for (const entry of flagWrites) {
      const off401 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      const on401 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(off401, 401, `${entry.label} sem credencial (Express)`);
      assert.deepEqual(on401.json, off401.json, `${entry.label}: 401 divergente (proxy × Express)`);

      // Sem credencial o Axum autentica antes do handler: prova que a rota
      // existe sob a flag sem disparar a escrita.
      const axum = await fetchJson(axumBase, entry.route, {
        method: entry.method,
        body: entry.body,
      });
      expectStatus(axum, 401, `${entry.label} sem credencial (Axum)`);
      assert.deepEqual(axum.json, off401.json, `${entry.label}: 401 divergente (Axum × Express)`);

      // Cookie-only sem X-CSRF-Token: o guard do Express bloqueia as escritas.
      const off403 = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        headers: { cookie: sessionOff.cookie },
        body: entry.body,
      });
      const on403 = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        headers: { cookie: sessionOn.cookie },
        body: entry.body,
      });
      expectStatus(off403, 403, `${entry.label} cookie sem CSRF (Express)`);
      assert.deepEqual(on403.json, off403.json, `${entry.label}: 403 divergente (proxy × Express)`);

      log(
        `PASS ${entry.label} → 401/403 Express (proxy on/off idênticos) · Axum 401 (migrada sob flag)`
      );
    }

    // --- Sucesso autenticado das rotas sob flag no Express (on/off) ---
    async function runBoth(entry) {
      const off = await fetchJson(expressOffBase, entry.route, {
        method: entry.method,
        headers: hOff,
        body: entry.body,
      });
      const on = await fetchJson(expressOnBase, entry.route, {
        method: entry.method,
        headers: hOn,
        body: entry.body,
      });
      return { off, on };
    }

    // POST /skills/ponytail
    const ponytailPost = await runBoth({ method: 'POST', route: PONYTAIL, body: { level: 'pleno' } });
    expectStatus(ponytailPost.off, 200, 'POST ponytail (Express)');
    assert.deepEqual(ponytailPost.on.json, ponytailPost.off.json, 'POST ponytail divergente');
    assert.equal(ponytailPost.off.json.level, 'pleno');
    log(`PASS POST ${PONYTAIL} 200 → ${JSON.stringify(ponytailPost.off.json)}`);

    // POST /skills/:id/toggle
    const toggle = await runBoth({ method: 'POST', route: TOGGLE });
    expectStatus(toggle.off, 200, 'POST toggle (Express)');
    assert.deepEqual(normalizeSkill(toggle.on.json), normalizeSkill(toggle.off.json), 'toggle divergente');
    assert.equal(toggle.off.json.is_approved, false);
    log(`PASS POST ${TOGGLE} 200 → is_approved=${toggle.off.json.is_approved}`);

    // POST /skills/:id/assign-agents
    const assign = await runBoth({
      method: 'POST',
      route: ASSIGN,
      body: { agent_roles: ['english_tutor', 'calmon_master', 'english_tutor'] },
    });
    expectStatus(assign.off, 200, 'POST assign-agents (Express)');
    assert.deepEqual(normalizeSkill(assign.on.json), normalizeSkill(assign.off.json), 'assign divergente');
    assert.deepEqual(assign.off.json.assigned_agents, ['english_tutor', 'calmon_master']);
    log(`PASS POST ${ASSIGN} 200 → ${JSON.stringify(assign.off.json.assigned_agents)}`);

    // POST /skills/create
    const create = await runBoth({ method: 'POST', route: CREATE, body: CREATE_BODY });
    expectStatus(create.off, 201, 'POST create (Express)');
    assert.deepEqual(normalizeSkill(create.on.json), normalizeSkill(create.off.json), 'create divergente');
    assert.equal(create.off.json.id, CREATE_BODY.id);
    log(`PASS POST ${CREATE} 201 → ${create.off.json.id}`);

    // POST /skills/import-ecc
    const ecc = await runBoth({ method: 'POST', route: IMPORT, body: { content: ECC_CONTENT } });
    expectStatus(ecc.off, 201, 'POST import-ecc (Express)');
    assert.deepEqual(
      normalizeSkillEnvelope(ecc.on.json),
      normalizeSkillEnvelope(ecc.off.json),
      'import-ecc divergente'
    );
    assert.equal(ecc.off.json.skill.name, 'Contrato ECC');
    assert.equal(ecc.off.json.skill.origin, 'imported_ecc');
    log(`PASS POST ${IMPORT} 201 → ${ecc.off.json.skill.name}`);

    // DELETE /skills/:id (criada acima) e repetição → 404
    const deleted = await runBoth({ method: 'DELETE', route: DELETE });
    expectStatus(deleted.off, 200, 'DELETE skill (Express)');
    assert.deepEqual(deleted.on.json, deleted.off.json, 'delete divergente');
    assert.deepEqual(deleted.off.json, { deleted: true, status: 'deleted' });

    const deletedAgain = await runBoth({ method: 'DELETE', route: DELETE });
    expectStatus(deletedAgain.off, 404, 'DELETE skill inexistente (Express)');
    assert.deepEqual(deletedAgain.on.json, deletedAgain.off.json, 'delete 404 divergente');
    assert.equal(deletedAgain.off.json.code, 'not_found');
    log(`PASS DELETE ${DELETE} → 200 ${JSON.stringify(deleted.off.json)} · 404 ${JSON.stringify(deletedAgain.off.json)}`);

    // POST /skills/:id/toggle de id inexistente → 404
    const toggleMissing = await runBoth({ method: 'POST', route: '/api/v1/skills/skill_inexistente/toggle' });
    expectStatus(toggleMissing.off, 404, 'POST toggle inexistente (Express)');
    assert.deepEqual(toggleMissing.on.json, toggleMissing.off.json, 'toggle 404 divergente');

    // --- Estado final: o header reflete as mutações feitas no Node ---
    const offFinal = await fetchJson(expressOffBase, SKILLS, { headers: hOff });
    const onFinal = await fetchJson(expressOnBase, SKILLS, { headers: hOn });
    const axumFinal = await fetchJson(axumBase, SKILLS, {
      headers: { ...hOn, 'X-Calmon-Skills-List': headerSafeJson(offFinal.json) },
    });
    expectStatus(offFinal, 200, 'GET skills final (Express)');
    expectStatus(onFinal, 200, 'GET skills final (proxy)');
    expectStatus(axumFinal, 200, 'GET skills final (Axum)');
    assert.deepEqual(normalizeSkills(onFinal.json), normalizeSkills(offFinal.json), 'estado final divergente (proxy × Express)');
    assert.deepEqual(normalizeSkills(axumFinal.json), normalizeSkills(offFinal.json), 'estado final divergente (Axum × Express)');

    const offFinalPonytail = await fetchJson(expressOffBase, PONYTAIL, { headers: hOff });
    const onFinalPonytail = await fetchJson(expressOnBase, PONYTAIL, { headers: hOn });
    assert.deepEqual(onFinalPonytail.json, offFinalPonytail.json, 'ponytail final divergente (proxy × Express)');
    assert.equal(offFinalPonytail.json.level, 'pleno');

    // Prova de que as chamadas com proxy foram atendidas pelo Axum.
    await delay(250);
    const fallbackWarnings = expressOnEntry.lines.filter((line) => line.includes('[axum-proxy]'));
    assert.deepEqual(fallbackWarnings, [], 'o proxy caiu no fallback Express durante o contrato');

    log('PASS domínio skills completo (8 rotas: 2 leituras + 6 sob flag migradas)');
  } finally {
    await stopAll();
    fs.rmSync(dataDirOff, { recursive: true, force: true });
    fs.rmSync(dataDirOn, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[contract:axum:skills] FAIL: ${error?.message || error}`);
    printDiagnostics();
    void stopAll().finally(() => process.exit(1));
  });
