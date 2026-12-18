import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** `surface` = branco sobre canvas; `subtle` = tom de apoio. */
  tone?: 'surface' | 'subtle';
  padding?: 'sm' | 'md' | 'lg';
}

const TONE = {
  surface: 'bg-white border-[#E5E0D6]',
  subtle: 'bg-[#FDFBF7] border-[#E8E3D9]',
} as const;

const PADDING = { sm: 'p-3', md: 'p-4', lg: 'p-6' } as const;

/** Superfície de conteúdo com cabeçalho opcional (título/descrição/ações). */
export function Card({
  title,
  description,
  actions,
  tone = 'surface',
  padding = 'md',
  className,
  children,
  ...rest
}: CardProps) {
  const hasHeader = Boolean(title || description || actions);
  return (
    <div
      className={cn(
        'rounded-2xl border shadow-[0_1px_2px_rgba(0,0,0,0.02)]',
        TONE[tone],
        PADDING[padding],
        className
      )}
      {...rest}
    >
      {hasHeader ? (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? (
              <h2 className="m-0 text-[13.5px] font-semibold text-[#1E1D1B]">{title}</h2>
            ) : null}
            {description ? (
              <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}
