import { useState } from 'react';
import { IntegrationMcpPage } from './IntegrationMcpPage';
import { StorePage } from './StorePage';
import { Tabs } from './ui';

type StoreView = 'loja' | 'integracao';

/**
 * Destino único de "Loja & Integrações": a Loja de plugins (conectores e
 * context sets) e a Central de Integrações & MCP (servidores MCP, cofre de
 * chaves e webhooks), sem duas entradas concorrentes na navegação.
 */
export function StoreIntegrationsPage() {
  const [view, setView] = useState<StoreView>('loja');
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-[#EAE6DF] bg-[#F7F5F0] px-7 py-2.5">
        <Tabs
          items={[
            { id: 'loja', label: 'Loja' },
            { id: 'integracao', label: 'Integrações & MCP' },
          ]}
          value={view}
          onChange={setView}
          label="Loja e integrações"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {view === 'loja' ? <StorePage /> : <IntegrationMcpPage />}
      </div>
    </div>
  );
}
