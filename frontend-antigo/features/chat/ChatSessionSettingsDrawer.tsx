import React, { useEffect, useRef, useState } from 'react';
import { X, SlidersHorizontal, Check, Loader2 } from 'lucide-react';
import { ChatSessionSettings } from '../../types';
import { patchChatSession } from '../../api';
import { notify } from '../../shared/common/Toast';
import { useFocusTrap } from '../../shared/common/useFocusTrap';
import { Button, IconButton } from '../../components/ui';

interface ChatSessionSettingsDrawerProps {
  isOpen: boolean;
  sessionId: string;
  settings: ChatSessionSettings;
  onChange: (next: ChatSessionSettings) => void;
  onClose: () => void;
}

const THINKING_LEVELS: Array<{ value: NonNullable<ChatSessionSettings['thinking_level']>; label: string; desc: string }> = [
  { value: 'AUTO', label: 'Automático', desc: 'Deixa o modelo equilibrar velocidade e profundidade' },
  { value: 'LOW', label: 'Baixo (Rápido)', desc: 'Respostas diretas com menor latência' },
  { value: 'MEDIUM', label: 'Médio', desc: 'Equilíbrio entre raciocínio e agilidade' },
  { value: 'HIGH', label: 'Alto', desc: 'Análise profunda para arquitetura e código complexo' },
  { value: 'XHIGH', label: 'Máximo (XHIGH)', desc: 'Raciocínio estendido (Gemini 4 Pro/Flash)' },
];

export const ChatSessionSettingsDrawer: React.FC<ChatSessionSettingsDrawerProps> = ({
  isOpen,
  sessionId,
  settings,
  onChange,
  onClose,
}) => {
  const [thinkingLevel, setThinkingLevel] = useState<NonNullable<ChatSessionSettings['thinking_level']>>(
    settings.thinking_level || 'AUTO'
  );
  const [memoryScope, setMemoryScope] = useState<NonNullable<ChatSessionSettings['memory_scope']>>(
    settings.memory_scope || 'auto'
  );
  const [systemPromptOverride, setSystemPromptOverride] = useState(settings.system_prompt_override || '');
  const [saving, setSaving] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);

  useFocusTrap({ isOpen, containerRef: drawerRef, onClose });

  useEffect(() => {
    if (!isOpen) return;
    setThinkingLevel(settings.thinking_level || 'AUTO');
    setMemoryScope(settings.memory_scope || 'auto');
    setSystemPromptOverride(settings.system_prompt_override || '');
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: ChatSessionSettings = {
      thinking_level: thinkingLevel,
      memory_scope: memoryScope,
      system_prompt_override: systemPromptOverride.trim() || undefined,
    };
    setSaving(true);
    try {
      onChange(next);
      if (sessionId && !sessionId.startsWith('new_') && sessionId !== 'default') {
        await patchChatSession(sessionId, { settings: next }).catch(() => {});
      }
      notify('Ajustes da sessão aplicados.', 'success');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-label="Ajustes rápidos da sessão"
      data-testid="session-settings-drawer"
      style={{
        width: '340px',
        maxWidth: '92vw',
        height: '100%',
        backgroundColor: 'var(--bg-secondary)',
        borderLeft: '1px solid var(--border-color)',
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
        zIndex: 55,
      }}
    >
      <div
        style={{
          padding: '14px 16px',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <SlidersHorizontal size={16} color="var(--accent-light)" />
          <span style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>
            Ajustes da sessão
          </span>
        </div>
        <IconButton
          onClick={onClose}
          variant="ghost"
          size="xs"
          aria-label="Fechar ajustes da sessão"
          icon={<X size={15} />}
        />
      </div>

      <form
        onSubmit={handleSave}
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <label htmlFor="session-thinking-level" style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Nível de raciocínio (ThinkingLevel)
          </label>
          <select
            id="session-thinking-level"
            value={thinkingLevel}
            onChange={(e) => setThinkingLevel(e.target.value as NonNullable<ChatSessionSettings['thinking_level']>)}
            className="calmon-input"
            style={{ fontSize: '0.82rem', padding: '8px 10px' }}
          >
            {THINKING_LEVELS.map((lvl) => (
              <option key={lvl.value} value={lvl.value}>
                {lvl.label}
              </option>
            ))}
          </select>
          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
            {THINKING_LEVELS.find((l) => l.value === thinkingLevel)?.desc}
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <label htmlFor="session-memory-scope" style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Escopo de memória
          </label>
          <select
            id="session-memory-scope"
            value={memoryScope}
            onChange={(e) => setMemoryScope(e.target.value as NonNullable<ChatSessionSettings['memory_scope']>)}
            className="calmon-input"
            style={{ fontSize: '0.82rem', padding: '8px 10px' }}
          >
            <option value="auto">Automático (Segundo Cérebro + Projeto)</option>
            <option value="project_only">Somente documentos do Projeto</option>
            <option value="off">Desativado (conversa isolada)</option>
          </select>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <label htmlFor="session-system-prompt" style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            System prompt desta conversa (opcional)
          </label>
          <textarea
            id="session-system-prompt"
            rows={5}
            value={systemPromptOverride}
            onChange={(e) => setSystemPromptOverride(e.target.value)}
            placeholder="Instrução específica apenas para esta conversa (ex.: responda sempre em tópicos curtos com exemplos em TypeScript)."
            className="calmon-input"
            style={{ fontSize: '0.8rem', padding: '8px 10px', resize: 'vertical', lineHeight: 1.5 }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: 'auto', paddingTop: '8px', borderTop: '1px solid var(--border-subtle)' }}>
          <Button onClick={onClose} variant="secondary" size="sm">
            Cancelar
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={saving}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            <span>Aplicar ajustes</span>
          </Button>
        </div>
      </form>
    </aside>
  );
};
