import { useEffect, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

let openDialogCount = 0;

interface UseFocusTrapOptions {
  isOpen: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onClose?: () => void;
  lockBodyScroll?: boolean;
  restoreFocus?: boolean;
}

/**
 * Traps keyboard Tab navigation inside an open modal/drawer, handles Escape,
 * optionally locks body scroll, and restores focus to the trigger element on close.
 */
export function useFocusTrap({
  isOpen,
  containerRef,
  onClose,
  lockBodyScroll = false,
  restoreFocus = true,
}: UseFocusTrapOptions): void {
  useEffect(() => {
    if (!isOpen) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    if (lockBodyScroll) {
      openDialogCount += 1;
      if (openDialogCount === 1) {
        document.body.dataset.modalScrollLock = document.body.style.overflow || '';
        document.body.style.overflow = 'hidden';
      }
    }

    const panel = containerRef.current;
    const getFocusable = (): HTMLElement[] => {
      if (!panel) return [];
      return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
    };

    if (panel && !panel.contains(document.activeElement)) {
      const initial = getFocusable()[0] ?? panel;
      initial?.focus();
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = getFocusable();
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === panel || !panel?.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panel?.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (lockBodyScroll) {
        openDialogCount = Math.max(0, openDialogCount - 1);
        if (openDialogCount === 0) {
          document.body.style.overflow = document.body.dataset.modalScrollLock ?? '';
          delete document.body.dataset.modalScrollLock;
        }
      }
      if (restoreFocus) {
        previouslyFocused?.focus?.();
      }
    };
  }, [isOpen, containerRef, onClose, lockBodyScroll, restoreFocus]);
}

