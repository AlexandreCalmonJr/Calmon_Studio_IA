import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export interface NavItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  icon?: ReactNode;
  /** Ponto coral à direita no item ativo (rail principal). */
  indicator?: boolean;
}

/** Item de navegação lateral (sidebar principal e menus secundários). */
export function NavItem({
  active = false,
  icon,
  indicator = false,
  className,
  children,
  ...rest
}: NavItemProps) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-1.5 text-[13px] transition-colors',
        active
          ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
          : 'font-normal text-[#4A4640] hover:bg-[#EFECE5]/60',
        className
      )}
      {...rest}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        {icon ? <span className="flex shrink-0 items-center text-[#6E6A63]">{icon}</span> : null}
        <span className="truncate">{children}</span>
      </span>
      {active && indicator ? (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D98A6C]" />
      ) : null}
    </button>
  );
}

export interface NavGroupProps {
  title: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Grupo de navegação com título curto em caixa alta e itens empilhados. */
export function NavGroup({ title, children, className }: NavGroupProps) {
  return (
    <div className={cn('mt-5', className)}>
      <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[#8C877E]">{title}</div>
      <nav className="flex flex-col gap-0.5">{children}</nav>
    </div>
  );
}
