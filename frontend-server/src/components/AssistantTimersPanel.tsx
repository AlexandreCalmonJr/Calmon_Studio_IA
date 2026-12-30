import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock3, Plus, RefreshCw, X } from 'lucide-react';
import {
  cancelAssistantTimer,
  createAssistantTimer,
  listAssistantTimers,
  type AssistantTimer,
} from '../lib/timers';
import { subscribeRealtime } from '../lib/realtime';

const QUICK_DURATIONS = [
  { label: '1 min', seconds: 60 },
  { label: '5 min', seconds: 300 },
  { label: '10 min', seconds: 600 },
  { label: '25 min', seconds: 1500 },
  { label: '30 min', seconds: 1800 },
  { label: '60 min', seconds: 3600 },
];

function remainingLabel(deadline: string, now: number): string {
  const remaining = Math.max(0, Math.ceil((Date.parse(deadline) - now) / 1000));
  if (remaining === 0) return 'Concluído';
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

/** Controle de timers persistidos pelo backend Rust, integrado ao AI Studio. */
export function AssistantTimersPanel() {
  const [open, setOpen] = useState(false);
  const [timers, setTimers] = useState<AssistantTimer[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listAssistantTimers();
      setTimers(result.timers ?? []);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível carregar os timers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const unsubscribe = subscribeRealtime((event) => {
      if (event.type === 'assistant_notification') {
        const payload = event.payload as { kind?: string } | null;
        if (payload?.kind === 'timer') void refresh();
      }
    });
    const onTimersChanged = () => void refresh();
    window.addEventListener('calmon:timers-updated', onTimersChanged);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('calmon:timers-updated', onTimersChanged);
      unsubscribe();
    };
  }, [refresh]);

  const activeCount = useMemo(
    () => timers.filter((timer) => !timer.delivered_at && Date.parse(timer.scheduled_for) > now).length,
    [timers, now]
  );

  const start = async (seconds: number) => {
    setBusy(true);
    setError(null);
    try {
      await createAssistantTimer(seconds);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar o timer.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await cancelAssistantTimer(id);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível cancelar o timer.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative" data-popover-root="assistant-timers">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="Abrir timers"
        title="Timers"
        className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] text-[#4A4640] hover:bg-[#EFECE5] transition-colors cursor-pointer"
      >
        <Clock3 className="h-3.5 w-3.5 text-[#6E6A63]" />
        <span>Timers</span>
        {activeCount > 0 && (
          <span className="min-w-4 rounded-full bg-[#EAE6DF] px-1 text-center text-[10px] text-[#4A4640]">
            {activeCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 top-full z-40 mt-2 w-80 rounded-xl border border-[#E5E0D6] bg-white p-3 shadow-xl">
          <div className="flex items-center justify-between">
            <div>
              <p className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">Timers</p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">Persistidos localmente pelo Calmon</p>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              aria-label="Atualizar timers"
              className="rounded-md p-1 text-[#777168] hover:bg-[#F7F5F0] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-3">
            <p className="m-0 mb-1.5 text-[10.5px] font-medium uppercase tracking-wide text-[#8C877E]">Iniciar rápido</p>
            <div className="grid grid-cols-3 gap-1.5">
              {QUICK_DURATIONS.map((duration) => (
                <button
                  key={duration.seconds}
                  type="button"
                  disabled={busy}
                  onClick={() => void start(duration.seconds)}
                  className="flex items-center justify-center gap-1 rounded-lg border border-[#E5E0D6] px-2 py-1.5 text-[11px] text-[#4A4640] hover:bg-[#F7F5F0] disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  {duration.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-3 border-t border-[#EEEAE3] pt-2.5">
            <p className="m-0 mb-2 text-[10.5px] font-medium uppercase tracking-wide text-[#8C877E]">Ativos e recentes</p>
            {loading && timers.length === 0 ? (
              <p className="m-0 text-[11px] text-[#8C877E]">Carregando…</p>
            ) : timers.length === 0 ? (
              <p className="m-0 text-[11px] text-[#8C877E]">Nenhum timer registrado.</p>
            ) : (
              <div className="flex max-h-44 flex-col gap-2 overflow-y-auto">
                {timers.map((timer) => {
                  const completed = Boolean(timer.delivered_at) || Date.parse(timer.scheduled_for) <= now;
                  return (
                    <div key={timer.id} className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="m-0 truncate text-[11.5px] text-[#2C2A27]">{timer.title}</p>
                        <p className={`m-0 mt-0.5 text-[10.5px] ${completed ? 'text-[#3A7D52]' : 'text-[#8C877E]'}`}>
                          {completed ? 'Concluído' : remainingLabel(timer.scheduled_for, now)}
                        </p>
                      </div>
                      {!completed && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void cancel(timer.id)}
                          aria-label="Cancelar timer"
                          className="rounded-md p-1 text-[#8C877E] hover:bg-[#F7F5F0] hover:text-[#B4473A] disabled:opacity-50 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {error && <p className="m-0 mt-2 text-[11px] text-[#B4473A]" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
