import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  ChevronDown,
  Download,
  ExternalLink,
  Film,
  History,
  Image as ImageIcon,
  LayoutGrid,
  Maximize2,
  Plus,
  RefreshCw,
  Scan,
  SlidersHorizontal,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Alert, Badge, EmptyState, Field, Modal, SelectInput, Spinner } from './ui';
import { fetchModelsInventory } from '../lib/models';
import {
  artifactDataUrl,
  artifactSizeLabel,
  downloadPythonArtifact,
  fetchPythonArtifactsStatus,
  generatePythonAnimation,
  generatePythonChart,
  generatePythonDashboard,
  generatePythonDocument,
  generatePythonImage,
  generatePythonNotebook,
  generatePythonPdf,
  generatePythonSlides,
  generatePythonSpreadsheet,
  generatePythonVideo,
  type PythonArtifactFile,
  type PythonArtifactsStatus,
} from '../lib/pythonArtifacts';
import {
  dataUrlToImageReference,
  deleteMediaAsset,
  fetchMediaGallery,
  fetchVideoFile,
  formatMediaDate,
  generateStudioImage,
  isImageAsset,
  mediaAssetTitle,
  pollStudioVideo,
  shortModelName,
  toMediaAssetList,
  VIDEO_STATUS_LABEL,
  videoFilePath,
  type ImageAspectRatio,
  type ImageResolution,
  type MediaAsset,
  type MediaGallery,
} from '../lib/media';
import { usePageVisibility } from '../hooks/usePageVisibility';

const ASPECT_OPTIONS: Array<{ id: ImageAspectRatio; label: string }> = [
  { id: '16:9', label: '16:9 (Paisagem / Cinema)' },
  { id: '4:3', label: '4:3 (Clássico)' },
  { id: '1:1', label: '1:1 (Quadrado)' },
  { id: '3:4', label: '3:4 (Retrato)' },
  { id: '9:16', label: '9:16 (Vertical)' },
];

const PROMPT_TAGS = [
  'Fotográfico',
  'Cinematográfico',
  'Luz Natural',
  'Arquitetura',
  'Arte Digital',
];

const GEMINI_IMAGE_MODELS = [
  { value: 'gemini-3.1-flash-lite-image', label: 'Rápido · Gemini Flash Image' },
  { value: 'gemini-nano-banana-2.1', label: 'Alta Resolução · Nano Banana 2.1' },
];

const IMAGE_SIZES: ImageResolution[] = ['1K', '2K', '4K'];

const PROMPT_PLACEHOLDER =
  'Descreva a mídia: uma composição minimalista de arquitetura contemporânea em concreto e madeira, banhada pela luz suave da manhã, integrada à natureza com neblina ao fundo...';

interface ReferenceImage {
  name: string;
  base64: string;
  mimeType: string;
  dataUrl: string;
}

const IMAGE_GRADIENT = 'linear-gradient(135deg, #d8d2c7 0%, #9fa89c 55%, #6b736c 100%)';

const ASPECT_DIMENSIONS: Record<ImageAspectRatio, { width: number; height: number }> = {
  '16:9': { width: 1024, height: 576 },
  '4:3': { width: 1024, height: 768 },
  '1:1': { width: 768, height: 768 },
  '3:4': { width: 768, height: 1024 },
  '9:16': { width: 576, height: 1024 },
};

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function readFileAsReference(file: File): Promise<ReferenceImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!match) {
        reject(new Error('Não foi possível ler a imagem selecionada.'));
        return;
      }
      resolve({
        name: file.name,
        mimeType: match[1],
        base64: match[2],
        dataUrl,
      });
    };
    reader.onerror = () => reject(new Error('Erro ao ler a imagem local.'));
    reader.readAsDataURL(file);
  });
}

