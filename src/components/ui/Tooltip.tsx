import React, { useId, useState } from 'react';

export interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactElement;
}

/**
 * Tooltip leve acionado por hover e foco de teclado.
 */
export const Tooltip: React.FC<TooltipProps> = ({ content, children }) => {
  const [open, setOpen] = useState(false);
  const tipId = useId();

  return (
    <span
      className="ds-tooltip-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <span aria-describedby={open ? tipId : undefined}>{children}</span>
      {open && (
        <span id={tipId} role="tooltip" className="ds-tooltip">
          {content}
        </span>
      )}
    </span>
  );
};
