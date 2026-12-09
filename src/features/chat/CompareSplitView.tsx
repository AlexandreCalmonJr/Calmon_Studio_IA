import React, { useState } from 'react';
import { Columns2, Play, Loader2, Check, X, AlertCircle } from 'lucide-react';
import { compareChatModels } from '../../api';
import { CompareModelSideResult, MessageTelemetry } from '../../types';
import { FormattedChatModel } from '../../services/chat/chatModels';
import { MarkdownMessage } from './MarkdownMessage';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

interface CompareSplitViewProps {
  availableModels: FormattedChatModel[];
  systemPrompt?: string;
  onAdoptResponse: (
    prompt: string,
    modelUsed: string,
    answerText: string,
    telemetry?: MessageTelemetry | null
  ) => void;
  onClose: () => void;
}

const FALLBACK_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite' },
  { id: 'qwen2.5-coder:7b', label: 'qwen2.5-coder:7b' },
  { id: 'llama3.2:3b', label: 'llama3.2:3b' },
];

export const CompareSplitView: React.FC<CompareSplitViewProps> = ({
  availableModels,
  systemPrompt,
  onAdoptResponse,
  onClose,
}) => {
  const modelOptions =
    availableModels.length >= 2
      ? availableModels.map((m) => ({ id: m.id, label: `${m.label} (${m.provider})` }))
      : FALLBACK_MODELS;

  const [leftModel, setLeftModel] = useState(modelOptions[0]?.id || 'gemini-4-hydrogen');
  const [rightModel, setRightModel] = useState(
    modelOptions[1]?.id || modelOptions[0]?.id || 'gemini-3.1-flash-lite'
  );
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{
    prompt: string;
    left: CompareModelSideResult;
    right: CompareModelSideResult;
  } | null>(null);

  const handleRunCompare = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = prompt.trim();
    if (!cleaned) {
      notify('Digite um prompt para comparar os dois modelos.', 'warning');
      return;
    }
    setRunning(true);
    try {
      const res = await compareChatModels({
        prompt: cleaned,
        left_model: leftModel,
        right_model: rightModel,
        system_prompt: systemPrompt,
      });
      setResult(res);
    } catch (err: any) {
      notify(err?.message || 'Erro ao executar comparação paralela.', 'error');
    } finally {
      setRunning(false);
    }
  };

  const renderColumn = (side: CompareModelSideResult, label: string) => (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 'var(--radius-lg)',
        border: '1px solid var(--border-color)',
        backgroundColor: 'var(--bg-secondary)',
        overflow: 'hidden',
        minHeight: '280px',
      }}
    >
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
          <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
            {side.model_used || side.requested_model}
          </span>
          <span className="tabular-nums" style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
            {label} · {side.execution_mode} · {side.provider}
            {side.telemetry ? ` · ${side.telemetry.latency_ms} ms · ${side.telemetry.tokens_per_sec} tok/s · ${side.telemetry.total_tokens} tok` : ''}
          </span>
        </div>

        {!side.error && side.text && (
          <Button
            type="button"
            onClick={() => {
              onAdoptResponse(result!.prompt, side.model_used || side.requested_model, side.text, side.telemetry);
              notify(`Resposta de ${side.model_used || side.requested_model} adotada na conversa.`, 'success');
              onClose();
            }}
            variant="primary"
            size="xs"
          >
            <Check size={12} />
            <span>Continuar com esta resposta</span>
          </Button>
        )}
      </div>

      <div style={{ flex: 1, padding: '14px', overflowY: 'auto', fontSize: '0.86rem', lineHeight: 1.55 }}>
        {side.error ? (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', color: 'var(--danger-color)', fontSize: '0.82rem' }}>
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{side.error}</span>
          </div>
        ) : (
          <MarkdownMessage content={side.text} />
        )}
      </div>
    </div>
  );

  return (
    <section
      data-testid="compare-split-view"
      aria-label="Comparação lado a lado de dois modelos"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        padding: '18px 20px',
        overflowY: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Columns2 size={17} color="var(--accent-light)" />
          <div>
            <h2 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-primary)' }}>
              Comparar 2 modelos lado a lado
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              Envie o mesmo prompt em paralelo, compare latência, velocidade e qualidade, e continue com o vencedor.
            </p>
          </div>
        </div>
        <Button type="button" onClick={onClose}
          variant="secondary"
          size="xs">
          <X size={13} />
          <span>Voltar ao chat</span>
        </Button>
      </div>

      <form
        onSubmit={handleRunCompare}
        style={{
          padding: '14px',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border-color)',
          backgroundColor: 'var(--bg-secondary)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Modelo A
            <select
              aria-label="Selecionar Modelo A"
              value={leftModel}
              onChange={(e) => setLeftModel(e.target.value)}
              className="calmon-input"
              style={{ fontSize: '0.8rem', padding: '7px 9px' }}
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Modelo B
            <select
              aria-label="Selecionar Modelo B"
              value={rightModel}
              onChange={(e) => setRightModel(e.target.value)}
              className="calmon-input"
              style={{ fontSize: '0.8rem', padding: '7px 9px' }}
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Digite o prompt para avaliar nos dois modelos simultaneamente..."
          aria-label="Prompt de comparação entre modelos"
          className="calmon-input"
          style={{ fontSize: '0.84rem', padding: '9px 11px', resize: 'vertical' }}
        />

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button type="submit" disabled={running || !prompt.trim()}
            variant="primary"
            size="sm">
            {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            <span>{running ? 'Comparando em paralelo…' : 'Executar comparação'}</span>
          </Button>
        </div>
      </form>

      {result && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: '14px',
            flex: 1,
          }}
        >
          {renderColumn(result.left, 'Modelo A')}
          {renderColumn(result.right, 'Modelo B')}
        </div>
      )}
    </section>
  );
};
