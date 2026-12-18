import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from './cn';

export type ModalSize = 'sm' | 'md' | 'lg';

export interface ModalProps {
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: ModalSize;
  className?: string;
}

const SIZE: Record<ModalSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
};

/** Diálogo modal do kit: fecha com Esc, clique no fundo ou botão X. */
export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  size = 'md',
  className,
}: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E1D1B]/30 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          'flex max-h-full w-full flex-col overflow-hidden rounded-2xl border border-[#E5E0D6] bg-[#F7F5F0] shadow-xl focus:outline-none',
          SIZE[size],
          className
        )}
      >
        <header className="flex items-start justify-between gap-3 border-b border-[#EAE6DF] px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="m-0 text-[15px] font-semibold text-[#1E1D1B]">
              {title}
            </h2>
            {description ? (
              <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#7A756C] transition-colors hover:bg-[#EFECE5] hover:text-[#1E1D1B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A6C]/60"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll px-5 py-4">{children}</div>
        {footer ? (
          <footer className="border-t border-[#EAE6DF] bg-[#F8F6F1] px-5 py-3">{footer}</footer>
        ) : null}
      </div>
    </div>
  );
}
