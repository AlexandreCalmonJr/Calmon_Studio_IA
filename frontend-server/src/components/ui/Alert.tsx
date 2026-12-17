import type { ReactNode } from 'react';
import { cn } from './cn';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

export interface AlertProps {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}

const TONE: Record<AlertTone, string> = {
  info: 'bg-[#EAF2F8] border-[#C7DCEA] text-[#2F6285]',
  success: 'bg-[#EAF3EC] border-[#C9E0CE] text-[#3A7D52]',
  warning: 'bg-[#FBF1DF] border-[#EAD9B2] text-[#8A6A24]',
  danger: 'bg-[#F9E7E5] border-[#E8C3BE] text-[#B4473A]',
};

/** Aviso contextual; tons de erro são anunciados como `alert`. */
export function Alert({ tone = 'info', title, children, className }: AlertProps) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed', TONE[tone], className)}
    >
      {title ? <p className="m-0 font-semibold">{title}</p> : null}
      {children ? <div className={title ? 'mt-0.5' : undefined}>{children}</div> : null}
    </div>
  );
}
