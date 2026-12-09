import test from 'node:test';
import assert from 'node:assert/strict';
import './capabilities.ts';
import { invokeCapability } from './toolGateway.ts';
import { controlPlaneState } from './state.ts';
import type { ToolContext } from './types.ts';

function adminCtx(): ToolContext {
  return {
    requestId: `req_${Math.random().toString(36).slice(2)}`,
    actor: 'tester',
    userId: 'tester',
    role: 'admin',
    source: 'api',
    autonomy: 'autonomous',
    scopes: ['*'],
  };
}

test('generate_music cria job de música e devolve job_id', async () => {
  const before = controlPlaneState.creativeJobs.length;
  const result = await invokeCapability({
    capabilityId: 'studio.creative.generate_music',
    input: { prompt: 'lofi chill beat', duration_seconds: 30 },
    ctx: adminCtx(),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'executed');
  const output = result.output as { job_id: string; kind?: string };
  assert.ok(output.job_id);
  assert.equal(controlPlaneState.creativeJobs.length, before + 1);
  const job = controlPlaneState.creativeJobs.find((j) => j.id === output.job_id);
  assert.ok(job);
  assert.equal(job?.kind, 'music');
});

test('generate_music rejeita prompt vazio', async () => {
  const result = await invokeCapability({
    capabilityId: 'studio.creative.generate_music',
    input: { prompt: '' },
    ctx: adminCtx(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
});