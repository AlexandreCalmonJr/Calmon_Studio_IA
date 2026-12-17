import type { ReactNode } from 'react';
import { cn } from './cn';

export interface SettingRowProps {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Linha de configuração: rótulo à esquerda (4 col) e controle à direita (8). */
export function SettingRow({ label, htmlFor, hint, children, className }: SettingRowProps) {
  return (
    <div className={cn('grid grid-cols-1 items-center gap-2 md:grid-cols-12', className)}>
      <label htmlFor={htmlFor} className="text-[12.5px] text-[#2C2A27] md:col-span-4">
        {label}
      </label>
      <div className="min-w-0 md:col-span-8">
        {children}
        {hint ? <p className="m-0 mt-1 text-[11px] text-[#8C877E]">{hint}</p> : null}
      </div>
    </div>
  );
}
