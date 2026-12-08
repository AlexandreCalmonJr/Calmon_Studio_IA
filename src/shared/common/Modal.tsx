import React, { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useFocusTrap } from './useFocusTrap';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'full';
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
  maxWidth = 'lg',
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const subtitleId = useId();

  useFocusTrap({
    isOpen,
    containerRef: panelRef,
    onClose,
    lockBodyScroll: true,
    restoreFocus: true,
  });

  if (!isOpen) return null;

  const modalNode = (
    <div
      role="presentation"
      className="ds-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
        className={`ds-modal ds-modal--${maxWidth}`}
      >
        <div className="ds-modal__header">
          <div className="ds-modal__heading">
            {icon && (
              <div aria-hidden="true" className="ds-modal__icon">
                {icon}
              </div>
            )}
            <div>
              <h3 id={titleId} className="ds-modal__title">
                {title}
              </h3>
              {subtitle && (
                <p id={subtitleId} className="ds-modal__subtitle">
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="ds-btn ds-btn--ghost ds-btn--icon ds-btn--sm"
            title="Fechar (Esc)"
            aria-label="Fechar"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <div className="ds-modal__body">{children}</div>

        {footer && <div className="ds-modal__footer">{footer}</div>}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
