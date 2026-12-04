import React, { useRef } from 'react';

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

export interface TabsProps<T extends string = string> {
  items: Array<TabItem<T>>;
  value: T;
  onChange: (next: T) => void;
  'aria-label': string;
  className?: string;
}

/**
 * Abas acessíveis com navegação por teclado (Setas Esquerda/Direita).
 */
export function Tabs<T extends string = string>({
  items,
  value,
  onChange,
  'aria-label': ariaLabel,
  className = '',
}: TabsProps<T>): React.ReactElement {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    let nextIdx = index;
    for (let i = 0; i < items.length; i += 1) {
      nextIdx = (nextIdx + step + items.length) % items.length;
      if (!items[nextIdx]?.disabled) {
        onChange(items[nextIdx].id);
        tabRefs.current[nextIdx]?.focus();
        return;
      }
    }
  };

  return (
    <div role="tablist" aria-label={ariaLabel} className={`ds-tabs ${className}`.trim()}>
      {items.map((item, idx) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
            className="ds-tab"
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

