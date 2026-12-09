import React, { useState } from 'react';
import { Radar } from 'lucide-react';
import { PageHeader } from '../../shared/layout/PageHeader';
import { OpsOverviewPanel } from './OpsOverviewPanel';
import { OpsCommandsPanel } from './OpsCommandsPanel';
import { OpsLiveSessionsPanel } from './OpsLiveSessionsPanel';
import { OpsProactivityPanel } from './OpsProactivityPanel';
import { OpsMemoryPanel } from './OpsMemoryPanel';
import { OpsAutomationsPanel } from './OpsAutomationsPanel';
import { OpsPlaybooksPanel } from './OpsPlaybooksPanel';
import { OpsOfflineDomainsPanel } from './OpsOfflineDomainsPanel';
import { OpsConnectorsPanel } from './OpsConnectorsPanel';
import { OpsSystemToolsPanel } from './OpsSystemToolsPanel';
import { OpsGovernancePanel } from './OpsGovernancePanel';

type OpsTab =
  | 'overview'
  | 'commands'
  | 'sessions'
  | 'proactivity'
  | 'memory'
  | 'automations'
  | 'playbooks'
  | 'domains'
  | 'connectors'
  | 'system'
  | 'governance';

const TABS: Array<{ id: OpsTab; label: string }> = [
  { id: 'overview', label: 'Visão geral' },
  { id: 'commands', label: 'Comandos' },
  { id: 'sessions', label: 'Sessões ao vivo' },
  { id: 'proactivity', label: 'Proatividade' },
  { id: 'memory', label: 'Memória & Contexto' },
  { id: 'automations', label: 'Automações' },
  { id: 'playbooks', label: 'Playbooks' },
  { id: 'domains', label: 'Offline & Domínios' },
  { id: 'connectors', label: 'Conectores & Voz' },
  { id: 'system', label: 'Ferramentas de sistema' },
  { id: 'governance', label: 'Governança & MCP' },
];

export const OpsCenterView: React.FC = () => {
  const [tab, setTab] = useState<OpsTab>('overview');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <PageHeader
        variant="flat"
        icon={<Radar size={16} />}
        title="Central de Operações"
        subtitle="Control Plane, automações, memória, proatividade, domínios e ferramentas operacionais em um só lugar."
        meta={['Control Plane', 'Automações', 'Offline', 'Conectores']}
      />

      <div
        className="calmon-segmented"
        role="tablist"
        aria-label="Seções da Central de Operações"
        style={{ flexWrap: 'wrap' }}
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`calmon-segmented-btn ${tab === item.id ? 'is-active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && <OpsOverviewPanel />}
      {tab === 'commands' && <OpsCommandsPanel />}
      {tab === 'sessions' && <OpsLiveSessionsPanel />}
      {tab === 'proactivity' && <OpsProactivityPanel />}
      {tab === 'memory' && <OpsMemoryPanel />}
      {tab === 'automations' && <OpsAutomationsPanel />}
      {tab === 'playbooks' && <OpsPlaybooksPanel />}
      {tab === 'domains' && <OpsOfflineDomainsPanel />}
      {tab === 'connectors' && <OpsConnectorsPanel />}
      {tab === 'system' && <OpsSystemToolsPanel />}
      {tab === 'governance' && <OpsGovernancePanel />}
    </div>
  );
};
