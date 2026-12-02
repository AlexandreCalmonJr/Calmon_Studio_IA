import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_USER_QUOTA,
  evaluateUserQuotaStatus,
  sanitizeQuotaPatch,
} from './teamQuotas.ts';
import {
  PGVECTOR_MIGRATION_SQL,
  PGVECTOR_SCHEMA_VERSION,
  inspectPostgresReadiness,
} from '../brain/pgvectorSchema.ts';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';

test('evaluateUserQuotaStatus enforces daily limits, monthly USD budget, warnings, and warn_only mode', () => {
  const ok = evaluateUserQuotaStatus(
    { daily_request_limit: 100, monthly_cost_limit_usd: 20, enforcement_mode: 'enforce' },
    { requests_today: 10, cost_month_usd: 2.5 }
  );
  assert.equal(ok.allowed, true);
  assert.equal(ok.warning, false);
  assert.equal(ok.requests_remaining, 90);

  const warning = evaluateUserQuotaStatus(
    { daily_request_limit: 100, monthly_cost_limit_usd: 20, enforcement_mode: 'enforce' },
    { requests_today: 85, cost_month_usd: 5 }
  );
  assert.equal(warning.allowed, true);
  assert.equal(warning.warning, true);

  const blockedDaily = evaluateUserQuotaStatus(
    { daily_request_limit: 50, monthly_cost_limit_usd: 20, enforcement_mode: 'enforce' },
    { requests_today: 50, cost_month_usd: 1 }
  );
  assert.equal(blockedDaily.allowed, false);
  assert.match(blockedDaily.reason || '', /Cota diária atingida/);

  const blockedBudget = evaluateUserQuotaStatus(
    { daily_request_limit: 500, monthly_cost_limit_usd: 10, enforcement_mode: 'enforce' },
    { requests_today: 5, cost_month_usd: 10.25 }
  );
  assert.equal(blockedBudget.allowed, false);
  assert.match(blockedBudget.reason || '', /Orçamento mensal de IA atingido/);

  const warnOnly = evaluateUserQuotaStatus(
    { daily_request_limit: 10, monthly_cost_limit_usd: 1, enforcement_mode: 'warn_only' },
    { requests_today: 99, cost_month_usd: 5 }
  );
  assert.equal(warnOnly.allowed, true);
  assert.equal(warnOnly.warning, true);
});

test('sanitizeQuotaPatch clamps invalid and out-of-range inputs', () => {
  const clean = sanitizeQuotaPatch({
    daily_request_limit: -10,
    monthly_cost_limit_usd: 999999,
    max_tokens_per_request: 100,
    enforcement_mode: 'invalid' as any,
  });
  assert.equal(clean.daily_request_limit, 1);
  assert.equal(clean.monthly_cost_limit_usd, 100_000);
  assert.equal(clean.max_tokens_per_request, 512);
  assert.equal(clean.enforcement_mode, undefined);
  assert.equal(DEFAULT_USER_QUOTA.daily_request_limit, 250);
});

test('pgvector schema DDL and readiness inspector reflect environment accurately', () => {
  assert.match(PGVECTOR_MIGRATION_SQL, /CREATE EXTENSION IF NOT EXISTS vector;/);
  assert.match(PGVECTOR_MIGRATION_SQL, /USING hnsw \(embedding vector_cosine_ops\)/);
  assert.match(PGVECTOR_SCHEMA_VERSION, /pgvector/);

  const localStatus = inspectPostgresReadiness({});
  assert.equal(localStatus.configured, false);
  assert.equal(localStatus.active_engine, 'sqlite_wal');

  const pgStatus = inspectPostgresReadiness({
    DATABASE_URL: 'postgres://user:pass@localhost:5432/calmon',
    BRAIN_DB_ENGINE: 'postgres',
  });
  assert.equal(pgStatus.configured, true);
  assert.equal(pgStatus.active_engine, 'postgresql_pgvector');
});

test('SQLite WAL isolates user quotas, usage ledger, semantic project chunks, and studio preferences per user', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-v5-iso-'));
  try {
    const store = createLocalSqliteBrainStore({ dataDir: tempDir });
    const repo = store.studioExtRepo;

    // 1) User quotas & usage ledger isolation
    repo.upsertUserQuota('alice', { daily_request_limit: 2, monthly_cost_limit_usd: 5, enforcement_mode: 'enforce' });
    repo.recordUsageLedger({
      owner_user_id: 'alice',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      prompt_tokens: 400,
      completion_tokens: 200,
      cost_usd: 0.015,
    });
    repo.recordUsageLedger({
      owner_user_id: 'alice',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      prompt_tokens: 300,
      completion_tokens: 100,
      cost_usd: 0.01,
    });

    const aliceCheck = repo.checkUserQuota('alice');
    assert.equal(aliceCheck.usage.requests_today, 2);
    assert.equal(aliceCheck.evaluation.allowed, false);

    const bobCheck = repo.checkUserQuota('bob');
    assert.equal(bobCheck.usage.requests_today, 0);
    assert.equal(bobCheck.evaluation.allowed, true);

    // 2) Semantic project chunks isolation
    const projAlice = repo.createProject('alice', { name: 'Projeto Alice' });
    const docAlice = repo.addProjectDocument('alice', projAlice.id, {
      title: 'Manual.md',
      content: 'Regra secreta de precificação B2B com desconto progressivo de 15%.',
      source_type: 'markdown',
    });
    assert.ok(docAlice && (docAlice.chunk_count || 0) >= 1);

    const ragAlice = repo.searchProjectRag('alice', projAlice.id, 'desconto progressivo B2B', 3);
    assert.equal(ragAlice.citations.length, 1);
    assert.equal(ragAlice.citations[0].title, 'Manual.md');

    const ragBob = repo.searchProjectRag('bob', projAlice.id, 'desconto progressivo B2B', 3);
    assert.equal(ragBob.citations.length, 0);

    // 3) Studio preferences & favorites isolation
    repo.toggleStudioModuleFavorite('alice', 'creative_studio', true);
    repo.recordStudioModuleVisit('alice', 'creative_studio');
    repo.recordStudioModuleVisit('alice', 'creative_studio');

    const alicePrefs = repo.listStudioPreferences('alice');
    assert.equal(alicePrefs.length, 1);
    assert.equal(alicePrefs[0].is_favorite, true);
    assert.equal(alicePrefs[0].open_count, 2);

    const bobPrefs = repo.listStudioPreferences('bob');
    assert.equal(bobPrefs.length, 0);

    store.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
