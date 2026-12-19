/**
 * Reprodução de TTS em streaming por sentença.
 *
 * O endpoint `/voice/tts` devolve o áudio inteiro; para reduzir a latência
 * percebida, o texto é fatiado em sentenças e sintetizado em paralelo (janela
 * de 2). A primeira sentença toca enquanto as seguintes ainda estão sendo
 * geradas. `stop()` interrompe a fala e o pré-carregamento no barge-in.
 */
export interface SpeechAudioPayload {
  audio_base64?: string | null;
  audioBase64?: string | null;
  mime_type?: string;
  mimeType?: string;
  fallback?: boolean;
}

/** Superfície mínima de `HTMLAudioElement` usada pelo player. */
export interface SpeechAudioElement {
  play: () => Promise<void> | void;
  pause: () => void;
  onended: ((event?: unknown) => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

export interface SpeechStreamPlayerOptions {
  synthesize: (text: string) => Promise<SpeechAudioPayload | null>;
  createAudio: (src: string) => SpeechAudioElement;
  /** Quantas sentenças podem ser sintetizadas adiantadas. */
  concurrency?: number;
  onLog?: (line: string) => void;
  /** Estratégia de fatiamento; default: `splitSpeechChunks` local. */
  splitText?: (text: string) => string[];
}

interface NormalizedAudio {
  base64: string;
  mimeType: string;
}

function normalizeAudio(payload: SpeechAudioPayload | null): NormalizedAudio | null {
  const base64 = payload?.audioBase64 ?? payload?.audio_base64 ?? '';
  if (!base64) return null;
  return {
    base64,
    mimeType: payload?.mimeType || payload?.mime_type || 'audio/mpeg',
  };
}

/**
 * Fatia o texto em sentenças curtas o suficiente para caber no `/voice/tts`
 * (limite de 1.200 caracteres) sem perder pontuação.
 */
export function splitSpeechChunks(text: string, maxChars = 240): string[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const sentences = clean.match(/[^.!?…]+[.!?…]*/g) || [clean];
  const merged: string[] = [];
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    // "Dr." / "Sr." / "Ok." sozinhos soariam truncados; junta ao período
    // seguinte. O limite é curto de propósito para não engolir frases reais.
    if (merged.length > 0 && sentence.length < 8) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${sentence}`;
    } else {
      merged.push(sentence);
    }
  }

  const chunks: string[] = [];
  for (const sentence of merged) {
    if (sentence.length <= maxChars) {
      chunks.push(sentence);
      continue;
    }
    let rest = sentence;
    while (rest.length > maxChars) {
      const cut = Math.max(
        rest.lastIndexOf(',', maxChars),
        rest.lastIndexOf(';', maxChars),
        rest.lastIndexOf(' ', maxChars)
      );
      const boundary = cut >= Math.floor(maxChars / 2) ? cut + 1 : maxChars;
      chunks.push(rest.slice(0, boundary).trim());
      rest = rest.slice(boundary).trim();
    }
    if (rest) chunks.push(rest);
  }
  return chunks.filter(Boolean);
}

export class SpeechStreamPlayer {
  private stopped = false;
  private current: SpeechAudioElement | null = null;
  private currentDone: (() => void) | null = null;
  private pendingResolvers: Array<(audio: NormalizedAudio | null) => void> = [];
  private playedAny = false;

  constructor(private readonly options: SpeechStreamPlayerOptions) {}

  get isPlaying(): boolean {
    return this.current !== null;
  }

  private log(line: string): void {
    try {
      this.options.onLog?.(line);
    } catch {
      // log de UI nunca quebra o áudio
    }
  }

  /**
   * Sintetiza e reproduz o texto. Devolve `false` quando nenhum trecho gerou
   * áudio, sinalizando ao chamador para usar o fallback de arquivo único.
   */
  async play(text: string): Promise<boolean> {
    this.stop();
    this.stopped = false;
    this.playedAny = false;

    const chunks = (this.options.splitText ?? splitSpeechChunks)(text);
    if (chunks.length === 0) return false;

    const concurrency = Math.max(1, this.options.concurrency ?? 2);
    const results = chunks.map(
      () =>
        new Promise<NormalizedAudio | null>((resolve) => {
          this.pendingResolvers.push(resolve);
        })
    );

    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (!this.stopped && nextIndex < chunks.length) {
        const index = nextIndex;
        nextIndex += 1;
        let audio: NormalizedAudio | null = null;
        try {
          audio = normalizeAudio(await this.options.synthesize(chunks[index]));
        } catch (err) {
          this.log(
            `TTS do trecho ${index + 1} falhou: ${err instanceof Error ? err.message : String(err)}`
          );
        }
        this.pendingResolvers[index]?.(audio);
      }
    };

    const workers = Array.from(
      { length: Math.min(concurrency, chunks.length) },
      () => worker()
    );

    try {
      for (let index = 0; index < chunks.length; index += 1) {
        const audio = await results[index];
        if (this.stopped) return this.playedAny;
        if (!audio) continue;

        const src = `data:${audio.mimeType};base64,${audio.base64}`;
        const element = this.options.createAudio(src);
        this.current = element;
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            if (this.currentDone === done) this.currentDone = null;
            element.onended = null;
            element.onerror = null;
            resolve();
          };
          this.currentDone = done;
          element.onended = done;
          element.onerror = done;
          try {
            void Promise.resolve(element.play()).catch(done);
          } catch {
            done();
          }
        });
        this.current = null;
        this.playedAny = true;
        if (this.stopped) break;
      }
      return this.playedAny;
    } finally {
      // Em barge-in não esperamos a síntese em voo: os resolvers já foram
      // liberados e os workers viram no-ops. Em execução normal, garantimos que
      // todos os workers terminaram antes de `play()` resolver.
      if (!this.stopped) await Promise.allSettled(workers);
    }
  }

  /** Interrompe a fala atual e descarta a fila de síntese. */
  stop(): void {
    this.stopped = true;
    const element = this.current;
    const done = this.currentDone;
    this.current = null;
    this.currentDone = null;
    if (element) {
      try {
        element.pause();
      } catch {
        // ignore
      }
    }
    // `pause()` não dispara `ended`; libera o `await` do trecho atual.
    try {
      done?.();
    } catch {
      // ignore
    }
    for (const resolve of this.pendingResolvers.splice(0)) resolve(null);
  }
}