/** Estúdio de Mídias ligado ao domínio `/media` do backend. */
export function MediaStudioPage() {
  const [gallery, setGallery] = useState<MediaGallery | null>(null);
  const [loadingGallery, setLoadingGallery] = useState(true);
  const [galleryError, setGalleryError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [aspect, setAspect] = useState<ImageAspectRatio>('16:9');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState(GEMINI_IMAGE_MODELS[0].value);
  const [imageSize, setImageSize] = useState<ImageResolution>('1K');
  const [reference, setReference] = useState<ReferenceImage | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [externalImageModels, setExternalImageModels] = useState<
    Array<{ name: string; provider: string }>
  >([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [pythonStatus, setPythonStatus] = useState<PythonArtifactsStatus | null>(null);
  const [pythonBusy, setPythonBusy] = useState<string | null>(null);
  const [pythonError, setPythonError] = useState<string | null>(null);
  const [pythonNotice, setPythonNotice] = useState<string | null>(null);
  const [pythonArtifact, setPythonArtifact] = useState<PythonArtifactFile | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const visible = usePageVisibility();

  const loadGallery = useCallback(async () => {
    try {
      const data = await fetchMediaGallery();
      setGallery({
        gemini_configured: Boolean(data.gemini_configured),
        images: Array.isArray(data.images) ? data.images : [],
        videos: Array.isArray(data.videos) ? data.videos : [],
      });
      setGalleryError(null);
    } catch (reason) {
      setGalleryError(errorMessage(reason, 'Falha ao carregar a galeria de mídias.'));
    } finally {
      setLoadingGallery(false);
    }
  }, []);

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  // Modelos de imagem disponíveis (Gemini + chaves externas do cofre).
  useEffect(() => {
    let active = true;
    fetchModelsInventory()
      .then((inventory) => {
        if (!active) return;
        setExternalImageModels(
          (inventory.online_models ?? [])
            .filter((item) => item.name && item.capabilities?.includes('image'))
            .map((item) => ({ name: item.name, provider: item.provider }))
        );
        setModelsLoaded(true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetchPythonArtifactsStatus()
      .then((status) => {
        if (active) setPythonStatus(status);
      })
      .catch(() => {
        if (active) setPythonStatus(null);
      });
    return () => {
      active = false;
    };
  }, []);

  const assets = useMemo(() => toMediaAssetList(gallery), [gallery]);
  const selected = assets.find((asset) => asset.id === selectedId) ?? assets[0] ?? null;

  // Conteúdo dos artefatos locais (Python) derivado do prompt/ativo selecionado.
  const pythonAvailable = Boolean(pythonStatus?.available);
  const pythonTitle = (
    prompt.trim().split('\n')[0] ||
    (selected ? mediaAssetTitle(selected) : '') ||
    'Calmon Studio'
  ).slice(0, 80);
  const pythonItems = useMemo(() => {
    const pieces = prompt
      .split(/[\n.;!?]+/)
      .map((piece) => piece.trim())
      .filter(Boolean);
    if (pieces.length > 0) return pieces.slice(0, 5).map((piece) => piece.slice(0, 140));
    return selected ? [mediaAssetTitle(selected).slice(0, 140)] : [];
  }, [prompt, selected]);

  const runPython = async (kind: string, action: () => Promise<PythonArtifactFile>) => {
    setPythonBusy(kind);
    setPythonError(null);
    setPythonNotice(null);
    try {
      const file = await action();
      setPythonArtifact(file);
      setPythonNotice(`${file.filename} gerado pelo Python (${artifactSizeLabel(file.size_bytes)}).`);
    } catch (reason) {
      setPythonError(errorMessage(reason, 'Não foi possível gerar o artefato no Python.'));
    } finally {
      setPythonBusy(null);
    }
  };

  const generateLocalImage = () => {
    const dimensions = ASPECT_DIMENSIONS[aspect];
    void runPython('image', () =>
      generatePythonImage({
        title: pythonTitle,
        subtitle: `Python local · ${aspect}`,
        items: pythonItems,
        width: dimensions.width,
        height: dimensions.height,
      })
    );
  };

  const generateLocalAnimation = () => {
    const frames =
      pythonItems.length > 1
        ? pythonItems.slice(0, 3).map((item, index) => ({
            title: pythonTitle,
            subtitle: item,
            items: pythonItems.slice(0, index + 1),
          }))
        : [
            { title: pythonTitle, subtitle: pythonItems[0] || 'Quadro 1' },
            { title: pythonTitle, subtitle: 'Quadro 2' },
          ];
    void runPython('animation', () =>
      generatePythonAnimation({ frames, fps: 2, width: 640, height: 360 })
    );
  };

  const generateLocalVideo = () => {
    const frames =
      pythonItems.length > 1
        ? pythonItems.slice(0, 4).map((item, index) => ({
            title: pythonTitle,
            subtitle: item,
            items: pythonItems.slice(0, index + 1),
          }))
        : [
            { title: pythonTitle, subtitle: pythonItems[0] || 'Cena 1' },
            { title: pythonTitle, subtitle: 'Cena 2' },
          ];
    void runPython('video', () =>
      generatePythonVideo({ frames, fps: 2, width: 640, height: 360 })
    );
  };

  const generateLocalSpreadsheet = () => {
    const rows = (pythonItems.length > 0 ? pythonItems : [pythonTitle]).map((item, index) => [
      index + 1,
      item,
    ]);
    void runPython('spreadsheet', () =>
      generatePythonSpreadsheet({
        title: pythonTitle,
        columns: ['#', 'Descrição'],
        rows,
        format: 'xlsx',
      })
    );
  };

  const generateLocalSlides = () => {
    const slides =
      pythonItems.length > 0
        ? pythonItems.map((item, index) => ({ title: `Tópico ${index + 1}`, bullets: [item] }))
        : [{ title: pythonTitle, bullets: ['Gerado localmente com Python'] }];
    void runPython('slides', () =>
      generatePythonSlides({
        title: pythonTitle,
        subtitle: 'Gerado localmente com Python',
        slides,
      })
    );
  };

  const generateLocalPdf = () => {
    void runPython('pdf', () =>
      generatePythonPdf({
        title: pythonTitle,
        sections: [
          { title: 'Resumo', bullets: pythonItems.length > 0 ? pythonItems : [pythonTitle] },
        ],
      })
    );
  };

  const generateLocalNotebook = () => {
    const cells = [
      {
        type: 'markdown' as const,
        source: `# ${pythonTitle}\n\n${prompt.trim() || 'Análise gerada pelo Calmon Studio.'}`,
      },
      {
        type: 'code' as const,
        source:
          "import pandas as pd\nimport matplotlib.pyplot as plt\n\n# Carregue seus dados (CSV/Excel)\ndf = pd.read_csv('dados.csv')\ndf.head()",
      },
      { type: 'code' as const, source: "df.describe(include='all')" },
      {
        type: 'code' as const,
        source: "df.plot(figsize=(10, 5))\nplt.title('Visão geral')\nplt.show()",
      },
    ];
    void runPython('notebook', () =>
      generatePythonNotebook({ title: pythonTitle, cells })
    );
  };

  // Série do gráfico extraída dos pares "rótulo valor" do prompt/itens reais.
  const chartSeries = () => {
    const series: Array<{ label: string; value: number }> = [];
    for (const raw of [prompt, ...pythonItems].join('\n').split('\n')) {
      const match = /([A-Za-zÀ-ÿ]{2,})\D{0,6}(\d+(?:[.,]\d+)?)/.exec(raw);
      if (!match) continue;
      const value = Number(match[2].replace(',', '.'));
      if (Number.isFinite(value)) series.push({ label: match[1], value });
    }
    return series.slice(0, 8);
  };

  const generateLocalChart = () => {
    const series = chartSeries();
    if (series.length === 0) {
      setPythonError(
        'Inclua pares “rótulo valor” no prompt (ex.: “Jan 120, Fev 80”) para gerar o gráfico.'
      );
      return;
    }
    void runPython('chart', () =>
      generatePythonChart({
        title: pythonTitle,
        labels: series.map((item) => item.label),
        values: series.map((item) => item.value),
        kind: 'bar',
      })
    );
  };

  const generateLocalDashboard = () => {
    const items = pythonItems.length > 0 ? pythonItems : [pythonTitle];
    void runPython('dashboard', () =>
      generatePythonDashboard({
        title: pythonTitle,
        kpis: [
          { label: 'Itens', value: String(items.length) },
          { label: 'Caracteres', value: String(items.join(' ').length) },
        ],
        columns: ['#', 'Descrição'],
        rows: items.map((item, index) => [index + 1, item]),
      })
    );
  };

  const generateLocalDocument = () => {
    const items = pythonItems.length > 0 ? pythonItems : [pythonTitle];
    void runPython('document', () =>
      generatePythonDocument({
        title: pythonTitle,
        sections: items.map((item, index) => ({
          title: `Tópico ${index + 1}`,
          bullets: [item],
        })),
      })
    );
  };

  const modelOptions = useMemo(() => {
    const options = [...GEMINI_IMAGE_MODELS];
    const seen = new Set(options.map((option) => option.value));
    for (const item of externalImageModels) {
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      options.push({ value: item.name, label: `${item.name} (${item.provider})` });
    }
    return options;
  }, [externalImageModels]);

  const providerAvailable =
    !gallery || gallery.gemini_configured || externalImageModels.length > 0 || !modelsLoaded;
  const showProviderWarning =
    gallery !== null &&
    !gallery.gemini_configured &&
    modelsLoaded &&
    externalImageModels.length === 0;
  const modelUsesSize = model === 'gemini-nano-banana-2.1';

  // Jobs de vídeo em execução são atualizados a cada 4s enquanto a aba está visível.
  const runningKey = useMemo(
    () =>
      (gallery?.videos ?? [])
        .filter((job) => job.status === 'running')
        .map((job) => job.id)
        .join(','),
    [gallery]
  );

  useEffect(() => {
    if (!visible || !runningKey) return;
    const ids = runningKey.split(',');
    let cancelled = false;
    const tick = async () => {
      for (const id of ids) {
        try {
          const job = await pollStudioVideo(id);
          if (cancelled) return;
          setGallery((prev) =>
            prev
              ? {
                  ...prev,
                  videos: prev.videos.map((item) => (item.id === job.id ? job : item)),
                }
              : prev
          );
        } catch {
          // Job pode ter saído da memória do servidor; a galeria será recarregada depois.
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [runningKey, visible]);

  const generate = async (override?: {
    prompt?: string;
    aspectRatio?: ImageAspectRatio;
    model?: string;
    reference?: ReferenceImage | null;
  }) => {
    const finalPrompt = (override?.prompt ?? prompt).trim();
    if (!finalPrompt) {
      setActionError('Descreva a mídia antes de gerar.');
      promptRef.current?.focus();
      return;
    }
    const finalModel = override?.model ?? model;
    const finalAspect = override?.aspectRatio ?? aspect;
    const finalReference = override?.reference !== undefined ? override.reference : reference;
    setIsGenerating(true);
    setActionError(null);
    setNotice(null);
    try {
      const asset = await generateStudioImage({
        prompt: finalPrompt,
        model: finalModel,
        aspectRatio: finalAspect,
        imageSize: finalModel === 'gemini-nano-banana-2.1' ? imageSize : undefined,
        referenceImageBase64: finalReference?.base64,
        referenceMimeType: finalReference?.mimeType,
      });
      setGallery((prev) =>
        prev
          ? {
              ...prev,
              images: [asset, ...prev.images.filter((item) => item.id !== asset.id)].slice(0, 24),
            }
          : { gemini_configured: true, images: [asset], videos: [] }
      );
      setSelectedId(asset.id);
      setNotice(
        asset.editedFromReference
          ? 'Imagem editada a partir da referência.'
          : 'Imagem gerada e adicionada à galeria.'
      );
    } catch (reason) {
      setActionError(errorMessage(reason, 'Não foi possível gerar a mídia.'));
    } finally {
      setIsGenerating(false);
    }
  };

  const regenerate = (asset: MediaAsset) => {
    if (!isImageAsset(asset)) return;
    setPrompt(asset.prompt);
    setAspect(asset.aspectRatio);
    setModel(asset.model);
    void generate({
      prompt: asset.prompt,
      aspectRatio: asset.aspectRatio,
      model: asset.model,
    });
  };

  const createVariation = (asset: MediaAsset) => {
    if (!isImageAsset(asset)) return;
    const parsed = dataUrlToImageReference(asset.dataUrl);
    if (!parsed) {
      setActionError(
        'Esta imagem não está armazenada em base64; não é possível reutilizá-la como referência.'
      );
      return;
    }
    const variationReference: ReferenceImage = {
      name: `${asset.id}.png`,
      mimeType: parsed.mimeType,
      base64: parsed.base64,
      dataUrl: asset.dataUrl,
    };
    const variationPrompt = `${asset.prompt} · variação`;
    setReference(variationReference);
    setPrompt(variationPrompt);
    setAspect(asset.aspectRatio);
    setModel(asset.model);
    void generate({
      prompt: variationPrompt,
      aspectRatio: asset.aspectRatio,
      model: asset.model,
      reference: variationReference,
    });
  };

  const removeAsset = async (asset: MediaAsset) => {
    setDeletingId(asset.id);
    setActionError(null);
    try {
      await deleteMediaAsset(asset.id);
      setGallery((prev) =>
        prev
          ? {
              ...prev,
              images: prev.images.filter((item) => item.id !== asset.id),
              videos: prev.videos.filter((item) => item.id !== asset.id),
            }
          : prev
      );
      if (selectedId === asset.id) setSelectedId(null);
      setNotice('Item removido da galeria.');
    } catch (reason) {
      setActionError(errorMessage(reason, 'Não foi possível remover o item.'));
    } finally {
      setDeletingId(null);
    }
  };

  const downloadAsset = async (asset: MediaAsset) => {
    setActionError(null);
    try {
      if (isImageAsset(asset)) {
        const extension = (asset.mimeType.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const anchor = document.createElement('a');
        anchor.href = asset.dataUrl;
        anchor.download = `calmon-${asset.id}.${extension}`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setNotice('Download da imagem iniciado.');
      } else if (asset.status === 'completed' || asset.videoUrl) {
        const blob = await fetchVideoFile(asset.id);
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `calmon-${asset.id}.mp4`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        setNotice('Download do vídeo iniciado.');
      } else {
        setNotice('O vídeo ainda está sendo gerado; o download libera quando ficar pronto.');
      }
    } catch (reason) {
      setActionError(errorMessage(reason, 'Não foi possível baixar a mídia.'));
    }
  };

  const handleReferenceFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setActionError('Imagem de referência muito grande (máx. 5 MB).');
      return;
    }
    try {
      setReference(await readFileAsReference(file));
      setActionError(null);
    } catch (reason) {
      setActionError(errorMessage(reason, 'Falha ao carregar a imagem de referência.'));
    }
  };

  const applyTag = (tag: string) => {
    setPrompt((prev) => (prev.includes(tag) ? prev : `${prev.trim()} ${tag}`.trim()));
  };

  const selectAsset = (asset: MediaAsset) => {
    setSelectedId(asset.id);
    if (isImageAsset(asset)) {
      setAspect(asset.aspectRatio);
      if (asset.imageSize) setImageSize(asset.imageSize);
    }
  };

  const selectedIsImage = selected ? isImageAsset(selected) : false;

  const previewStyle = selected
    ? {
        background: isImageAsset(selected) ? IMAGE_GRADIENT : 'linear-gradient(135deg, #C9BBA8 0%, #8E9A8B 100%)',
        transform: `scale(${zoom / 100})`,
      }
    : { transform: `scale(${zoom / 100})` };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Header */}
      <header className="px-7 pt-4 pb-3.5 border-b border-[#EAE6DF] flex items-center justify-between gap-4 flex-wrap shrink-0">
        <div>
          <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
            Estúdio de Mídias
          </h1>
          <div className="text-[12px] text-[#7A756C] mt-0.5">
            Ferramentas <span className="mx-1">/</span> Estúdio de Mídias
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void generate()}
            disabled={isGenerating}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
            <span>Gerar Nova</span>
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
          >
            <History className="w-3.5 h-3.5 text-[#57534E]" />
            <span>Histórico de Mídias</span>
          </button>
          <button
            type="button"
            onClick={() => setAdvancedOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#57534E]" />
            <span>Configurações avançadas</span>
          </button>
        </div>
      </header>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Preview Stage */}
        <section className="flex flex-col items-center gap-3">
          {loadingGallery && !gallery ? (
            <div className="w-full max-w-[520px] aspect-video rounded-2xl border border-[#E5E0D6] bg-[#FDFBF7] flex items-center justify-center gap-2 text-[12px] text-[#8C877E]">
              <Spinner label="Carregando galeria" /> Carregando galeria…
            </div>
          ) : galleryError && !gallery ? (
            <div className="w-full">
              <Alert tone="danger" title="Galeria indisponível">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{galleryError}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setLoadingGallery(true);
                      void loadGallery();
                    }}
                    className="cursor-pointer underline underline-offset-2"
                  >
                    Tentar novamente
                  </button>
                </div>
              </Alert>
            </div>
          ) : !selected ? (
            <EmptyState
              className="w-full"
              icon={<ImageIcon size={26} aria-hidden="true" />}
              title="Nenhuma mídia gerada ainda"
              description="Descreva o que você quer criar no prompt abaixo e clique em Gerar Mídia. As imagens e vídeos aparecem aqui e na galeria recente."
              action={
                <button
                  type="button"
                  onClick={() => promptRef.current?.focus()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
                >
                  <Plus className="w-3.5 h-3.5" /> Descrever mídia
                </button>
              }
            />
          ) : (
            <div
              className="w-full max-w-[520px] aspect-video rounded-2xl overflow-hidden border border-[#E5E0D6] shadow-[0_10px_28px_rgba(30,29,27,0.08)] relative transition-transform"
              style={previewStyle}
            >
              {isImageAsset(selected) ? (
                <img
                  src={selected.dataUrl}
                  alt={mediaAssetTitle(selected)}
                  className="w-full h-full object-cover"
                />
              ) : selected.status === 'completed' || selected.videoUrl ? (
                <video
                  key={selected.id}
                  src={selected.videoUrl || `/api/v1${videoFilePath(selected.id)}`}
                  controls
                  playsInline
                  className="w-full h-full object-contain bg-black"
                />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white">
                  <Film className="w-10 h-10 opacity-70" aria-hidden="true" />
                  <p className="m-0 text-[13px] font-medium">
                    {VIDEO_STATUS_LABEL[selected.status]}
                  </p>
                  <p className="m-0 max-w-[80%] text-center text-[11px] opacity-80">
                    {selected.progressMessage || selected.error || 'Processando no servidor…'}
                  </p>
                  {selected.status === 'running' ? <Spinner label="Gerando vídeo" className="text-white" /> : null}
                </div>
              )}

              {isGenerating ? (
                <div className="absolute inset-0 bg-[#1E1D1B]/35 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 text-white">
                  <Spinner label="Gerando mídia" className="h-6 w-6 text-white" />
                  <span className="text-[12px] font-medium">Gerando mídia…</span>
                </div>
              ) : null}

              {/* Top Overlays */}
              <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-black/45 backdrop-blur-sm text-white text-[11px] font-medium">
                {isImageAsset(selected)
                  ? `${selected.aspectRatio}${selected.imageSize ? ` · ${selected.imageSize}` : ''}`
                  : `${selected.resolution} · ${selected.duration}`}
              </div>

              <div className="absolute top-3 right-3 flex items-center gap-1.5">
                <button
                  type="button"
                  title="Baixar mídia"
                  aria-label="Baixar mídia"
                  onClick={() => void downloadAsset(selected)}
                  className="w-7 h-7 rounded-lg bg-black/45 backdrop-blur-sm text-white flex items-center justify-center hover:bg-black/65 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Tela cheia"
                  aria-label="Abrir mídia em tela cheia"
                  onClick={() => setFullscreenOpen(true)}
                  className="w-7 h-7 rounded-lg bg-black/45 backdrop-blur-sm text-white flex items-center justify-center hover:bg-black/65 transition-colors cursor-pointer"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Bottom Overlays */}
              <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-lg bg-black/45 backdrop-blur-sm text-white text-[11px] flex items-center gap-1.5">
                <Scan className="w-3 h-3" />
                <span>{selected.aspectRatio}</span>
              </div>

              <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-black/45 backdrop-blur-sm text-white text-[11px] max-w-[60%] truncate">
                {shortModelName(selected.model)} · {formatMediaDate(selected.createdAt)}
              </div>
            </div>
          )}

          {/* Preview Controls Bar */}
          <div className="w-full flex items-center justify-between gap-3 flex-wrap pt-1">
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]">
                <button
                  type="button"
                  aria-label="Diminuir zoom"
                  onClick={() => setZoom((z) => Math.max(70, z - 10))}
                  className="text-[#6E6A63] hover:text-[#1E1D1B] cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="tabular-nums font-medium">{zoom}%</span>
                <button
                  type="button"
                  aria-label="Aumentar zoom"
                  onClick={() => setZoom((z) => Math.min(130, z + 10))}
                  className="text-[#6E6A63] hover:text-[#1E1D1B] cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => setZoom(100)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                <Scan className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Fit</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => (selected ? regenerate(selected) : undefined)}
                disabled={!selectedIsImage || isGenerating}
                title={selectedIsImage ? undefined : 'Regenerar está disponível para imagens'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#57534E] ${isGenerating ? 'animate-spin' : ''}`}
                />
                <span>Regenerate</span>
              </button>
              <button
                type="button"
                onClick={() => (selected ? createVariation(selected) : undefined)}
                disabled={!selectedIsImage || isGenerating}
                title={selectedIsImage ? undefined : 'Variações estão disponíveis para imagens'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-[#57534E]" />
                <span>Variações</span>
              </button>
            </div>
          </div>
        </section>

        {galleryError && gallery ? (
          <Alert tone="danger" title="Falha ao atualizar a galeria">
            <div className="flex flex-wrap items-center gap-2">
              <span>{galleryError}</span>
              <button
                type="button"
                onClick={() => {
                  setLoadingGallery(true);
                  void loadGallery();
                }}
                className="cursor-pointer underline underline-offset-2"
              >
                Tentar novamente
              </button>
            </div>
          </Alert>
        ) : null}

        {/* Prompt & Settings Card */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Prompt Column */}
            <div className="lg:col-span-7">
              <label
                htmlFor="media-prompt"
                className="block text-[12.5px] font-semibold text-[#1E1D1B] mb-2"
              >
                Prompt de criação
              </label>
              <textarea
                id="media-prompt"
                ref={promptRef}
                rows={3}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={PROMPT_PLACEHOLDER}
                className="w-full rounded-xl bg-white border border-[#E5E0D6] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#2C2A27] resize-none focus:outline-none focus:border-[#C9C2B6]"
              />
              <div className="mt-2.5 flex items-center flex-wrap gap-1.5">
                {PROMPT_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => applyTag(tag)}
                    className="px-2.5 py-1 rounded-lg bg-[#F3F0EA] hover:bg-[#EAE5DC] border border-[#E8E4DC] text-[11px] text-[#4A4640] transition-colors cursor-pointer"
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>

            {/* Aspect Ratio Column */}
            <div className="lg:col-span-5">
              <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2">
                Proporção da imagem
              </div>
              <div className="flex flex-wrap gap-2">
                {ASPECT_OPTIONS.map((option) => {
                  const active = aspect === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setAspect(option.id)}
                      className={`px-3 py-1.5 rounded-xl border text-[12px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B] font-medium'
                          : 'bg-white border-[#E5E0D6] text-[#4A4640] hover:border-[#CFC9BD]'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {actionError ? (
            <Alert tone="danger" className="mt-4">
              {actionError}
            </Alert>
          ) : null}
          {notice ? (
            <Alert tone="info" className="mt-4">
              {notice}
            </Alert>
          ) : null}
          {showProviderWarning ? (
            <Alert tone="warning" title="Nenhum provedor de imagem configurado" className="mt-4">
              Adicione uma chave de imagem em Configurações &gt; Chaves de API (ou defina
              GEMINI_API_KEY no servidor) para gerar mídias.
            </Alert>
          ) : null}

          {/* Bottom Controls Row */}
          <div className="mt-4 pt-4 border-t border-[#EFECE5] flex items-center justify-between gap-2.5 flex-wrap">
            <div className="flex items-center flex-wrap gap-2">
              <div className="relative">
                <select
                  aria-label="Modelo de imagem"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  className="appearance-none h-9 pl-3 pr-8 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6] cursor-pointer"
                >
                  {modelOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              <div className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] flex items-center gap-2 text-[12px] text-[#4A4640]">
                <span>Resolução:</span>
                <select
                  aria-label="Resolução da imagem"
                  value={imageSize}
                  onChange={(event) => setImageSize(event.target.value as ImageResolution)}
                  disabled={!modelUsesSize}
                  title={
                    modelUsesSize
                      ? 'Resolução de saída do modelo'
                      : 'Disponível no modelo Nano Banana 2.1'
                  }
                  className="bg-transparent font-semibold text-[#1E1D1B] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {IMAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => void handleReferenceFile(event)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#57534E]" />
                <span>
                  {reference
                    ? `Referência: ${reference.name}`
                    : 'Adicionar imagem de referência (Image-to-Image)'}
                </span>
              </button>
              {reference ? (
                <>
                  <img
                    src={reference.dataUrl}
                    alt="Imagem de referência selecionada"
                    className="h-9 w-9 rounded-lg border border-[#E5E0D6] object-cover"
                  />
                  <button
                    type="button"
                    aria-label="Remover imagem de referência"
                    onClick={() => setReference(null)}
                    className="h-9 w-9 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#6E6A63] hover:border-[#CFC9BD] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => void generate()}
              disabled={isGenerating || !prompt.trim() || !providerAvailable}
              className="h-9 px-4 rounded-xl bg-[#ECE7DD] hover:bg-[#E2DCD0] border border-[#DDD6C8] text-[12.5px] font-medium text-[#1E1D1B] flex items-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
              <span>
                {isGenerating
                  ? 'Gerando...'
                  : reference
                    ? 'Editar Mídia'
                    : 'Gerar Mídia'}
              </span>
            </button>
          </div>
        </section>

        {/* Gerações Recentes */}
        <section className="pb-4">
          <div className="text-[12.5px] font-medium text-[#1E1D1B] mb-2.5">
            Gerações Recentes{' '}
            <span className="text-[#8C877E] font-normal">• {assets.length} mídias</span>
          </div>

          {loadingGallery && assets.length === 0 ? (
            <div className="flex items-center gap-2 text-[12px] text-[#8C877E]">
              <Spinner label="Carregando gerações" /> Carregando gerações…
            </div>
          ) : assets.length === 0 ? (
            <p className="m-0 text-[12px] text-[#8C877E]">
              Nenhuma geração ainda. As mídias criadas nesta sessão aparecem aqui.
            </p>
          ) : (
            <div className="flex items-center gap-3 overflow-x-auto thin-scroll pb-2">
              {assets.map((item) => {
                const active = item.id === selected?.id;
                const deleting = deletingId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`relative w-[136px] h-[82px] shrink-0 rounded-xl overflow-hidden border transition-all ${
                      active
                        ? 'border-[#8C877E] ring-2 ring-[#8C877E]/30'
                        : 'border-[#E5E0D6] hover:border-[#CFC9BD]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectAsset(item)}
                      title={mediaAssetTitle(item)}
                      aria-label={`Selecionar ${mediaAssetTitle(item)}`}
                      className="block h-full w-full cursor-pointer"
                    >
                      {isImageAsset(item) ? (
                        <img
                          src={item.dataUrl}
                          alt={mediaAssetTitle(item)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-[#D9CBB8] via-[#C9BBA8] to-[#8E9A8B] text-white">
                          <Film className="w-4 h-4" aria-hidden="true" />
                          <span className="px-1 text-center text-[9.5px] leading-tight">
                            {VIDEO_STATUS_LABEL[item.status]}
                          </span>
                        </span>
                      )}
                      <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-md bg-black/45 text-white flex items-center justify-center opacity-85">
                        <ExternalLink className="w-3 h-3" />
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Excluir ${mediaAssetTitle(item)}`}
                      disabled={deleting}
                      onClick={() => void removeAsset(item)}
                      className="absolute bottom-1.5 right-1.5 w-5 h-5 rounded-md bg-black/45 text-white flex items-center justify-center hover:bg-black/70 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {deleting ? (
                        <Spinner label="Excluindo" className="h-3 w-3 text-white" />
                      ) : (
                        <Trash2 className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Artefatos locais (Python) */}
        <section className="mb-4 flex flex-col gap-3 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                Artefatos locais (Python)
              </h2>
              <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
                Gera imagem PNG, animação GIF, planilha XLSX, slides PPTX e PDF localmente com o
                worker Python, sem modelo de IA.
              </p>
            </div>
            <Badge tone={pythonAvailable ? 'success' : 'warning'}>
              {pythonStatus
                ? pythonAvailable
                  ? 'Python online'
                  : 'Python offline'
                : 'Verificando…'}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'image', label: 'Imagem PNG', run: generateLocalImage },
                { id: 'animation', label: 'Animação GIF', run: generateLocalAnimation },
                { id: 'video', label: 'Vídeo MP4', run: generateLocalVideo },
                { id: 'spreadsheet', label: 'Planilha XLSX', run: generateLocalSpreadsheet },
                { id: 'slides', label: 'Slides PPTX', run: generateLocalSlides },
                { id: 'pdf', label: 'PDF', run: generateLocalPdf },
                { id: 'notebook', label: 'Notebook Jupyter', run: generateLocalNotebook },
                { id: 'chart', label: 'Gráfico PNG', run: generateLocalChart },
                { id: 'dashboard', label: 'Dashboard HTML', run: generateLocalDashboard },
                { id: 'document', label: 'Documento', run: generateLocalDocument },
              ] as const
            ).map((action) => (
              <button
                key={action.id}
                type="button"
                onClick={action.run}
                disabled={!pythonAvailable || pythonBusy !== null}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pythonBusy === action.id ? (
                  <Spinner label={`Gerando ${action.label}`} className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-[#57534E]" />
                )}
                {pythonBusy === action.id ? 'Gerando…' : action.label}
              </button>
            ))}
          </div>

          {pythonError ? <Alert tone="danger">{pythonError}</Alert> : null}
          {pythonNotice ? <Alert tone="info">{pythonNotice}</Alert> : null}

          {pythonArtifact ? (
            <div className="flex items-start gap-3 rounded-xl border border-[#EAE6DF] bg-white p-3">
              {pythonArtifact.mime_type.startsWith('image/') ? (
                <img
                  src={artifactDataUrl(pythonArtifact)}
                  alt={pythonArtifact.filename}
                  className="w-[160px] shrink-0 rounded-lg border border-[#E5E0D6] object-cover"
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">
                  {pythonArtifact.filename}
                </p>
                <p className="m-0 text-[10.5px] text-[#8C877E]">
                  {pythonArtifact.mime_type} · {artifactSizeLabel(pythonArtifact.size_bytes)}
                </p>
                <button
                  type="button"
                  onClick={() => downloadPythonArtifact(pythonArtifact)}
                  className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                >
                  <Download className="h-3 w-3" /> Baixar
                </button>
              </div>
            </div>
          ) : null}

          {pythonStatus && !pythonAvailable ? (
            <p className="m-0 text-[10.5px] text-[#8C877E]">
              Worker Python indisponível em {pythonStatus.url}. Inicie o sidecar para gerar
              artefatos locais.
            </p>
          ) : null}
        </section>
      </div>

      {historyOpen ? (
        <Modal
          title="Histórico de Mídias"
          description={`${gallery?.images.length ?? 0} imagens · ${gallery?.videos.length ?? 0} vídeos na sessão do servidor`}
          onClose={() => setHistoryOpen(false)}
          size="lg"
        >
          {assets.length === 0 ? (
            <EmptyState
              icon={<History size={22} aria-hidden="true" />}
              title="Histórico vazio"
              description="Gere uma imagem ou vídeo para começar o histórico."
            />
          ) : (
            <div className="flex flex-col gap-2">
              {assets.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
                >
                  {isImageAsset(item) ? (
                    <img
                      src={item.dataUrl}
                      alt={mediaAssetTitle(item)}
                      className="h-10 w-10 shrink-0 rounded-lg border border-[#E5E0D6] object-cover"
                    />
                  ) : (
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#E5E0D6] bg-[#EFECE5] text-[#6E6A63]">
                      <Film className="h-4 w-4" aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">
                      {mediaAssetTitle(item)}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone={isImageAsset(item) ? 'accent' : 'neutral'}>
                        {isImageAsset(item) ? 'Imagem' : `Vídeo · ${VIDEO_STATUS_LABEL[item.status]}`}
                      </Badge>
                      <span className="text-[10px] text-[#8C877E]">
                        {item.aspectRatio} · {shortModelName(item.model)} ·{' '}
                        {formatMediaDate(item.createdAt)}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        selectAsset(item);
                        setHistoryOpen(false);
                      }}
                      className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-1 text-[10.5px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                    >
                      Abrir
                    </button>
                    <button
                      type="button"
                      aria-label={`Baixar ${mediaAssetTitle(item)}`}
                      onClick={() => void downloadAsset(item)}
                      className="rounded-lg border border-[#E5E0D6] bg-white p-1 text-[#6E6A63] hover:border-[#CFC9BD]"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Excluir ${mediaAssetTitle(item)}`}
                      disabled={deletingId === item.id}
                      onClick={() => void removeAsset(item)}
                      className="rounded-lg border border-[#E5E0D6] bg-white p-1 text-[#6E6A63] hover:border-[#E8C3BE] hover:text-[#B4473A] disabled:opacity-50"
                    >
                      {deletingId === item.id ? (
                        <Spinner label="Excluindo" className="h-3 w-3" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Modal>
      ) : null}

      {advancedOpen ? (
        <Modal
          title="Configurações avançadas"
          description="Parâmetros enviados ao servidor na geração de mídia."
          onClose={() => setAdvancedOpen(false)}
          size="md"
          footer={
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setLoadingGallery(true);
                  void loadGallery();
                }}
                className="flex items-center gap-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Recarregar galeria
              </button>
              <button
                type="button"
                onClick={() => setAdvancedOpen(false)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-1.5 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
              >
                Fechar
              </button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Modelo de imagem" htmlFor="advanced-media-model">
              <SelectInput
                id="advanced-media-model"
                value={model}
                onChange={(event) => setModel(event.target.value)}
              >
                {modelOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <Field
              label="Resolução de saída"
              htmlFor="advanced-media-size"
              hint={
                modelUsesSize
                  ? 'Aplicada pelo modelo Nano Banana 2.1.'
                  : 'Só é enviada ao modelo Nano Banana 2.1.'
              }
            >
              <SelectInput
                id="advanced-media-size"
                value={imageSize}
                onChange={(event) => setImageSize(event.target.value as ImageResolution)}
                disabled={!modelUsesSize}
              >
                {IMAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <Field label="Proporção padrão" htmlFor="advanced-media-aspect">
              <SelectInput
                id="advanced-media-aspect"
                value={aspect}
                onChange={(event) => setAspect(event.target.value as ImageAspectRatio)}
              >
                {ASPECT_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <div className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2 text-[11.5px] text-[#6E6A63]">
              <p className="m-0">
                Provedor Gemini:{' '}
                <strong className="text-[#1E1D1B]">
                  {gallery?.gemini_configured ? 'configurado' : 'não configurado'}
                </strong>
              </p>
              <p className="m-0 mt-0.5">
                Modelos externos com capacidade de imagem:{' '}
                <strong className="text-[#1E1D1B]">{externalImageModels.length}</strong>
              </p>
              <p className="m-0 mt-0.5">
                A galeria do servidor guarda até 24 imagens e 12 vídeos por sessão.
              </p>
            </div>
          </div>
        </Modal>
      ) : null}

      {fullscreenOpen && selected ? (
        <Modal
          title={mediaAssetTitle(selected)}
          description={`${selected.aspectRatio} · ${shortModelName(selected.model)} · ${formatMediaDate(selected.createdAt)}`}
          onClose={() => setFullscreenOpen(false)}
          size="lg"
        >
          {isImageAsset(selected) ? (
            <img
              src={selected.dataUrl}
              alt={mediaAssetTitle(selected)}
              className="max-h-[70vh] w-full rounded-xl border border-[#E5E0D6] object-contain bg-[#1E1D1B]"
            />
          ) : selected.status === 'completed' || selected.videoUrl ? (
            <video
              src={selected.videoUrl || `/api/v1${videoFilePath(selected.id)}`}
              controls
              autoPlay
              playsInline
              className="max-h-[70vh] w-full rounded-xl bg-black"
            />
          ) : (
            <p className="m-0 text-[12px] text-[#6E6A63]">
              {VIDEO_STATUS_LABEL[selected.status]} ·{' '}
              {selected.progressMessage || selected.error || 'Aguarde o processamento.'}
            </p>
          )}
        </Modal>
      ) : null}
    </main>
  );
}
