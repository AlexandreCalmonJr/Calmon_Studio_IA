import { useEffect, useState } from 'react';

/**
 * Classe aplicada em <html> enquanto o documento estiver oculto.
 * O CSS correspondente pausa animações infinitas (ver styles/base.css).
 */
export const PAGE_HIDDEN_CLASS = 'calmon-page-hidden';

/** Retorna true quando a página está visível (única fonte de verdade usada pelo app). */
export function isDocumentVisible(doc: Document): boolean {
  return doc.visibilityState !== 'hidden';
}

/** Mantém a classe global de visibilidade sincronizada com o estado do documento. */
export function syncDocumentVisibilityClass(doc: Document, visible: boolean): void {
  doc.documentElement.classList.toggle(PAGE_HIDDEN_CLASS, !visible);
}

/**
 * Assina `visibilitychange` no documento e devolve a função de cleanup.
 * Reutilizável fora de componentes (ex.: loops de requestAnimationFrame).
 */
export function subscribeDocumentVisibility(
  doc: Document,
  onChange: (visible: boolean) => void
): () => void {
  const handleVisibilityChange = () => onChange(isDocumentVisible(doc));
  doc.addEventListener('visibilitychange', handleVisibilityChange);
  return () => doc.removeEventListener('visibilitychange', handleVisibilityChange);
}

/**
 * Observa a visibilidade da página/documento.
 * Também aplica a classe global `calmon-page-hidden` em <html> quando oculto,
 * permitindo pausar animações CSS com uma única regra.
 */
export function usePageVisibility(): boolean {
  const [visible, setVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : isDocumentVisible(document)
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    syncDocumentVisibilityClass(document, isDocumentVisible(document));
    return subscribeDocumentVisibility(document, (nextVisible) => {
      syncDocumentVisibilityClass(document, nextVisible);
      setVisible(nextVisible);
    });
  }, []);

  return visible;
}
