import React, { useRef, useState } from 'react';
import { X, BookOpen, Copy, Check, FileText } from 'lucide-react';
import { MessageCitation } from '../../types';
import { useFocusTrap } from '../../shared/common/useFocusTrap';
import { Button, IconButton } from '../../components/ui';

interface CitationInspectorDrawerProps {
  citation: MessageCitation | null;
  onClose: () => void;
}

export const CitationInspectorDrawer: React.FC<CitationInspectorDrawerProps> = ({
  citation,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);

  useFocusTrap({ isOpen: Boolean(citation), containerRef: drawerRef, onClose });

  if (!citation) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(citation.excerpt || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignora
    }
  };

  return (
    <aside
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-label={`Trecho da fonte ${citation.index}: ${citation.title}`}
      style={{
        width: '360px',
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <BookOpen size={16} color="var(--accent-light)" />
          <span style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>
            Fonte [{citation.index}]
          </span>
        </div>
        <IconButton
          onClick={onClose}
          variant="ghost"
          size="xs"
          aria-label="Fechar inspetor de citação"
          icon={<X size={15} />}
        />
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div
          style={{
            padding: '12px',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-primary)',
            border: '1px solid var(--border-color)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-primary)' }}>
            <FileText size={14} color="var(--accent-light)" />
            <span>{citation.title}</span>
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            Tipo: {citation.source_type || 'documento'}
            {typeof citation.score === 'number' ? ` · relevância ${citation.score}` : ''}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Trecho utilizado na resposta
            </span>
            <Button onClick={handleCopy} variant="ghost" size="xs">
              {copied ? <Check size={12} color="#4ade80" /> : <Copy size={12} />}
              <span>{copied ? 'Copiado' : 'Copiar trecho'}</span>
            </Button>
          </div>
          <div
            style={{
              padding: '12px',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              fontSize: '0.82rem',
              lineHeight: 1.6,
              color: 'var(--text-primary)',
              whiteSpace: 'pre-wrap',
            }}
          >
            {citation.excerpt}
          </div>
        </div>
      </div>
    </aside>
  );
};
