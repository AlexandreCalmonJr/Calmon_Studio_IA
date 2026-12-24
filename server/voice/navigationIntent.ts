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
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre|novo)\b.*\b(chat|conversa|conversas)\b|\b(chat)\b/, tab: 'chat', label: 'o Chat' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(tarefa|tarefas)\b/, tab: 'tasks', label: 'Tarefas' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(fluxo|fluxos|workflow)\b/, tab: 'workflows', label: 'o Monitor de Fluxos' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(agente|agentes)\b/, tab: 'agents', label: 'a Central de Agentes' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(aprovacao|aprovacoes|approvals?)\b/, tab: 'approvals', label: 'Aprovações' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(skills?|habilidades?)\b/, tab: 'skills', label: 'Skills' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(conhecimento|knowledge|base de conhecimento)\b/, tab: 'knowledge', label: 'o Conhecimento' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(escritorio|office)\b/, tab: 'office', label: 'o Escritório' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(estudio de midias?|midias?|imagens?|fotos?)\b/, tab: 'media_studio', label: 'o Estúdio de Mídias' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(estudio de videos?|videos?)\b/, tab: 'video_studio', label: 'o Estúdio de Vídeo' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(estudio de apresentacoes?|apresentacoes?|slides?)\b/, tab: 'presentation_studio', label: 'o Estúdio de Apresentações' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(estudio de voz|voz e audio|voz|audio)\b/, tab: 'voice_studio', label: 'o Estúdio de Voz e Áudio' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(estudio de aplicativos?|aplicativos?|app builder)\b/, tab: 'app_builder', label: 'o Estúdio de Aplicativos' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(backend studio|backend)\b/, tab: 'backend_studio', label: 'o Backend Studio' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(estudio de pacotes?|pacotes de marca|brand ?kits?)\b/, tab: 'pack_studio', label: 'o Estúdio de Pacotes' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(git|repositorios?)\b/, tab: 'git', label: 'Git & Repositórios' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(arquivos?|files?)\b/, tab: 'files', label: 'Arquivos' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(biblioteca de prompts|prompts?)\b/, tab: 'prompts', label: 'a Biblioteca de Prompts' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(comparar modelos?|modo comparar|comparar)\b/, tab: 'compare', label: 'o Modo Comparar' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(artefatos?|workspace de artefatos)\b/, tab: 'artifacts', label: 'o Workspace de Artefatos' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(ajuda|guias?|tutorial)\b/, tab: 'learning', label: 'Ajuda & Guias' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(configuracao|configuracoes|ajuste|ajustes)\b/, tab: 'settings', label: 'Configurações' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(loja|pacote|pacotes)\b/, tab: 'store', label: 'a Loja Unificada' },
    { pattern: /\b(abri[r]?|abr[ae]|ir para|vai para|mostra[r]?|mostre)\b.*\b(projeto|projetos)\b/, tab: 'workspace', label: 'Projetos' },
    { pattern: /\b(abri[r]?|ir para|vai para|voltar para)\b.*\b(inicio|visao geral|home)\b/, tab: 'overview', label: 'a Visão Geral' },
  ];

  for (const rule of rules) {
    if (rule.pattern.test(norm)) {
      return { tab: rule.tab, label: rule.label };
    }
  }
  return null;
}
