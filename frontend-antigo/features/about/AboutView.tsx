import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, ExternalLink, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import { Alert, Badge, Button, type BadgeTone } from '../../components/ui';
import {
  DataTable,
  Page,
  PageHeader,
  Section,
  type DataTableColumn,
} from '../../components/ui/layout';
import { clientPlatformLabel, formatUptime } from './platform';
import {
  fetchReleaseInfo,
  fetchRuntimeDetails,
  type ReleaseInfo,
  type RuntimeDetails,
} from './releaseApi';
import styles from './AboutView.module.css';

export interface AboutViewProps {
  onNavigate?: (tab: string) => void;
}

interface InfoRow {
  id: string;
  label: string;
  value: React.ReactNode;
}

const REPOSITORY_URL = 'https://github.com/AlexandreCalmonJr/Frontend_calmonHub';

const THIRD_PARTY_LICENSES = [
  { name: 'React / React DOM', license: 'MIT', url: 'https://react.dev' },
  { name: 'Vite', license: 'MIT', url: 'https://vite.dev' },
  { name: 'Express', license: 'MIT', url: 'https://expressjs.com' },
  { name: 'Electron', license: 'MIT', url: 'https://www.electronjs.org' },
  { name: 'Chromium (motor do Electron)', license: 'BSD-3-Clause', url: 'https://www.chromium.org' },
  { name: 'Node.js', license: 'MIT', url: 'https://nodejs.org' },
  { name: 'SQLite', license: 'Domínio público', url: 'https://sqlite.org' },
  { name: 'Python (sidecar)', license: 'PSF-2.0', url: 'https://www.python.org' },
  { name: 'Lucide', license: 'ISC', url: 'https://lucide.dev' },
  { name: 'Recharts', license: 'MIT', url: 'https://recharts.org' },
] as const;

const infoColumns: Array<DataTableColumn<InfoRow>> = [
  { key: 'label', header: 'Indicador', render: (row) => row.label },
  { key: 'value', header: 'Valor', align: 'end', render: (row) => row.value },
];

/**
 * Página Sobre: versão real do app, verificação de atualização existente,
 * plataforma/runtime e licenças/links.
 */
