import { useState } from 'react';
import { Check, Download, FileCode2, Home, Layers, RefreshCw, Search, Settings, Sparkles } from 'lucide-react';
import {
  Alert, Badge, Button, Card, Field, Page, PageHeader, Spinner, Table, TableBody, TableHead,
  TableRow, Tabs, Td, Textarea, Th,
} from './ui';

type Platform = 'android' | 'windows' | 'ambos';
type StructureTab = 'paginas' | 'componentes' | 'dados';
type Preset = 'Planilha' | 'Catálogo' | 'Painel' | 'Diário';
type PageStatus = 'Pronto' | 'Rascunho' | 'Gerando';

const PRESETS: Preset[] = ['Planilha', 'Catálogo', 'Painel', 'Diário'];
const PLATFORMS: ReadonlyArray<{ id: Platform; label: string }> = [
  { id: 'android', label: 'Android' },
  { id: 'windows', label: 'Windows' },
  { id: 'ambos', label: 'Ambos' },
];
const PLATFORM_LABEL: Record<Platform, string> = {
  android: 'Android', windows: 'Windows', ambos: 'Android + Windows',
};

const GENERATED_PAGES: Array<{ name: string; route: string; status: PageStatus }> = [
  { name: 'Home', route: '/', status: 'Pronto' },
  { name: 'Detalhe', route: '/item/:id', status: 'Pronto' },
  { name: 'Configurações', route: '/settings', status: 'Rascunho' },
];
const GENERATED_COMPONENTS = [
  { name: 'AppShell', kind: 'Layout', files: 2 },
  { name: 'ItemCard', kind: 'UI', files: 1 },
  { name: 'DataTable', kind: 'UI', files: 2 },
  { name: 'SettingsForm', kind: 'Formulário', files: 1 },
];
const GENERATED_DATA = [
  { name: 'items', fields: 'id, nome, categoria, preço', storage: 'SQLite' },
  { name: 'settings', fields: 'chave, valor', storage: 'JSON' },
  { name: 'sync_log', fields: 'id, evento, criado_em', storage: 'SQLite' },
];

const STATUS_TONE = { Pronto: 'success', Rascunho: 'warning', Gerando: 'accent' } as const;
const STRUCTURE_TABS: Array<{ id: StructureTab; label: string; count: number }> = [
  { id: 'paginas', label: 'Páginas', count: GENERATED_PAGES.length },
  { id: 'componentes', label: 'Componentes', count: GENERATED_COMPONENTS.length },
  { id: 'dados', label: 'Dados', count: GENERATED_DATA.length },
];

