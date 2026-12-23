import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  FileCode2,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Tabs,
  Td,
  Textarea,
  Th,
} from './ui';
import {
  deleteApp,
  downloadAppZip,
  fetchApps,
  scaffoldApp,
  PLATFORM_LABEL,
  type AppPresetId,
  type AppPresetInfo,
  type AppProject,
} from '../lib/apps';

type PlatformChoice = 'android' | 'windows' | 'ambos';
type StructureTab = 'paginas' | 'componentes' | 'dados';

const PLATFORMS: ReadonlyArray<{ id: PlatformChoice; label: string }> = [
  { id: 'android', label: 'Android' },
  { id: 'windows', label: 'Windows' },
  { id: 'ambos', label: 'Ambos' },
];

const PLATFORM_CHOICE_LABEL: Record<PlatformChoice, string> = {
  android: 'Android',
  windows: 'Windows',
  ambos: 'Android + Windows',
};

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Estúdio de Aplicativos ligado ao construtor real do backend (`/apps`):
 * blueprint, arquivos do projeto, prévia HTML e pacote ZIP exportável.
 */
export function AppBuilderPage() {
  const [presets, setPresets] = useState<AppPresetInfo[]>([]);
  const [projects, setProjects] = useState<AppProject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [presetId, setPresetId] = useState<AppPresetId | null>(null);
  const [prompt, setPrompt] = useState('');
  const [platform, setPlatform] = useState<PlatformChoice>('ambos');
  const [structureTab, setStructureTab] = useState<StructureTab>('paginas');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState(0);

  const load = useCallback(async () => {
    try {
      const data = await fetchApps();
      const items = Array.isArray(data.items) ? data.items : [];
      const presetList = Array.isArray(data.presets) ? data.presets : [];
      setProjects(items);
      setPresets(presetList);
      setSelectedId((prev) => prev ?? items[0]?.blueprint.id ?? null);
      setPresetId((prev) => prev ?? presetList[0]?.id ?? null);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar os aplicativos do servidor.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = projects.find((project) => project.blueprint.id === selectedId) ?? projects[0] ?? null;
  const selectedPreset = presets.find((preset) => preset.id === presetId) ?? null;

  const structureTabs = useMemo(
    () => [
      { id: 'paginas' as const, label: 'Arquivos', count: selected?.files.length ?? 0 },
      { id: 'componentes' as const, label: 'Campos', count: selected?.blueprint.fields.length ?? 0 },
      { id: 'dados' as const, label: 'Dados', count: selected?.blueprint.sampleItems.length ?? 0 },
    ],
    [selected]
  );

  const summary = selected
    ? [
        { label: 'Plataforma', value: PLATFORM_LABEL[selected.blueprint.platform] },
        { label: 'Modelo de origem', value: selected.blueprint.source === 'gemini_ai' ? 'IA' : 'Modelo pronto' },
        { label: 'Arquivos', value: String(selected.files.length) },
        { label: 'Pacote', value: `${(selected.zip_size_bytes / 1024).toFixed(1)} KB` },
      ]
    : [
        { label: 'Plataforma', value: PLATFORM_CHOICE_LABEL[platform] },
        { label: 'Preset', value: selectedPreset?.name ?? '—' },
        { label: 'Projetos', value: String(projects.length) },
        { label: 'Pacote', value: '—' },
      ];

  const handleGenerate = async () => {
    if (!presetId) return;
    setGenerating(true);
    setError(null);
    setNotice(null);
    const input = {
      prompt: prompt.trim() || undefined,
      presetId,
      platform: (platform === 'ambos' ? 'both' : platform) as 'android' | 'windows' | 'both',
      accentColor: selectedPreset?.accentColor,
    };
    try {
      let project: AppProject;
      try {
        project = await scaffoldApp({ ...input, useAi: true });
      } catch (reason) {
        const message = errorMessage(reason, '');
        if (!/GEMINI_API_KEY|Chave GEMINI|chave de API|runtime de ia n[ãa]o configurado/i.test(message)) {
          throw reason;
        }
        project = await scaffoldApp({ ...input, useAi: false });
        setNotice('IA indisponível no momento; aplicativo montado a partir do modelo pronto.');
      }
      setProjects((prev) => [
        project,
        ...prev.filter((item) => item.blueprint.id !== project.blueprint.id),
      ]);
      setSelectedId(project.blueprint.id);
      setPlatform(
        project.blueprint.platform === 'both'
          ? 'ambos'
          : (project.blueprint.platform as PlatformChoice)
      );
      setPreviewKey((key) => key + 1);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível gerar o aplicativo.'));
    } finally {
      setGenerating(false);
    }
  };

  const handleExport = async () => {
    if (!selected) return;
    setExporting(true);
    setError(null);
    try {
      const blob = await downloadAppZip(selected.blueprint.id);
      downloadBlob(blob, `${selected.blueprint.slug}-${selected.blueprint.platform}.zip`);
      setNotice(`Pacote de "${selected.blueprint.name}" exportado.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível exportar o pacote.'));
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async (project: AppProject) => {
    setDeletingId(project.blueprint.id);
    setError(null);
    try {
      await deleteApp(project.blueprint.id);
      setProjects((prev) => prev.filter((item) => item.blueprint.id !== project.blueprint.id));
      if (selectedId === project.blueprint.id) setSelectedId(null);
      setNotice(`Aplicativo "${project.blueprint.name}" removido do servidor.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível remover o aplicativo.'));
    } finally {
      setDeletingId(null);
    }
  };

  const isDesktopPreview = selected?.blueprint.platform === 'windows';

  return (
    <Page>
      <PageHeader
        title="Estúdio de Aplicativos"
        subtitle="Crie aplicativos locais a partir de uma descrição, com prévia e pacote exportável."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={!selected || exporting}
              title={selected ? undefined : 'Gere o app primeiro'}
              onClick={() => void handleExport()}
              icon={
                exporting ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Download size={13} aria-hidden="true" />
                )
              }
            >
              {exporting ? 'Exportando…' : 'Exportar Pacote'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleGenerate()}
              disabled={generating || !presetId}
              icon={
                generating ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles size={13} aria-hidden="true" />
                )
              }
            >
              {generating ? 'Gerando…' : 'Gerar App'}
            </Button>
          </>
        }
      />

      <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-5 px-8 py-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {notice ? <Alert tone="info">{notice}</Alert> : null}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-5 lg:col-span-2">
            <Card
              title="Descrição do app"
              description="Descreva o aplicativo; o pacote gerado é um protótipo local."
            >
              <Field label="O que você quer construir?" htmlFor="app-builder-prompt">
                <div className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2.5 focus-within:border-[#C9C2B6]">
                  <Textarea
                    id="app-builder-prompt"
                    rows={4}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="Ex.: Um diário com entradas por dia, busca e exportação em Markdown."
                  />
                </div>
              </Field>

              <div className="mt-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Presets">
                <span className="mr-1 text-[11.5px] font-medium text-[#6E6A63]">Presets</span>
                {presets.length === 0 ? (
                  <span className="text-[11.5px] text-[#8C877E]">Carregando presets…</span>
                ) : (
                  presets.map((item) => (
                    <Button
                      key={item.id}
                      variant="chip"
                      size="sm"
                      active={presetId === item.id}
                      onClick={() => setPresetId(item.id)}
                      title={item.description}
                    >
                      {item.name}
                    </Button>
                  ))
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Plataforma">
                <span className="mr-1 text-[11.5px] font-medium text-[#6E6A63]">Plataforma</span>
                {PLATFORMS.map((item) => (
                  <Button
                    key={item.id}
                    variant="chip"
                    size="sm"
                    active={platform === item.id}
                    onClick={() => setPlatform(item.id)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </Card>

            {selected ? (
              <Alert tone="success" title={`Estrutura gerada: ${selected.blueprint.name}`}>
                {selected.files.length} arquivos, {selected.blueprint.fields.length} campos e{' '}
                {selected.blueprint.sampleItems.length} registros de exemplo. Pacote pronto para
                exportação em ZIP.
              </Alert>
            ) : null}

            <Card
              title="Estrutura gerada"
              description="Conteúdo real do pacote que será exportado."
              actions={
                <Badge tone="neutral">{selected ? selected.blueprint.packageId : 'sem projeto'}</Badge>
              }
            >
              {loading ? (
                <div className="flex items-center gap-2 text-[12px] text-[#8C877E]">
                  <Spinner label="Carregando aplicativos" /> Carregando aplicativos…
                </div>
              ) : !selected ? (
                <EmptyState
                  icon={<FileCode2 size={22} aria-hidden="true" />}
                  title="Nenhum aplicativo gerado"
                  description="Escolha um preset, descreva o app e clique em Gerar App."
                />
              ) : (
                <>
                  <Tabs
                    items={structureTabs}
                    value={structureTab}
                    onChange={setStructureTab}
                    label="Estrutura gerada"
                  />

                  <div className="mt-2">
                    {structureTab === 'paginas' ? (
                      <Table>
                        <TableHead>
                          <TableRow>
                            <Th>Arquivo</Th>
                            <Th>Tipo</Th>
                            <Th>Tamanho</Th>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {selected.files.map((file) => (
                            <TableRow key={file.path}>
                              <Td className="font-medium text-[#1E1D1B]">{file.path}</Td>
                              <Td>
                                <Badge tone="neutral">{file.language}</Badge>
                              </Td>
                              <Td className="text-[11.5px] text-[#6E6A63]">
                                {(file.content.length / 1024).toFixed(1)} KB
                              </Td>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    ) : null}

                    {structureTab === 'componentes' ? (
                      <ul className="m-0 flex list-none flex-col divide-y divide-[#EFECE5] p-0">
                        {selected.blueprint.fields.map((field) => (
                          <li
                            key={field.key}
                            className="flex items-center justify-between gap-3 py-2.5"
                          >
                            <div className="min-w-0">
                              <p className="m-0 truncate text-[12.5px] font-medium text-[#1E1D1B]">
                                {field.label}
                              </p>
                              <p className="m-0 text-[11px] text-[#8C877E]">
                                {field.key} • {field.type}
                                {field.placeholder ? ` • ${field.placeholder}` : ''}
                              </p>
                            </div>
                            {field.required ? (
                              <Badge tone="accent">obrigatório</Badge>
                            ) : (
                              <Badge tone="success">
                                <Check size={10} aria-hidden="true" /> opcional
                              </Badge>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    {structureTab === 'dados' ? (
                      <>
                        <Table>
                          <TableHead>
                            <TableRow>
                              <Th>Campo</Th>
                              <Th>Tipo</Th>
                              <Th>Opções</Th>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {selected.blueprint.fields.map((field) => (
                              <TableRow key={field.key}>
                                <Td className="font-medium text-[#1E1D1B]">{field.key}</Td>
                                <Td className="text-[11.5px] text-[#6E6A63]">{field.type}</Td>
                                <Td>
                                  {field.options?.length ? (
                                    <Badge tone="neutral">{field.options.join(', ')}</Badge>
                                  ) : (
                                    <span className="text-[11px] text-[#8C877E]">—</span>
                                  )}
                                </Td>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                        <p className="m-0 mt-2 text-[11px] text-[#8C877E]">
                          Entidade: {selected.blueprint.entityName} •{' '}
                          {selected.blueprint.sampleItems.length} registros de exemplo • status:{' '}
                          {selected.blueprint.statusOptions.join(', ')}
                        </p>
                      </>
                    ) : null}
                  </div>
                </>
              )}
            </Card>
          </div>

          <aside className="flex min-w-0 flex-col gap-5">
            <Card
              title="Prévia"
              description={
                selected
                  ? `${PLATFORM_LABEL[selected.blueprint.platform]} • ${
                      selected.blueprint.source === 'gemini_ai' ? 'gerado por IA' : 'modelo pronto'
                    }`
                  : 'Nenhum aplicativo selecionado'
              }
              actions={
                selected ? <Badge tone="accent">{selected.blueprint.name}</Badge> : undefined
              }
            >
              <div className="rounded-xl border border-[#EAE6DF] bg-[#F7F5F0] p-3">
                <div
                  className={`mx-auto w-full overflow-hidden bg-white ${
                    isDesktopPreview
                      ? 'rounded-xl border border-[#E5E0D6]'
                      : 'max-w-[210px] rounded-[22px] border-[5px] border-[#1E1D1B]'
                  }`}
                >
                  {isDesktopPreview ? (
                    <div className="flex items-center gap-1 border-b border-[#EAE6DF] bg-[#FDFBF7] px-2.5 py-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#E8C3BE]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#EAD9B2]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#C9E0CE]" />
                    </div>
                  ) : null}

                  {selected ? (
                    <iframe
                      key={`${selected.blueprint.id}-${previewKey}`}
                      title="Prévia do aplicativo gerado"
                      srcDoc={selected.preview_html}
                      sandbox="allow-scripts"
                      className="h-[320px] w-full bg-white"
                    />
                  ) : (
                    <div className="flex h-[320px] items-center justify-center px-4 text-center text-[11.5px] text-[#8C877E]">
                      A prévia do aplicativo aparece aqui depois da geração.
                    </div>
                  )}
                </div>
              </div>

              <Button
                variant="secondary"
                size="sm"
                className="mt-3 w-full"
                onClick={() => setPreviewKey((key) => key + 1)}
                disabled={!selected}
                icon={<RefreshCw size={13} aria-hidden="true" />}
              >
                Gerar Prévia
              </Button>
            </Card>

            <Card title="Resumo" description="Metadados do pacote em edição.">
              <dl className="m-0 divide-y divide-[#EFECE5]">
                {summary.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-3 py-1.5">
                    <dt className="text-[11.5px] text-[#8C877E]">{row.label}</dt>
                    <dd className="m-0 text-[12px] font-medium text-[#1E1D1B]">{row.value}</dd>
                  </div>
                ))}
              </dl>

              {projects.length > 0 ? (
                <div className="mt-3 border-t border-[#EFECE5] pt-2">
                  <p className="m-0 mb-1 text-[10.5px] font-medium uppercase tracking-wide text-[#8C877E]">
                    Projetos na sessão
                  </p>
                  <ul className="m-0 flex list-none flex-col gap-1 p-0">
                    {projects.slice(0, 5).map((project) => (
                      <li key={project.blueprint.id} className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedId(project.blueprint.id)}
                          className={`min-w-0 flex-1 truncate rounded-lg px-1.5 py-1 text-left text-[11px] ${
                            project.blueprint.id === selected?.blueprint.id
                              ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                              : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                          }`}
                        >
                          {project.blueprint.name}
                        </button>
                        <button
                          type="button"
                          aria-label={`Excluir ${project.blueprint.name}`}
                          disabled={deletingId === project.blueprint.id}
                          onClick={() => void handleDelete(project)}
                          className="rounded-md p-1 text-[#8C877E] hover:bg-[#F9E7E5] hover:text-[#B4473A] disabled:opacity-50"
                        >
                          {deletingId === project.blueprint.id ? (
                            <Spinner label="Excluindo" className="h-3 w-3" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="mt-3 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
                <FileCode2 size={12} aria-hidden="true" />
                Pacote local • sem envio para a nuvem
              </div>
            </Card>
          </aside>
        </div>
      </div>
    </Page>
  );
}
