import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Camera,
  Check,
  Clock,
  Copy,
  Download,
  Layers,
  MessageCircle,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Phone,
  Plus,
  Scan,
  Search,
  Trash2,
  Type,
} from 'lucide-react';
import { OrbAvatar } from './OrbAvatar';
import { Alert, EmptyState, Field, Modal, SelectInput, Spinner, TextInput } from './ui';
import {
  createBrandKit,
  deleteBrandKit,
  exportBrandKit,
  fetchBrandKits,
  formatKitDate,
  paletteToCss,
  updateBrandKit,
  type BrandKit,
  type BrandKitExport,
} from '../lib/brandKits';

type PackageFilterTab = 'Todos' | 'Ativos' | 'Modelos' | 'Arquivados';
type ItemType = 'color' | 'typography' | 'component';

const STATUS_TONE: Record<BrandKit['status'], string> = {
  Ativo: 'bg-[#EAF3EC] text-[#3A7D52]',
  Rascunho: 'bg-[#FBF1DF] text-[#8A6A24]',
  Arquivado: 'bg-[#F3F0EA] text-[#57534E]',
};

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function downloadText(content: string, filename: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function PackagesStudioPage() {
  const [kits, setKits] = useState<BrandKit[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<PackageFilterTab>('Todos');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedPalette, setCopiedPalette] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [kitName, setKitName] = useState('Novo Kit de Marca');
  const [kitDescription, setKitDescription] = useState('');

  const [itemOpen, setItemOpen] = useState(false);
  const [itemType, setItemType] = useState<ItemType>('color');
  const [colorName, setColorName] = useState('Destaque');
  const [colorRole, setColorRole] = useState('Accent');
  const [colorHex, setColorHex] = useState('#D98A6C');
  const [typoLabel, setTypoLabel] = useState('Título');
  const [typoSpec, setTypoSpec] = useState('Inter 600 • 24px');
  const [typoSample, setTypoSample] = useState('Como posso ajudar hoje?');
  const [componentName, setComponentName] = useState('Novo componente');
  const [componentKind, setComponentKind] = useState('UI');

  const [exportOpen, setExportOpen] = useState(false);
  const [exportData, setExportData] = useState<BrandKitExport | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchBrandKits();
      const list = Array.isArray(data.kits) ? data.kits : [];
      setKits(list);
      setSelectedId((prev) => prev ?? list[0]?.id ?? null);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar os kits de marca.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = kits.find((kit) => kit.id === selectedId) ?? kits[0] ?? null;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return kits.filter((kit) => {
      const matchesSearch = !term || kit.name.toLowerCase().includes(term);
      const matchesTab =
        activeTab === 'Todos'
          ? true
          : activeTab === 'Ativos'
            ? kit.status === 'Ativo'
            : activeTab === 'Arquivados'
              ? kit.status === 'Arquivado'
              : kit.status === 'Rascunho';
      return matchesSearch && matchesTab;
    });
  }, [kits, search, activeTab]);

  const applyKit = (kit: BrandKit) => {
    setKits((prev) =>
      prev.some((item) => item.id === kit.id)
        ? prev.map((item) => (item.id === kit.id ? kit : item))
        : [kit, ...prev]
    );
    setSelectedId(kit.id);
  };

  const handleCreate = async () => {
    if (!kitName.trim()) return;
    setBusy('create');
    try {
      const { kit } = await createBrandKit({
        name: kitName.trim(),
        description: kitDescription.trim(),
      });
      setKits((prev) => [kit, ...prev]);
      setSelectedId(kit.id);
      setCreateOpen(false);
      setKitDescription('');
      setNotice(`Kit "${kit.name}" criado.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível criar o kit.'));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    if (!selected) return;
    setBusy('delete');
    try {
      await deleteBrandKit(selected.id);
      setKits((prev) => prev.filter((item) => item.id !== selected.id));
      setSelectedId(null);
      setNotice('Kit removido do cérebro.');
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível excluir o kit.'));
    } finally {
      setBusy(null);
    }
  };

  const handleAddItem = async () => {
    if (!selected) return;
    setBusy('item');
    try {
      const payload =
        itemType === 'color'
          ? {
              colors: [
                ...selected.colors,
                { name: colorName.trim(), role: colorRole.trim(), hex: colorHex },
              ],
            }
          : itemType === 'typography'
            ? {
                typography: [
                  ...selected.typography,
                  { label: typoLabel.trim(), spec: typoSpec.trim(), sample: typoSample.trim() },
                ],
              }
            : {
                components: [
                  ...selected.components,
                  { name: componentName.trim(), kind: componentKind.trim(), files: 1 },
                ],
              };
      const { kit } = await updateBrandKit(selected.id, payload);
      applyKit(kit);
      setItemOpen(false);
      setNotice('Item adicionado ao kit.');
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível adicionar o item.'));
    } finally {
      setBusy(null);
    }
  };

  const handleCopyPalette = () => {
    if (!selected) return;
    const css = paletteToCss(selected);
    navigator.clipboard?.writeText(css).catch(() => undefined);
    setCopiedPalette(true);
    window.setTimeout(() => setCopiedPalette(false), 1500);
  };

  const handleExport = async () => {
    if (!selected) return;
    setBusy('export');
    try {
      setExportData(await exportBrandKit(selected.id));
      setExportOpen(true);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível exportar o kit.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Secondary Packages Drawer */}
      <aside className="flex h-full w-[248px] shrink-0 select-none flex-col border-r border-[#EAE6DF] bg-[#F8F6F1]">
        <div className="px-3.5 pb-2.5 pt-4 text-[14px] font-semibold text-[#1E1D1B]">
          Pacotes &amp; Kits
        </div>

        <div className="flex items-center gap-2 px-3 pb-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar pacotes..."
              className="h-8 w-full rounded-xl border border-[#E5E0D6] bg-white pl-8 pr-2.5 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
            />
          </div>
          <button
            type="button"
            title="Novo pacote"
            onClick={() => setCreateOpen(true)}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E0D6] bg-white text-[#57534E] transition-colors hover:border-[#CFC9BD] hover:text-[#1E1D1B]"
          >
            <Plus className="h-4 w-4 stroke-[1.75]" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-1 border-b border-[#EAE6DF] px-3">
          {(['Todos', 'Ativos', 'Modelos', 'Arquivados'] as PackageFilterTab[]).map((tab) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`cursor-pointer border-b-2 pb-2 text-[11.5px] transition-colors ${
                  active
                    ? 'border-[#1E1D1B] font-medium text-[#1E1D1B]'
                    : 'border-transparent text-[#7A756C] hover:text-[#1E1D1B]'
                }`}
              >
                {tab}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-2.5 thin-scroll">
          {loading ? (
            <div className="flex items-center gap-1.5 px-1 text-[11px] text-[#8C877E]">
              <Spinner label="Carregando kits" /> Carregando kits…
            </div>
          ) : filtered.length === 0 ? (
            <p className="m-0 px-1 text-[11px] text-[#8C877E]">
              {kits.length === 0
                ? 'Nenhum kit criado ainda.'
                : 'Nenhum kit com os filtros atuais.'}
            </p>
          ) : (
            filtered.map((kit) => {
              const active = kit.id === selected?.id;
              return (
                <button
                  key={kit.id}
                  type="button"
                  onClick={() => setSelectedId(kit.id)}
                  className={`w-full rounded-xl px-2.5 py-2.5 text-left transition-colors ${
                    active ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-[12.5px] font-medium leading-snug text-[#1E1D1B]">
                      {kit.name}
                    </span>
                    <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] ${STATUS_TONE[kit.status]}`}>
                      {kit.status}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#7A756C]">
                    {kit.colors.length} cores · {kit.components.length} componentes
                  </div>
                </button>
              );
            })
          )}

          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="mt-2 flex cursor-pointer items-center gap-1.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium text-[#57534E] transition-colors hover:bg-[#EFECE5]/60 hover:text-[#1E1D1B]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Novo Pacote</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
        <div className="shrink-0 border-b border-[#EAE6DF] px-7 py-3.5 text-[13px]">
          <span className="text-[#7A756C]">Estúdio de Pacotes</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">{selected?.name ?? 'Nenhum kit'}</span>
        </div>

        <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-5 px-7 py-5">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="info">{notice}</Alert> : null}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
                Estúdio de Pacotes
              </h1>
              <p className="mt-1 text-[12.5px] text-[#7A756C]">
                Gerencie kits de marca, paletas de cores, tipografia e diretrizes de design.
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={!selected || busy === 'export'}
                className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-colors hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'export' ? (
                  <Spinner label="Exportando" className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5 stroke-[1.75]" />
                )}
                <span>Exportar Kit</span>
              </button>
              <button
                type="button"
                onClick={() => setItemOpen(true)}
                disabled={!selected}
                className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-colors hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5 stroke-[1.8]" />
                <span>Adicionar Item</span>
              </button>
              <button
                type="button"
                aria-label="Excluir kit selecionado"
                onClick={() => void handleDelete()}
                disabled={!selected || busy === 'delete'}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E0D6] bg-white text-[#8C877E] hover:border-[#E8C3BE] hover:text-[#B4473A] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {!selected ? (
            <EmptyState
              icon={<Layers size={24} aria-hidden="true" />}
              title="Nenhum kit de marca"
              description="Crie o primeiro kit para definir paleta, tipografia e componentes."
              action={
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                >
                  Criar kit
                </button>
              }
            />
          ) : (
            <>
              {/* Package Summary Banner */}
              <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-5 py-4 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-[15px] font-semibold text-[#1E1D1B]">
                    Pacote: {selected.name}
                  </h2>
                  <span className="rounded-full bg-[#EFECE5] px-2.5 py-0.5 text-[11px] font-medium text-[#4A4640]">
                    {selected.status} • {selected.version}
                  </span>
                </div>
                <p className="mt-1 text-[12.5px] text-[#6E6A63]">
                  {selected.description || 'Sem descrição definida para este kit.'}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-5 text-[11.5px] text-[#6E6A63]">
                  <span className="flex items-center gap-1.5">
                    <Palette className="h-3.5 w-3.5 text-[#7A756C]" />
                    Cores: {selected.colors.length}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Type className="h-3.5 w-3.5 text-[#7A756C]" />
                    Tipografia: {selected.typography.length}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-[#7A756C]" />
                    Componentes: {selected.components.length}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-[#7A756C]" />
                    Atualizado: {formatKitDate(selected.updatedAt)}
                  </span>
                </div>
              </section>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Paleta de Cores */}
                <section className="flex flex-col justify-between rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)] lg:col-span-5">
                  <div>
                    <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">Paleta de Cores</h2>
                    <p className="mt-0.5 text-[11.5px] text-[#8C877E]">
                      Cores institucionais e neutros do kit
                    </p>

                    {selected.colors.length === 0 ? (
                      <p className="mt-4 text-[11.5px] text-[#8C877E]">
                        Nenhuma cor declarada. Use “Adicionar Item” para criar a paleta.
                      </p>
                    ) : (
                      <div className="mt-4 grid grid-cols-3 gap-3">
                        {selected.colors.map((swatch) => (
                          <div key={`${swatch.name}-${swatch.hex}`}>
                            <div
                              className="h-12 rounded-xl border border-[#E5E0D6]"
                              style={{ backgroundColor: swatch.hex }}
                              title={swatch.hex}
                            />
                            <div className="mt-1.5 text-[11.5px] font-medium leading-tight text-[#1E1D1B]">
                              {swatch.name}
                            </div>
                            <div className="mt-0.5 text-[10.5px] text-[#8C877E]">{swatch.role}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyPalette}
                    disabled={selected.colors.length === 0}
                    className="mt-5 flex cursor-pointer items-center gap-1.5 self-start text-[11.5px] text-[#57534E] transition-colors hover:text-[#1E1D1B] disabled:opacity-50"
                  >
                    {copiedPalette ? (
                      <Check className="h-3.5 w-3.5 text-[#3A7D52]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedPalette
                        ? 'Paleta copiada para a área de transferência!'
                        : 'Copiar paleta completa • CSS / Figma'}
                    </span>
                  </button>
                </section>

                {/* Tipografia & Escala */}
                <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)] lg:col-span-7">
                  <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
                    Tipografia &amp; Escala
                  </h2>
                  <p className="mt-0.5 text-[11.5px] text-[#8C877E]">
                    Família tipográfica principal: Inter
                  </p>

                  {selected.typography.length === 0 ? (
                    <p className="mt-3 text-[11.5px] text-[#8C877E]">
                      Nenhum estilo tipográfico declarado ainda.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-[#EFECE5]">
                      {selected.typography.map((row) => (
                        <div
                          key={`${row.label}-${row.spec}`}
                          className="grid grid-cols-12 items-center gap-3 py-3.5"
                        >
                          <div className="col-span-5 flex min-w-0 items-center gap-3">
                            <span className="w-7 shrink-0 text-[19px] font-medium text-[#2C2A27]">
                              Aa
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[12.5px] font-medium text-[#1E1D1B]">
                                {row.label}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#8C877E]">{row.spec}</div>
                            </div>
                          </div>
                          <div className="col-span-7 truncate text-[12px] text-[#4A4640]">
                            {row.sample}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {/* Bottom Card: Componentes & Elementos do Kit */}
              <section className="mb-4 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
                <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
                  Componentes &amp; Elementos do Kit
                </h2>
                <p className="mt-0.5 text-[11.5px] text-[#8C877E]">
                  Asset Packages &amp; Assets Preview
                </p>

                <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="rounded-xl border border-[#EAE6DF] bg-[#F7F5F0] p-3.5">
                    <div className="grid h-20 grid-cols-5 place-items-center gap-2 rounded-lg border border-[#EAE6DF] bg-white p-2.5 text-[#4A4640]">
                      <Search className="h-3.5 w-3.5" />
                      <Phone className="h-3.5 w-3.5" />
                      <Scan className="h-3.5 w-3.5" />
                      <Camera className="h-3.5 w-3.5" />
                      <Bell className="h-3.5 w-3.5" />
                      <Clock className="h-3.5 w-3.5" />
                      <MessageCircle className="h-3.5 w-3.5" />
                      <MessageSquare className="h-3.5 w-3.5" />
                      <Copy className="h-3.5 w-3.5" />
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </div>
                    <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                      Ícones Customizados
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#7A756C]">
                      Minimal outline icons, 32 itens
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#EAE6DF] bg-[#F7F5F0] p-3.5">
                    <div className="flex h-20 items-center justify-center gap-1.5 rounded-lg border border-[#EAE6DF] bg-white px-2.5">
                      <span className="rounded-lg bg-[#1E1D1B] px-2.5 py-1 text-[10.5px] font-medium text-white">
                        Standard
                      </span>
                      <span className="rounded-lg border border-[#D4CEC3] bg-white px-2.5 py-1 text-[10.5px] text-[#1E1D1B]">
                        Outline
                      </span>
                      <span className="rounded-full bg-[#EFECE5] px-2.5 py-1 text-[10.5px] text-[#4A4640]">
                        Pill
                      </span>
                    </div>
                    <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                      Botões &amp; Controles
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#7A756C]">
                      Standard, Outline, Pill states
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#EAE6DF] bg-[#F7F5F0] p-3.5">
                    <div className="flex h-20 items-center justify-center gap-2 rounded-lg border border-[#EAE6DF] bg-[#FAF8F4] p-2.5">
                      <div className="h-12 w-12 rounded-lg border border-[#E5E0D6] bg-white shadow-xs" />
                      <div className="h-12 w-12 rounded-lg border border-[#E5E0D6] bg-white shadow-xs" />
                      <div className="h-12 w-12 rounded-lg border border-[#E5E0D6] bg-white shadow-xs" />
                    </div>
                    <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                      Cards &amp; Contêineres
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#7A756C]">
                      Superfícies e elevações suaves
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#EAE6DF] bg-[#F7F5F0] p-3.5">
                    <div className="flex h-20 items-center justify-center gap-3 rounded-lg border border-[#EAE6DF] bg-white">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#EAE6DF] bg-[#FAF8F4]">
                        <OrbAvatar size="sm" />
                      </div>
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#1E1D1B]">
                        <OrbAvatar size="sm" />
                      </div>
                    </div>
                    <div className="mt-2.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                      Logos &amp; Marcas d&apos;Água
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#7A756C]">
                      Variações claro/escuro
                    </div>
                  </div>
                </div>

                {selected.components.length > 0 ? (
                  <ul className="m-0 mt-3 flex list-none flex-col divide-y divide-[#EFECE5] p-0">
                    {selected.components.map((component) => (
                      <li
                        key={`${component.name}-${component.kind}`}
                        className="flex items-center justify-between gap-2 py-1.5 text-[11.5px]"
                      >
                        <span className="truncate font-medium text-[#1E1D1B]">
                          {component.name}
                        </span>
                        <span className="shrink-0 text-[10.5px] text-[#8C877E]">
                          {component.kind} • {component.files} arquivo(s)
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            </>
          )}
        </div>
      </main>

      {createOpen ? (
        <Modal
          title="Novo kit de marca"
          description="Cria um kit vazio no cérebro local."
          onClose={() => setCreateOpen(false)}
          size="sm"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleCreate()}
                disabled={busy === 'create' || !kitName.trim()}
                className="rounded-xl border border-transparent bg-[#D98A6C] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
              >
                {busy === 'create' ? 'Criando…' : 'Criar kit'}
              </button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Nome" htmlFor="kit-name">
              <TextInput
                id="kit-name"
                value={kitName}
                onChange={(event) => setKitName(event.target.value)}
              />
            </Field>
            <Field label="Descrição" htmlFor="kit-description">
              <TextInput
                id="kit-description"
                value={kitDescription}
                onChange={(event) => setKitDescription(event.target.value)}
                placeholder="Diretrizes visuais do kit"
              />
            </Field>
          </div>
        </Modal>
      ) : null}

      {itemOpen ? (
        <Modal
          title="Adicionar item ao kit"
          description={selected?.name}
          onClose={() => setItemOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setItemOpen(false)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleAddItem()}
                disabled={busy === 'item'}
                className="rounded-xl border border-transparent bg-[#D98A6C] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
              >
                {busy === 'item' ? 'Adicionando…' : 'Adicionar'}
              </button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Tipo de item" htmlFor="kit-item-type">
              <SelectInput
                id="kit-item-type"
                value={itemType}
                onChange={(event) => setItemType(event.target.value as ItemType)}
              >
                <option value="color">Cor da paleta</option>
                <option value="typography">Estilo tipográfico</option>
                <option value="component">Componente</option>
              </SelectInput>
            </Field>

            {itemType === 'color' ? (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Nome" htmlFor="kit-color-name">
                  <TextInput
                    id="kit-color-name"
                    value={colorName}
                    onChange={(event) => setColorName(event.target.value)}
                  />
                </Field>
                <Field label="Papel" htmlFor="kit-color-role">
                  <TextInput
                    id="kit-color-role"
                    value={colorRole}
                    onChange={(event) => setColorRole(event.target.value)}
                  />
                </Field>
                <Field label="Hex" htmlFor="kit-color-hex" className="col-span-2">
                  <input
                    id="kit-color-hex"
                    type="color"
                    value={colorHex}
                    onChange={(event) => setColorHex(event.target.value)}
                    className="h-9 w-full cursor-pointer rounded-xl border border-[#E5E0D6] bg-white px-1"
                  />
                </Field>
              </div>
            ) : itemType === 'typography' ? (
              <div className="flex flex-col gap-2">
                <Field label="Rótulo" htmlFor="kit-typo-label">
                  <TextInput
                    id="kit-typo-label"
                    value={typoLabel}
                    onChange={(event) => setTypoLabel(event.target.value)}
                  />
                </Field>
                <Field label="Especificação" htmlFor="kit-typo-spec">
                  <TextInput
                    id="kit-typo-spec"
                    value={typoSpec}
                    onChange={(event) => setTypoSpec(event.target.value)}
                  />
                </Field>
                <Field label="Amostra" htmlFor="kit-typo-sample">
                  <TextInput
                    id="kit-typo-sample"
                    value={typoSample}
                    onChange={(event) => setTypoSample(event.target.value)}
                  />
                </Field>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Nome" htmlFor="kit-component-name">
                  <TextInput
                    id="kit-component-name"
                    value={componentName}
                    onChange={(event) => setComponentName(event.target.value)}
                  />
                </Field>
                <Field label="Tipo" htmlFor="kit-component-kind">
                  <TextInput
                    id="kit-component-kind"
                    value={componentKind}
                    onChange={(event) => setComponentKind(event.target.value)}
                  />
                </Field>
              </div>
            )}
          </div>
        </Modal>
      ) : null}

      {exportOpen && exportData ? (
        <Modal
          title="Exportar kit"
          description={exportData.kit.name}
          onClose={() => setExportOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadText(
                    exportData.css,
                    `${exportData.kit.name.toLowerCase().replace(/\s+/g, '-')}.css`,
                    'text/css'
                  )
                }
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B]"
              >
                Baixar CSS
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadText(
                    exportData.json,
                    `${exportData.kit.name.toLowerCase().replace(/\s+/g, '-')}.json`,
                    'application/json'
                  )
                }
                className="rounded-xl border border-transparent bg-[#D98A6C] px-3 py-1.5 text-[12px] font-medium text-white"
              >
                Baixar JSON
              </button>
            </div>
          }
        >
          <pre className="m-0 max-h-[320px] overflow-auto rounded-xl border border-[#EAE6DF] bg-white p-3 text-[11px] leading-relaxed text-[#4A4640]">
            {exportData.css || '/* O kit ainda não tem cores declaradas. */'}
          </pre>
        </Modal>
      ) : null}
    </div>
  );
}
