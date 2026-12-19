/**
 * Aviso ao usuário.
 *
 * O frontend novo ainda não tem um sistema global de toasts; os avisos do
 * wake word e afins ficam no console e no estado do próprio hook (a dica de
 * permissão aparece na UI). Mantém a assinatura do `notify` antigo.
 */
export type NotifyLevel = 'info' | 'success' | 'warning' | 'error';

export function notify(message: string, level: NotifyLevel = 'info'): void {
  const line = `[notify:${level}] ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warning') console.warn(line);
  else console.info(line);
}
