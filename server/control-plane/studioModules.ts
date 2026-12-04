/**
 * Catálogo de módulos do Studio seguro para o servidor.
 *
 * Espelha `src/services/system/navigationShell.ts` sem importar código de DOM.
 * A lista é validada em teste para não divergir do catálogo do cliente.
 */
export interface StudioModuleRef {
  id: string;
  label: string;
  groupId: string;
}

export const STUDIO_MODULES: StudioModuleRef[] = [
  { id: 'overview', label: 'Visão Geral', groupId: 'principal' },
  { id: 'chat', label: 'Chat e Conversas', groupId: 'principal' },
  { id: 'creative_studio', label: 'Estúdio Criativo', groupId: 'principal' },
  { id: 'office', label: 'Escritório Isométrico', groupId: 'principal' },
  { id: 'tasks', label: 'Tarefas', groupId: 'principal' },
  { id: 'workflows', label: 'Monitor de Fluxos', groupId: 'principal' },
  { id: 'agents', label: 'Central de Agentes', groupId: 'intelligence' },
  { id: 'models', label: 'Modelos & Hardware', groupId: 'intelligence' },
  { id: 'knowledge', label: 'Habilidades & Conhecimentos', groupId: 'intelligence' },
  { id: 'skills', label: 'Catálogo de Habilidades', groupId: 'intelligence' },
  { id: 'studios_hub', label: 'Hub de Estúdios', groupId: 'engineering' },
  { id: 'workspace', label: 'Projetos', groupId: 'engineering' },
  { id: 'coding', label: 'IDE & Código', groupId: 'engineering' },
  { id: 'architecture', label: 'Agente de Arquitetura', groupId: 'engineering' },
  { id: 'app_builder', label: 'Construtor de Apps', groupId: 'engineering' },
  { id: 'github_import', label: 'Importar GitHub', groupId: 'engineering' },
  { id: 'android_app', label: 'App Mobile Android', groupId: 'engineering' },
  { id: 'brain_server', label: 'Cérebros & Servidor', groupId: 'engineering' },
  { id: 'companion', label: 'Voz & Companion', groupId: 'engineering' },
  { id: 'advisor', label: 'Diagnóstico de Hardware', groupId: 'engineering' },
  { id: 'security', label: 'Sentinela & Segurança', groupId: 'governance' },
  { id: 'approvals', label: 'Aprovações', groupId: 'governance' },
  { id: 'usage', label: 'Uso & Custos', groupId: 'governance' },
  { id: 'backend_studio', label: 'Backend Studio', groupId: 'governance' },
  { id: 'quality', label: 'Qualidade QA', groupId: 'governance' },
  { id: 'design', label: 'Design Studio', groupId: 'governance' },
  { id: 'executive_report', label: 'Relatório ROI', groupId: 'governance' },
  { id: 'server_logs', label: 'Logs do Servidor', groupId: 'governance' },
  { id: 'store', label: 'Loja Unificada', groupId: 'system' },
  { id: 'pack_studio', label: 'Estúdio de Pacotes', groupId: 'system' },
  { id: 'learning', label: 'Ajuda & Guias', groupId: 'system' },
  { id: 'settings', label: 'Configurações', groupId: 'system' },
];

export const VALID_STUDIO_MODULE_IDS = new Set(STUDIO_MODULES.map((module) => module.id));

export function getStudioModule(id: string): StudioModuleRef | null {
  return STUDIO_MODULES.find((module) => module.id === id) || null;
}
