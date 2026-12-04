import React, { useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../shared/common/useFocusTrap';

export interface DrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  side?: 'left' | 'right';
  width?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

/**
 * Painel lateral acessível (Drawer) com focus trap, Escape e restauração de foco.
 */
export const Drawer: React.FC<DrawerProps> = ({
  isOpen,
  onClose,
  title,
  side = 'right',
  width = '380px',
  children,
  footer,
}) => {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useFocusTrap({ isOpen, containerRef: panelRef, onClose });

  if (!isOpen) return null;

  return (
    <div
      className={`ds-drawer-root ds-drawer-root--${side}`}
      role="presentation"
    >
      <button
        type="button"
        aria-label="Fechar painel lateral"
        className="ds-drawer__backdrop"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`ds-drawer__panel ds-drawer__panel--${side}`}
        style={{ width, maxWidth: '90vw' }}
      >
        <div className="ds-drawer__header">
          <h2 id={titleId} className="ds-drawer__title">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="ds-btn ds-btn--ghost ds-btn--sm ds-btn--icon"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="ds-drawer__body">{children}</div>
        {footer && <div className="ds-drawer__footer">{footer}</div>}
      </div>
    </div>
  );
};

