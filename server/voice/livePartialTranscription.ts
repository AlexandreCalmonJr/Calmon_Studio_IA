/**
 * Transcrição parcial do Modo Live.
 *
 * Parciais existem para dar retorno visual rápido enquanto o usuário fala.
 * Elas usam **somente** o worker Python local (faster-whisper): o caminho
 * sem nuvem não deve disparar Groq/OpenAI/Gemini a cada 500 ms. Quando o worker
 * está offline, a parcial simplesmente não aparece e a transcrição final segue
 * pela cascata normal.
 */
import { callPythonWorkerRoute } from '../brain/pythonWorkerHttpClient.ts';

export interface LivePartialInput {
  /** WAV mono já montado a partir dos frames PCM recentes. */
  audioBase64: string;
  language: string;
}

export type LivePartialTranscriber = (input: LivePartialInput) => Promise<string | null>;

/** Transcreve no worker local; devolve `null` quando ele está indisponível. */
export const transcribePartialWithWorker: LivePartialTranscriber = async (input) => {
  const result = await callPythonWorkerRoute('/voice/transcribe', {
    method: 'POST',
    body: { audio_base64: input.audioBase64, language: input.language },
    timeoutMs: 8_000,
  });
  if (!result?.ok) return null;
  const text = String(result.text || '').trim();
  return text || null;
};
