import React, { useEffect } from 'react';
import { Check, ChevronDown, Cloud, Cpu, Sparkles } from 'lucide-react';

export interface ChatModelOption {
  id: string;
  label: string;
  provider?: string;
  badge?: string;
  isCloud?: boolean;
}

export interface ChatModelMenuProps {
  options: ChatModelOption[];
  selectedId: string | null;
  open: boolean;
  onToggle: () => void;
  onSelect: (id: string | null) => void;
  onClose?: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  menuRef?: React.Ref<HTMLDivElement>;
  placement?: 'above' | 'below';
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  title?: string;
  autoLabel?: string;
  autoHint?: string;
  emptyLabel?: string;
  showEffortOnTrigger?: boolean;
}

const ModelIcon: React.FC<{ isCloud?: boolean; selected?: boolean }> = ({ isCloud, selected }) => {
  if (isCloud === undefined) {
    return <Cpu size={13} aria-hidden="true" />;
  }
  return isCloud ? (
    <Cloud size={13} aria-hidden="true" />
  ) : (
    <Cpu size={13} className={selected ? 'is-selected' : ''} aria-hidden="true" />
  );
};

/**
 * Seletor de modelo compartilhado entre o cabeçalho do Chat e o compositor.
 * Estado de abertura é controlado pelo consumidor para coordenar outros menus.
 */
export const ChatModelMenu: React.FC<ChatModelMenuProps> = ({
  options,
  selectedId,
  open,
  onToggle,
  onSelect,
  onClose,
  buttonRef,
  menuRef,
  placement = 'below',
  className = '',
  triggerClassName = '',
  menuClassName = '',
  title = 'Modelos disponíveis',
  autoLabel = 'Automático',
  autoHint = 'Usa o modelo configurado em cada agente',
  emptyLabel = 'Nenhum modelo foi confirmado pela API.',
  showEffortOnTrigger = false,
}) => {
  const selected = options.find((option) => option.id === selectedId) || null;

  useEffect(() => {
    if (!open || !onClose) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <div className={`chat-model ${className}`.trim()}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={onToggle}
        className={`chat-model__trigger ${triggerClassName}`.trim()}
        title="Alternar modelo de IA ativo"
      >
        {selectedId === null ? (
          <Sparkles size={13} className="chat-model__icon chat-model__icon--accent" aria-hidden="true" />
        ) : (
          <ModelIcon isCloud={selected?.isCloud} selected />
        )}
        <span className="chat-model__label">{selected?.label || autoLabel}</span>
        {showEffortOnTrigger && (
          <span className="chat-model__effort hide-mobile">
            · {selected?.badge || 'Do agente'}
          </span>
        )}
        <ChevronDown size={12} className="chat-model__caret" aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={menuRef}
          role="listbox"
          aria-label="Selecionar modelo de IA"
          className={`chat-model__menu chat-model__menu--${placement} ${menuClassName}`.trim()}
        >
          <div className="chat-model__menu-header">
            <span>{title}</span>
            <span className="tabular-nums">{options.length + 1} opções</span>
          </div>

          <button
            type="button"
            role="option"
            aria-selected={selectedId === null}
            onClick={() => {
              onSelect(null);
              onClose?.();
            }}
            className={`chat-model__option ${selectedId === null ? 'is-active' : ''}`.trim()}
          >
            <span className="chat-model__option-main">
              <Sparkles size={14} className="chat-model__option-icon chat-model__icon--accent" aria-hidden="true" />
              <span className="chat-model__option-text">
                <span className="chat-model__option-title">Automático (Agente)</span>
                <span className="chat-model__option-sub">{autoHint}</span>
              </span>
            </span>
            {selectedId === null && <Check size={14} className="chat-model__check" aria-hidden="true" />}
          </button>

          <div className="chat-model__divider" />

          <div className="chat-model__list">
            {options.length === 0 && <p className="chat-model__empty">{emptyLabel}</p>}
            {options.map((option) => {
              const isSelected = selectedId === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onSelect(option.id);
                    onClose?.();
                  }}
                  className={`chat-model__option ${isSelected ? 'is-active' : ''}`.trim()}
                >
                  <span className="chat-model__option-main">
                    <ModelIcon isCloud={option.isCloud} selected={isSelected} />
                    <span className="chat-model__option-text">
                      <span className="chat-model__option-title chat-model__option-title--mono">
                        {option.label}
                      </span>
                      <span className="chat-model__option-sub">
                        {option.provider || (option.isCloud ? 'Nuvem' : 'Local')}
                      </span>
                    </span>
                  </span>
                  <span className="chat-model__option-meta">
                    {option.badge && <span className="chat-model__option-sub">{option.badge}</span>}
                    {isSelected && <Check size={14} className="chat-model__check" aria-hidden="true" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
