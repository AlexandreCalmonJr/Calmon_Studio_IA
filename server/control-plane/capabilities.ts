/**
 * Manifest declarativo de capacidades do Studio + Assistente.
 *
 * Cada capacidade tem id canônico, schema de entrada, risco, escopo, política
 * de aprovação e handler. É a única fonte para: voz, help, UI, MCP e agentes.
 *
 * O registro e as definições por domínio ficam em `capabilityRegistry.ts` e
 * `capabilities/`; este arquivo preserva a API pública histórica.
 */
export {
  capabilityManifest,
  getCapability,
  listCapabilities,
  registerCapability,
} from './capabilityRegistry.ts';

// Importa as definições por domínio. A ordem preserva o manifesto e os testes.
import './capabilities/navigation.ts';
import './capabilities/creative.ts';
import './capabilities/design.ts';
import './capabilities/appBuilder.ts';
import './capabilities/backendQa.ts';
import './capabilities/agents.ts';
import './capabilities/workflows.ts';
import './capabilities/knowledge.ts';
import './capabilities/mediaVoice.ts';
import './capabilities/system.ts';
import './capabilities/governance.ts';
import './capabilities/liveMemory.ts';
