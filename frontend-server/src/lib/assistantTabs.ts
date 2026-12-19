/**
 * Tradução das abas devolvidas pelo assistente (`reply.action.tab`) para a
 * navegação do frontend novo.
 *
 * O backend fala o contrato do app antigo (`chat`, `workspace`, `models`…);
 * aqui cada id vira uma `NavSectionId` do sidebar novo. Desconhecido → null,
 * e o Modo Live simplesmente ignora a ação (a resposta em texto continua).
 */
import type { NavSectionId } from '../components/SidebarNav';

const ASSISTANT_TAB_MAP: Record<string, NavSectionId> = {
  // IA & conversa
  chat: 'ai-studio',
  assistant: 'modo-live',
  companion: 'modo-live',
  studios_hub: 'ai-studio',
  prompts: 'biblioteca-prompts',
  compare: 'modo-comparar',
  artifacts: 'workspace-artefatos',

  // Trabalho
  overview: 'visao-geral',
  workspace: 'projetos',
  tasks: 'tarefas',
  approvals: 'approvals',
  workflows: 'fluxos',

  // Inteligência
  agents: 'agentes',
  skills: 'skills',
  knowledge: 'conhecimento',
  store: 'loja-unificada',

  // Estúdios
  office: 'office',
  creative_studio: 'estudio-midias',
  media_studio: 'estudio-midias',
  video_studio: 'estudio-video',
  presentation_studio: 'estudio-apresentacoes',
  voice_studio: 'estudio-voz-audio',
  pack_studio: 'estudio-pacotes',

  // Desenvolvimento
  app_builder: 'app-builder',
  backend_studio: 'backend-studio',
  git: 'git-repositorios',
  github_import: 'git-repositorios',
  files: 'files',
  coding: 'files',

  // Sistema & configuração
  settings: 'configuracoes',
  models: 'configuracoes',
  advisor: 'configuracoes',
  security: 'configuracoes',
  server_logs: 'configuracoes',
  storage: 'configuracoes',
  about: 'configuracoes',
  brain_server: 'configuracoes',
  mobile_companion: 'configuracoes',
  remote: 'configuracoes',
  android_app: 'configuracoes',
  learning: 'ajuda-guias',

  // Agregadores sem página própria no novo frontend
  monitoring: 'visao-geral',
  executions: 'visao-geral',
  usage: 'visao-geral',
  ops: 'fluxos',
};

export function resolveAssistantTab(tab: string): NavSectionId | null {
  const key = String(tab || '')
    .trim()
    .toLowerCase();
  return ASSISTANT_TAB_MAP[key] ?? null;
}
