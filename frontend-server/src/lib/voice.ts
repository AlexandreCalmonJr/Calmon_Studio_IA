/** Catálogo de voz, TTS e STT do backend (`/voice/*`). */
import { apiJson } from './api';

export interface LocalVoiceModelManifestItem {
  id: string;
  engine: string;
  labelPt: string;
  filename: string;
  expectedSha256: string;
  sizeHintMb: number;
}

export interface VoiceLocalStatus {
  kokoro_local?: string;
  piper_local?: string;
  python_sidecar?: string;
  stt_faster_whisper?: string;
  stt_model?: string;
  embeddings?: string;
}

export interface VoiceOption {
  id: string;
  engine: string;
  label: string;
  locale?: string;
  gender?: string;
  offlineCapable?: boolean;
}

export interface VoiceEnginesResponse {
  engines: Record<string, string>;
  voices: VoiceOption[];
  localStatus: VoiceLocalStatus;
  manifest: LocalVoiceModelManifestItem[];
}

/** Motores TTS/STT disponíveis e estado dos modelos locais (Kokoro/Piper). */
export const fetchVoiceEngines = (): Promise<VoiceEnginesResponse> =>
  apiJson<VoiceEnginesResponse>('/voice/engines');

export interface LocalVoiceModelsResponse {
  manifest: LocalVoiceModelManifestItem[];
  piperConfigured: boolean;
}

export const fetchLocalVoiceModels = (): Promise<LocalVoiceModelsResponse> =>
  apiJson<LocalVoiceModelsResponse>('/voice/local-models');

export interface TtsResult {
  audioBase64: string | null;
  mimeType: string;
  engine?: string;
  voice?: string;
  [key: string]: unknown;
}

/** Sintetiza fala no motor/voz escolhidos (retorna áudio em base64). */
export const synthesizeSpeech = (input: {
  text: string;
  model?: string;
  voice?: string;
  speed?: number;
}): Promise<TtsResult> =>
  apiJson<TtsResult>('/voice/tts', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export interface TranscriptionResult {
  text: string;
  transcript?: string;
  engine?: string;
  language?: string;
}

/** Transcreve áudio gravado no browser (base64 + mime). */
export const transcribeAudio = (input: {
  audio_base64: string;
  mime_type: string;
  language?: string;
}): Promise<TranscriptionResult> =>
  apiJson<TranscriptionResult>('/voice/transcribe', {
    method: 'POST',
    body: JSON.stringify(input),
  });

/** Divide um texto em frases para streaming de fala por sentença. */
export const splitSpeechSentences = (text: string): Promise<{ sentences: string[] }> =>
  apiJson<{ sentences: string[] }>('/voice/tts/sentences', {
    method: 'POST',
    body: JSON.stringify({ text }),
  });

// --- Perfis de voz e transcrições persistidos (backend Rust) ---

export interface VoiceProfile {
  id: string;
  name: string;
  engine: string;
  voice_id: string;
  speed: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface VoiceProfileInput {
  name: string;
  engine: string;
  voice_id: string;
  speed?: number;
  is_default?: boolean;
}

export interface VoiceTranscript {
  id: string;
  text: string;
  engine: string;
  language: string;
  source: string;
  created_at: string;
}

export const fetchVoiceProfiles = (): Promise<{ profiles: VoiceProfile[] }> =>
  apiJson<{ profiles: VoiceProfile[] }>('/voice/profiles');

export const createVoiceProfile = (
  input: VoiceProfileInput
): Promise<{ profile: VoiceProfile }> =>
  apiJson<{ profile: VoiceProfile }>('/voice/profiles', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updateVoiceProfile = (
  id: string,
  input: Partial<VoiceProfileInput>
): Promise<{ profile: VoiceProfile }> =>
  apiJson<{ profile: VoiceProfile }>(`/voice/profiles/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });

export const deleteVoiceProfile = (
  id: string
): Promise<{ deleted: boolean; id: string; profiles: VoiceProfile[] }> =>
  apiJson<{ deleted: boolean; id: string; profiles: VoiceProfile[] }>(
    `/voice/profiles/${encodeURIComponent(id)}`,
    { method: 'DELETE' }
  );

export const fetchVoiceTranscripts = (): Promise<{ transcripts: VoiceTranscript[] }> =>
  apiJson<{ transcripts: VoiceTranscript[] }>('/voice/transcripts');

export const createVoiceTranscript = (input: {
  text: string;
  engine?: string;
  language?: string;
  source?: string;
}): Promise<{ transcript: VoiceTranscript }> =>
  apiJson<{ transcript: VoiceTranscript }>('/voice/transcripts', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const deleteVoiceTranscript = (id: string): Promise<{ deleted: boolean; id: string }> =>
  apiJson<{ deleted: boolean; id: string }>(`/voice/transcripts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

/** Rota ainda não disponível neste runtime (Rust desligado/flag de escrita). */
export function isVoiceRouteUnavailable(reason: unknown): boolean {
  const status = (reason as { status?: number } | null)?.status;
  return status === 404 || status === 405 || status === 503;
}
