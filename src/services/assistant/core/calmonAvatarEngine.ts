import { getAccountStorageKey } from '../../security/accountScope';

export type CalmonAvatarForm = 'slime';
export type CalmonAvatarColor = 'blue' | 'cyan' | 'purple' | 'green';
export type CalmonAvatarAccessory = 'none' | 'crown' | 'wizard_hat' | 'glasses' | 'backpack';
export type CalmonAvatarOutfit = 'assistant' | 'mage' | 'warrior' | 'explorer';
export type CalmonAvatarPersonality = 'cheerful' | 'calm' | 'focused' | 'curious' | 'formal';

export interface CalmonAvatarConfig {
  form: CalmonAvatarForm;
  color: CalmonAvatarColor;
  accessory: CalmonAvatarAccessory;
  outfit: CalmonAvatarOutfit;
  personality: CalmonAvatarPersonality;
  animationsEnabled: boolean;
}

export interface CalmonColorPalette {
  id: CalmonAvatarColor;
  label: string;
  bodyLight: string;
  bodyMain: string;
  bodyDeep: string;
  outline: string;
  cheek: string;
  sparkle: string;
}

export const CALMON_COLOR_PALETTES: Record<CalmonAvatarColor, CalmonColorPalette> = {
  blue: {
    id: 'blue',
    label: 'Azul Real',
    bodyLight: '#7dd3fc',
    bodyMain: '#38bdf8',
    bodyDeep: '#1d4ed8',
    outline: '#1e3a8a',
    cheek: '#fca5a5',
    sparkle: '#e0f2fe',
  },
  cyan: {
    id: 'cyan',
    label: 'Ciano Cristal',
    bodyLight: '#a5f3fc',
    bodyMain: '#22d3ee',
    bodyDeep: '#0e7490',
    outline: '#164e63',
    cheek: '#fda4af',
    sparkle: '#ecfeff',
  },
  purple: {
    id: 'purple',
    label: 'Violeta Arcano',
    bodyLight: '#ddd6fe',
    bodyMain: '#a78bfa',
    bodyDeep: '#6d28d9',
    outline: '#4c1d95',
    cheek: '#f9a8d4',
    sparkle: '#f5f3ff',
  },
  green: {
    id: 'green',
    label: 'Esmeralda Floresta',
    bodyLight: '#a7f3d0',
    bodyMain: '#34d399',
    bodyDeep: '#047857',
    outline: '#064e3b',
    cheek: '#fda4af',
    sparkle: '#ecfdf5',
  },
};

export const CALMON_ACCESSORY_OPTIONS: Array<{ id: CalmonAvatarAccessory; label: string }> = [
  { id: 'none', label: 'Sem acessório' },
  { id: 'crown', label: 'Coroa Dourada' },
  { id: 'wizard_hat', label: 'Chapéu de Mago' },
  { id: 'glasses', label: 'Óculos de Estudo' },
  { id: 'backpack', label: 'Mochila de Aventureiro' },
];

export const CALMON_OUTFIT_OPTIONS: Array<{ id: CalmonAvatarOutfit; label: string }> = [
  { id: 'assistant', label: 'Assistente Pessoal' },
  { id: 'mage', label: 'Mago' },
  { id: 'warrior', label: 'Guerreiro' },
  { id: 'explorer', label: 'Explorador' },
];

export const CALMON_PERSONALITY_OPTIONS: Array<{
  id: CalmonAvatarPersonality;
  label: string;
  greetingSuffix: string;
}> = [
  { id: 'cheerful', label: 'Alegre', greetingSuffix: 'Estou pronto para ajudar hoje!' },
  { id: 'calm', label: 'Calmo', greetingSuffix: 'Vamos organizar tudo com tranquilidade.' },
  { id: 'focused', label: 'Concentrado', greetingSuffix: 'Qual é a nossa próxima prioridade?' },
  { id: 'curious', label: 'Curioso', greetingSuffix: 'O que vamos descobrir ou construir agora?' },
  { id: 'formal', label: 'Formal', greetingSuffix: 'À disposição para suas tarefas.' },
];

export const DEFAULT_CALMON_AVATAR_CONFIG: CalmonAvatarConfig = {
  form: 'slime',
  color: 'blue',
  accessory: 'none',
  outfit: 'assistant',
  personality: 'cheerful',
  animationsEnabled: true,
};

const VALID_COLORS = new Set<CalmonAvatarColor>(['blue', 'cyan', 'purple', 'green']);
const VALID_ACCESSORIES = new Set<CalmonAvatarAccessory>([
  'none',
  'crown',
  'wizard_hat',
  'glasses',
  'backpack',
]);
const VALID_OUTFITS = new Set<CalmonAvatarOutfit>(['assistant', 'mage', 'warrior', 'explorer']);
const VALID_PERSONALITIES = new Set<CalmonAvatarPersonality>([
  'cheerful',
  'calm',
  'focused',
  'curious',
  'formal',
]);

export const CALMON_AVATAR_STORAGE_KEY = 'calmon_calmon_avatar_v1';

/**
 * Normaliza e valida qualquer objeto de configuração visual do Calmon Core.
 * Totalmente desacoplado da lógica de IA, memória e agentes.
 */
export function sanitizeCalmonAvatarConfig(raw: unknown): CalmonAvatarConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CALMON_AVATAR_CONFIG };
  }
  const input = raw as Record<string, unknown>;
  const color = VALID_COLORS.has(input.color as CalmonAvatarColor)
    ? (input.color as CalmonAvatarColor)
    : DEFAULT_CALMON_AVATAR_CONFIG.color;
  const accessory = VALID_ACCESSORIES.has(input.accessory as CalmonAvatarAccessory)
    ? (input.accessory as CalmonAvatarAccessory)
    : DEFAULT_CALMON_AVATAR_CONFIG.accessory;
  const outfit = VALID_OUTFITS.has(input.outfit as CalmonAvatarOutfit)
    ? (input.outfit as CalmonAvatarOutfit)
    : DEFAULT_CALMON_AVATAR_CONFIG.outfit;
  const personality = VALID_PERSONALITIES.has(input.personality as CalmonAvatarPersonality)
    ? (input.personality as CalmonAvatarPersonality)
    : DEFAULT_CALMON_AVATAR_CONFIG.personality;
  const animationsEnabled =
    typeof input.animationsEnabled === 'boolean'
      ? input.animationsEnabled
      : DEFAULT_CALMON_AVATAR_CONFIG.animationsEnabled;

  return {
    form: 'slime',
    color,
    accessory,
    outfit,
    personality,
    animationsEnabled,
  };
}

export function getCalmonAvatarStorage(): CalmonAvatarConfig {
  try {
    const raw = localStorage.getItem(getAccountStorageKey(CALMON_AVATAR_STORAGE_KEY));
    if (!raw) return { ...DEFAULT_CALMON_AVATAR_CONFIG };
    return sanitizeCalmonAvatarConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CALMON_AVATAR_CONFIG };
  }
}

export function saveCalmonAvatarStorage(config: CalmonAvatarConfig): CalmonAvatarConfig {
  const safe = sanitizeCalmonAvatarConfig(config);
  try {
    localStorage.setItem(getAccountStorageKey(CALMON_AVATAR_STORAGE_KEY), JSON.stringify(safe));
  } catch {
    // ignore storage quota/SSR errors
  }
  return safe;
}

