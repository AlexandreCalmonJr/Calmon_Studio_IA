/**
 * Dump determinístico do catálogo de pacotes para o lado Rust.
 *
 * `src/services/store/modulePackEngine.ts` é a fonte da verdade do catálogo
 * (dados estáticos). O Axum precisa dos mesmos valores para montar o payload
 * de `packsRouter.ts` sem duplicar regra de negócio. Este script imprime o JSON
 * exato embutido em `src-rust/crates/calmon-storage/src/packs_catalog.json`;
 * o contrato `contract:axum:packs` roda o script e falha se os dois divergirem.
 *
 * Uso: `npx tsx scripts/contract/packs-catalog.ts` (ou via `packs-catalog.mjs`).
 */
import {
  ALL_MODULAR_TABS_CATALOG,
  CORE_ALWAYS_VISIBLE_TABS,
  DEFAULT_PREINSTALLED_PACK_IDS,
  MODULE_PACK_CATALOG,
  MODULE_PACK_CATEGORY_LABELS,
  MODULAR_TAB_LABEL_MAP,
} from '../../frontend-antigo/services/store/modulePackEngine.ts';
import fs from 'node:fs';

const payload = `${JSON.stringify(
  {
    catalog: MODULE_PACK_CATALOG,
    core_always_visible_tabs: CORE_ALWAYS_VISIBLE_TABS,
    all_modular_tabs: ALL_MODULAR_TABS_CATALOG,
    modular_tab_label_map: MODULAR_TAB_LABEL_MAP,
    category_labels: MODULE_PACK_CATEGORY_LABELS,
    default_preinstalled_pack_ids: DEFAULT_PREINSTALLED_PACK_IDS,
  },
  null,
  2
)}\n`;

// Com um caminho, grava UTF-8 direto (o redirect do PowerShell corromperia
// acentos); sem caminho, imprime para o drift-check do contrato.
const target = process.argv[2];
if (target) {
  fs.writeFileSync(target, payload, 'utf8');
} else {
  process.stdout.write(payload);
}
