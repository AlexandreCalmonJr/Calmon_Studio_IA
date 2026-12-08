import React from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  isLoading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  tone = 'danger',
  isLoading = false,
  onConfirm,
  onCancel,
}) => {
  const icon =
    tone === 'danger' ? (
      <Trash2 size={18} aria-hidden="true" />
    ) : (
      <AlertTriangle size={18} aria-hidden="true" />
    );

  const confirmVariant = tone === 'danger' ? 'danger' : 'primary';

  return (
    <Modal
      isOpen={isOpen}
      onClose={isLoading ? () => {} : onCancel}
      title={title}
      icon={icon}
      maxWidth="sm"
      footer={
        <>
          <button
            type="button"
            className="ds-btn ds-btn--secondary ds-btn--sm"
            onClick={onCancel}
            disabled={isLoading}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`ds-btn ds-btn--${confirmVariant} ds-btn--sm`}
            onClick={onConfirm}
            disabled={isLoading}
          >
            {isLoading ? 'Processando…' : confirmLabel}
          </button>
        </>
      }
    >
      <div role="alertdialog" aria-modal="true" className="ds-confirm__description">
        {description}
      </div>
    </Modal>
  );
};
