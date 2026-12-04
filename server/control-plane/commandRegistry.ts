/**
 * Registro único de intenções de voz/texto.
 *
 * Substitui regex espalhadas por um catálogo declarativo com aliases, slots,
 * confiança e desambiguação. O mesmo catálogo alimenta o help, a UI e o prompt
 * do assistente.
 */
import { serverState } from '../state/serverState.ts';
import type { CommandDefinition, CommandMatch } from './types.ts';

export function normalizeUtterance(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[!?.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const MODULE_ALIASES: Record<string, string> = {
  design: 'design',
  'design studio': 'design',
  criativo: 'creative_studio',
  'creative studio': 'creative_studio',
  'estudio criativo': 'creative_studio',
  backend: 'backend_studio',
  'backend studio': 'backend_studio',
  qualidade: 'quality',
  'quality studio': 'quality',
  app: 'app_builder',
  apps: 'app_builder',
  'app builder': 'app_builder',
  'construtor de apps': 'app_builder',
  agentes: 'agents',
  'agent center': 'agents',
  fluxos: 'workflows',
  workflows: 'workflows',
  automacoes: 'workflows',
  conhecimento: 'knowledge',
  'segundo cerebro': 'knowledge',
  chat: 'chat',
  conversa: 'chat',
  aprovacoes: 'approvals',
  aprovacao: 'approvals',
  uso: 'usage',
  custos: 'usage',
  seguranca: 'security',
  configuracoes: 'settings',
  ajustes: 'settings',
  inicio: 'overview',
  painel: 'overview',
  assistente: 'chat',
  'modo studio': 'studios_hub',
  studio: 'studios_hub',
  'hub de estudios': 'studios_hub',
};

export function resolveModuleId(raw: string): string | null {
  const key = normalizeUtterance(raw);
  if (!key) return null;
  if (MODULE_ALIASES[key]) return MODULE_ALIASES[key];
  const direct = key.replace(/\s+/g, '_');
  if (MODULE_ALIASES[direct]) return MODULE_ALIASES[direct];
  if (MODULE_ALIASES[`${key} studio`]) return MODULE_ALIASES[`${key} studio`];
  return null;
}

function resolveAgentRole(raw: string): string {
  const key = normalizeUtterance(raw).replace(/^@/, '').trim();
  if (!key) return '';
  const found = serverState.agentsList.find(
    (agent) =>
      normalizeUtterance(agent.role) === key ||
      normalizeUtterance(agent.proper_name) === key ||
      normalizeUtterance(agent.name) === key ||
      normalizeUtterance(agent.handle || '').replace(/^@/, '') === key
  );
  // Só aceita o role canônico quando existe de fato no catálogo. Caso contrário
  // "para tudo" seria interpretado como "pausar o agente tudo".
  return found?.role || '';
}

function promptArgs(groups: Record<string, string>, raw: string): Record<string, unknown> {
  return { prompt: (groups.prompt || raw).trim() };
}

const COMMANDS: CommandDefinition[] = [
  // Navegação
  {
    id: 'nav.open',
    title: 'Abrir módulo',
    description: 'Abre um módulo do Studio pelo nome.',
    capabilityId: 'studio.navigation.open',
    examples: ['Abre o Design Studio', 'Mostra o Backend Studio', 'Vai para Agentes'],
    patterns: [
      /^(?:abre|abrir|mostra|mostrar|vai para|navega para|entra no|entra na)\s+(?:o\s+|a\s+|os\s+|as\s+)?(?<module>[a-z0-9 ]{2,40})$/,
    ],
    slots: [{ name: 'module', description: 'Nome do módulo', required: true }],
    buildArgs: (groups) => {
      const moduleId = resolveModuleId(groups.module || '');
      return moduleId ? { module_id: moduleId } : { module_id: '' };
    },
  },
  {
    id: 'nav.close',
    title: 'Fechar módulo',
    description: 'Fecha o módulo ativo.',
    capabilityId: 'studio.navigation.close',
    examples: ['Fecha o módulo', 'Fecha o Studio'],
    patterns: [/^(?:fecha|fechar|encerra|encerrar)\s+(?:o\s+|a\s+)?(?:modulo|studio|tela|isso)$/],
  },
  {
    id: 'nav.back',
    title: 'Voltar',
    description: 'Volta ao módulo anterior.',
    capabilityId: 'studio.navigation.back',
    examples: ['Volta', 'Voltar para o assistente'],
    patterns: [/^(?:volta|voltar)(?:\s+(?:para|ao|a)\s+.+)?$/],
  },
  {
    id: 'nav.list',
    title: 'Listar módulos',
    description: 'Lista os módulos disponíveis.',
    capabilityId: 'studio.navigation.list',
    examples: ['Quais módulos existem?', 'Lista os estúdios'],
    patterns: [/^(?:quais|lista|listar|mostra|mostrar)\s+(?:os\s+)?(?:modulos|estudios|studios)(?:\s+existem)?$/],
  },

  // Criativo
  {
    id: 'creative.image',
    title: 'Gerar imagem',
    description: 'Cria uma imagem a partir de uma descrição.',
    capabilityId: 'studio.creative.generate_image',
    examples: ['Gera uma capa 16:9 sobre produtividade', 'Cria uma arte de lançamento'],
    patterns: [
      /^(?:gera|gerar|cria|criar|faz|fazer|desenha|desenhar|ilustra|ilustrar)\s+(?:uma\s+|um\s+)?(?:imagem|foto|arte|capa|banner|logo|ilustracao|poster)\s*(?<prompt>.*)$/,
    ],
    slots: [{ name: 'prompt', description: 'Descrição visual' }],
    buildArgs: promptArgs,
  },
  {
    id: 'creative.video',
    title: 'Gerar vídeo',
    description: 'Cria um vídeo a partir de uma descrição.',
    capabilityId: 'studio.creative.generate_video',
    examples: ['Gera um vídeo de 15 segundos sobre o mar', 'Cria uma animação do produto'],
    patterns: [
      /^(?:gera|gerar|cria|criar|faz|fazer|produz|produzir)\s+(?:um\s+|uma\s+)?(?:video|animacao|clipe)\s*(?<prompt>.*)$/,
    ],
    slots: [{ name: 'prompt', description: 'Descrição do vídeo' }],
    buildArgs: promptArgs,
  },
  {
    id: 'creative.spreadsheet',
    title: 'Criar planilha',
    description: 'Transforma dados em planilha.',
    capabilityId: 'studio.creative.create_spreadsheet',
    examples: ['Cria uma planilha de despesas'],
    patterns: [
      /^(?:cria|criar|gera|gerar|faz|fazer)\s+(?:uma\s+|um\s+)?(?:planilha|tabela)\s*(?<prompt>.*)$/,
    ],
    slots: [{ name: 'prompt', description: 'Título/tema da planilha' }],
    buildArgs: (groups, raw) => ({ title: (groups.prompt || raw).slice(0, 120) || 'Planilha', columns: ['Item'], rows: [] }),
  },

  // Design
  {
    id: 'design.tokens',
    title: 'Aplicar tokens',
    description: 'Aplica a identidade visual da marca.',
    capabilityId: 'studio.design.apply_tokens',
    examples: ['Aplica os tokens da marca', 'Aplica a identidade visual'],
    patterns: [/^(?:aplica|aplicar|usa|usar)\s+(?:o\s+|a\s+|os\s+|as\s+)?(?:tokens|identidade visual|marca)(?:\s+.*)?$/],
    buildArgs: () => ({ token_set_id: 'brand_default' }),
  },
  {
    id: 'design.contrast',
    title: 'Verificar contraste',
    description: 'Checa contraste WCAG entre duas cores.',
    capabilityId: 'studio.design.check_contrast',
    examples: ['Verifica o contraste entre #fff e #000'],
    patterns: [/^(?:verifica|verificar|checa|checar|confere|conferir)\s+(?:o\s+)?contraste(?:\s+entre)?(?:\s+(?<fg>#[0-9a-f]{3,8}))?(?:\s+(?:e|com)\s+(?<bg>#[0-9a-f]{3,8}))?$/],
    slots: [
      { name: 'fg', description: 'Cor de frente' },
      { name: 'bg', description: 'Cor de fundo' },
    ],
    buildArgs: (groups) => ({ foreground: groups.fg || '#ffffff', background: groups.bg || '#000000' }),
  },
  {
    id: 'design.variant',
    title: 'Criar variante',
    description: 'Cria uma variante de tokens.',
    capabilityId: 'studio.design.create_variant',
    examples: ['Cria a variante escura'],
    patterns: [/^(?:cria|criar|gera|gerar)\s+(?:a\s+|uma\s+)?variante\s+(?<name>.+)$/],
    slots: [{ name: 'name', description: 'Nome da variante', required: true }],
    buildArgs: (groups) => ({ base_id: 'brand_default', name: groups.name || 'Variante' }),
  },

  // App Builder
  {
    id: 'app.create',
    title: 'Criar app',
    description: 'Gera blueprint e telas de um aplicativo.',
    capabilityId: 'studio.app_builder.create_blueprint',
    examples: ['Cria um app de despesas', 'Cria um aplicativo de tarefas'],
    patterns: [/^(?:cria|criar|gera|gerar|monta|montar)\s+(?:um\s+|uma\s+)?(?:app|aplicativo)\s*(?<prompt>.*)$/],
    slots: [{ name: 'prompt', description: 'Tema do app' }],
    buildArgs: promptArgs,
  },
  {
    id: 'app.build',
    title: 'Gerar pacote do app',
    description: 'Empacota o app para build.',
    capabilityId: 'studio.app_builder.build_apk',
    examples: ['Gera o APK do app', 'Gera o pacote do aplicativo'],
    patterns: [/^(?:gera|gerar|builda|buildar|empacota|empacotar)\s+(?:o\s+)?(?:apk|pacote|build)\s*(?:do\s+)?(?:app|aplicativo)?(?:\s+(?<app>.*))?$/],
    slots: [{ name: 'app', description: 'Nome/id do app' }],
    buildArgs: (groups) => ({ app_id: groups.app || 'latest' }),
  },

  // Agentes
  {
    id: 'agents.list',
    title: 'Listar agentes',
    description: 'Lista os agentes instalados.',
    capabilityId: 'studio.agents.list',
    examples: ['Lista os agentes', 'Quais agentes eu tenho?'],
    patterns: [/^(?:lista|listar|mostra|mostrar|quais)\s+(?:os\s+|sao os\s+)?agentes(?:\s+.*)?$/],
  },
  {
    id: 'agents.create',
    title: 'Criar agente',
    description: 'Cria um agente em modo somente leitura.',
    capabilityId: 'studio.agents.create',
    examples: ['Cria um agente de contratos'],
    patterns: [/^(?:cria|criar|monta|montar)\s+(?:um\s+|uma\s+)?agente\s+(?:de\s+|para\s+|chamado\s+)?(?<subject>.+)$/],
    slots: [{ name: 'subject', description: 'Especialidade do agente', required: true }],
    buildArgs: (groups) => {
      const subject = (groups.subject || 'custom').trim();
      const slug = normalizeUtterance(subject).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom';
      return {
        role: `assist_${slug}`.slice(0, 60),
        name: `Agente de ${subject}`.slice(0, 120),
        proper_name: subject.slice(0, 60),
        handle: `@${slug.slice(0, 40)}`,
        mission: `Ajuda com ${subject}.`,
        category: 'custom',
      };
    },
  },
  {
    id: 'agents.pause',
    title: 'Pausar agente',
    description: 'Pausa um agente pelo nome.',
    capabilityId: 'studio.agents.pause',
    examples: ['Pausa a Kira', 'Pausa o agente Atlas'],
    patterns: [/^(?:pausa|pausar|para|parar|desativa|desativar)\s+(?:o\s+|a\s+)?(?:agente\s+)?(?<agent>@?[a-z0-9_ -]{2,60})$/],
    slots: [{ name: 'agent', description: 'Nome do agente', required: true }],
    buildArgs: (groups) => ({ role: resolveAgentRole(groups.agent || '') }),
  },
  {
    id: 'agents.resume',
    title: 'Retomar agente',
    description: 'Retoma um agente pausado.',
    capabilityId: 'studio.agents.resume',
    examples: ['Retoma a Kira', 'Ativa o agente Atlas'],
    patterns: [/^(?:retoma|retomar|ativa|ativar|religa|religar)\s+(?:o\s+|a\s+)?(?:agente\s+)?(?<agent>@?[a-z0-9_ -]{2,60})$/],
    slots: [{ name: 'agent', description: 'Nome do agente', required: true }],
    buildArgs: (groups) => ({ role: resolveAgentRole(groups.agent || '') }),
  },

  // Workflows
  {
    id: 'workflows.create',
    title: 'Criar rotina',
    description: 'Cria um fluxo a partir de uma descrição.',
    capabilityId: 'studio.workflows.create',
    examples: ['Cria uma rotina todo dia às 8', 'Cria um fluxo para revisar pull requests'],
    patterns: [/^(?:cria|criar|monta|montar|agenda|agendar)\s+(?:uma\s+|um\s+)?(?:rotina|fluxo|workflow|automacao)\s*(?<prompt>.*)$/],
    slots: [{ name: 'prompt', description: 'Descrição do fluxo' }],
    buildArgs: (groups, raw) => ({ prompt: (groups.prompt || raw).trim() }),
  },
  {
    id: 'workflows.toggle',
    title: 'Ativar/desativar rotina',
    description: 'Liga ou desliga um fluxo.',
    capabilityId: 'studio.workflows.toggle',
    examples: ['Desativa esse fluxo', 'Ativa a rotina de estudos'],
    patterns: [/^(?<action>ativa|ativar|desativa|desativar|liga|ligar|desliga|desligar)\s+(?:o\s+|a\s+|esse\s+|essa\s+|este\s+|esta\s+)?(?:fluxo|rotina|workflow|automacao)\s*(?<id>.*)$/],
    slots: [{ name: 'action', description: 'Ativar ou desativar', required: true }],
    buildArgs: (groups) => ({
      id: (groups.id || '').trim() || 'latest',
      enabled: /^(ativa|ativar|liga|ligar)$/.test(groups.action || ''),
    }),
  },
  {
    id: 'workflows.run',
    title: 'Rodar rotina agora',
    description: 'Executa um fluxo imediatamente.',
    capabilityId: 'studio.workflows.run_now',
    examples: ['Roda a rotina agora', 'Executa esse fluxo'],
    patterns: [/^(?:roda|rodar|executa|executar)\s+(?:o\s+|a\s+|esse\s+|essa\s+|este\s+|esta\s+)?(?:fluxo|rotina|workflow|automacao)\s*(?<id>.*)$/],
    slots: [{ name: 'id', description: 'Fluxo' }],
    buildArgs: (groups) => ({ id: (groups.id || '').trim() || 'latest' }),
  },

  // Conhecimento
  {
    id: 'knowledge.save',
    title: 'Salvar no conhecimento',
    description: 'Guarda um conhecimento no Segundo Cérebro.',
    capabilityId: 'studio.knowledge.save_memory',
    examples: ['Salva isso no cérebro', 'Guarda essa informação'],
    patterns: [/^(?:salva|salvar|guarda|guardar|memoriza|memorizar)\s+(?:isso|isto|essa informacao|esse fato)?\s*(?:no|na|em)?\s*(?:cerebro|conhecimento|memoria)?\s*(?<content>.*)$/],
    slots: [{ name: 'content', description: 'Conteúdo' }],
    buildArgs: (groups, raw) => ({
      title: (groups.content || raw).slice(0, 80) || 'Memória do assistente',
      content: (groups.content || raw).trim(),
      tags: ['assistant'],
      source: 'voice',
    }),
  },
  {
    id: 'knowledge.search',
    title: 'Buscar no conhecimento',
    description: 'Busca no conhecimento salvo.',
    capabilityId: 'studio.knowledge.search',
    examples: ['Busca nos meus documentos sobre LGPD'],
    patterns: [/^(?:busca|buscar|procura|procurar|pesquisa|pesquisar)\s+(?:no|na|nos|nas)?\s*(?:meus|minhas|os|as)?\s*(?:cerebro|conhecimento|documentos|memoria)\s*(?:sobre\s+)?(?<query>.*)$/],
    slots: [{ name: 'query', description: 'Termo buscado' }],
    buildArgs: (groups, raw) => ({ query: (groups.query || raw).trim() }),
  },
  {
    id: 'knowledge.forget',
    title: 'Esquecer memória',
    description: 'Remove um conhecimento salvo.',
    capabilityId: 'studio.knowledge.forget',
    examples: ['Esquece esse fato', 'Apaga essa memória'],
    patterns: [/^(?:esquece|esquecer|apaga|apagar|remove|remover)\s+(?:esse|essa|isso|este|esta)?\s*(?:fato|memoria|informacao|conhecimento)?\s*(?<id>.*)$/],
    slots: [{ name: 'id', description: 'Memória' }],
    buildArgs: (groups) => ({ memory_id: (groups.id || '').trim() || 'latest' }),
  },

  // Mídia
  {
    id: 'media.play',
    title: 'Tocar música',
    description: 'Inicia reprodução de música.',
    capabilityId: 'studio.media.play',
    examples: ['Toca lofi', 'Coloca uma playlist de foco'],
    patterns: [/^(?:toca|tocar|coloca|colocar|poe|por|inicia|iniciar)\s+(?:uma\s+|um\s+)?(?:musica|playlist|lofi|som|audio)\s*(?<query>.*)$/],
    slots: [{ name: 'query', description: 'Faixa ou estilo' }],
    buildArgs: (groups, raw) => {
      const spoken = String(raw || '')
        .replace(/^(?:toca|tocar|coloca|colocar|poe|por|inicia|iniciar)\s+(?:uma\s+|um\s+)?/i, '')
        .trim();
      return { query: (groups.query || spoken || 'lofi').trim() || 'lofi' };
    },
  },
  {
    id: 'media.pause',
    title: 'Pausar música',
    description: 'Pausa a reprodução.',
    capabilityId: 'studio.media.pause',
    examples: ['Pausa a música', 'Para o áudio'],
    patterns: [/^(?:pausa|pausar|para|parar)\s+(?:a\s+|o\s+)?(?:musica|audio|som|playback)$/],
  },
  {
    id: 'media.voice',
    title: 'Trocar voz',
    description: 'Define a voz do assistente.',
    capabilityId: 'studio.media.set_voice',
    examples: ['Usa a voz da Clara', 'Troca a voz para Calmon'],
    patterns: [/^(?:usa|usar|troca|trocar|muda|mudar|coloca|colocar)\s+(?:a\s+|o\s+)?voz\s+(?:para\s+|da\s+|do\s+)?(?<voice>[a-z0-9 _-]{2,40})$/],
    slots: [{ name: 'voice', description: 'Nome da voz', required: true }],
    buildArgs: (groups) => ({ voice: (groups.voice || 'Calmon').trim() }),
  },
  {
    id: 'media.read_cards',
    title: 'Ler cartões',
    description: 'Lê os cartões visíveis em voz alta.',
    capabilityId: 'studio.media.read_cards',
    examples: ['Lê os cartões', 'Lê o que está na tela'],
    patterns: [
      /^(?:le|ler|lê)\s+(?:os\s+|as\s+)?(?:cartoes|cards|resultados)$/,
      /^(?:le|ler|lê)\s+o\s+que\s+(?:esta|ta)\s+(?:na\s+)?tela$/,
    ],
  },

  // Live
  {
    id: 'live.open',
    title: 'Abrir Modo Live',
    description: 'Inicia sessão de voz em tempo real.',
    capabilityId: 'live.open',
    examples: ['Abre o modo live', 'Ativa o modo mãos-livres'],
    patterns: [/^(?:abre|abrir|ativa|ativar|entra|entrar)\s+(?:o\s+|no\s+)?(?:modo\s+)?(?:live|ao vivo|maos livres|maos-livres)$/],
  },
  {
    id: 'live.close',
    title: 'Encerrar Modo Live',
    description: 'Fecha a sessão de voz.',
    capabilityId: 'live.close',
    examples: ['Fecha o modo live', 'Sai do ao vivo'],
    patterns: [/^(?:fecha|fechar|encerra|encerrar|sai|sair)\s+(?:o\s+|do\s+)?(?:modo\s+)?(?:live|ao vivo)$/],
  },
  {
    id: 'live.mute',
    title: 'Mutar microfone',
    description: 'Muta ou desmuta o microfone.',
    capabilityId: 'live.mute',
    examples: ['Muta o microfone', 'Silencia o microfone'],
    patterns: [/^(?:muta|mutar|silencia|silenciar)\s+(?:o\s+)?(?:microfone|mic)$/],
    buildArgs: () => ({ session_id: 'latest', muted: true }),
  },
  {
    id: 'live.discreet',
    title: 'Modo discrição',
    description: 'Coloca o assistente em modo discreto.',
    capabilityId: 'live.set_mode',
    examples: ['Modo discrição', 'Fica discreto'],
    patterns: [/^(?:modo\s+)?(?:discricao|discreto|silencio)$/, /^fica\s+discreto$/],
    buildArgs: () => ({ session_id: 'latest', mode: 'discreet' }),
  },

  // Memória
  {
    id: 'memory.remember',
    title: 'Lembrar fato',
    description: 'Guarda uma preferência/fato da sessão.',
    capabilityId: 'memory.write',
    examples: ['Lembra que prefiro respostas curtas'],
    patterns: [/^lembra(?:-se)?\s+que\s+(?<value>.+)$/],
    slots: [{ name: 'value', description: 'Fato a lembrar', required: true }],
    buildArgs: (groups) => ({ key: 'preferencia', value: groups.value || '' }),
  },
  {
    id: 'memory.read',
    title: 'Ler memória',
    description: 'Mostra o que foi lembrado na sessão.',
    capabilityId: 'memory.read',
    examples: ['O que eu pedi antes?', 'O que você lembra?'],
    patterns: [/^(?:o que|oq)\s+(?:eu\s+|voce\s+)?(?:pedi|falei|disse|lembra)(?:\s+.*)?$/],
  },
  {
    id: 'memory.forget',
    title: 'Esquecer sessão',
    description: 'Esquece o fato lembrado na sessão.',
    capabilityId: 'memory.forget',
    examples: ['Esquece isso'],
    patterns: [/^esquece\s+(?:isso|isto)$/],
    buildArgs: () => ({ key: 'preferencia' }),
  },

  // Contexto
  {
    id: 'context.look',
    title: 'Olhar a tela',
    description: 'Pede contexto do que está na tela.',
    capabilityId: 'context.describe',
    examples: ['Olha isso e me diz o que está errado', 'Explica essa tela'],
    patterns: [/^(?:olha|olhar|analisa|analisar|explica|explicar)\s+(?:isso|isto|a tela|essa tela|o documento)(?:\s+(?<focus>.*))?$/],
    slots: [{ name: 'focus', description: 'Foco da análise' }],
    buildArgs: (groups) => ({ focus: (groups.focus || '').trim() || undefined }),
  },

  // Proatividade
  {
    id: 'proactivity.snooze',
    title: 'Silenciar sugestões',
    description: 'Pausa sugestões por N minutos.',
    capabilityId: 'proactivity.snooze',
    examples: ['Fica quieto por 1 hora', 'Silencia por 30 minutos'],
    patterns: [
      /^(?:fica|ficar|silencio|silenciar)\s+quieto(?:\s+por)?\s+(?<minutes>\d+)\s*(?:minuto|minutos|min|hora|horas|h)?$/,
      /^(?:silencio|silenciar|pausa|pausar)\s+(?:as\s+)?sugestoes(?:\s+por)?\s+(?<minutes>\d+)\s*(?:minuto|minutos|min|hora|horas|h)?$/,
      /^(?:silencio|silenciar)\s+(?:por\s+)?(?<minutes>\d+)\s*(?:minuto|minutos|min|hora|horas|h)?$/,
    ],
    slots: [{ name: 'minutes', description: 'Duração', required: true }],
    buildArgs: (groups, raw) => {
      const value = Number(groups.minutes || 30);
      const text = String(raw || groups.minutes || '').toLowerCase();
      return { minutes: text.includes('hora') ? value * 60 : value };
    },
  },
  {
    id: 'proactivity.status',
    title: 'Status da proatividade',
    description: 'Mostra se sugestões estão permitidas.',
    capabilityId: 'proactivity.status',
    examples: ['Posso ser interrompido?', 'Status da proatividade'],
    patterns: [/^(?:status|como esta)\s+(?:da\s+)?proatividade$/, /^posso\s+ser\s+interrompido$/],
  },

  // Métricas
  {
    id: 'metrics.cost',
    title: 'Consultar custo',
    description: 'Mostra custo e tokens da sessão.',
    capabilityId: 'cost.read',
    examples: ['Quanto custou essa sessão?'],
    patterns: [/^(?:quanto|quanto custou|qual o custo)(?:\s+custou)?(?:\s+(?:essa|a)\s+sessao)?$/],
  },
  {
    id: 'metrics.latency',
    title: 'Consultar latência',
    description: 'Mostra latência p50/p95.',
    capabilityId: 'metrics.read',
    examples: ['Mostra a latência', 'Como está a performance?'],
    patterns: [/^(?:mostra|mostrar|qual|como esta)\s+(?:a\s+)?(?:latencia|performance)$/],
  },

  // Governança
  {
    id: 'governance.approvals',
    title: 'Aprovações pendentes',
    description: 'Lista o que aguarda aprovação.',
    capabilityId: 'studio.governance.pending_approvals',
    examples: ['O que está pendente?', 'Mostra as aprovações'],
    patterns: [/^(?:o que|oq)\s+(?:esta|ta)\s+pendente$/, /^(?:mostra|mostrar|lista|listar)\s+(?:as\s+)?aprovacoes(?:\s+pendentes)?$/],
  },
  {
    id: 'governance.kill',
    title: 'Parar tudo',
    description: 'Ativa o kill switch imediatamente.',
    capabilityId: 'studio.system.kill_switch',
    examples: ['Para tudo', 'Kill switch'],
    patterns: [/^(?:para|parar)\s+tudo$/, /^kill\s*switch$/],
    buildArgs: () => ({ active: true, reason: 'Comando de voz do usuário' }),
  },

  // Universais
  {
    id: 'universal.undo',
    title: 'Desfazer',
    description: 'Desfaz a última ação reversível.',
    capabilityId: 'studio.system.undo',
    examples: ['Desfaz', 'Desfaz isso'],
    patterns: [/^(?:desfaz|desfazer|desfaz isso|desfazer isso|undo)$/],
    universal: true,
  },
  {
    id: 'universal.cancel',
    title: 'Cancelar',
    description: 'Cancela a operação em andamento.',
    capabilityId: '',
    examples: ['Cancela', 'Cancelar'],
    patterns: [/^(?:cancela|cancelar|aborta|abortar)$/],
    universal: true,
  },
  {
    id: 'universal.stop_all',
    title: 'Interromper tudo',
    description: 'Interrompe qualquer execução em andamento.',
    capabilityId: 'studio.system.kill_switch',
    examples: ['Interrompe tudo'],
    patterns: [/^(?:interrompe|interromper)\s+tudo$/],
    universal: true,
    buildArgs: () => ({ active: true, reason: 'Parar tudo' }),
  },
  {
    id: 'universal.repeat',
    title: 'Repetir',
    description: 'Repete a última resposta.',
    capabilityId: '',
    examples: ['Repete', 'Repete isso'],
    patterns: [/^(?:repete|repetir|repete isso|repetir isso)$/],
    universal: true,
  },
  {
    id: 'universal.help',
    title: 'Ajuda',
    description: 'Lista os comandos disponíveis.',
    capabilityId: '',
    examples: ['Ajuda', 'O que você pode fazer?'],
    patterns: [/^(?:ajuda|help|o que voce pode fazer|quais comandos)$/],
    universal: true,
  },
];

export function listCommands(): CommandDefinition[] {
  return COMMANDS;
}

export function getCommand(id: string): CommandDefinition | null {
  return COMMANDS.find((command) => command.id === id) || null;
}

function extractGroups(match: RegExpMatchArray): Record<string, string> {
  return Object.fromEntries(
    Object.entries(match.groups || {}).map(([key, value]) => [key, String(value || '').trim()])
  );
}

function scoreMatch(pattern: RegExp, rawNorm: string, groups: Record<string, string>): number {
  const match = rawNorm.match(pattern);
  if (!match) return 0;
  const coverage = rawNorm.length > 0 ? Math.min(1, match[0].length / rawNorm.length) : 0;
  const required = Object.keys(groups).filter((key) => groups[key]);
  let confidence = 0.55 + 0.35 * coverage + Math.min(0.08, required.length * 0.03);
  if (match[0] === rawNorm) confidence = Math.max(confidence, 0.93);
  return Math.min(0.99, Number(confidence.toFixed(2)));
}

export function matchCommands(text: string): CommandMatch[] {
  const raw = String(text || '').trim();
  const rawNorm = normalizeUtterance(raw);
  if (!rawNorm) return [];

  const matches: CommandMatch[] = [];

  for (const command of COMMANDS) {
    for (const pattern of command.patterns) {
      const result = rawNorm.match(pattern);
      if (!result) continue;
      const groups = extractGroups(result);
      const confidence = scoreMatch(pattern, rawNorm, groups);
      let args: Record<string, unknown> = {};
      if (command.buildArgs) {
        try {
          args = command.buildArgs(groups, raw);
        } catch {
          args = {};
        }
      }
      // Pausar/retomar exige que o agente exista; senão a frase precisa cair
      // em outro comando (ex.: "para tudo" → kill switch) ou no chat.
      if ((command.id === 'agents.pause' || command.id === 'agents.resume') && !args.role) {
        continue;
      }
      // "Esquece isso" é a memória da sessão; o esquecimento do conhecimento
      // exige um alvo explícito ("esquece esse fato") e pode ser destrutivo.
      if (command.id === 'knowledge.forget' && /^(?:esquece|esquecer)\s+(?:isso|isto)$/.test(rawNorm)) {
        continue;
      }
      matches.push({
        command,
        confidence,
        args,
        matchedText: result[0],
        needsDisambiguation: false,
      });
      break;
    }
  }

  matches.sort((a, b) => b.confidence - a.confidence || b.matchedText.length - a.matchedText.length);

  // Desambiguação de módulo inválido/ambíguo.
  let top = matches[0];
  if (top && top.command.id === 'nav.open' && !top.args.module_id) {
    top.needsDisambiguation = true;
    top.confidence = Math.min(top.confidence, 0.55);
    top.disambiguation = {
      questionPt: 'Qual módulo você quer abrir?',
      options: ['Design Studio', 'Creative Studio', 'Backend Studio', 'Agentes', 'Workflows', 'Conhecimento'],
    };
    // Reordena: um comando específico (ex.: "abre o modo live") deve vencer a
    // navegação genérica depois que a confiança dela caiu.
    matches.sort((a, b) => b.confidence - a.confidence || b.matchedText.length - a.matchedText.length);
    top = matches[0];
  }

  // Dois comandos diferentes com confiança próxima.
  const second = matches[1];
  if (top && second && top.command.capabilityId !== second.command.capabilityId && top.confidence - second.confidence < 0.05) {
    top.needsDisambiguation = true;
    top.disambiguation = {
      questionPt: 'Você quis dizer:',
      options: [top.command.title, second.command.title],
    };
  }

  return matches;
}

export function matchCommand(text: string): CommandMatch | null {
  return matchCommands(text)[0] || null;
}

export function commandHelp(): Array<{
  group: string;
  commands: Array<{ id: string; title: string; description: string; examples: string[]; universal: boolean }>;
}> {
  const groupOf = (command: CommandDefinition): string => command.id.split('.')[0];
  const groups = new Map<string, CommandDefinition[]>();
  for (const command of COMMANDS) {
    const key = groupOf(command);
    groups.set(key, [...(groups.get(key) || []), command]);
  }
  return Array.from(groups.entries()).map(([group, commands]) => ({
    group,
    commands: commands.map((command) => ({
      id: command.id,
      title: command.title,
      description: command.description,
      examples: command.examples,
      universal: command.universal === true,
    })),
  }));
}
