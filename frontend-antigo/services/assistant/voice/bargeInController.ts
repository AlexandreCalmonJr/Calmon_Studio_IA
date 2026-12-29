/**
 * Controlador do barge-in do HUD (F3 / PR 10).
 *
 * Mantém o `BargeInMonitor` ligado somente enquanto o assistente fala e traduz
 * o disparo em três ações, nesta ordem:
 *   1. `stopAudio` — cala o TTS na hora;
 *   2. `notifyLive` — avisa a sessão Live (`live.barge_in`) quando existe;
 *   3. `resumeListening` — reabre o microfone e volta a ouvir.
 *
 * O disparo é idempotente por turno: um monitor pode emitir vários frames e o
 * HUD não deve reabrir o microfone duas vezes.
 */
import { BargeInMonitor } from './bargeInMonitor';

export interface BargeInPorts {
  stopAudio: () => void;
  notifyLive?: () => void;
  resumeListening: () => void;
}

export interface BargeInMonitorLike {
  start: () => Promise<boolean>;
  stop: () => void;
}

export interface BargeInControllerOptions {
  /** Injetável para teste; por padrão usa o monitor real de microfone. */
  createMonitor?: (onBargeIn: () => void) => BargeInMonitorLike;
}

export interface BargeInController {
  /** Liga o monitor. `false` mantém a interrupção manual (botão/Esc). */
  start: () => Promise<boolean>;
  stop: () => void;
  readonly isActive: boolean;
}

export function createBargeInController(
  ports: BargeInPorts,
  options: BargeInControllerOptions = {}
): BargeInController {
  const createMonitor =
    options.createMonitor ??
    ((onBargeIn: () => void): BargeInMonitorLike => new BargeInMonitor({ onBargeIn }));

  let monitor: BargeInMonitorLike | null = null;
  let active = false;
  let handled = false;

  const applyBargeIn = (): void => {
    if (!active || handled) return;
    handled = true;
    active = false;
    const current = monitor;
    monitor = null;
    try {
      current?.stop();
    } catch {
      // monitor já pode estar parado
    }
    try {
      ports.stopAudio();
    } catch {}
    try {
      ports.notifyLive?.();
    } catch {}
    try {
      ports.resumeListening();
    } catch {}
  };

  return {
    async start(): Promise<boolean> {
      if (active) return true;
      handled = false;
      const candidate = createMonitor(applyBargeIn);
      let started = false;
      try {
        started = await candidate.start();
      } catch {
        started = false;
      }
      if (!started) {
        try {
          candidate.stop();
        } catch {}
        return false;
      }
      monitor = candidate;
      active = true;
      return true;
    },
    stop(): void {
      const current = monitor;
      monitor = null;
      active = false;
      if (current) {
        try {
          current.stop();
        } catch {}
      }
    },
    get isActive(): boolean {
      return active;
    },
  };
}
