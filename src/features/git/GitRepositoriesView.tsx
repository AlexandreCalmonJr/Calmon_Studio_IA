import React, { useCallback, useEffect, useState } from 'react';
import { GitBranch, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Select } from '../../components/ui';
import {
  DataTable,
  Page,
  PageHeader,
  Section,
  Toolbar,
  type DataTableColumn,
} from '../../components/ui/layout';
import { fetchGitHistory, fetchWorkspaceProjects } from '../../api';
import styles from './GitRepositoriesView.module.css';

export interface GitRepositoriesViewProps {
  onNavigate?: (tab: string) => void;
}

interface ProjectSummary {
  id: string;
  name?: string;
}

interface GitCommit {
  hash: string;
  message: string;
  author?: string;
  date?: string;
}

const formatDate = (value?: string): string => {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toISOString().slice(0, 16).replace('T', ' ');
};

const columns: Array<DataTableColumn<GitCommit>> = [
  {
    key: 'hash',
    header: 'Commit',
    render: (commit) => <code>{commit.hash}</code>,
  },
  { key: 'message', header: 'Mensagem', render: (commit) => commit.message },
  { key: 'author', header: 'Autor', render: (commit) => commit.author || '—' },
  { key: 'date', header: 'Data', align: 'end', render: (commit) => formatDate(commit.date) },
];

const destinations = [
  {
    tab: 'github_import',
    title: 'Importar do GitHub',
    description: 'Leia um repositório remoto e incorpore como agente, skill ou base RAG.',
  },
  {
    tab: 'coding',
    title: 'Checkpoints do Coding',
    description: 'Diff visual, restauração em 1 clique e terminal do agente por projeto.',
  },
  {
    tab: 'workspace',
    title: 'Projetos do Workspace',
    description: 'Pastas locais conectadas ao contexto do chat e à memória do projeto.',
  },
] as const;

/**
 * Agregador de Git & Repositórios: histórico Git real por projeto
 * (`/workspace/projects/:id/git-history`) e atalhos para as superfícies que
 * já cuidam de importação, checkpoints e projetos.
 */
export const GitRepositoriesView: React.FC<GitRepositoriesViewProps> = ({ onNavigate }) => {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectId, setProjectId] = useState('');
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchWorkspaceProjects()
      .then((list: ProjectSummary[]) => {
        if (cancelled) return;
        setProjects(list);
        setProjectId((current) => current || list[0]?.id || '');
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Falha ao carregar projetos.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadHistory = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      setCommits((await fetchGitHistory(projectId)) as GitCommit[]);
    } catch (err) {
      setCommits([]);
      setError(err instanceof Error ? err.message : 'Falha ao carregar o histórico Git.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <Page width="wide" className={styles.page}>
      <PageHeader
        icon={<GitBranch size={18} aria-hidden />}
        title="Git & Repositórios"
        subtitle="Histórico Git por projeto e as superfícies de importação, checkpoints e pastas locais."
        meta={[<Badge key="commits" tone="neutral">{`${commits.length} commit(s)`}</Badge>]}
        actions={
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadHistory()}>
            <RefreshCw size={14} aria-hidden /> Atualizar
          </Button>
        }
      />

      {error ? (
        <Alert tone="danger" title="Falha ao carregar o histórico">
          {error}
        </Alert>
      ) : null}

      <Section
        panel
        title="Histórico do projeto"
        subtitle="Commits e checkpoints devolvidos pelo backend para o projeto selecionado."
      >
        <Toolbar label="Seleção de projeto">
          <Select
            label="Projeto"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            disabled={projects.length === 0}
            options={projects.map((item) => ({ value: item.id, label: item.name || item.id }))}
          />
        </Toolbar>
        <DataTable
          label="Histórico Git do projeto"
          rows={commits}
          columns={columns}
          getRowKey={(commit) => commit.hash}
          emptyMessage={
            loading
              ? 'Carregando histórico…'
              : projectId
                ? 'Nenhum commit ou checkpoint registrado para este projeto.'
                : 'Selecione um projeto para ver o histórico.'
          }
        />
      </Section>

      <Section
        panel
        title="Onde cada parte vive"
        subtitle="Este agregador não duplica telas: leva à superfície dona de cada fluxo."
      >
        <div className={styles.cards}>
          {destinations.map((item) => (
            <article key={item.tab} className={styles.card}>
              <h3 className={styles.cardTitle}>{item.title}</h3>
              <p className={styles.cardText}>{item.description}</p>
              {onNavigate ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate(item.tab)}
                >
                  Abrir
                </Button>
              ) : null}
            </article>
          ))}
        </div>
      </Section>
    </Page>
  );
};
