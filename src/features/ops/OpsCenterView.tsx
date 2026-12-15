import React, { useState } from 'react';
import { Radar } from 'lucide-react';
import { Segmented } from '../../components/ui';
import { Page, PageHeader } from '../../components/ui/layout';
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
import styles from './OpsCenterView.module.css';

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
    <Page width="wide">
      <PageHeader
        icon={<Radar size={18} aria-hidden="true" />}
        title="Central de Operações"
        subtitle="Control Plane, automações, memória, proatividade, domínios e ferramentas operacionais em um só lugar."
        meta={['Control Plane', 'Automações', 'Offline', 'Conectores']}
      />

      <Segmented<OpsTab>
        options={TABS}
        value={tab}
        onChange={setTab}
        aria-label="Seções da Central de Operações"
        className={styles.tabs}
      />

      <div
        role="tabpanel"
        aria-label="Conteúdo da Central de Operações"
        className={styles.panel}
      >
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
    </Page>
  );
};
