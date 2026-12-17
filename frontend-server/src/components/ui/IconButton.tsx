import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Nome acessível (vira aria-label e title). */
  label: string;
  size?: 'sm' | 'md';
}

/** Botão redondo só de ícone, com rótulo acessível obrigatório. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, size = 'sm', className, children, type = 'button', ...rest }, ref) => (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'flex cursor-pointer items-center justify-center rounded-full border border-[#E5E0D6] text-[#57534E] transition-colors hover:bg-[#F7F5F0] hover:text-[#1E1D1B] disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-7 w-7' : 'h-8 w-8',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  )
);
IconButton.displayName = 'IconButton';
