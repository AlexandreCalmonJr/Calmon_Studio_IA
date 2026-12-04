import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

/**
 * Botão padronizado do Design System Calmon Core.
 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'secondary',
      size = 'md',
      loading = false,
      leftIcon,
      rightIcon,
      disabled,
      className = '',
      type = 'button',
      children,
      ...rest
    },
    ref
  ) => {
    const classes = ['ds-btn', `ds-btn--${variant}`, `ds-btn--${size}`, className]
      .filter(Boolean)
      .join(' ');

    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={classes}
        {...rest}
      >
        {loading ? <Loader2 size={15} className="spin" aria-hidden="true" /> : leftIcon}
        {children}
        {!loading ? rightIcon : null}
      </button>
    );
  }
);
Button.displayName = 'Button';

export interface IconButtonProps extends Omit<ButtonProps, 'leftIcon' | 'rightIcon' | 'children'> {
  'aria-label': string;
  icon: React.ReactNode;
}

/**
 * Botão compacto apenas com ícone e rótulo acessível obrigatório.
 */
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ icon, variant = 'ghost', size = 'md', className = '', ...rest }, ref) => {
    return (
      <Button
        ref={ref}
        variant={variant}
        size={size}
        className={`ds-btn--icon ${className}`.trim()}
        {...rest}
      >
        {icon}
      </Button>
    );
  }
);
IconButton.displayName = 'IconButton';

