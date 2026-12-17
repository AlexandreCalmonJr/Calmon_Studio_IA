import type { HTMLAttributes } from 'react';
import { cn } from './cn';

export interface PageProps extends HTMLAttributes<HTMLElement> {
  /** Rolagem no próprio main (padrão) ou contida para layouts com painel fixo. */
  scroll?: boolean;
}

/**
 * Casca da área principal do novo frontend. Mantém o fundo do canvas e evita
 * `<main>` aninhado: páginas embutidas devem ser renderizadas no lugar desta.
 */
export function Page({ scroll = true, className, children, ...rest }: PageProps) {
  return (
    <main
      className={cn(
        'flex h-full min-w-0 flex-1 flex-col bg-[#F7F5F0]',
        scroll ? 'overflow-y-auto thin-scroll' : 'overflow-hidden',
        className
      )}
      {...rest}
    >
      {children}
    </main>
  );
}
