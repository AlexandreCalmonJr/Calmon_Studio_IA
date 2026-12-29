import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SpeechStreamPlayer,
  splitSpeechChunks,
  type SpeechAudioElement,
  type SpeechAudioPayload,
} from '../voice/speechStreamPlayer.ts';

const AUDIO: SpeechAudioPayload = {
  audio_base64: Buffer.from('fake-mp3').toString('base64'),
  mime_type: 'audio/mpeg',
};

function fakeElement(onPlay: (element: SpeechAudioElement) => void): SpeechAudioElement {
  const element: SpeechAudioElement = {
    onended: null,
    onerror: null,
    play: () => {
      onPlay(element);
    },
    pause: () => undefined,
  };
  return element;
}

function autoEndElement(played: string[]): (src: string) => SpeechAudioElement {
  return (src) => {
    played.push(src);
    const element = fakeElement(() => {
      queueMicrotask(() => element.onended?.());
    });
    return element;
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('speechStreamPlayer: fatia por sentença e mantém pontuação', () => {
  assert.deepEqual(splitSpeechChunks('Olá! Tudo bem? Vamos ao Studio.'), [
    'Olá!',
    'Tudo bem?',
    'Vamos ao Studio.',
  ]);
  assert.deepEqual(splitSpeechChunks('   '), []);
});

test('speechStreamPlayer: junta fragmentos curtos e limita frases longas', () => {
  const chunks = splitSpeechChunks('Dr. Silva chegou. Ok.', 20);
  assert.equal(chunks.join(' '), 'Dr. Silva chegou. Ok.');

  const long = splitSpeechChunks('palavra '.repeat(60).trim(), 40);
  assert.ok(long.length > 1);
  for (const chunk of long) assert.ok(chunk.length <= 40, `chunk=${chunk.length}`);
});

test('speechStreamPlayer: toca as sentenças em ordem e devolve true', async () => {
  const played: string[] = [];
  const synthesized: string[] = [];
  const player = new SpeechStreamPlayer({
    synthesize: async (text) => {
      synthesized.push(text);
      return AUDIO;
    },
    createAudio: autoEndElement(played),
  });

  const ok = await player.play('Primeira frase. Segunda frase. Terceira frase.');
  assert.equal(ok, true);
  assert.deepEqual(synthesized, ['Primeira frase.', 'Segunda frase.', 'Terceira frase.']);
  assert.equal(played.length, 3);
  assert.equal(player.isPlaying, false);
});

test('speechStreamPlayer: começa a tocar antes de sintetizar a próxima sentença', async () => {
  const played: string[] = [];
  const pending: { release: ((payload: SpeechAudioPayload) => void) | null } = { release: null };
  const player = new SpeechStreamPlayer({
    synthesize: (text) => {
      if (text.startsWith('Primeira')) return Promise.resolve(AUDIO);
      return new Promise((resolve) => {
        pending.release = resolve;
      });
    },
    createAudio: autoEndElement(played),
    concurrency: 2,
  });

  const playPromise = player.play('Primeira frase. Segunda frase.');
  await tick();
  await tick();
  assert.equal(played.length, 1, 'primeira sentença deve tocar sem esperar a segunda');

  pending.release?.(AUDIO);
  assert.equal(await playPromise, true);
  assert.equal(played.length, 2);
});

test('speechStreamPlayer: stop interrompe a fala e descarta o restante', async () => {
  const played: string[] = [];
  let paused = 0;
  const player = new SpeechStreamPlayer({
    synthesize: async () => AUDIO,
    createAudio: (src) => {
      played.push(src);
      const element = fakeElement(() => {
        // Fica tocando até o barge-in chamar stop().
      });
      const pause = element.pause;
      element.pause = () => {
        paused += 1;
        pause();
      };
      return element;
    },
  });

  const playPromise = player.play('Primeira frase. Segunda frase.');
  await tick();
  player.stop();
  assert.equal(await playPromise, true);
  assert.equal(played.length, 1);
  assert.equal(paused, 1);
  assert.equal(player.isPlaying, false);
});

test('speechStreamPlayer: falha de um trecho não impede os seguintes', async () => {
  const played: string[] = [];
  const player = new SpeechStreamPlayer({
    synthesize: async (text) => {
      if (text.startsWith('Falha')) throw new Error('tts offline');
      return AUDIO;
    },
    createAudio: autoEndElement(played),
    onLog: () => undefined,
  });

  const ok = await player.play('Falha aqui. Mas esta funciona.');
  assert.equal(ok, true);
  assert.equal(played.length, 1);
});

test('speechStreamPlayer: sem áudio devolve false para o fallback Web Speech', async () => {
  const player = new SpeechStreamPlayer({
    synthesize: async () => ({ audio_base64: null }),
    createAudio: autoEndElement([]),
  });
  assert.equal(await player.play('Nada será sintetizado.'), false);
});
