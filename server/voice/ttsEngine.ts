import crypto from 'node:crypto';

export type VoiceEngineId =
  | 'google_chirp3'
  | 'kokoro_local'
  | 'piper_local'
  | 'cartesia_sonic'
  | 'elevenlabs_flash'
  | 'openai_tts'
  | 'edge_neural';

export interface VoiceOptionSpec {
  id: string;
  engine: VoiceEngineId;
  label: string;
  locale: string;
  gender: 'feminina' | 'masculina' | 'neutra';
  offlineCapable: boolean;
}

export const VOICE_ENGINE_LABELS_PT: Record<VoiceEngineId, string> = {
  google_chirp3: 'Google Chirp 3 HD / Gemini TTS',
  kokoro_local: 'Kokoro-82M Local (Offline)',
  piper_local: 'Piper TTS Local (Offline CPU)',
  cartesia_sonic: 'Cartesia Sonic (Baixa Latência)',
  elevenlabs_flash: 'ElevenLabs Flash v2.5',
  openai_tts: 'OpenAI Voz Neural',
  edge_neural: 'Edge Neural PT-BR (Gratuito)',
};

export const VOICE_CATALOG_PT_BR: VoiceOptionSpec[] = [
  {
    id: 'pt-BR-Chirp3-HD-Aoede',
    engine: 'google_chirp3',
    label: 'Google Aoede (Natural PT-BR)',
    locale: 'pt-BR',
    gender: 'feminina',
    offlineCapable: false,
  },
  {
    id: 'pt-BR-Chirp3-HD-Charon',
    engine: 'google_chirp3',
    label: 'Google Charon (Conversacional PT-BR)',
    locale: 'pt-BR',
    gender: 'masculina',
    offlineCapable: false,
  },
  {
    id: 'pf_dora',
    engine: 'kokoro_local',
    label: 'Kokoro Dora (Local PT-BR)',
    locale: 'pt-BR',
    gender: 'feminina',
    offlineCapable: true,
  },
  {
    id: 'pm_alex',
    engine: 'kokoro_local',
    label: 'Kokoro Alex (Local PT-BR)',
    locale: 'pt-BR',
    gender: 'masculina',
    offlineCapable: true,
  },
  {
    id: 'pm_santa',
    engine: 'kokoro_local',
    label: 'Kokoro Santa (Local PT-BR)',
    locale: 'pt-BR',
    gender: 'masculina',
    offlineCapable: true,
  },
  {
    id: 'pt_BR-faber-medium',
    engine: 'piper_local',
    label: 'Piper Faber (Offline Leve CPU)',
    locale: 'pt-BR',
    gender: 'masculina',
    offlineCapable: true,
  },
  {
    id: 'sonic-ptbr-warm',
    engine: 'cartesia_sonic',
    label: 'Cartesia Sonic (Ultra-baixa latência)',
    locale: 'pt-BR',
    gender: 'neutra',
    offlineCapable: false,
  },
  {
    id: 'eleven-flash-ptbr',
    engine: 'elevenlabs_flash',
    label: 'ElevenLabs Flash v2.5 (Expressiva)',
    locale: 'pt-BR',
    gender: 'feminina',
    offlineCapable: false,
  },
  {
    id: 'alloy',
    engine: 'openai_tts',
    label: 'OpenAI Alloy (Neural)',
    locale: 'pt-BR',
    gender: 'neutra',
    offlineCapable: false,
  },
  {
    id: 'pt-BR-AntonioNeural',
    engine: 'edge_neural',
    label: 'Antonio Neural (Edge PT-BR)',
    locale: 'pt-BR',
    gender: 'masculina',
    offlineCapable: false,
  },
  {
    id: 'pt-BR-FranciscaNeural',
    engine: 'edge_neural',
    label: 'Francisca Neural (Edge PT-BR)',
    locale: 'pt-BR',
    gender: 'feminina',
    offlineCapable: false,
  },
];

/**
 * Formata texto técnico/Markdown para fala humana natural,
 * removendo URLs, blocos de código e marcações robóticas.
 */
export function formatTextForNaturalSpeech(raw: string): string {
  if (!raw) return '';
  let text = String(raw);

  // Substitui blocos de código por aviso curto
  text = text.replace(/```[\s\S]*?```/g, ' (código exibido na tela). ');
  // Remove código inline mantendo o conteúdo
  text = text.replace(/`([^`]+)`/g, '$1');
  // Converte links Markdown [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1');
  // Remove URLs soltas
  text = text.replace(/https?:\/\/\S+/g, '');
  // Remove cabeçalhos Markdown e negrito/itálico
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/(\*\*|__|\*|_|~~)/g, '');
  // Remove citações numéricas [1] [2] na fala
  text = text.replace(/\[\d+\]/g, '');
  // Transforma marcadores de lista em pausas naturais
  text = text.replace(/^\s*[-*•]\s+/gm, ' ');
  // Normaliza espaços e quebras de linha
  text = text.replace(/\n+/g, '. ').replace(/\.\s*\./g, '.').replace(/\s+/g, ' ').trim();

  return text;
}

/**
 * Quebra um texto em sentenças curtas para streaming TTS de baixa latência (< 800 ms).
 */
export function splitSpeechSentences(text: string): string[] {
  const clean = formatTextForNaturalSpeech(text);
  if (!clean) return [];
  return clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Normaliza a resposta de síntese para o contrato camelCase usado pelo frontend,
 * mantendo aliases snake_case (compatibilidade com clientes legados/Edge/OpenAI).
 */
export function normalizeTtsAudioPayload(
  payload: Record<string, unknown>
): Record<string, unknown> {
  const audioBase64 = (payload.audioBase64 ?? payload.audio_base64 ?? null) as string | null;
  const mimeType = String(payload.mimeType ?? payload.mime_type ?? 'audio/mpeg');
  return {
    ...payload,
    audioBase64,
    audio_base64: audioBase64,
    mimeType,
    mime_type: mimeType,
  };
}

export function resolveVoiceFallbackChain(preferred: VoiceEngineId): VoiceEngineId[] {
  const order: VoiceEngineId[] = [
    preferred,
    'kokoro_local',
    'piper_local',
    'google_chirp3',
    'edge_neural',
  ];
  return Array.from(new Set(order));
}

export interface LocalVoiceModelManifestItem {
  id: 'kokoro-82m' | 'piper-ptbr';
  engine: 'kokoro_local' | 'piper_local';
  labelPt: string;
  filename: string;
  expectedSha256: string;
  sizeHintMb: number;
}

export const LOCAL_VOICE_MODEL_MANIFEST: LocalVoiceModelManifestItem[] = [
  {
    id: 'kokoro-82m',
    engine: 'kokoro_local',
    labelPt: 'Kokoro-82M PT-BR (ONNX Apache 2.0)',
    filename: 'kokoro-v1.0.onnx',
    expectedSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    sizeHintMb: 82,
  },
  {
    id: 'piper-ptbr',
    engine: 'piper_local',
    labelPt: 'Piper TTS PT-BR (Faber Medium CPU)',
    filename: 'pt_BR-faber-medium.onnx',
    expectedSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    sizeHintMb: 64,
  },
];

export function verifyBufferSha256(buf: Buffer, expectedHex: string): boolean {
  const actual = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
  const expected = expectedHex.trim().toLowerCase();
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}
