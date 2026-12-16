import React, { useState } from 'react';
import { Shield } from 'lucide-react';
import { ContainmentAuditSection } from './ContainmentAuditSection';
import { DevSecOpsSection } from './DevSecOpsSection';
import { SentinelSocSection } from './SentinelSocSection';
import { PermissionsMatrixSection } from './PermissionsMatrixSection';
import { Segmented } from '../../components/ui';
import { Page, PageHeader, Toolbar } from '../../components/ui/layout';
import styles from './SecurityCenterView.module.css';

interface SecurityCenterViewProps {
  onRefresh: () => void;
  canManageNetworkIsolation?: boolean;
}

type SecurityTab = 'sentinel' | 'permissions' | 'containment' | 'devsecops';

const SECURITY_TABS: Array<{ id: SecurityTab; label: string }> = [
  { id: 'sentinel', label: 'Sentinela & Incidentes' },
  { id: 'permissions', label: 'Matriz de Permissões' },
  { id: 'containment', label: 'Contenção & Auditoria' },
  { id: 'devsecops', label: 'DevSecOps & CVEs' },
];

export const SecurityCenterView: React.FC<SecurityCenterViewProps> = ({
  onRefresh,
  canManageNetworkIsolation = false,
}) => {
  const [activeTab, setActiveTab] = useState<SecurityTab>('sentinel');
  const activeLabel = SECURITY_TABS.find((tab) => tab.id === activeTab)?.label ?? '';

  return (
    <Page className={styles.view}>
      <PageHeader
        icon={<Shield size={18} aria-hidden="true" />}
        title="Sentinela & Segurança"
        subtitle="SOC pessoal com Kira Sentinela, Vault Lock, Escudo PII, matriz granular de permissões por pasta, contenção e auditoria."
      />

      <Toolbar label="Módulos de segurança">
        <Segmented
          options={SECURITY_TABS}
          value={activeTab}
          onChange={setActiveTab}
          aria-label="Módulos de segurança"
        />
      </Toolbar>

      <div className={styles.tabPanel} role="tabpanel" aria-label={activeLabel}>
        {activeTab === 'sentinel' && (
          <SentinelSocSection
            onRefresh={onRefresh}
            canManageNetworkIsolation={canManageNetworkIsolation}
          />
        )}
        {activeTab === 'permissions' && <PermissionsMatrixSection />}
        {activeTab === 'containment' && <ContainmentAuditSection onRefresh={onRefresh} />}
        {activeTab === 'devsecops' && <DevSecOpsSection />}
      </div>
    </Page>
  );
};
