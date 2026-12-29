import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const chatMasterSource = readFileSync(
  fileURLToPath(new URL('./ChatMaster.tsx', import.meta.url)),
  'utf8'
);
const messageBubbleSource = readFileSync(
  fileURLToPath(new URL('./MessageBubble.tsx', import.meta.url)),
  'utf8'
);

test('MessageBubble é memoizado e a lista recebe callbacks de identidade estável', () => {
  assert.match(messageBubbleSource, /export const MessageBubble[^=]*=\s*React\.memo\(/);

  const start = chatMasterSource.indexOf('<MessageBubble');
  assert.ok(start >= 0, 'lista de mensagens não renderiza MessageBubble');
  const end = chatMasterSource.indexOf('/>', start);
  const bubbleJsx = chatMasterSource.slice(start, end);

  // Nenhum callback inline: todos vêm de referências estáveis declaradas fora do map.
  assert.doesNotMatch(bubbleJsx, /on[A-Z]\w+=\{\s*(?:\(|async)/);
  for (const prop of [
    'onOpenArtifact',
    'onEditMessage',
    'onRegenerate',
    'onForkConversation',
    'onSwitchBranch',
    'onInspectCitation',
  ]) {
    assert.match(bubbleJsx, new RegExp(`${prop}=\\{[A-Za-z]`), `prop instável: ${prop}`);
  }

  // Modelos continuam memoizados e os callbacks que dependem de estado usam o wrapper de ref.
  assert.match(bubbleJsx, /availableModels=\{bubbleModels\}/);
  assert.match(chatMasterSource, /const bubbleModels = useMemo\(/);
  for (const name of [
    'bubbleEditMessage',
    'bubbleRegenerate',
    'bubbleForkConversation',
    'bubbleSwitchBranch',
  ]) {
    assert.match(chatMasterSource, new RegExp(`const ${name} = useStableCallback\\(`));
  }
  // O wrapper mantém a identidade mas sempre lê a closure mais recente (sem stale closure).
  assert.match(chatMasterSource, /function useStableCallback/);
  assert.match(chatMasterSource, /callbackRef\.current = callback/);
});

interface FakeBubbleProps {
  message: { id: string; text: string };
  messageIndex: number;
  availableModels: ReadonlyArray<{ id: string; label: string }>;
  onOpenArtifact: (artifact: string) => void;
  onEditMessage: (index: number, text: string) => void;
  onRegenerate: (index: number) => void;
  onForkConversation: (id?: string) => void;
  onSwitchBranch: (id: string) => void;
  onInspectCitation: (citation: string) => void;
}

function shallowEqual<T extends object>(a: T, b: T): boolean {
  const aKeys = Object.keys(a) as Array<keyof T>;
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((key) => Object.is(a[key], b[key]))
  );
}

/** Simula o bailout do React.memo (comparação rasa de props) contando renders. */
function createMemoBubble() {
  let prevProps: FakeBubbleProps | null = null;
  let renders = 0;
  return {
    render(props: FakeBubbleProps) {
      if (prevProps && shallowEqual(prevProps, props)) return;
      prevProps = props;
      renders += 1;
    },
    get renders() {
      return renders;
    },
  };
}

test('token novo no fim do stream não re-renderiza bolhas antigas', () => {
  const availableModels = [{ id: 'auto', label: 'Automático' }];
  const stableHandlers = {
    onOpenArtifact: (_artifact: string) => {},
    onEditMessage: (_index: number, _text: string) => {},
    onRegenerate: (_index: number) => {},
    onForkConversation: (_id?: string) => {},
    onSwitchBranch: (_id: string) => {},
    onInspectCitation: (_citation: string) => {},
  };

  let messages = [
    { id: 'm1', text: 'primeira' },
    { id: 'm2', text: 'segunda' },
    { id: 'm3', text: 'resposta em andamento' },
  ];
  const toProps = (): FakeBubbleProps[] =>
    messages.map((message, messageIndex) => ({
      message,
      messageIndex,
      availableModels,
      ...stableHandlers,
    }));

  const bubbles = messages.map(() => createMemoBubble());
  const renderAll = (propsList: FakeBubbleProps[]) =>
    propsList.forEach((props, idx) => bubbles[idx].render(props));

  const before = toProps();
  renderAll(before);
  assert.deepEqual(
    bubbles.map((b) => b.renders),
    [1, 1, 1]
  );

  // Chegada de token: o hook de stream troca só o último objeto da mensagem.
  const next = [...messages];
  next[next.length - 1] = { ...next[next.length - 1], text: 'resposta em andamento + token' };
  messages = next;
  const after = toProps();
  renderAll(after);

  assert.deepEqual(
    bubbles.map((b) => b.renders),
    [1, 1, 2],
    'apenas a bolha em streaming deve re-renderizar'
  );

  // Props das bolhas antigas permanecem referencialmente idênticas (bailout do memo).
  for (let idx = 0; idx < before.length - 1; idx += 1) {
    for (const key of Object.keys(before[idx]) as Array<keyof FakeBubbleProps>) {
      assert.ok(
        Object.is(before[idx][key], after[idx][key]),
        `prop ${key} da bolha ${idx} mudou de identidade`
      );
    }
  }
  assert.notEqual(before[2].message, after[2].message);
});
