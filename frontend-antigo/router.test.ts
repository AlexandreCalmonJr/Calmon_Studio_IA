import test from 'node:test';
import assert from 'node:assert/strict';
import { isKnownTab, isSubRoutePath, pathForTab, tabFromLocation, TAB_PATHS, updateDocumentTitle } from './router';
import { NAV_MODULES_CATALOG } from './services/system/navigationShell';

test('all domain tabs round-trip between tab id and canonical URL path', () => {
  for (const [tab, expectedPath] of Object.entries(TAB_PATHS)) {
    assert.equal(isKnownTab(tab), true, `Expected ${tab} to be known`);
    assert.equal(pathForTab(tab), expectedPath);
    assert.equal(tabFromLocation(expectedPath), tab);
  }
});

test('legacy query parameters and path aliases resolve to expected domain tabs', () => {
  assert.equal(tabFromLocation('/', ''), 'overview');
  assert.equal(tabFromLocation('/apps/dashboard', ''), 'overview');
  assert.equal(tabFromLocation('/', '?tab=coding'), 'coding');
  assert.equal(tabFromLocation('/', '?tab=settings'), 'settings');
  assert.equal(tabFromLocation('/code'), 'coding');
  assert.equal(tabFromLocation('/help'), 'learning');
  assert.equal(tabFromLocation('/config'), 'settings');
  assert.equal(tabFromLocation('/marketplace'), 'store');
  assert.equal(tabFromLocation('/vault'), 'knowledge');
});

test('unknown paths and tabs return not_found and /404', () => {
  assert.equal(isKnownTab('nonexistent'), false);
  assert.equal(pathForTab('nonexistent'), '/404');
  assert.equal(tabFromLocation('/does-not-exist'), 'not_found');
  assert.equal(tabFromLocation('/', '?tab=invalid_tab'), 'not_found');
});


test('document titles consistently use Calmon Studio branding', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDocument = { title: '' };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: mockDocument,
  });

  try {
    updateDocumentTitle('overview', 'Visão Geral');
    assert.equal(mockDocument.title, 'Visão Geral • Calmon Studio');
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'document', original);
    } else {
      Reflect.deleteProperty(globalThis, 'document');
    }
  }
});


test('new aggregator routes keep stable ids and legacy aliases', () => {
  assert.equal(tabFromLocation('/monitoring'), 'monitoring');
  assert.equal(tabFromLocation('/monitoramento'), 'monitoring');
  assert.equal(tabFromLocation('/services'), 'services');
  assert.equal(tabFromLocation('/servicos'), 'services');
  assert.equal(tabFromLocation('/settings/storage'), 'storage');
  assert.equal(tabFromLocation('/settings/about'), 'about');
  // Rotas antigas continuam resolvendo para as páginas originais (alias).
  assert.equal(tabFromLocation('/usage'), 'usage');
  assert.equal(tabFromLocation('/logs'), 'server_logs');
  assert.equal(tabFromLocation('/brain-server'), 'brain_server');
  assert.equal(tabFromLocation('/settings'), 'settings');
  // Sub-rota do terminal dentro da aba coding (deep link, sem tab novo).
  assert.equal(tabFromLocation('/coding/terminal'), 'coding');
  assert.equal(isSubRoutePath('/coding/terminal'), true);
  assert.equal(isSubRoutePath('/coding'), false);
  assert.equal(pathForTab('monitoring'), '/monitoring');
  assert.equal(pathForTab('services'), '/services');
  assert.equal(pathForTab('storage'), '/settings/storage');
  assert.equal(pathForTab('about'), '/settings/about');
});

test('every canonical route is discoverable or has an explicit direct-entry reason', () => {
  const directEntryTabs = new Set([
    'assistant',
    'mobile_companion',
  ]);
  const catalogIds = new Set(NAV_MODULES_CATALOG.map((item) => item.id));
  const missingRoutes = Object.keys(TAB_PATHS).filter(
    (tab) => !catalogIds.has(tab) && !directEntryTabs.has(tab)
  );
  const staleCatalogItems = NAV_MODULES_CATALOG
    .map((item) => item.id)
    .filter((tab) => !Object.prototype.hasOwnProperty.call(TAB_PATHS, tab));

  assert.deepEqual(missingRoutes, []);
  assert.deepEqual(staleCatalogItems, []);
});