export const AboutView: React.FC<AboutViewProps> = ({ onNavigate }) => {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  const [runtime, setRuntime] = useState<RuntimeDetails | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setChecking(true);
    setError(null);
    const [releaseResult, runtimeResult] = await Promise.allSettled([
      fetchReleaseInfo(),
      fetchRuntimeDetails(),
    ]);
    if (releaseResult.status === 'fulfilled') {
      setRelease(releaseResult.value);
    } else {
      setError(
        releaseResult.reason instanceof Error
          ? releaseResult.reason.message
          : 'Falha ao verificar atualizações.',
      );
    }
    if (runtimeResult.status === 'fulfilled') {
      setRuntime(runtimeResult.value);
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const updateState: { label: string; tone: BadgeTone } = !release
    ? { label: 'Sem dados', tone: 'neutral' }
    : release.status === 'unavailable'
      ? { label: 'Verificação indisponível', tone: 'neutral' }
      : release.status === 'offline'
        ? { label: 'Sem conexão com o repositório', tone: 'warning' }
        : release.update_available
          ? { label: `Nova versão v${release.latest_version || ''}`, tone: 'warning' }
          : { label: 'Atualizado', tone: 'success' };

  const appRows: InfoRow[] = [
    { id: 'name', label: 'Aplicativo', value: 'Calmon Studio' },
    {
      id: 'version',
      label: 'Versão instalada',
      value: release?.current_version ? `v${release.current_version}` : '—',
    },
    {
      id: 'release',
      label: 'Release consultada',
      value: release?.release_name || release?.latest_version || '—',
    },
    {
      id: 'update',
      label: 'Estado da atualização',
      value: <Badge tone={updateState.tone}>{updateState.label}</Badge>,
    },
  ];

  const platformRows: InfoRow[] = [
    { id: 'client', label: 'Interface', value: clientPlatformLabel() },
    {
      id: 'server',
      label: 'Servidor',
      value: runtime ? `${runtime.platform || '—'} · ${runtime.arch || '—'}` : '—',
    },
    { id: 'node', label: 'Node.js', value: runtime?.node_version || '—' },
    { id: 'uptime', label: 'Uptime do servidor', value: formatUptime(runtime?.uptime_seconds) },
    {
      id: 'kill',
      label: 'Kill switch',
      value: runtime ? (runtime.kill_switch ? 'Acionado' : 'Inativo') : '—',
    },
    {
      id: 'network',
      label: 'Rede',
      value: runtime ? (runtime.network_isolated ? 'Isolada' : 'Normal') : '—',
    },
  ];

  return (
    <Page width="narrow">
      <PageHeader
        icon={<Info size={18} aria-hidden />}
        title="Sobre o Calmon Studio"
        subtitle="Versão, atualizações, plataforma de execução, licenças e links úteis."
        meta={[
          release?.current_version ? `v${release.current_version}` : 'versão não informada',
          clientPlatformLabel(),
          <Badge key="update" tone={updateState.tone}>
            {updateState.label}
          </Badge>,
        ]}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void check()}
            disabled={checking}
          >
            <RefreshCw size={13} className={checking ? 'spin' : ''} aria-hidden />
            <span>{checking ? 'Verificando…' : 'Verificar atualizações'}</span>
          </Button>
        }
      />

      {error && (
        <Alert tone="warning" title="Verificação de atualização indisponível">
          {error}
        </Alert>
      )}

      <Section
        panel
        title="Aplicação"
        subtitle="Identidade e versão reportadas por /api/v1/system/check-release."
      >
        <DataTable
          label="Informações do aplicativo"
          rows={appRows}
          columns={infoColumns}
          getRowKey={(row) => row.id}
        />
      </Section>

      <Section
        panel
        title="Atualizações"
        subtitle="Comparação com a release mais recente do repositório configurado."
      >
        {!release ? (
          <p role="status">Consultando releases…</p>
        ) : release.update_available ? (
          <Alert
            tone="info"
            title={`Nova versão v${release.latest_version} disponível`}
            actions={
              release.release_url ? (
                <a
                  className={styles.link}
                  href={release.release_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Abrir release
                </a>
              ) : undefined
            }
          >
            A versão instalada é v{release.current_version}. A atualização é aplicada pela
            distribuição do aplicativo.
          </Alert>
        ) : (
          <Alert
            tone={release.status === 'ok' ? 'success' : 'info'}
            title={
              release.status === 'ok'
                ? 'Você está na versão mais recente conhecida'
                : 'Não foi possível comparar com as releases agora'
            }
          >
            {release.status === 'offline'
              ? 'Sem conexão com o repositório; a versão exibida é a instalada localmente.'
              : release.status === 'unavailable'
                ? 'O repositório não devolveu uma release válida nesta consulta.'
                : `Versão instalada: v${release.current_version}.`}
          </Alert>
        )}
      </Section>

      <Section
        panel
        title="Plataforma & runtime"
        subtitle="Plataforma do cliente e detalhes reais do servidor local."
      >
        <DataTable
          label="Plataforma e runtime do Calmon Studio"
          rows={platformRows}
          columns={infoColumns}
          getRowKey={(row) => row.id}
        />
      </Section>

      <Section
        panel
        title="Links & licenças"
        subtitle="Recursos desta instalação e projetos de terceiros embarcados."
      >
        <div className={styles.linkGroups}>
          <div>
            <h3 className={styles.groupTitle}>Nesta instalação</h3>
            <div className="ds-inline">
              {onNavigate && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate('learning')}
                  >
                    <BookOpen size={13} aria-hidden />
                    <span>Central de Ajuda</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate('security')}
                  >
                    <ShieldCheck size={13} aria-hidden />
                    <span>Segurança & Privacidade</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onNavigate('server_logs')}
                  >
                    <span>Logs do servidor</span>
                  </Button>
                </>
              )}
            </div>
          </div>
          <div>
            <h3 className={styles.groupTitle}>Externos</h3>
            <ul className={styles.linkList}>
              <li>
                <a className={styles.link} href={REPOSITORY_URL} target="_blank" rel="noreferrer">
                  Repositório no GitHub
                  <ExternalLink size={12} aria-hidden />
                </a>
              </li>
              <li>
                <a
                  className={styles.link}
                  href={release?.release_url || `${REPOSITORY_URL}/releases`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Releases
                  <ExternalLink size={12} aria-hidden />
                </a>
              </li>
            </ul>
          </div>
        </div>

        <h3 className={styles.groupTitle}>Licenças de terceiros</h3>
        <p className="ds-muted">
          O aplicativo mantém a licença da distribuição; cada dependência preserva a própria
          licença. A distribuição desktop inclui os avisos do Electron/Chromium.
        </p>
        <ul className={styles.licenseList}>
          {THIRD_PARTY_LICENSES.map((item) => (
            <li key={item.name} className={styles.licenseItem}>
              <a className={styles.link} href={item.url} target="_blank" rel="noreferrer">
                {item.name}
              </a>
              <Badge tone="neutral">{item.license}</Badge>
            </li>
          ))}
        </ul>
      </Section>
    </Page>
  );
};