export function AppBuilderPage() {
  const [prompt, setPrompt] = useState(
    'Um catálogo de produtos com busca, página de detalhe do item e configurações. Os dados ficam no dispositivo.'
  );
  const [preset, setPreset] = useState<Preset>('Catálogo');
  const [platform, setPlatform] = useState<Platform>('ambos');
  const [structureTab, setStructureTab] = useState<StructureTab>('paginas');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generated, setGenerated] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(1);

  const filesCount =
    GENERATED_PAGES.length * 2 + GENERATED_COMPONENTS.length + GENERATED_DATA.length;
  const isDesktopPreview = platform === 'windows';
  const summary = [
    { label: 'Plataforma', value: PLATFORM_LABEL[platform] },
    { label: 'Preset', value: preset },
    { label: 'Páginas', value: String(GENERATED_PAGES.length) },
    { label: 'Arquivos', value: String(filesCount) },
  ];

  const handleGenerate = () => {
    setIsGenerating(true);
    setGenerated(false);
    setTimeout(() => { setIsGenerating(false); setGenerated(true); }, 1000);
  };

  const handlePreview = () => {
    setIsPreviewing(true);
    setTimeout(() => { setIsPreviewing(false); setPreviewVersion((v) => v + 1); }, 600);
  };

  return (
    <Page>
      <PageHeader
        title="Estúdio de Aplicativos"
        subtitle="Crie aplicativos locais a partir de uma descrição, com prévia e pacote exportável."
        actions={
          <>
            <Button
              variant="secondary" size="sm" disabled={!generated}
              title={generated ? undefined : 'Gere o app primeiro'}
              icon={<Download size={13} aria-hidden="true" />}
            >
              Exportar Pacote
            </Button>
            <Button
              variant="primary" size="sm" onClick={handleGenerate} disabled={isGenerating}
              icon={isGenerating ? <Spinner className="h-3.5 w-3.5" /> : <Sparkles size={13} aria-hidden="true" />}
            >
              {isGenerating ? 'Gerando…' : 'Gerar App'}
            </Button>
          </>
        }
      />

      <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-5 px-8 py-5">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-5 lg:col-span-2">
            <Card
              title="Descrição do app"
              description="Descreva o aplicativo; o pacote gerado é um protótipo local."
            >
              <Field label="O que você quer construir?" htmlFor="app-builder-prompt">
                <div className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2.5 focus-within:border-[#C9C2B6]">
                  <Textarea
                    id="app-builder-prompt" rows={4} value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="Ex.: Um diário com entradas por dia, busca e exportação em Markdown."
                  />
                </div>
              </Field>

              <div className="mt-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Presets">
                <span className="mr-1 text-[11.5px] font-medium text-[#6E6A63]">Presets</span>
                {PRESETS.map((item) => (
                  <Button key={item} variant="chip" size="sm" active={preset === item} onClick={() => setPreset(item)}>
                    {item}
                  </Button>
                ))}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Plataforma">
                <span className="mr-1 text-[11.5px] font-medium text-[#6E6A63]">Plataforma</span>
                {PLATFORMS.map((item) => (
                  <Button
                    key={item.id} variant="chip" size="sm"
                    active={platform === item.id} onClick={() => setPlatform(item.id)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </Card>

            {generated ? (
              <Alert tone="success" title="Estrutura gerada (protótipo)">
                {GENERATED_PAGES.length} páginas, {GENERATED_COMPONENTS.length} componentes e{' '}
                {GENERATED_DATA.length} entidades de dados prontos para revisão. Nada foi gravado em disco.
              </Alert>
            ) : null}

            <Card
              title="Estrutura gerada"
              description="Prévia do pacote que será exportado."
              actions={<Badge tone="neutral">v1.0.0</Badge>}
            >
              <Tabs items={STRUCTURE_TABS} value={structureTab} onChange={setStructureTab} label="Estrutura gerada" />

              <div className="mt-2">
                {structureTab === 'paginas' && (
                  <Table>
                    <TableHead>
                      <TableRow><Th>Página</Th><Th>Rota</Th><Th>Status</Th></TableRow>
                    </TableHead>
                    <TableBody>
                      {GENERATED_PAGES.map((page) => (
                        <TableRow key={page.route}>
                          <Td className="font-medium text-[#1E1D1B]">{page.name}</Td>
                          <Td className="text-[11.5px] text-[#6E6A63]">{page.route}</Td>
                          <Td><Badge tone={STATUS_TONE[page.status]}>{page.status}</Badge></Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {structureTab === 'componentes' && (
                  <ul className="m-0 flex list-none flex-col divide-y divide-[#EFECE5] p-0">
                    {GENERATED_COMPONENTS.map((component) => (
                      <li key={component.name} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <p className="m-0 truncate text-[12.5px] font-medium text-[#1E1D1B]">{component.name}</p>
                          <p className="m-0 text-[11px] text-[#8C877E]">
                            {component.kind} • {component.files} arquivo(s)
                          </p>
                        </div>
                        <Badge tone="success"><Check size={10} aria-hidden="true" /> Pronto</Badge>
                      </li>
                    ))}
                  </ul>
                )}

                {structureTab === 'dados' && (
                  <Table>
                    <TableHead>
                      <TableRow><Th>Entidade</Th><Th>Campos</Th><Th>Armazenamento</Th></TableRow>
                    </TableHead>
                    <TableBody>
                      {GENERATED_DATA.map((entity) => (
                        <TableRow key={entity.name}>
                          <Td className="font-medium text-[#1E1D1B]">{entity.name}</Td>
                          <Td className="text-[11.5px] text-[#6E6A63]">{entity.fields}</Td>
                          <Td><Badge tone="neutral">{entity.storage}</Badge></Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </Card>
          </div>

          <aside className="flex min-w-0 flex-col gap-5">
            <Card
              title="Prévia"
              description={`${PLATFORM_LABEL[platform]} • versão ${previewVersion}`}
              actions={<Badge tone="accent">{preset}</Badge>}
            >
              <div className="rounded-xl border border-[#EAE6DF] bg-[#F7F5F0] p-3">
                <div
                  className={`mx-auto w-full overflow-hidden bg-white ${
                    isDesktopPreview
                      ? 'rounded-xl border border-[#E5E0D6]'
                      : 'max-w-[210px] rounded-[22px] border-[5px] border-[#1E1D1B]'
                  }`}
                >
                  {isDesktopPreview && (
                    <div className="flex items-center gap-1 border-b border-[#EAE6DF] bg-[#FDFBF7] px-2.5 py-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#E8C3BE]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#EAD9B2]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#C9E0CE]" />
                    </div>
                  )}

                  <div className="flex items-center justify-between bg-[#FDFBF7] px-3 py-2">
                    <span className="text-[9.5px] font-semibold text-[#1E1D1B]">{preset}</span>
                    <span className="h-1.5 w-1.5 rounded-full bg-[#D98A6C]" aria-hidden="true" />
                  </div>

                  <div className="flex flex-col gap-2 p-3">
                    <div className="h-7 rounded-lg bg-[#EFECE5]" />
                    <div className="grid grid-cols-2 gap-2">
                      <div className="h-12 rounded-lg border border-[#EAE6DF] bg-[#FDFBF7]" />
                      <div className="h-12 rounded-lg border border-[#EAE6DF] bg-[#FDFBF7]" />
                    </div>
                    <div className="h-2 w-3/4 rounded-full bg-[#EFECE5]" />
                  </div>

                  <div className="flex items-center justify-around border-t border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2 text-[#8C877E]">
                    <Home size={11} aria-hidden="true" />
                    <Search size={11} aria-hidden="true" />
                    <Layers size={11} aria-hidden="true" />
                    <Settings size={11} aria-hidden="true" />
                  </div>
                </div>
              </div>

              <Button
                variant="secondary" size="sm" className="mt-3 w-full"
                onClick={handlePreview} disabled={isPreviewing}
                icon={
                  isPreviewing ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw size={13} aria-hidden="true" />
                }
              >
                {isPreviewing ? 'Gerando prévia…' : 'Gerar Prévia'}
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
