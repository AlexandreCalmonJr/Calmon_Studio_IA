import type { ReactNode } from 'react';
import { cn } from './cn';

export interface PageHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/**
 * Cabeçalho padrão da área principal: título 21px, subtítulo muted e ações.
 * Mantém a mesma tipografia dos headers existentes (sem borda própria).
 */
export function PageHeader({ title, subtitle, actions, className }: PageHeaderProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-4 border-b border-[#EAE6DF] px-8 pb-4 pt-5',
        className
      )}
    >
      <div className="min-w-0">
        <h1 className="m-0 text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
          {title}
        </h1>
        {subtitle ? <p className="m-0 mt-1 text-[12.5px] text-[#7A756C]">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}
