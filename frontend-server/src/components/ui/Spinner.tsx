import { RefreshCw } from 'lucide-react';
import { cn } from './cn';

export interface SpinnerProps {
  /** Texto anunciado ao leitor de tela. */
  label?: string;
  className?: string;
}

/** Indicador de carregamento anunciado (`role="status"`). */
export function Spinner({ label = 'Carregando', className }: SpinnerProps) {
  return (
    <span role="status" aria-label={label} className="inline-flex">
      <RefreshCw className={cn('h-4 w-4 animate-spin text-[#8C877E]', className)} aria-hidden="true" />
    </span>
  );
}
