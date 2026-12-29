import { useEffect, useState } from 'react';
import { getDesktopBridge } from '../services/desktop/desktopBridge';
import type { DesktopBridge } from '../services/desktop/types';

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

/** Subconjunto da ponte desktop usado pela visibilidade (facilita fakes). */
export type WindowVisibilityBridge = Pick<DesktopBridge, 'onMainWindowVisibilityChange'>;

/**
 * Assina a visibilidade da janela principal no shell nativo (Tauri).
 * Em navegador/Electron a ponte devolve no-op e só `visibilitychange` vale.
 */
export function subscribeWindowVisibility(
  bridge: WindowVisibilityBridge,
  onChange: (visible: boolean) => void
): () => void {
  return bridge.onMainWindowVisibilityChange((hidden) => onChange(!hidden));
}

/**
 * Assina `visibilitychange` do documento E o evento nativo da janela.
 *
 * O WebView2 no Windows não marca `document.visibilityState` como `hidden`
 * quando a janela é escondida; o evento do shell cobre esse caso. O estado
 * efetivo é visível apenas quando o documento e a janela nativa concordam.
 */
export function subscribeDocumentVisibility(
  doc: Document,
  onChange: (visible: boolean) => void,
  bridge: WindowVisibilityBridge = getDesktopBridge()
): () => void {
  let windowHidden: boolean | null = null;
  let last: boolean | null = null;

  const emit = () => {
    const visible = isDocumentVisible(doc) && windowHidden !== true;
    if (visible === last) return;
    last = visible;
    onChange(visible);
  };

  const handleVisibilityChange = () => emit();
  doc.addEventListener('visibilitychange', handleVisibilityChange);

  const unsubscribeWindow = subscribeWindowVisibility(bridge, (visible) => {
    windowHidden = !visible;
    emit();
  });

  return () => {
    doc.removeEventListener('visibilitychange', handleVisibilityChange);
    unsubscribeWindow();
  };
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
