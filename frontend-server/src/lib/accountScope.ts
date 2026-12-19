/**
 * Escopo de storage por conta.
 *
 * No frontend novo a autenticação já é escopada pelo backend e o storage é do
 * navegador da sessão; mantém a mesma assinatura do app antigo para o código
 * compartilhado (wake word, preferências de voz) compilar sem mudanças.
 */
export function getAccountStorageKey(key: string): string {
  return key;
}
