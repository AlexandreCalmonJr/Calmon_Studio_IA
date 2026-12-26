/**
 * Transcrição de áudio reutilizável pelo HTTP (`/voice/transcribe`) e pelo
 * transporte Live por WebSocket.
 *
 * A ordem dos provedores é a mesma do endpoint original: Whisper na Groq,
 * Whisper da OpenAI, Gemini (inline audio) e, por último, o worker Python
 * local. O chamador injeta como resolver a chave (cofre da sessão, cookie
 * HttpOnly ou ambiente), então esta camada não conhece Express.
 */
import { callPythonWorkerRoute } from '../brain/pythonWorkerHttpClient.ts';

export type AudioTranscriptionProvider = 'groq' | 'openai';

export interface AudioTranscriptionCredential {
  apiKey?: string | null;
}

export interface AudioTranscriptionInput {
  audioBase64: string;
  mimeType?: string;
  language?: string;
  /** Resolve a chave de um provedor externo; devolve `null` quando não há. */
  resolveCredential?: (provider: AudioTranscriptionProvider) => AudioTranscriptionCredential | null;
  /** Injetável em testes para evitar rede no fallback local. */
  callWorker?: (input: {
    audioBase64: string;
    language: string;
  }) => Promise<{ ok?: boolean; text?: string | null } | null>;
}

export interface AudioTranscriptionResult {
  transcript: string;
  provider: string;
  model?: string;
}

export const MAX_AUDIO_BASE64_BYTES = 10 * 1024 * 1024;

const AUDIO_MIME_ALIASES: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
};

export function normalizeAudioMimeType(value: unknown): string {
  const raw = String(value || 'audio/webm').split(';')[0].trim().toLowerCase();
  return raw || 'audio/webm';
}

export function isSupportedAudioMimeType(mimeType: string): boolean {
  return Boolean(AUDIO_MIME_ALIASES[normalizeAudioMimeType(mimeType)]);
}

export function audioFileExtension(mimeType: string): string {
  return AUDIO_MIME_ALIASES[normalizeAudioMimeType(mimeType)] || 'webm';
}

export function estimateBase64Bytes(value: string): number {
  const clean = String(value || '').replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

async function transcribeWithWhisper(
  provider: AudioTranscriptionProvider,
  endpoint: string,
  model: string,
  audioBuffer: Buffer,
  mimeType: string,
  extension: string,
  language: string,
  resolveCredential?: AudioTranscriptionInput['resolveCredential']
): Promise<string | null> {
  const credential = resolveCredential?.(provider);
  if (!credential?.apiKey) return null;

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), `voice.${extension}`);
  form.append('model', model);
  form.append('language', language);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${credential.apiKey}` },
    body: form,
  });
  if (!response.ok) return null;

  const data = (await response.json()) as { text?: string };
  return data?.text?.trim() || null;
}

/**
 * Transcreve um buffer de áudio. Devolve `null` quando nenhum provedor está
 * configurado ou todos falharam; erros de rede sobem para o chamador decidir.
 */
export async function transcribeAudio(
  input: AudioTranscriptionInput
): Promise<AudioTranscriptionResult | null> {
  const audioBase64 = String(input.audioBase64 || '').trim();
  if (!audioBase64 || estimateBase64Bytes(audioBase64) > MAX_AUDIO_BASE64_BYTES) return null;

  const mimeType = normalizeAudioMimeType(input.mimeType);
  const extension = audioFileExtension(mimeType);
  const language = String(input.language || 'pt').slice(0, 5);
  const audioBuffer = Buffer.from(audioBase64, 'base64');

  const groqText = await transcribeWithWhisper(
    'groq',
    'https://api.groq.com/openai/v1/audio/transcriptions',
    'whisper-large-v3-turbo',
    audioBuffer,
    mimeType,
    extension,
    language,
    input.resolveCredential
  );
  if (groqText) {
    return { transcript: groqText, provider: 'groq', model: 'whisper-large-v3-turbo' };
  }

  const openaiText = await transcribeWithWhisper(
    'openai',
    'https://api.openai.com/v1/audio/transcriptions',
    'whisper-1',
    audioBuffer,
    mimeType,
    extension,
    language,
    input.resolveCredential
  );
  if (openaiText) {
    return { transcript: openaiText, provider: 'openai', model: 'whisper-1' };
  }

  const geminiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  if (geminiKey) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Transcreva exatamente o que foi falado neste áudio em ${language}. Retorne apenas a transcrição, sem comentários.`,
                },
                { inlineData: { mimeType, data: audioBase64 } },
              ],
            },
          ],
        }),
      }
    );
    if (response.ok) {
      const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (text) {
        return { transcript: text, provider: 'gemini', model: 'gemini-2.5-flash' };
      }
    }
  }

  const callWorker =
    input.callWorker ||
    ((payload: { audioBase64: string; language: string }) =>
      callPythonWorkerRoute('/voice/transcribe', {
        method: 'POST',
        body: { audio_base64: payload.audioBase64, language: payload.language },
        timeoutMs: 12_000,
      }));

  const workerResult = await callWorker({ audioBase64, language });
  if (workerResult?.ok && workerResult.text?.trim()) {
    return {
      transcript: workerResult.text.trim(),
      provider: 'python_worker_whisper',
      model: 'faster-whisper',
    };
  }

  return null;
}
