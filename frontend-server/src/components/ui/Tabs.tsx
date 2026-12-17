import type { ReactNode } from 'react';
import { cn } from './cn';

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
}

export interface TabsProps<T extends string> {
  items: ReadonlyArray<TabItem<T>>;
  value: T;
  onChange: (next: T) => void;
  /** Nome acessível do tablist. */
  label: string;
  className?: string;
}

/** Abas em pílula (padrão usado em Loja, Conhecimento, Pacotes). */
export function Tabs<T extends string>({ items, value, onChange, label, className }: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex flex-wrap items-center gap-1', className)}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={cn(
              'cursor-pointer rounded-lg px-3 py-1.5 text-[12px] transition-colors',
              active
                ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                : 'text-[#6E6A63] hover:bg-[#EFECE5]/60'
            )}
          >
            {item.label}
            {typeof item.count === 'number' ? ` (${item.count})` : ''}
          </button>
        );
      })}
    </div>
  );
}
