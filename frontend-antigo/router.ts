/**
 * Roteamento SPA baseado na History API.
 *
 * Mantém URLs profundas (`/coding`, `/agents`...), botões voltar/avançar e a
 * compatibilidade com o formato legado `?tab=...`. Sem dependências externas.
 */

export const TAB_PATHS: Record<string, string> = {
  assistant: '/assistente',
  mobile_companion: '/mobile-companion',
  chat: '/ai-studio',
  office: '/office',
  coding: '/coding',
  overview: '/overview',
  workspace: '/projects',
  tasks: '/tasks',
  agents: '/agents',
  skills: '/skills',
  knowledge: '/knowledge',
  models: '/models',
  approvals: '/approvals',
  security: '/security',
  advisor: '/advisor',
  server_logs: '/logs',
  workflows: '/workflows',
  usage: '/usage',
  store: '/store',
  backend_studio: '/backend-studio',
  quality: '/quality',
  design: '/design',
  executive_report: '/executive-report',
  learning: '/learning',
  settings: '/settings',
  companion: '/companion',
  remote: '/remote',
  creative_studio: '/creative-studio',
  app_builder: '/app-builder',
  github_import: '/github-import',
  android_app: '/android-app',
  brain_server: '/brain-server',
  architecture: '/architecture',
  pack_studio: '/pack-studio',
  studios_hub: '/studios',
  ops: '/operacoes',
  monitoring: '/monitoring',
  services: '/services',
  storage: '/settings/storage',
  about: '/settings/about',
  files: '/files',
  git: '/git',
  executions: '/executions',
};

const PATH_TABS: Record<string, string> = {
  '': 'overview',
  assistente: 'assistant',
  assistant: 'assistant',
  'mobile-companion': 'mobile_companion',
  mobile_companion: 'mobile_companion',
  chat: 'chat',
  'ai-studio': 'chat',
  ai_studio: 'chat',
  office: 'office',
  habbo: 'office',
  studio: 'chat',
  coding: 'coding',
  code: 'coding',
  'coding/terminal': 'coding',
  overview: 'overview',
  workspace: 'workspace',
  projects: 'workspace',
  projetos: 'workspace',
  tasks: 'tasks',
  agents: 'agents',
  skills: 'skills',
  knowledge: 'knowledge',
  vault: 'knowledge',
  models: 'models',
  approvals: 'approvals',
  security: 'security',
  advisor: 'advisor',
  hardware: 'advisor',
  logs: 'server_logs',
  'server-logs': 'server_logs',
  workflows: 'workflows',
  workflow: 'workflows',
  canvas: 'workflows',
  usage: 'usage',
  costs: 'usage',
  store: 'store',
  marketplace: 'store',
  'backend-studio': 'backend_studio',
  backend_studio: 'backend_studio',
  mock: 'backend_studio',
  quality: 'quality',
  qa: 'quality',
  design: 'design',
  'executive-report': 'executive_report',
  executive_report: 'executive_report',
  learning: 'learning',
  help: 'learning',
  remote: 'remote',
  'remote-control': 'remote',
  intelligence: 'executive_report',
  settings: 'settings',
  profile: 'settings',
  config: 'settings',
  companion: 'companion',
  voice: 'companion',
  pwa: 'companion',
  'creative-studio': 'creative_studio',
  creative_studio: 'creative_studio',
  planilhas: 'creative_studio',
  excel: 'creative_studio',
  midia: 'creative_studio',
  media: 'creative_studio',
  'app-builder': 'app_builder',
  app_builder: 'app_builder',
  construtor: 'app_builder',
  apps: 'app_builder',
  'github-import': 'github_import',
  github_import: 'github_import',
  github: 'github_import',
  'android-app': 'android_app',
  android_app: 'android_app',
  android: 'android_app',
  mobile: 'android_app',
  'brain-server': 'brain_server',
  brain_server: 'brain_server',
  cerebros: 'brain_server',
  brains: 'brain_server',
  docker: 'brain_server',
  servidor: 'brain_server',
  architecture: 'architecture',
  arquitetura: 'architecture',
  arquiteto: 'architecture',
  'pack-studio': 'pack_studio',
  pack_studio: 'pack_studio',
  'studio-pacotes': 'pack_studio',
  'pacotes-admin': 'pack_studio',
  studios: 'studios_hub',
  'hub-estudios': 'studios_hub',
  studios_hub: 'studios_hub',
  operacoes: 'ops',
  'central-operacoes': 'ops',
  ops: 'ops',
  monitoring: 'monitoring',
  monitoramento: 'monitoring',
  services: 'services',
  servicos: 'services',
  storage: 'storage',
  armazenamento: 'storage',
  'settings/storage': 'storage',
  about: 'about',
  sobre: 'about',
  'settings/about': 'about',
  files: 'files',
  arquivos: 'files',
  git: 'git',
  repositorios: 'git',
  'git-repositories': 'git',
  executions: 'executions',
  execucoes: 'executions',
  'execution-history': 'executions',
};

export const KNOWN_TABS = new Set(Object.keys(TAB_PATHS));

/**
 * Sub-rotas canônicas dentro de um tab: são deep links válidos e o App não
 * deve normalizá-las para o path do tab no mount.
 */
export const SUB_ROUTE_PATHS: readonly string[] = [`${TAB_PATHS.coding}/terminal`];

export function isSubRoutePath(pathname: string): boolean {
  return SUB_ROUTE_PATHS.includes(pathname.replace(/\/+$/, ''));
}

export function isKnownTab(tab: string): boolean {
  return KNOWN_TABS.has(tab);
}

export function tabFromLocation(pathname: string, search = ''): string {
  const params = new URLSearchParams(search);
  const tabParam = params.get('tab');
  if (tabParam) {
    return KNOWN_TABS.has(tabParam) ? tabParam : 'not_found';
  }

  const path = pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (path === 'apps/dashboard') {
    return 'overview';
  }
  return PATH_TABS[path] || 'not_found';
}

export function pathForTab(tab: string): string {
  return TAB_PATHS[tab] || '/404';
}

export function updateDocumentTitle(tab: string, title: string): void {
  if (typeof document !== 'undefined') {
    document.title = `${title} • Calmon Studio`;
  }
  void tab;
}
