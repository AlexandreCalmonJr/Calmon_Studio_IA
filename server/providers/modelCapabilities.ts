/**
 * Metadados estáticos de capacidade dos modelos.
 *
 * O inventário de modelos (`/models`) expõe apenas nome/provedor. Sem saber a
 * modalidade, o Estúdio Criativo listava modelos de texto (ex.: Nemotron) como
 * opções de imagem/vídeo e o servidor tentava chamar `/images/generations` com
 * eles, resultando em HTTP 404 genérico.
 *
 * A heurística abaixo é conservadora: na dúvida, o modelo é tratado como texto.
 */

export type ModelCapability = 'text' | 'image' | 'video' | 'embedding';

const IMAGE_MODEL_PATTERN =
  /(dall-?e|gpt-image|flux|stable-diffusion|sdxl|\bsd3\b|imagen|nano-banana|seedream|seededit|ideogram|recraft|kolors|cogview|glm-image|qwen-image|playground-v|midjourney|photon|gemini-[a-z0-9.-]*-image)/i;

const VIDEO_MODEL_PATTERN =
  /(\bveo\b|\bsora\b|kling|runway|luma|\bray-?[12]\b|pika|hailuo|seedance|cogvideo|\bwan2|cosmos|gemini-omni|video)/i;

const EMBEDDING_MODEL_PATTERN = /(embed|embedding|bge-|e5-|gte-|text-embedding)/i;

export function resolveModelCapabilities(modelName?: string): ModelCapability[] {
  const model = String(modelName || '').trim().toLowerCase();
  if (!model) return ['text'];
  if (EMBEDDING_MODEL_PATTERN.test(model)) return ['embedding'];
  if (VIDEO_MODEL_PATTERN.test(model)) return ['video'];
  if (IMAGE_MODEL_PATTERN.test(model)) return ['image'];
  return ['text'];
}

export function supportsCapability(modelName: string | undefined, capability: ModelCapability): boolean {
  return resolveModelCapabilities(modelName).includes(capability);
}

/**
 * Modelos que o provedor já aposentou (HTTP 404/410) ou que sabemos que
 * travavam a inferência. São ocultados do inventário por padrão para não
 * ser escolhidos no chat/estúdio; quem já estiver fixado como default
 * continua visível para o usuário poder trocar.
 */
const DEPRECATED_MODEL_PATTERNS: RegExp[] = [
  /^meta\/llama-3\.1-(8b|70b|405b)-instruct$/i,
  /^meta\/llama-3\.1-(8b|70b|405b)-instruct-v1$/i,
  /^nvidia\/minimaxai\/minimax-m3\.1-flash$/i,
  /^nvidia\/meta\/llama-3\.1-(8b|70b|405b)-instruct$/i,
];

export function isDeprecatedModelName(modelName?: string): boolean {
  const model = String(modelName || '').trim();
  if (!model) return false;
  return DEPRECATED_MODEL_PATTERNS.some((rx) => rx.test(model));
}

/**
 * Um id Gemini multimodal é gerado pelo SDK do Google (não pelo endpoint
 * OpenAI-compatible de provedores externos). Usado para exigir GEMINI_API_KEY
 * apenas quando o modelo realmente depende dela.
 */
export function isGeminiImageModelName(modelName?: string): boolean {
  const model = String(modelName || '').trim().toLowerCase();
  if (!model.startsWith('gemini-')) return false;
  return model.includes('image') || model.includes('banana');
}

export function isGeminiVideoModelName(modelName?: string): boolean {
  const model = String(modelName || '').trim().toLowerCase();
  return model.startsWith('gemini-') && (model.includes('omni') || model.includes('veo'));
}
