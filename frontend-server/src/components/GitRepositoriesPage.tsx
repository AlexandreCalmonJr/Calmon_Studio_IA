import { useCallback, useEffect, useState } from 'react';
import { GitBranch, Github, History, RefreshCw, RotateCcw } from 'lucide-react';
import {
  fetchGitHistory,
  fetchWorkspaceProjects,
  type GitCommit,
  type WorkspaceProjectSummary,
} from '../lib/git';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Page,
  PageHeader,
  SelectInput,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Tabs,
  Td,
  TextInput,
  Th,
} from './ui';

type GitTab = 'historico' | 'importar' | 'checkpoints';

const formatDate = (value?: string): string => {
  if (!value) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed)
    ? new Date(parsed).toISOString().slice(0, 16).replace('T', ' ')
    : value;
};

/** Git & Repositórios: histórico real por projeto + importação e checkpoints. */
export function GitRepositoriesPage() {
  const [projects, setProjects] = useState<WorkspaceProjectSummary[]>([]);
  const [projectId, setProjectId] = useState('');
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<GitTab>('historico');
  const [repoUrl, setRepoUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetchWorkspaceProjects()
      .then((list) => {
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
      setCommits(await fetchGitHistory(projectId));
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
    <Page>
      <PageHeader
        title="Git & Repositórios"
        subtitle="Histórico Git por projeto, importação do GitHub e checkpoints de reversão."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadHistory()} disabled={loading}>
            <RefreshCw size={13} aria-hidden="true" />
            Atualizar
          </Button>
        }
      />

      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 px-8 py-5">
        {error ? (
          <Alert tone="danger" title="Falha ao carregar o repositório">
            {error}
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs<GitTab>
            label="Seções de Git & Repositórios"
            value={tab}
            onChange={setTab}
            items={[
              { id: 'historico', label: 'Histórico Git', count: commits.length },
              { id: 'importar', label: 'Importar do GitHub' },
              { id: 'checkpoints', label: 'Checkpoints' },
            ]}
          />
          {tab === 'historico' ? (
            <div className="w-[280px]">
              <SelectInput
                aria-label="Projeto do histórico"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
                disabled={projects.length === 0}
              >
                {projects.length === 0 ? <option value="">Nenhum projeto</option> : null}
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name || project.id}
                  </option>
                ))}
              </SelectInput>
            </div>
          ) : null}
        </div>

        {tab === 'historico' ? (
          <Card
            title="Commits e checkpoints do projeto"
            description="Fonte: /workspace/projects/:id/git-history"
            actions={<Badge tone="neutral">{commits.length}</Badge>}
          >
            {loading ? (
              <div className="flex items-center gap-2 py-6 text-[12px] text-[#6E6A63]">
                <Spinner /> Carregando histórico…
              </div>
            ) : commits.length === 0 ? (
              <EmptyState
                icon={<History size={22} aria-hidden="true" />}
                title="Nenhum commit ou checkpoint"
                description="Rode uma alteração no Code Studio ou importe um repositório para começar o histórico."
              />
            ) : (
              <div className="overflow-hidden rounded-xl border border-[#EAE6DF]">
                <Table>
                  <TableHead>
                    <tr>
                      <Th>Commit</Th>
                      <Th>Mensagem</Th>
                      <Th>Autor</Th>
                      <Th>Data</Th>
                    </tr>
                  </TableHead>
                  <TableBody>
                    {commits.map((commit) => (
                      <TableRow key={commit.hash}>
                        <Td>
                          <code className="rounded bg-[#EFECE5] px-1.5 py-0.5 text-[10.5px] text-[#57534E]">
                            {commit.hash}
                          </code>
                        </Td>
                        <Td className="text-[#1E1D1B]">{commit.message}</Td>
                        <Td>{commit.author || '—'}</Td>
                        <Td className="tabular-nums">{formatDate(commit.date)}</Td>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Card>
        ) : tab === 'importar' ? (
          <Card
            title="Importar do GitHub"
            description="Leia um repositório remoto e incorpore como agente, skill ou base RAG."
            actions={<Github size={15} aria-hidden="true" className="text-[#8C877E]" />}
          >
            <div className="flex flex-col gap-3">
              <Field
                label="URL do repositório"
                htmlFor="git-repo-url"
                hint="Aceita URL completa ou owner/repo."
              >
                <TextInput
                  id="git-repo-url"
                  placeholder="https://github.com/usuario/projeto"
                  value={repoUrl}
                  onChange={(event) => setRepoUrl(event.target.value)}
                />
              </Field>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="m-0 text-[11px] text-[#8C877E]">
                  O fluxo completo de leitura/incorporação roda no app principal (Importar GitHub).
                </p>
                <Button variant="primary" size="sm" disabled={!repoUrl.trim()}>
                  Analisar repositório
                </Button>
              </div>
            </div>
          </Card>
        ) : (
          <Card
            title="Checkpoints & Reversão"
            description="Pontos de restauração criados pelo Code Studio em cada passo do agente."
            actions={<RotateCcw size={15} aria-hidden="true" className="text-[#8C877E]" />}
          >
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#4A4640]">
              <GitBranch className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
              Abra o Code Studio (Arquivos) para inspecionar diffs e restaurar um checkpoint em 1
              clique.
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
