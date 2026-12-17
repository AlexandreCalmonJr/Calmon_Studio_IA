import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERRUPTED_TOOL_RESULT,
  AssistantPartsBuilder,
  parseCalmonStreamEvent,
  readApprovalArtifact,
} from '../assistantUi';
import type { CalmonToolStep } from '../assistantUi';

function step(overrides: Partial<CalmonToolStep> = {}): CalmonToolStep {
  return {
    id: 'st1',
    title: 'Sandbox · npm test',
    status: 'complete',
    inputSummary: 'npm test',
    outputSummary: '8 testes ok',
    ...overrides,
  };
}

function sse(data: unknown): { event?: string; data: string } {
  return { data: JSON.stringify(data) };
}

// --- AssistantPartsBuilder ---

test('appendDelta cresce o segmento do mesmo tipo e abre um novo ao mudar', () => {
  const builder = new AssistantPartsBuilder();
  builder.appendDelta('Olá', 'text');
  builder.appendDelta(' mundo', 'text');
  builder.appendDelta('pensando', 'reasoning');
  builder.appendDelta('', 'text');
  assert.deepEqual(builder.current(), [
    { type: 'text', text: 'Olá mundo' },
    { type: 'reasoning', text: 'pensando' },
  ]);
});

test('upsertTool atualiza o mesmo id no lugar e preserva a ordem', () => {
  const builder = new AssistantPartsBuilder();
  builder.appendDelta('antes', 'text');
  builder.upsertTool(step({ status: 'running', outputSummary: '' }));
  builder.appendDelta('depois', 'text');
  builder.upsertTool(step({ status: 'complete' }));

  const parts = builder.current();
  assert.deepEqual(parts.map((part) => part.type), ['text', 'tool-call', 'text']);
  const tool = parts[1];
  assert.ok(tool?.type === 'tool-call');
  assert.equal(tool.toolCallId, 'st1');
  assert.equal(tool.result, '8 testes ok');
});

test('applyFinalSummary não mexe no texto quando o resumo bate com o stream', () => {
  const builder = new AssistantPartsBuilder();
  builder.appendDelta('resposta', 'text');
  const before = builder.current();
  builder.applyFinalSummary('resposta');
  assert.deepEqual(builder.current(), before);
});

test('applyFinalSummary completa só o sufixo de um stream cortado', () => {
  const builder = new AssistantPartsBuilder();
  builder.appendDelta('parte ', 'text');
  builder.upsertTool(step());
  builder.appendDelta('final', 'text');
  builder.applyFinalSummary('parte final completa');

  const parts = builder.current();
  assert.deepEqual(parts.map((part) => part.type), ['text', 'tool-call', 'text']);
  assert.equal(parts[0]?.type === 'text' && parts[0].text, 'parte ');
  assert.equal(parts[2]?.type === 'text' && parts[2].text, 'final completa');
});

test('applyFinalSummary substitui com um segmento e preserva com vários divergentes', () => {
  const single = new AssistantPartsBuilder();
  single.appendDelta('rascunho', 'text');
  single.applyFinalSummary('resposta final');
  assert.deepEqual(single.current(), [{ type: 'text', text: 'resposta final' }]);

  const multi = new AssistantPartsBuilder();
  multi.appendDelta('antes', 'text');
  multi.upsertTool(step());
  multi.appendDelta('depois', 'text');
  multi.applyFinalSummary('resumo completamente diferente');
  assert.deepEqual(multi.current().map((part) => part.type), ['text', 'tool-call', 'text']);

  const empty = new AssistantPartsBuilder();
  empty.applyFinalSummary('só no done');
  assert.deepEqual(empty.current(), [{ type: 'text', text: 'só no done' }]);
});

test('prependReasoning entra na frente só quando não houve raciocínio no stream', () => {
  const builder = new AssistantPartsBuilder();
  builder.appendDelta('resposta', 'text');
  builder.prependReasoning('analisando');
  builder.prependReasoning('outro');
  assert.deepEqual(builder.current(), [
    { type: 'reasoning', text: 'analisando' },
    { type: 'text', text: 'resposta' },
  ]);

  const streamed = new AssistantPartsBuilder();
  streamed.appendDelta('já veio', 'reasoning');
  streamed.prependReasoning('ignorado');
  assert.deepEqual(streamed.current(), [{ type: 'reasoning', text: 'já veio' }]);
});

test('settled marca ferramenta sem desfecho como interrompida, não como sucesso', () => {
  const builder = new AssistantPartsBuilder();
  builder.upsertTool(step({ id: 'ok', status: 'complete' }));
  builder.upsertTool(step({ id: 'pendente', status: 'running', outputSummary: '' }));

  const parts = builder.settled();
  const pending = parts.find((part) => part.type === 'tool-call' && part.toolCallId === 'pendente');
  assert.ok(pending?.type === 'tool-call');
  assert.equal(pending.isError, true);
  assert.equal(pending.result, INTERRUPTED_TOOL_RESULT);
  const done = parts.find((part) => part.type === 'tool-call' && part.toolCallId === 'ok');
  assert.ok(done?.type === 'tool-call');
  assert.equal(done.isError, undefined);
});

