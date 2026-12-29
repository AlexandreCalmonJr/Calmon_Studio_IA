import React, { useRef } from 'react';

export interface SegmentedOption<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  title?: string;
  disabled?: boolean;
}

export interface SegmentedProps<T extends string = string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  'aria-label': string;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Controle segmentado acessível (padrão de abas), com navegação por setas.
 * Substitui `calmon-segmented` e botões ad-hoc com `is-active`.
 */
export function Segmented<T extends string = string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  size = 'md',
  className = '',
}: SegmentedProps<T>): React.ReactElement {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    let nextIdx = index;
    for (let i = 0; i < options.length; i += 1) {
      nextIdx = (nextIdx + step + options.length) % options.length;
      if (!options[nextIdx]?.disabled) {
        onChange(options[nextIdx].id);
        btnRefs.current[nextIdx]?.focus();
        return;
      }
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`ds-segmented ${size === 'sm' ? 'ds-segmented--sm' : ''} ${className}`.trim()}
    >
      {options.map((option, index) => {
        const selected = option.id === value;
        return (
          <button
            key={option.id}
            ref={(el) => {
              btnRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onChange(option.id)}
            onKeyDown={(event) => handleKeyDown(index, event)}
            className={`ds-segmented__btn ${selected ? 'is-active' : ''}`.trim()}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
