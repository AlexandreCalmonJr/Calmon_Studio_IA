#!/usr/bin/env node
/**
 * Gera `src-rust/crates/calmon-api/src/routes/control_plane_manifest.json` a
 * partir das fontes estáticas do Node (`capabilityManifest()`, `listCommands()`
 * e `commandHelp()`), para as leituras do domínio `control-plane` no Axum.
 *
 * O manifesto é estático (registrado no boot); o contrato do domínio compara o
 * JSON do Axum com o do Express e falha em qualquer divergência. Rode:
 * `npm run gen:control-plane-manifest`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { capabilityManifest } from '../../server/control-plane/capabilities.ts';
import { commandHelp, listCommands } from '../../server/control-plane/commandRegistry.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(
  ROOT,
  'src-rust',
  'crates',
  'calmon-api',
  'src',
  'routes',
  'control_plane_manifest.json'
);

const manifest = {
  capabilities: capabilityManifest(),
  commands: listCommands().map((command) => ({
    id: command.id,
    title: command.title,
    description: command.description,
    capabilityId: command.capabilityId,
    examples: command.examples,
    universal: command.universal === true,
  })),
  command_groups: commandHelp(),
};

fs.writeFileSync(OUT, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  `[control-plane-manifest] ${manifest.capabilities.length} capacidades, ` +
    `${manifest.commands.length} comandos, ${manifest.command_groups.length} grupos → ${path.relative(ROOT, OUT)}`
);
