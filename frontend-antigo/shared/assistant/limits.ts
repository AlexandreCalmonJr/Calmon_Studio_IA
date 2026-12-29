/**
 * Limites canônicos do Modo Assistente.
 *
 * Fonte única para UI (HUD), schema Zod e rotas do servidor. Evita que a
 * documentação da interface e o contrato da API divirjam (achado F8).
 */

/** Máximo de linhas aceitas no corpo de `/assistant/command`. */
export const ASSISTANT_MAX_COMMAND_ROWS = 50;

/** Máximo de linhas exibidas no dashboard GenUI. */
export const ASSISTANT_MAX_DASHBOARD_ROWS = 50;

/**
 * Máximo de linhas recebidas no upload do dashboard. O excedente é descartado
 * com truncamento explícito na resposta.
 */
export const ASSISTANT_MAX_DASHBOARD_INPUT_ROWS = 500;

/** PIN do cofre: apenas dígitos, de 4 a 12 (cadastro). */
export const ASSISTANT_PIN_MIN = 4;
export const ASSISTANT_PIN_MAX = 12;
export const ASSISTANT_PIN_PATTERN = /^\d{4,12}$/;

/** Verificação aceita PIN legado mais longo, criado antes do limite atual. */
export const ASSISTANT_PIN_LEGACY_MAX = 32;

/** Mensagem padrão de PIN inválido (PT-BR). */
export const ASSISTANT_PIN_MESSAGE = 'Use de 4 a 12 dígitos numéricos.';
