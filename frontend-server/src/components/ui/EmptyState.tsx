import type { ReactNode } from 'react';
import { cn } from './cn';

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

/** Estado vazio padrão: ícone opcional, título, descrição e ação. */
export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#E5E0D6] bg-[#FDFBF7] px-6 py-10 text-center',
        className
      )}
    >
      {icon ? <div className="text-[#B4AEA2]">{icon}</div> : null}
      <p className="m-0 text-[13px] font-medium text-[#1E1D1B]">{title}</p>
      {description ? (
        <p className="m-0 max-w-[46ch] text-[12px] leading-relaxed text-[#7A756C]">{description}</p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
