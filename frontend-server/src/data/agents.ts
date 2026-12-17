export interface AgentItem {
  id: string;
  name: string;
  role: string;
  badge: string;
  isCreated?: boolean;
}

export interface SuggestionCardItem {
  id: string;
  title: string;
  description: string;
  icon: 'compass' | 'shield' | 'code' | 'users';
  prompt: string;
}

export const MY_AGENTS: AgentItem[] = [
  { id: 'orion-infra', name: 'Orion', role: 'Especialista em Infra & Cérebro Local', badge: 'Criado', isCreated: true },
  { id: 'sentinela', name: 'Sentinela', role: 'Analista AppSec & Guardrails', badge: 'Criado', isCreated: true },
  { id: 'vetor', name: 'Vetor', role: 'Arquiteto de Sistemas', badge: 'Criado', isCreated: true },
  { id: 'dante-fs', name: 'Dante', role: 'Engenheiro Full-Stack', badge: 'Criado', isCreated: true },
  { id: 'maya', name: 'Maya', role: 'Diretora Criativa & Documentos', badge: 'Criado', isCreated: true },
  { id: 'kira', name: 'Kira', role: 'Sentinela de Segurança', badge: '@kira' },
  { id: 'clara', name: 'Clara', role: 'Professora de Inglês', badge: '@clara' },
  { id: 'atlas', name: 'Atlas', role: 'Pesquisador Web & Relatórios', badge: '@atlas' },
  { id: 'vega', name: 'Vega', role: 'Designer Visual & Imagens', badge: '@vega' },
  { id: 'orion-sw', name: 'Orion', role: 'Arquiteto de Software', badge: '@orion' },
  { id: 'newton', name: 'Newton', role: 'Tutor de Matemática', badge: '@newton' },
  { id: 'dante-ppt', name: 'Dante', role: 'Criador de PowerPoint', badge: '@dante' },
  { id: 'sofia', name: 'Sofia', role: 'Estrategista de Produto', badge: '@sofia' },
  { id: 'luna', name: 'Luna', role: 'Redatora & Copywriter', badge: '@luna' },
  { id: 'kael', name: 'Kael', role: 'Engenheiro de Dados & SQL', badge: '@kael' },
  { id: 'iris', name: 'Iris', role: 'Pesquisadora UX & Interfaces', badge: '@iris' },
  { id: 'theo', name: 'Theo', role: 'Especialista DevOps & Cloud', badge: '@theo' },
  { id: 'nina', name: 'Nina', role: 'Analista Financeira', badge: '@nina' },
  { id: 'rafael', name: 'Rafael', role: 'Revisor Jurídico & Compliance', badge: '@rafael' },
  { id: 'helena', name: 'Helena', role: 'Gestora de Projetos Ágeis', badge: '@helena' },
  { id: 'lucas', name: 'Lucas', role: 'Engenheiro de QA & Testes', badge: '@lucas' },
];

export const SUGGESTION_CARDS: SuggestionCardItem[] = [
  {
    id: 'clara-english',
    title: 'Praticar inglês com a Clara',
    description: 'Chame um especialista pelo nome próprio com foco estrito no idioma.',
    icon: 'compass',
    prompt: '@clara Vamos praticar conversação em inglês focada em reuniões técnicas.',
  },
  {
    id: 'multi-kira-dante',
    title: 'Multi-agentes: Kira + Dante',
    description: 'Acione dois especialistas pelo nome para auditar segurança e gerar slides .PPTX.',
    icon: 'shield',
    prompt: '@kira @dante Auditem os riscos de segurança da arquitetura e preparem uma apresentação executiva em .PPTX.',
  },
  {
    id: 'deep-research-atlas',
    title: 'Deep Research com Atlas',
    description: 'Pesquisa profunda em múltiplas fontes com relatório técnico pronto para PDF.',
    icon: 'code',
    prompt: '@atlas Faça uma pesquisa aprofundada sobre arquiteturas local-first e gere um relatório técnico estruturado.',
  },
  {
    id: 'roundtable',
    title: 'Mesa redonda de agentes',
    description: 'Compare pontos de vista entre arquitetura, segurança e qualidade.',
    icon: 'users',
    prompt: '@orion @kira @lucas Vamos fazer uma mesa redonda comparando arquitetura, segurança e qualidade do sistema.',
  },
];

export const QUICK_COMMANDS = [
  { cmd: '/resumir', desc: 'Resumo executivo do contexto atual' },
  { cmd: '/auditar', desc: 'Auditoria técnica e de segurança' },
  { cmd: '/plano', desc: 'Estruturar plano de execução em etapas' },
  { cmd: '/comparar', desc: 'Comparar abordagens lado a lado' },
];
