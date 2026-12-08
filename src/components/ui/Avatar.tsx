import React, { useState } from 'react';

export interface AvatarProps {
  name: string;
  src?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Avatar de usuário ou agente com fallback tipográfico acessível.
 * O tamanho é definido por classe (`ds-avatar--sm|md|lg`), sem style inline.
 */
export const Avatar: React.FC<AvatarProps> = ({
  name,
  src,
  size = 'md',
  className = '',
}) => {
  const [failed, setFailed] = useState(false);
  const initial = (name || 'U').trim().slice(0, 1).toUpperCase();

  return (
    <span
      className={`ds-avatar ds-avatar--${size} ${className}`.trim()}
      aria-label={name}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={name}
          onError={() => setFailed(true)}
          className="ds-avatar__img"
        />
      ) : (
        <span aria-hidden="true" className="ds-avatar__fallback">
          {initial}
        </span>
      )}
    </span>
  );
};
