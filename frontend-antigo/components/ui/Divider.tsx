import React from 'react';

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
