import React, { useState } from 'react';

export interface AvatarProps {
  name: string;
  src?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const AVATAR_SIZE_PX: Record<NonNullable<AvatarProps['size']>, number> = {
  sm: 28,
  md: 36,
  lg: 48,
};

/**
 * Avatar de usuário ou agente com fallback tipográfico acessível.
 */
export const Avatar: React.FC<AvatarProps> = ({
  name,
  src,
  size = 'md',
  className = '',
}) => {
  const [failed, setFailed] = useState(false);
  const px = AVATAR_SIZE_PX[size];
  const initial = (name || 'U').trim().slice(0, 1).toUpperCase();

  return (
    <span
      className={`ds-avatar ${className}`.trim()}
      style={{ width: px, height: px }}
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

export interface DividerProps {
  orientation?: 'horizontal' | 'vertical';
  label?: string;
  className?: string;
}

export const Divider: React.FC<DividerProps> = ({
  orientation = 'horizontal',
  label,
  className = '',
}) => {
  if (orientation === 'vertical') {
    return <span role="separator" aria-orientation="vertical" className={`ds-divider-v ${className}`.trim()} />;
  }
  if (label) {
    return (
      <div role="separator" className={`ds-divider-labeled ${className}`.trim()}>
        <span>{label}</span>
      </div>
    );
  }
  return <hr className={`ds-divider ${className}`.trim()} />;
};

