/** Catálogo de voz e modelos locais do backend (`/voice/*`). */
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
  embeddings?: string;
}

export interface VoiceEnginesResponse {
  engines: Record<string, string>;
  voices: Array<Record<string, unknown>>;
  localStatus: VoiceLocalStatus;
  manifest: LocalVoiceModelManifestItem[];
}

/** Motores TTS/STT disponíveis e estado dos modelos locais (Kokoro/Piper). */
export const fetchVoiceEngines = (): Promise<VoiceEnginesResponse> =>
  apiJson<VoiceEnginesResponse>('/voice/engines');
