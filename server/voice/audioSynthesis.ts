/**
 * Cascata de síntese de voz do endpoint `/voice/tts`.
 *
 * Ordem: Kokoro local → sidecar Python (`/tts`) → Google Chirp 3 HD →
 * ElevenLabs Flash → Cartesia Sonic → OpenAI TTS → Edge Neural (gratuito) →
 * fallback `{ fallback: true }` para o `speechSynthesis` do navegador.
 *
 * O router só valida/normaliza a entrada e devolve o payload; credenciais e
 * testes entram por injeção. As tentativas duplicadas que existiam no router
 * foram consolidadas em uma por motor (mesma chave, mesmo modelo) — a segunda
 * chamada só repetia a primeira quando ela já havia falhado por rede.
 */
import { resolvePythonWorkerUrl } from '../python_sidecar/workerEndpoint.ts';

export interface SpeechSynthesisCredential {
  apiKey?: string | null;
}

export interface SpeechSynthesisInput {
  /** Texto já formatado por `formatTextForNaturalSpeech`. */
  text: string;
  engine: string;
  voice: string;
  speed: number;
  /** Resolve a chave da OpenAI no cofre da sessão ou no ambiente. */
  resolveCredential?: (provider: 'openai') => SpeechSynthesisCredential | null;
  /** Injetável em testes para não bater no worker local. */
  callWorkerTts?: (input: {
    text: string;
    voice: string;
    speed: number;
    engine: string;
  }) => Promise<SpeechSynthesisResult | null>;
  /** Desliga o Edge Neural (testes e ambientes sem rede externa). */
  skipEdgeTts?: boolean;
}

export interface SpeechSynthesisResult {
  audioBase64: string | null;
  mimeType: string;
  provider: string;
  voice?: string;
  fallback?: boolean;
}

const EMPTY_RESULT: SpeechSynthesisResult = {
  audioBase64: null,
  mimeType: 'audio/mpeg',
  provider: 'none',
  fallback: true,
};

let sidecarUnavailableUntilMs = 0;

/** Exposto para teste e para o reset de estado entre execuções. */
export function resetSpeechSynthesisState(): void {
  sidecarUnavailableUntilMs = 0;
}

function base64FromBuffer(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString('base64');
}

async function tryKokoro(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  const kokoroUrl = (process.env.KOKORO_TTS_URL || 'http://127.0.0.1:8880').replace(/\/+$/, '');
  try {
    const resp = await fetch(`${kokoroUrl}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'kokoro',
        voice: input.voice || 'pf_dora',
        speed: input.speed,
        input: input.text,
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    return {
      audioBase64: base64FromBuffer(await resp.arrayBuffer()),
      mimeType: 'audio/mpeg',
      provider: 'kokoro-82m-local',
    };
  } catch {
    return null;
  }
}

async function tryWorkerTts(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  if (Date.now() < sidecarUnavailableUntilMs) return null;

  const callWorker =
    input.callWorkerTts ||
    (async (payload: { text: string; voice: string; speed: number; engine: string }) => {
      const sidecarResp = await fetch(`${resolvePythonWorkerUrl()}/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.INTERNAL_WORKER_TOKEN
            ? { 'X-Worker-Token': process.env.INTERNAL_WORKER_TOKEN }
            : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(6000),
      });
      if (sidecarResp.status === 503) {
        // Evita spam de 503 a cada frase quando Kokoro/Piper não têm modelo.
        sidecarUnavailableUntilMs = Date.now() + 60_000;
        return null;
      }
      if (!sidecarResp.ok) return null;
      const data = (await sidecarResp.json()) as {
        audioBase64?: string;
        mimeType?: string;
        provider?: string;
      };
      if (!data.audioBase64) return null;
      return {
        audioBase64: data.audioBase64,
        mimeType: data.mimeType || 'audio/mpeg',
        provider: data.provider || 'python_worker_tts',
      };
    });

  try {
    return await callWorker({
      text: input.text,
      voice: input.voice || 'pf_dora',
      speed: input.speed,
      engine: input.engine,
    });
  } catch {
    return null;
  }
}

async function tryGoogleChirp3(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  const googleKey = (process.env.GOOGLE_TTS_API_KEY || process.env.GEMINI_API_KEY || '').trim();
  if (!googleKey) return null;
  try {
    const resp = await fetch(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(googleKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: { text: input.text },
          voice: {
            languageCode: 'pt-BR',
            name: input.voice.startsWith('pt-BR-') ? input.voice : 'pt-BR-Chirp3-HD-Aoede',
          },
          audioConfig: { audioEncoding: 'MP3', speakingRate: input.speed },
        }),
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!resp.ok) return null;
    const payload = (await resp.json()) as { audioContent?: string };
    if (!payload.audioContent) return null;
    return {
      audioBase64: payload.audioContent,
      mimeType: 'audio/mpeg',
      provider: 'google-chirp3-hd',
    };
  } catch {
    return null;
  }
}