// --- parseCalmonStreamEvent ---

test('parseCalmonStreamEvent traduz run_step de ferramenta e ignora orquestração', () => {
  const completed = parseCalmonStreamEvent(
    sse({
      type: 'run_step',
      step: {
        id: 'st9',
        kind: 'sandbox',
        title: 'Sandbox · ls',
        status: 'completed',
        input_summary: 'ls',
        output_summary: '5 arquivos',
      },
    })
  );
  assert.deepEqual(completed, {
    type: 'tool',
    step: {
      id: 'st9',
      title: 'Sandbox · ls',
      status: 'complete',
      inputSummary: 'ls',
      outputSummary: '5 arquivos',
    },
  });

  assert.equal(
    parseCalmonStreamEvent(sse({ type: 'run_step', step: { id: 'p1', kind: 'plan', title: 'Plano', status: 'completed' } })),
    null
  );
});

test('parseCalmonStreamEvent mapeia pendente e pulado sem perder o motivo', () => {
  const pending = parseCalmonStreamEvent(
    sse({
      type: 'run_step',
      step: {
        id: 'a1',
        kind: 'mcp',
        title: 'MCP · x',
        status: 'pending',
        output_summary: 'Aprovação humana pendente (apr_1)',
      },
    })
  );
  assert.ok(pending?.type === 'tool');
  assert.equal(pending.step.status, 'incomplete');
  assert.equal(pending.step.outputSummary, 'Aprovação humana pendente (apr_1)');

  const skipped = parseCalmonStreamEvent(
    sse({ type: 'run_step', step: { id: 's1', kind: 'sandbox', title: 'Sandbox · y', status: 'skipped' } })
  );
  assert.ok(skipped?.type === 'tool');
  assert.equal(skipped.step.status, 'incomplete');
});

test('parseCalmonStreamEvent rejeita run_step malformado', () => {
  assert.equal(parseCalmonStreamEvent(sse({ type: 'run_step', step: 'texto' })), null);
  assert.equal(parseCalmonStreamEvent(sse({ type: 'run_step', step: { kind: 'mcp', title: 'sem id' } })), null);
  assert.equal(parseCalmonStreamEvent(sse({ type: 'run_step', step: { id: 'x', kind: 'mcp' } })), null);
});

test('parseCalmonStreamEvent lê a aprovação pendente do checkpoint do passo', () => {
  const step = {
    id: 'a1',
    kind: 'mcp',
    title: 'MCP · brain → delete',
    status: 'pending',
    output_summary: 'Aprovação humana pendente (apr_1)',
    checkpoint_payload_json: JSON.stringify({
      tool_kind: 'mcp',
      risk: 'destructive',
      approval_id: 'apr_1',
      approval_status: 'pending',
    }),
  };
  const event = parseCalmonStreamEvent(sse({ type: 'run_step', step }));
  assert.ok(event?.type === 'tool');
  assert.deepEqual(event.step.approval, {
    approvalId: 'apr_1',
    risk: 'destructive',
    toolKind: 'mcp',
  });
});

test('parseCalmonStreamEvent não inventa aprovação fora do pending', () => {
  const base = {
    id: 'a2',
    kind: 'sandbox',
    title: 'Sandbox · ls',
    checkpoint_payload_json: JSON.stringify({ approval_id: 'apr_2', approval_status: 'pending' }),
  };
  const completed = parseCalmonStreamEvent(sse({ type: 'run_step', step: { ...base, status: 'completed' } }));
  assert.ok(completed?.type === 'tool');
  assert.equal(completed.step.approval, undefined);

  const decided = parseCalmonStreamEvent(
    sse({
      type: 'run_step',
      step: {
        ...base,
        status: 'pending',
        checkpoint_payload_json: JSON.stringify({ approval_id: 'apr_2', approval_status: 'approved' }),
      },
    })
  );
  assert.ok(decided?.type === 'tool');
  assert.equal(decided.step.approval, undefined);

  const broken = parseCalmonStreamEvent(
    sse({ type: 'run_step', step: { ...base, status: 'pending', checkpoint_payload_json: '{não é json' } })
  );
  assert.ok(broken?.type === 'tool');
  assert.equal(broken.step.approval, undefined);
});

test('toToolCallPart leva a aprovação no artifact e settled a preserva', () => {
  const builder = new AssistantPartsBuilder();
  builder.upsertTool(step({ id: 'st5', status: 'incomplete', approval: { approvalId: 'apr_9', risk: 'write' } }));
  const [part] = builder.settled();
  assert.ok(part?.type === 'tool-call');
  assert.deepEqual(readApprovalArtifact(part.artifact), {
    kind: 'calmon-approval',
    approvalId: 'apr_9',
    risk: 'write',
  });
  assert.equal(readApprovalArtifact({ kind: 'outro' }), null);
  assert.equal(readApprovalArtifact(undefined), null);
});
