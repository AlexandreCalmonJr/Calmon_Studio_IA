/**
 * Mapa de onde cada integração vive no produto.
 * `surface`: novo frontend, app legado, ou ambos.
 */
export type IntegrationSurface = 'novo' | 'legado' | 'ambos';

export interface IntegrationEntry {
  id: string;
  name: string;
  category: string;
  location: string;
  surface: IntegrationSurface;
  note?: string;
}

export const INTEGRATIONS_CATALOG: readonly IntegrationEntry[] = [
  // Modelos & IA
  { id: 'ollama', name: 'Ollama', category: 'Modelos & IA', location: 'Hardware & Modelos', surface: 'ambos' },
  { id: 'lmstudio', name: 'LM Studio', category: 'Modelos & IA', location: 'Chaves & Provedores › Base URL', surface: 'novo' },
  { id: 'gemini', name: 'Gemini', category: 'Modelos & IA', location: 'Chave gerida no servidor (GEMINI_API_KEY)', surface: 'ambos' },
  { id: 'openai', name: 'OpenAI', category: 'Modelos & IA', location: 'Chaves & Provedores', surface: 'ambos' },
  { id: 'anthropic', name: 'Anthropic', category: 'Modelos & IA', location: 'Chaves & Provedores', surface: 'ambos' },
  { id: 'groq', name: 'Groq', category: 'Modelos & IA', location: 'Chaves & Provedores', surface: 'ambos' },
  { id: 'openrouter', name: 'OpenRouter', category: 'Modelos & IA', location: 'Chaves & Provedores', surface: 'ambos' },
  { id: 'nvidia-nim', name: 'NVIDIA NIM', category: 'Modelos & IA', location: 'Chaves & Provedores › NVIDIA NIM', surface: 'novo', note: 'Endpoints de inferência NVIDIA com catálogo de múltiplos modelos.' },
  { id: 'google-gemini-api', name: 'Google Gemini API', category: 'Modelos & IA', location: 'Chaves & Provedores › Google Gemini', surface: 'novo', note: 'Endpoint OpenAI-compatible e modelos Gemini elegíveis para a cota gratuita.' },
  { id: 'groq-cloud', name: 'Groq Cloud', category: 'Modelos & IA', location: 'Chaves & Provedores › Groq', surface: 'ambos', note: 'Inferência rápida com plano gratuito sujeito a limites por modelo.' },
  { id: 'openrouter-free', name: 'OpenRouter Free Models', category: 'Modelos & IA', location: 'Chaves & Provedores › OpenRouter', surface: 'ambos', note: 'Modelos identificados pelo sufixo :free, com limites de requisições.' },
  { id: 'cloudflare-workers-ai', name: 'Cloudflare Workers AI', category: 'Modelos & IA', location: 'Chaves & Provedores › Cloudflare', surface: 'novo', note: 'Cota diária em Neurons; exige Account ID na Base URL.' },
  { id: 'cohere-trial', name: 'Cohere Trial', category: 'Modelos & IA', location: 'Chaves & Provedores › Cohere', surface: 'novo', note: 'Chave de avaliação com limites e condições próprias.' },
  { id: 'sambanova-cloud', name: 'SambaNova Cloud', category: 'Modelos & IA', location: 'Chaves & Provedores › SambaNova', surface: 'novo', note: 'Gateway OpenAI-compatible; confirmar elegibilidade da cota na conta.' },
  { id: 'hetzner-inference', name: 'Hetzner Inference API', category: 'Modelos & IA', location: 'Chaves & Provedores › Hetzner', surface: 'novo', note: 'Endpoint experimental sem SLA; não recomendado como provedor de produção.' },
  { id: 'brave-search', name: 'Brave Search API', category: 'Pesquisa Web', location: 'Chaves & Provedores › Brave Search', surface: 'novo', note: 'Índice independente com pesquisa web e notícias; uso sujeito ao plano e créditos.' },
  { id: 'tavily-search', name: 'Tavily Search API', category: 'Pesquisa Web', location: 'Chaves & Provedores › Tavily', surface: 'novo', note: 'Busca para agentes; basic consome 1 crédito e advanced 2 créditos por consulta.' },
  { id: 'exa-search', name: 'Exa Search API', category: 'Pesquisa Web', location: 'Chaves & Provedores › Exa', surface: 'novo', note: 'Busca semântica e highlights para pesquisa e agentes.' },
  { id: 'custom-openai-compatible', name: 'APIs personalizadas OpenAI-compatible', category: 'Modelos & IA', location: 'Chaves & Provedores › Personalizado', surface: 'novo', note: 'Endpoints HTTPS próprios, Mistral, Cloudflare e gateways compatíveis.' },
  { id: 'xai', name: 'xAI', category: 'Modelos & IA', location: 'Chaves & Provedores', surface: 'ambos' },
  { id: 'deepseek', name: 'DeepSeek', category: 'Modelos & IA', location: 'Chaves & Provedores', surface: 'ambos' },
  { id: 'huggingface', name: 'Hugging Face', category: 'Modelos & IA', location: 'Chaves & Provedores › Hugging Face', surface: 'novo' },
  { id: 'huggingface-models', name: 'Hugging Face (download)', category: 'Modelos & IA', location: 'Hardware & Modelos › Disponíveis para baixar', surface: 'ambos' },
  { id: 'freeai', name: 'FreeAI', category: 'Modelos & IA', location: 'Chaves & Provedores › FreeAI', surface: 'novo', note: 'API gratuita compatível OpenAI (auto/coding:free, auto/chat:free, auto/reasoning:free).' },
  { id: 'free_ai', name: 'Free.ai', category: 'Modelos & IA', location: 'Chaves & Provedores › Free.ai', surface: 'novo', note: 'Chat, imagem, vídeo, voz, música e tradução com uma chave só; cota diária gratuita de 30.000 tokens.' },

  // Desenvolvimento
  { id: 'github-import', name: 'GitHub (importar repo)', category: 'Desenvolvimento', location: 'Git & Repositórios / Importar GitHub', surface: 'ambos' },
  { id: 'github-oauth', name: 'GitHub (OAuth)', category: 'Desenvolvimento', location: 'App principal › Integrações', surface: 'legado' },
  { id: 'mcp', name: 'Servidores MCP', category: 'Desenvolvimento', location: 'App principal › Cérebro & Servidor › MCP', surface: 'legado' },

  // Notificações
  { id: 'discord', name: 'Discord (webhook)', category: 'Notificações', location: 'Integrações › Webhooks', surface: 'ambos' },
  { id: 'telegram-bot', name: 'Telegram (bot)', category: 'Notificações', location: 'Integrações › Webhooks', surface: 'ambos' },

  // Dispositivos & voz
  { id: 'mobile', name: 'Mobile Companion', category: 'Dispositivos & Voz', location: 'Celular & Mobile (Settings) · rota /mobile-companion', surface: 'ambos' },
  { id: 'voice-live', name: 'Voz Live', category: 'Dispositivos & Voz', location: 'Modo Live (frontend novo)', surface: 'ambos' },

  // Apps legados até portar
  { id: 'google', name: 'Google', category: 'Apps', location: 'App principal › Integrações', surface: 'legado' },
  { id: 'whatsapp', name: 'WhatsApp Business', category: 'Apps', location: 'App principal › Integrações', surface: 'legado' },
  { id: 'music', name: 'Música (YouTube)', category: 'Apps', location: 'App principal › Integrações', surface: 'legado' },
] as const;

export const INTEGRATION_CATEGORIES: readonly string[] = [
  ...new Set(INTEGRATIONS_CATALOG.map((item) => item.category)),
];
