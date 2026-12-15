import { useEffect, useRef } from 'react';
import { isDocumentVisible, subscribeDocumentVisibility } from './usePageVisibility';

/** API de timers injetável para testar o agendador sem depender do browser. */
export interface PollingTimers {
  setInterval: (handler: () => void, ms: number) => number;
  clearInterval: (handle: number) => void;
}

export interface VisibilityPolling {
  start: () => void;
  stop: () => void;
  isRunning: () => boolean;
}

/**
 * Agenda um `setInterval` que só roda enquanto iniciado.
 * Base testável do `usePollingWhileVisible` (sem React).
 */
export function createVisibilityPolling(
  callback: () => void,
  intervalMs: number,
  timers: PollingTimers
): VisibilityPolling {
  let handle: number | null = null;

  return {
    start() {
      if (handle !== null || intervalMs <= 0) return;
      handle = timers.setInterval(callback, intervalMs);
    },
    stop() {
      if (handle === null) return;
      timers.clearInterval(handle);
      handle = null;
    },
    isRunning: () => handle !== null,
  };
}

export interface PollingWhileVisibleOptions {
  /** Roda o callback uma vez ao ativar (mantém o fetch inicial dos efeitos antigos). */
  immediate?: boolean;
  /** Roda o callback imediatamente ao voltar a ficar visível (dados frescos ao retornar). */
  refreshOnResume?: boolean;
  /** Desliga o polling sem desmontar (ex.: quando não há job em andamento). */
  enabled?: boolean;
}

/**
 * Executa `callback` a cada `intervalMs` apenas enquanto a página/janela estiver
 * visível: pausa quando oculta, retoma quando visível e limpa no unmount.
 *
 * O callback é lido de um ref, então o intervalo não é recriado a cada render
 * (o ciclo de poll visível não muda de frequência).
 */
export function usePollingWhileVisible(
  callback: () => void,
  intervalMs: number,
  {
    immediate = false,
    refreshOnResume = false,
    enabled = true,
  }: PollingWhileVisibleOptions = {}
): void {
  const callbackRef = useRef(callback);

  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    if (
      !enabled ||
      intervalMs <= 0 ||
      typeof window === 'undefined' ||
      typeof document === 'undefined'
    ) {
      return;
    }

    const polling = createVisibilityPolling(() => callbackRef.current(), intervalMs, {
      setInterval: (handler, ms) => window.setInterval(handler, ms),
      clearInterval: (handle) => window.clearInterval(handle),
    });

    // O fetch inicial roda mesmo com a página oculta, como nos efeitos originais.
    if (immediate) callbackRef.current();

    let visible = isDocumentVisible(document);
    if (visible) polling.start();

    const unsubscribe = subscribeDocumentVisibility(document, (nextVisible) => {
      if (!nextVisible) {
        visible = false;
        polling.stop();
        return;
      }
      if (!visible && refreshOnResume) callbackRef.current();
      visible = true;
      polling.start();
    });

    return () => {
      unsubscribe();
      polling.stop();
    };
  }, [enabled, immediate, intervalMs, refreshOnResume]);
}
