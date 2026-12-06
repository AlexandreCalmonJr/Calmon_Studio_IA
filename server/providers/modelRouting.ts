/**
 * Regras puras de roteamento de modelo compartilhadas pelo chat.
 * Mantidas sem dependências de estado/provedores para serem testáveis isoladamente.
 */

export function isGeminiModelName(model?: string): boolean {
  const value = String(model || '').trim().toLowerCase();
  return value.startsWith('gemini-') || value === 'online' || value === 'gemini';
}

/**
 * Indica se a rota resolvida aponta para Gemini sem chave configurada e sem
 * escolha explícita do usuário. Nesse caso o chat deve usar o provedor padrão
 * do cofre/ambiente em vez de falhar com "GEMINI_API_KEY não configurada".
 */
export function shouldFallbackFromImplicitGemini(input: {
  targetModel?: string;
  explicitModel?: string;
  geminiReady: boolean;
}): boolean {
  if (input.geminiReady) return false;
  if (!isGeminiModelName(input.targetModel)) return false;
  return !String(input.explicitModel || '').trim();
}
