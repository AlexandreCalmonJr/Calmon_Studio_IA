/**
 * Dump determinístico dos playbooks do Maestro para o lado Rust.
 *
 * `server/maestro/maestroEngine.ts` é a fonte da verdade de
 * `ENRICHED_AGENT_PLAYBOOKS` (dados estáticos). O Axum precisa dos mesmos
 * valores para servir `GET /maestro/playbooks` sem duplicar regra de negócio.
 * Este script imprime o JSON exato embutido em
 * `src-rust/crates/calmon-storage/src/maestro_playbooks.json`; o contrato
 * `contract:axum:maestro` roda o script e falha se os dois divergirem.
 *
 * Uso: `npx tsx scripts/contract/maestro-playbooks.ts [arquivo]`.
 */
import fs from 'node:fs';

import { ENRICHED_AGENT_PLAYBOOKS } from '../../server/maestro/maestroEngine.ts';

const payload = `${JSON.stringify(ENRICHED_AGENT_PLAYBOOKS, null, 2)}\n`;

// Com um caminho, grava UTF-8 direto (o redirect do PowerShell corromperia
// acentos); sem caminho, imprime para o drift-check do contrato.
const target = process.argv[2];
if (target) {
  fs.writeFileSync(target, payload, 'utf8');
} else {
  process.stdout.write(payload);
}
