import React from 'react';
import { Button, type ButtonProps } from './Button';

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
