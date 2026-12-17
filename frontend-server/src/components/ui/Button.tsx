import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'chip';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Para `chip`: estado selecionado (aria-pressed + destaque). */
  active?: boolean;
  icon?: ReactNode;
}

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-[#D98A6C] text-white border border-transparent hover:opacity-90',
  secondary:
    'bg-white border border-[#E5E0D6] text-[#1E1D1B] hover:border-[#CFC9BD]',
  ghost: 'bg-transparent border border-transparent text-[#4A4640] hover:bg-[#EFECE5]/60',
  chip: 'bg-white border border-[#E5E0D6] text-[#4A4640] hover:border-[#CFC9BD]',
};

const CHIP_ACTIVE = 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B] font-medium';

const SIZE: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-[12px] rounded-xl',
  md: 'px-4 py-2 text-[12.5px] rounded-xl',
};

/** Botão do novo frontend: variantes do protótipo em um só lugar. */
export function Button({
  variant = 'secondary',
  size = 'md',
  active = false,
  icon,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      aria-pressed={variant === 'chip' ? active : undefined}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A6C]/60',
        VARIANT[variant],
        variant === 'chip' && active && CHIP_ACTIVE,
        SIZE[size],
        className
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}
