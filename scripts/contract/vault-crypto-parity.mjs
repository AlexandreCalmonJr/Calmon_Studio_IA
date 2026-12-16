#!/usr/bin/env node
/**
 * Contrato de paridade da criptografia do cofre (Node × Rust).
 *
 * Prova, sem banco e sem segredo real:
 *  1. derivação SHA-256 idêntica (`calmon-provider-vault-v1:` + segredo);
 *  2. Node sela → Rust dessela (ASCII, unicode, longo, com espaços, JSON);
 *  3. Rust sela → Node dessela (mesmos casos);
 *  4. IV fixo: o envelope `v1:iv:tag:ct` do Rust é BYTE A BYTE igual ao do Node;
 *  5. tamper (tag/iv/ciphertext) e chave errada são recusados dos dois lados;
 *  6. cookie selado (base64url): Node → Rust e Rust → Node, com dono esperado,
 *     dono errado, `entries` não-objeto e cookie adulterado;
 *  7. plaintext vazio é recusado dos dois lados.
 *
 * Roda com `tsx` porque importa as funções REAIS do providerEngine.ts.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decryptProviderSecret,
  encryptProviderSecret,
  sealVaultCookieEnvelope,
  unsealVaultCookieEnvelope,
} from '../../server/providers/providerEngine.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUST_ROOT = path.join(ROOT, 'src-rust');
const DERIVATION_PREFIX = 'calmon-provider-vault-v1:'; // providerEngine.ts:189

const SECRET_A = 'synthetic-master-key-0123456789';
const SECRET_B = 'çã-é-ü-🔐-segredo-sintético-longo';
const SECRET_16 = '0123456789abcdef';
const SECRET_SHORT = 'curto';

let failures = 0;
function check(condition, message) {
  if (condition) {
    console.log(`  PASS ${message}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

function cargoCommand() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', exe);
  return fs.existsSync(local) ? local : 'cargo';
}

function ensureParityBinary() {
  console.log('[vault-crypto] cargo build -p calmon-storage --example vault-crypto-parity');
  const build = spawnSync(
    cargoCommand(),
    ['build', '--quiet', '-p', 'calmon-storage', '--example', 'vault-crypto-parity'],
    { cwd: RUST_ROOT, stdio: 'inherit' }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`cargo build falhou (code=${build.status})`);
  const exe = process.platform === 'win32' ? 'vault-crypto-parity.exe' : 'vault-crypto-parity';
  const binary = path.join(RUST_ROOT, 'target', 'debug', 'examples', exe);
  if (!fs.existsSync(binary)) throw new Error(`binário não encontrado: ${binary}`);
  return binary;
}

let parityBinary = '';
function runRust(cases) {
  const run = spawnSync(parityBinary, [], {
    input: JSON.stringify(cases),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) {
    throw new Error(`vault-crypto-parity falhou (code=${run.status}): ${run.stderr}`);
  }
  const results = JSON.parse(run.stdout);
  assert.equal(results.length, cases.length, 'todo caso precisa de um resultado');
  return new Map(results.map((result) => [result.id, result]));
}

function nodeDerive(secret) {
  return crypto.createHash('sha256').update(`${DERIVATION_PREFIX}${secret.trim()}`).digest();
}

/** Mesma cifra do providerEngine com IV fixo (paridade determinística). */
function nodeSealWithIv(plaintext, secret, iv) {
  const key = nodeDerive(secret);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext.trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

const IV_1 = Buffer.from('000102030405060708090a0b', 'hex');
const IV_2 = Buffer.from('f0e1d2c3b4a5968778695a4b', 'hex');

function main() {
  parityBinary = ensureParityBinary();

  // ---------------------------------------------------------------- derivação
  const deriveCases = [
    { id: 'derive-a', op: 'derive', secret: SECRET_A },
    { id: 'derive-b', op: 'derive', secret: SECRET_B },
    { id: 'derive-16', op: 'derive', secret: SECRET_16 },
    { id: 'derive-trim', op: 'derive', secret: `  ${SECRET_A}  ` },
    { id: 'derive-curto', op: 'derive', secret: SECRET_SHORT },
  ];
  const derived = runRust(deriveCases);
  for (const secret of [SECRET_A, SECRET_B, SECRET_16, `  ${SECRET_A}  `]) {
    const id = secret === SECRET_A ? 'derive-a' : secret === SECRET_B ? 'derive-b' : secret === SECRET_16 ? 'derive-16' : 'derive-trim';
    check(derived.get(id)?.value === nodeDerive(secret).toString('hex'), `derivação idêntica (${id})`);
  }
  check(derived.get('derive-curto')?.ok === false, 'segredo curto: Rust recusa (Node cairia no seed efêmero)');

  // ------------------------------------------------- Node sela → Rust dessela
  const plaintexts = [
    'sk-synthetic-abc',
    'chave-çã-日本-🔐',
    'x'.repeat(100_000) + '-fim-çã',
    '  espaços ao redor  ',
    '{"json":"dentro","n":1}',
  ];
  const nodeSealed = plaintexts.map((plaintext, index) => ({
    id: `node-to-rust-${index}`,
    plaintext,
    sealed: encryptProviderSecret(plaintext, SECRET_A),
  }));
  const unsealed = runRust(
    nodeSealed.map(({ id, sealed }) => ({ id, op: 'decrypt', secret: SECRET_A, sealed }))
  );
  for (const { id, plaintext } of nodeSealed) {
    const result = unsealed.get(id);
    check(result?.ok === true && result.value === plaintext.trim(), `Node sela → Rust dessela (${id})`);
  }

  // ------------------------------------------------- Rust sela → Node dessela
  const rustSealed = runRust(
    plaintexts.map((plaintext, index) => ({
      id: `rust-to-node-${index}`,
      op: 'encrypt',
      secret: SECRET_B,
      plaintext,
    }))
  );
  for (const [index, plaintext] of plaintexts.entries()) {
    const result = rustSealed.get(`rust-to-node-${index}`);
    let decrypted = null;
    try {
      decrypted = decryptProviderSecret(result.value, SECRET_B);
    } catch {
      decrypted = null;
    }
    check(decrypted === plaintext.trim(), `Rust sela → Node dessela (rust-to-node-${index})`);
  }

  // ------------------------------------- IV fixo: envelope idêntico byte a byte
  const ivCases = [];
  for (const [index, plaintext] of plaintexts.entries()) {
    const iv = index % 2 === 0 ? IV_1 : IV_2;
    ivCases.push({
      id: `iv-${index}`,
      op: 'encrypt_iv',
      secret: SECRET_A,
      plaintext,
      iv_b64: iv.toString('base64'),
      expected: nodeSealWithIv(plaintext, SECRET_A, iv),
    });
  }
  const fixed = runRust(ivCases);
  for (const { id, expected } of ivCases) {
    check(fixed.get(id)?.value === expected, `IV fixo: envelope byte a byte igual (${id})`);
  }

  // ------------------------------------------------------------- tamper/chave
  const baseSealed = encryptProviderSecret('sk-tamper-target', SECRET_A);
  const [version, ivB64, tagB64, cipherB64] = baseSealed.split(':');
  const mutate = (b64) => {
    const bytes = Buffer.from(b64, 'base64');
    bytes[0] ^= 0x01;
    return bytes.toString('base64');
  };
  const tampered = {
    tag: `${version}:${ivB64}:${mutate(tagB64)}:${cipherB64}`,
    iv: `${version}:${mutate(ivB64)}:${tagB64}:${cipherB64}`,
    ciphertext: `${version}:${ivB64}:${tagB64}:${mutate(cipherB64)}`,
  };
  const tamperResults = runRust(
    Object.entries(tampered).map(([kind, sealed]) => ({
      id: `tamper-${kind}`,
      op: 'decrypt',
      secret: SECRET_A,
      sealed,
    }))
  );
  for (const [kind, sealed] of Object.entries(tampered)) {
    check(throws(() => decryptProviderSecret(sealed, SECRET_A)), `Node recusa tamper de ${kind}`);
    check(tamperResults.get(`tamper-${kind}`)?.ok === false, `Rust recusa tamper de ${kind}`);
  }

  check(throws(() => decryptProviderSecret(baseSealed, SECRET_B)), 'Node recusa chave errada');
  const wrongKey = runRust([
    { id: 'wrong-key', op: 'decrypt', secret: SECRET_B, sealed: baseSealed },
  ]);
  check(wrongKey.get('wrong-key')?.ok === false, 'Rust recusa chave errada');

  check(throws(() => encryptProviderSecret('   ', SECRET_A)), 'Node recusa plaintext vazio');
  const empty = runRust([
    { id: 'empty', op: 'encrypt', secret: SECRET_A, plaintext: '   ' },
  ]);
  check(empty.get('empty')?.ok === false, 'Rust recusa plaintext vazio');

  // ------------------------------------------------------------ cookie selado
  const entry = (provider, apiKey, isDefault, label) => ({
    provider,
    apiKey,
    baseUrl: `https://api.${provider}.example/v1`,
    defaultModel: `${provider}-model`,
    isDefault,
    ...(label === undefined ? {} : { label }),
  });
  const envelopes = [
    {
      ownerUserId: 'ana',
      updatedAt: '2026-12-16T00:00:00.000Z',
      entries: {
        openai: entry('openai', 'sk-synthetic-abc', true, 'OpenAI (GPT)'),
        groq: entry('groq', 'gsk_synthetic_def', false),
      },
    },
    { ownerUserId: 'beto', updatedAt: '2026-12-16T00:00:01.000Z', entries: {} },
    { ownerUserId: 'ana', updatedAt: '2026-12-16T00:00:02.000Z', entries: null },
    {
      ownerUserId: 'ana',
      updatedAt: '2026-12-16T00:00:03.000Z',
      entries: { custom: entry('custom', 'sk-custom-çã-🔐', false, 'Rótulo çã') },
    },
    {
      ownerUserId: 'ana',
      updatedAt: '2026-12-16T00:00:04.000Z',
      entries: Object.fromEntries(
        Array.from({ length: 60 }, (_, index) => [
          `provider_${index}`,
          entry(`provider_${index}`, `sk-long-${index}-${'z'.repeat(200)}`, index === 0),
        ])
      ),
    },
  ];

  const nodeCookies = envelopes.map((envelope) => sealVaultCookieEnvelope(envelope, SECRET_A));
  const cookieResults = runRust(
    nodeCookies.map((cookie, index) => ({
      id: `cookie-node-to-rust-${index}`,
      op: 'unseal_cookie',
      secret: SECRET_A,
      cookie,
      owner: envelopes[index].ownerUserId,
    }))
  );
  for (const [index, envelope] of envelopes.entries()) {
    const result = cookieResults.get(`cookie-node-to-rust-${index}`);
    check(
      result?.ok === true &&
        JSON.stringify(result.value) === JSON.stringify(JSON.parse(JSON.stringify(envelope))),
      `cookie Node → Rust (${index})`
    );
  }

  const rustCookies = runRust(
    envelopes.map((envelope, index) => ({
      id: `cookie-rust-to-node-${index}`,
      op: 'seal_cookie',
      secret: SECRET_B,
      envelope_json: JSON.stringify(envelope),
    }))
  );
  for (const [index, envelope] of envelopes.entries()) {
    const opened = unsealVaultCookieEnvelope(
      rustCookies.get(`cookie-rust-to-node-${index}`).value,
      envelope.ownerUserId,
      SECRET_B
    );
    check(
      JSON.stringify(opened) === JSON.stringify(envelope),
      `cookie Rust → Node (${index})`
    );
  }

  // Cookie com IV fixo: mesma string final (JSON + envelope + base64url).
  const fixedCookie = runRust([
    {
      id: 'cookie-iv',
      op: 'seal_cookie_iv',
      secret: SECRET_A,
      envelope_json: JSON.stringify(envelopes[0]),
      iv_b64: IV_1.toString('base64'),
    },
  ]);
  const nodeFixedCookie = Buffer.from(
    nodeSealWithIv(JSON.stringify(envelopes[0]), SECRET_A, IV_1),
    'utf8'
  ).toString('base64url');
  check(fixedCookie.get('cookie-iv')?.value === nodeFixedCookie, 'cookie com IV fixo idêntico');

  // Dono errado e cookie adulterado → null dos dois lados.
  const ownerMismatch = runRust([
    {
      id: 'cookie-owner-mismatch',
      op: 'unseal_cookie',
      secret: SECRET_A,
      cookie: nodeCookies[0],
      owner: 'beto',
    },
  ]);
  check(
    unsealVaultCookieEnvelope(nodeCookies[0], 'beto', SECRET_A) === null &&
      ownerMismatch.get('cookie-owner-mismatch')?.value === null,
    'dono diferente → null nos dois lados'
  );

  const mid = Math.floor(nodeCookies[0].length / 2);
  const replacement = nodeCookies[0][mid] === 'A' ? 'B' : 'A';
  const tamperedCookie =
    nodeCookies[0].slice(0, mid) + replacement + nodeCookies[0].slice(mid + 1);
  const tamperedCookieResult = runRust([
    {
      id: 'cookie-tampered',
      op: 'unseal_cookie',
      secret: SECRET_A,
      cookie: tamperedCookie,
      owner: 'ana',
    },
  ]);
  check(
    unsealVaultCookieEnvelope(tamperedCookie, 'ana', SECRET_A) === null &&
      tamperedCookieResult.get('cookie-tampered')?.value === null,
    'cookie adulterado → null nos dois lados'
  );

  // `entries` que não é objeto (typeof !== 'object') é recusado.
  const invalidEntriesEnvelope = {
    ownerUserId: 'ana',
    updatedAt: '2026-12-16T00:00:05.000Z',
    entries: 'nao-e-objeto',
  };
  const invalidCookie = sealVaultCookieEnvelope(invalidEntriesEnvelope, SECRET_A);
  const invalidEntries = runRust([
    {
      id: 'cookie-invalid-entries',
      op: 'unseal_cookie',
      secret: SECRET_A,
      cookie: invalidCookie,
      owner: 'ana',
    },
  ]);
  check(
    unsealVaultCookieEnvelope(invalidCookie, 'ana', SECRET_A) === null &&
      invalidEntries.get('cookie-invalid-entries')?.value === null,
    'entries não-objeto → null nos dois lados'
  );

  if (failures > 0) {
    throw new Error(`${failures} verificação(ões) de paridade falharam`);
  }
  console.log('[vault-crypto] PASS paridade bidirecional completa');
}

try {
  main();
} catch (error) {
  console.error(`[vault-crypto] FAIL: ${error?.stack || error}`);
  process.exit(1);
}