async function tryElevenLabs(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  const apiKey = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) return null;
  const voiceId = (process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM').trim();
  try {
    const resp = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
      {
        method: 'POST',
        headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: input.text, model_id: 'eleven_flash_v2_5' }),
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!resp.ok) return null;
    return {
      audioBase64: base64FromBuffer(await resp.arrayBuffer()),
      mimeType: 'audio/mpeg',
      provider: 'elevenlabs-flash-v2.5',
    };
  } catch {
    return null;
  }
}

async function tryCartesia(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  const apiKey = (process.env.CARTESIA_API_KEY || '').trim();
  if (!apiKey) return null;
  try {
    const resp = await fetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Cartesia-Version': '2024-06-10',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model_id: 'sonic-2',
        transcript: input.text,
        voice: {
          mode: 'id',
          id: process.env.CARTESIA_VOICE_ID || 'a0e99841-438c-4a64-b679-ae501e7d6091',
        },
        language: 'pt',
        output_format: { container: 'mp3', bit_rate: 128000, sample_rate: 44100 },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    return {
      audioBase64: base64FromBuffer(await resp.arrayBuffer()),
      mimeType: 'audio/mpeg',
      provider: 'cartesia-sonic',
    };
  } catch {
    return null;
  }
}

async function tryOpenAi(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  const credential = input.resolveCredential?.('openai');
  if (!credential?.apiKey) return null;
  try {
    const resp = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credential.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'tts-1',
        voice: input.voice === 'male_1' ? 'onyx' : 'nova',
        speed: input.speed,
        input: input.text,
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    return {
      audioBase64: base64FromBuffer(await resp.arrayBuffer()),
      mimeType: 'audio/mpeg',
      provider: 'openai',
    };
  } catch {
    return null;
  }
}

async function tryEdgeNeural(input: SpeechSynthesisInput): Promise<SpeechSynthesisResult | null> {
  try {
    const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
    const edgeVoice =
      input.voice === 'male_1'
        ? 'pt-BR-AntonioNeural'
        : input.voice === 'neutral_1'
          ? 'pt-BR-ThalitaMultilingualNeural'
          : 'pt-BR-FranciscaNeural';
    const tts = new MsEdgeTTS();
    await tts.setMetadata(edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const ratePct = Math.round((input.speed - 1) * 100);
    const rateStr = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;
    const { audioStream } = tts.toStream(input.text, { rate: rateStr });
    const chunks: Buffer[] = [];
    for await (const chunk of audioStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const audioBuf = Buffer.concat(chunks);
    if (!audioBuf.length) return null;
    return {
      audioBase64: audioBuf.toString('base64'),
      mimeType: 'audio/mpeg',
      provider: 'edge-neural-tts',
      voice: edgeVoice,
    };
  } catch {
    return null;
  }
}

/**
 * Sintetiza o texto no motor pedido, caindo para os seguintes até obter áudio.
 * Nunca lança: devolve `fallback: true` quando nenhum motor responde.
 */
export async function synthesizeSpeech(
  input: SpeechSynthesisInput
): Promise<SpeechSynthesisResult> {
  const engine = String(input.engine || '').trim();

  if (engine === 'kokoro_local' || engine === 'piper_local') {
    if (engine === 'kokoro_local') {
      const kokoro = await tryKokoro(input);
      if (kokoro) return kokoro;
    }
    const worker = await tryWorkerTts(input);
    if (worker) return worker;
  }

  if (engine === 'google_chirp3') {
    const google = await tryGoogleChirp3(input);
    if (google) return google;
  }

  if (engine === 'elevenlabs_flash') {
    const eleven = await tryElevenLabs(input);
    if (eleven) return eleven;
  }

  if (engine === 'cartesia_sonic') {
    const cartesia = await tryCartesia(input);
    if (cartesia) return cartesia;
  }

  if (engine === 'openai_tts') {
    const openai = await tryOpenAi(input);
    if (openai) return openai;
  }

  if (!input.skipEdgeTts) {
    const edge = await tryEdgeNeural(input);
    if (edge) return edge;
  }

  return { ...EMPTY_RESULT };
}
