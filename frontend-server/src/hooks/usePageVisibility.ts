import { useEffect, useState } from 'react';

/** Retorna true quando a página está visível (mesma semântica do app antigo). */
export function isDocumentVisible(doc: Document): boolean {
  return doc.visibilityState !== 'hidden';
}

/**
 * Observa a visibilidade do documento.
 *
 * Versão enxuta para o frontend novo (sem a ponte desktop/Tauri): o wake word
 * pausa quando a aba fica oculta, liberando o microfone.
 */
export function usePageVisibility(): boolean {
  const [visible, setVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : isDocumentVisible(document)
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onChange = () => setVisible(isDocumentVisible(document));
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  return visible;
}
