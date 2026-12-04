/**
 * Resolução de intenção de navegação falada.
 *
 * Vive fora do roteador de voz para ser reaproveitada tanto pelo
 * `/voice/converse` (HTTP) quanto pelo transporte Live por WebSocket, mantendo
 * o mesmo comportamento de "abre o chat", "vai para tarefas" etc.
 */

export interface VoiceNavigationAction {
  tab: string;
  label: string;
}

export function resolveVoiceNavigationAction(command: string): VoiceNavigationAction | null {
  const norm = command
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const rules: Array<{ pattern: RegExp; tab: string; label: string }> = [
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?|novo)\b.*\b(chat|conversa|conversas)\b|\b(chat)\b/, tab: 'chat', label: 'o Chat' },
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?)\b.*\b(tarefa|tarefas)\b/, tab: 'tasks', label: 'Tarefas' },
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?)\b.*\b(fluxo|fluxos|workflow)\b/, tab: 'workflows', label: 'o Monitor de Fluxos' },
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?)\b.*\b(agente|agentes)\b/, tab: 'agents', label: 'a Central de Agentes' },
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?)\b.*\b(configuracao|configuracoes|ajuste|ajustes)\b/, tab: 'settings', label: 'Configurações' },
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?)\b.*\b(loja|pacote|pacotes)\b/, tab: 'store', label: 'a Loja Unificada' },
    { pattern: /\b(abri[r]?|ir para|vai para|mostra[r]?)\b.*\b(projeto|projetos)\b/, tab: 'workspace', label: 'Projetos' },
    { pattern: /\b(abri[r]?|ir para|vai para|voltar para)\b.*\b(inicio|visao geral|home)\b/, tab: 'overview', label: 'a Visão Geral' },
  ];

  for (const rule of rules) {
    if (rule.pattern.test(norm)) {
      return { tab: rule.tab, label: rule.label };
    }
  }
  return null;
}
