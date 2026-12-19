import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  FileText,
  Paperclip,
  Play,
  Settings,
  Slash,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import {
  compareChatModels,
  type ChatCompareResponse,
  type CompareSide,
} from '../lib/chat';
import { fetchModelsInventory } from '../lib/models';
import { MarkdownMessage } from './MarkdownMessage';

const formatLatency = (ms?: number | null): string =>
  typeof ms === 'number' ? `${(ms / 1000).toFixed(2)}s` : '--';

/** Uma coluna da comparação: seletor do modelo, telemetria real e resposta. */
function CompareColumn({
  side,
  model,
  models,
  onModelChange,
  onCopy,
  copied,
}: {
  side: CompareSide | null;
  model: string;
  models: string[];
  onModelChange: (value: string) => void;
  onCopy: () => void;
  copied: boolean;
}) {
  const telemetry = side?.telemetry ?? null;
  const metrics = [
    { label: 'Tempo de resposta', value: formatLatency(telemetry?.latency_ms) },
    {
      label: 'Velocidade',
      value:
        typeof telemetry?.tokens_per_sec === 'number'
          ? `${telemetry.tokens_per_sec.toFixed(1)} tokens/s`
          : '--',
    },
    {
      label: 'Tokens',
      value: typeof telemetry?.total_tokens === 'number' ? String(telemetry.total_tokens) : '--',
    },
    {
      label: 'Custo est.',
      value:
        typeof telemetry?.estimated_cost_usd === 'number'
          ? `$${telemetry.estimated_cost_usd.toFixed(4)}`
          : '--',
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-4">
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={model}
            onChange={(event) => onModelChange(event.target.value)}
            aria-label="Modelo da comparação"
            className="h-8 max-w-[240px] px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] focus:outline-none cursor-pointer"
          >
            {models.length === 0 ? <option value="">Nenhum modelo</option> : null}
            {models.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <span className="px-2.5 py-0.5 rounded-full bg-[#EFECE5] text-[11px] text-[#57534E]">
            {side ? `${side.provider} • ${side.execution_mode}` : 'aguardando execução'}
          </span>
        </div>

        <div className="mt-3.5 grid grid-cols-4 gap-2 pt-3 border-t border-[#EFECE5]">
          {metrics.map((metric) => (
            <div key={metric.label}>
              <div className="text-[10.5px] text-[#8C877E]">{metric.label}</div>
              <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5 tabular-nums">
                {metric.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex-1 flex flex-col justify-between">
        <div className="text-[13px] leading-[1.6] text-[#2C2A27] flex flex-col gap-3">
          {side?.error ? (
            <p role="alert" className="m-0 text-[#B4473A]">
              {side.error}
            </p>
          ) : side?.text ? (
            <MarkdownMessage content={side.text} />
          ) : (
            <p className="m-0 text-[#8C877E]">
              Execute a comparação para ver a resposta deste modelo.
            </p>
          )}
        </div>

        <div className="mt-5 pt-3 border-t border-[#EFECE5] flex items-center justify-between text-[12px] text-[#6E6A63]">
          <div className="flex items-center gap-3">
            <button type="button" className="hover:text-[#1E1D1B] cursor-pointer">
              <ThumbsUp className="w-3.5 h-3.5" />
            </button>
            <button type="button" className="hover:text-[#1E1D1B] cursor-pointer">
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onCopy}
              disabled={!side?.text}
              className="flex items-center gap-1 hover:text-[#1E1D1B] cursor-pointer disabled:cursor-default disabled:opacity-45"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-[#3A7D52]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? 'Copiado' : 'Copiar'}</span>
            </button>
          </div>

          <button
            type="button"
            title={side?.model_used ? `Modelo usado: ${side.model_used}` : 'Sem detalhes ainda'}
            className="flex items-center gap-1 hover:text-[#1E1D1B] cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Ver detalhes técnicos</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function CompareModelsPage() {
  const [prompt, setPrompt] = useState(
    'Explique o conceito de consistência eventual em sistemas distribuídos e dê um exemplo prático de aplicação.'
  );
  const [models, setModels] = useState<string[]>([]);
  const [leftModel, setLeftModel] = useState('');
  const [rightModel, setRightModel] = useState('');
  const [copiedSide, setCopiedSide] = useState<'left' | 'right' | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<ChatCompareResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchModelsInventory()
      .then((inventory) => {
        if (cancelled) return;
        const names = Array.from(
          new Set(
            [
              ...(inventory.local_models ?? []).map((model) => model.name),
              ...(inventory.online_models ?? []).map((model) => model.name),
            ].filter(Boolean)
          )
        );
        setModels(names);
        setLeftModel((current) => current || inventory.active_model || names[0] || '');
        setRightModel((current) => current || names[1] || names[0] || '');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopy = (side: 'left' | 'right', text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedSide(side);
    setTimeout(() => setCopiedSide(null), 1400);
  };

  const handleRun = useCallback(async () => {
    if (!prompt.trim() || isRunning) return;
    setIsRunning(true);
    setError(null);
    try {
      const data = await compareChatModels({
        prompt,
        leftModel: leftModel || undefined,
        rightModel: rightModel || undefined,
      });
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao comparar modelos.');
    } finally {
      setIsRunning(false);
    }
  }, [isRunning, leftModel, prompt, rightModel]);

  const handleExport = () => {
    if (!result) return;
    const lines = [
      `# Comparação de modelos`,
      '',
      `**Prompt:** ${result.prompt}`,
      '',
      `## ${result.left.model_used} (${result.left.provider})`,
      result.left.text || result.left.error || '(sem resposta)',
      '',
      `## ${result.right.model_used} (${result.right.provider})`,
      result.right.text || result.right.error || '(sem resposta)',
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'comparacao-modelos.md';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Breadcrumb */}
      <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Estúdio</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Modo Comparar</span>
      </div>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Header Row */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Comparar Modelos
            </h1>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Envie um prompt simultâneo e compare desempenho, latência e qualidade entre modelos
              locais e na nuvem.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => {
                setPrompt('');
                setResult(null);
                setError(null);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#57534E]" />
              <span>Limpar conversa</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5 text-[#57534E]" />
              <span>Configurações de Comparação</span>
            </button>
            <button
              type="button"
              onClick={handleExport}
              disabled={!result}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer disabled:cursor-default disabled:opacity-45"
            >
              <Download className="w-3.5 h-3.5 text-[#57534E]" />
              <span>Exportar Análise</span>
            </button>
          </div>
        </div>

        {error ? (
          <p
            role="alert"
            className="m-0 rounded-xl border border-[#E8C3BE] bg-[#F9E7E5] px-3.5 py-2.5 text-[12px] text-[#B4473A]"
          >
            {error}
          </p>
        ) : null}

        {/* Simultaneous Prompt Box */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] p-4 shadow-[0_2px_10px_rgba(30,29,27,0.03)]">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Digite um prompt para executar em ambos os modelos..."
            className="w-full resize-none bg-transparent text-[13px] text-[#1E1D1B] placeholder:text-[#8C877E] focus:outline-none leading-relaxed"
          />
          <div className="mt-3 pt-2.5 border-t border-[#EFECE5] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-3 text-[12px] text-[#57534E]">
              <button
                type="button"
                className="p-1.5 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
                title="Anexar"
              >
                <Paperclip className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                className="flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
              >
                <Slash className="w-3 h-3" />
                <span>Comandos</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Contexto de Projeto</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleRun()}
              disabled={isRunning || !prompt.trim()}
              className="px-4 py-2 rounded-xl bg-[#1E1D1B] hover:bg-[#33312D] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-default disabled:opacity-45"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{isRunning ? 'Executando...' : 'Executar em ambos'}</span>
            </button>
          </div>
        </section>

        {/* Side-by-Side Comparison */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pb-6">
          <CompareColumn
            side={result?.left ?? null}
            model={leftModel}
            models={models}
            onModelChange={setLeftModel}
            onCopy={() => handleCopy('left', result?.left.text ?? '')}
            copied={copiedSide === 'left'}
          />
          <CompareColumn
            side={result?.right ?? null}
            model={rightModel}
            models={models}
            onModelChange={setRightModel}
            onCopy={() => handleCopy('right', result?.right.text ?? '')}
            copied={copiedSide === 'right'}
          />
        </div>
      </div>
    </main>
  );
}
