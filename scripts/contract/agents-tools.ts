#!/usr/bin/env node
/**
 * Gera `src-rust/crates/calmon-api/src/routes/agents_tools.json` a partir do
 * `capabilityManifest()` (fonte única do Node) para o `GET /tools` do Axum.
 *
 * O manifesto é estático (registrado no boot pelos módulos de capacidades); o
 * contrato do domínio `agents` compara o JSON do Axum com o do Express e falha
 * em qualquer divergência. Rode: `npm run gen:agents-tools`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { capabilityManifest } from '../../server/control-plane/capabilities.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'src-rust', 'crates', 'calmon-api', 'src', 'routes', 'agents_tools.json');

const tools = capabilityManifest().map((capability) => ({
  id: capability.id,
  name: capability.title,
  category: capability.namespace,
  description: capability.description,
  risk: capability.risk,
  requires_approval: capability.requiresApproval,
  undoable: capability.undoable,
  input_schema: capability.inputSchema,
}));

fs.writeFileSync(OUT, `${JSON.stringify(tools, null, 2)}\n`);
console.log(`[agents-tools] ${tools.length} capacidades → ${path.relative(ROOT, OUT)}`);
