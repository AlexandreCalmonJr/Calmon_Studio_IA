import { useEffect, useState } from 'react';
import {
  Calendar,
  CloudSun,
  MapPin,
  Mic,
  MicOff,
  Monitor,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import { useLiveMode } from '../hooks/useLiveMode';

interface LiveModePageProps {
  onExit: () => void;
}

export function LiveModePage({ onExit }: LiveModePageProps) {
  const {
    phase,
    muted,
    level,
    startedAt,
    error,
    start,
    stop,
    toggleMute,
  } = useLiveMode();
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [videoOn, setVideoOn] = useState(false);
  const [showWidgets, setShowWidgets] = useState(true);

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  /** Encerra a sessão Live no backend e devolve ao AI Studio. */
  const handleExit = () => {
    void stop();
    onExit();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleExit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // handleExit depende de stop/onExit, ambos estáveis
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onExit, stop]);

  const seconds = startedAt ? Math.max(0, Math.floor((nowTick - startedAt) / 1000)) : 0;
  const mins = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secs = String(seconds % 60).padStart(2, '0');
  /** Em erro/encerrado o orbe vira o botão de tentar de novo. */
  const canStart = phase === 'error' || phase === 'closed' || phase === 'idle';
  const statusDot =
    phase === 'error'
      ? 'bg-[#D95B48]'
      : phase === 'connecting'
        ? 'bg-[#D9A35B]'
        : 'bg-[#3A9B5C]';
  const heading = muted
    ? 'Microfone silenciado'
    : phase === 'connecting'
      ? 'Conectando ao Modo Live…'
      : phase === 'processing'
        ? 'Processando sua fala…'
        : phase === 'speaking'
          ? 'Respondendo…'
          : phase === 'error'
            ? 'Modo Live indisponível'
            : 'Ouvindo em tempo real';
  const subtitle = error
    ? error
    : muted
      ? 'Clique em Mutar novamente para voltar a falar'
      : phase === 'processing'
        ? 'Transcrevendo e consultando o assistente'
        : phase === 'speaking'
          ? 'Fale para interromper a resposta'
          : phase === 'connecting'
            ? 'Abrindo a sessão de voz com o backend'
            : 'Pode falar naturalmente a qualquer momento';

  return (
    <div className="h-screen w-screen bg-[#F7F5F0] text-[#1E1D1B] flex flex-col overflow-hidden select-none">
      {/* Top Bar */}
      <header className="px-6 py-3 border-b border-[#EAE6DF] flex items-center justify-between shrink-0 bg-[#F7F5F0]">
        <button
          type="button"
          onClick={handleExit}
          title="Voltar ao AI Studio (Esc)"
          className="flex items-center gap-2.5 hover:opacity-75 transition-opacity cursor-pointer"
        >
          {/* Dotted Starburst Brand Icon */}
          <svg width="20" height="20" viewBox="0 0 24 24" className="text-[#1E1D1B]">
            <circle cx="12" cy="12" r="2" fill="currentColor" />
            <circle cx="12" cy="5" r="1.4" fill="currentColor" />
            <circle cx="12" cy="19" r="1.4" fill="currentColor" />
            <circle cx="5" cy="12" r="1.4" fill="currentColor" />
            <circle cx="19" cy="12" r="1.4" fill="currentColor" />
            <circle cx="7.2" cy="7.2" r="1.1" fill="currentColor" />
            <circle cx="16.8" cy="7.2" r="1.1" fill="currentColor" />
            <circle cx="7.2" cy="16.8" r="1.1" fill="currentColor" />
            <circle cx="16.8" cy="16.8" r="1.1" fill="currentColor" />
          </svg>
          <span className="text-[14px] font-semibold tracking-[-0.01em] text-[#1E1D1B]">
            Calmon Studio
          </span>
        </button>

        <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.02)] tabular-nums">
          <span className={`w-2 h-2 rounded-full ${statusDot}`} />
          <span>Live • {mins}:{secs}</span>
        </div>
      </header>

      {/* Center Stage */}
      <main className="flex-1 relative flex flex-col items-center justify-center px-6 overflow-hidden">
        {/* Floating Context Cards (Top-Left, Bottom-Left, Top-Right) */}
        {showWidgets && (
          <>
            {/* Weather Card */}
            <div className="hidden md:block absolute left-[8%] top-[16%] w-[235px] rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
                <MapPin className="w-3.5 h-3.5 text-[#7A756C]" />
                <span>Serpins, Portugal</span>
              </div>
              <div className="mt-2 flex items-center gap-2.5">
                <span className="text-[28px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-none">
                  16°C
                </span>
                <CloudSun className="w-6 h-6 text-[#4A4640] stroke-[1.6]" />
              </div>
              <div className="mt-2 text-[12px] text-[#4A4640]">
                Parcialmente nublado
              </div>
              <div className="mt-1 text-[11px] text-[#8C877E]">
                Umidade: 64% • Vento: 12 km/h
              </div>
            </div>

            {/* Next Event Card */}
            <div className="hidden md:block absolute left-[6%] bottom-[21%] w-[235px] rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
                <Calendar className="w-3.5 h-3.5 text-[#7A756C]" />
                <span>Próximo evento</span>
              </div>
              <div className="mt-2 text-[13.5px] font-semibold text-[#1E1D1B]">
                Reunião de projeto
              </div>
              <div className="mt-0.5 text-[12px] text-[#4A4640]">
                Hoje, às 15:00
              </div>
              <div className="mt-2 text-[11px] text-[#8C877E]">
                Com equipe Calmon Studio • Sala Virtual
              </div>
            </div>

            {/* System Status Card */}
            <div className="hidden md:block absolute right-[8%] top-[16%] w-[235px] rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#1E1D1B] mb-3">
                <Monitor className="w-3.5 h-3.5 text-[#57534E]" />
                <span>Status do Sistema</span>
              </div>

              <div className="flex flex-col gap-2.5">
                <div>
                  <div className="flex items-center justify-between text-[11.5px] mb-1">
                    <span className="text-[#4A4640]">CPU</span>
                    <span className="font-medium text-[#1E1D1B] tabular-nums">24%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                    <div className="h-full rounded-full bg-[#B4AEA2] w-[24%]" />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11.5px] mb-1">
                    <span className="text-[#4A4640]">Memória RAM</span>
                    <span className="font-medium text-[#1E1D1B] tabular-nums">48%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                    <div className="h-full rounded-full bg-[#B4AEA2] w-[48%]" />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11.5px] mb-1">
                    <span className="text-[#4A4640]">Bateria</span>
                    <span className="font-medium text-[#1E1D1B] tabular-nums">82%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                    <div className="h-full rounded-full bg-[#B4AEA2] w-[82%]" />
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {/* Glowing Live Orb */}
        <div
          className={`relative flex items-center justify-center mb-6 ${canStart ? 'cursor-pointer' : ''}`}
          role={canStart ? 'button' : undefined}
          tabIndex={canStart ? 0 : undefined}
          title={canStart ? 'Iniciar o Modo Live' : undefined}
          onClick={() => {
            if (canStart) void start();
          }}
          onKeyDown={(e) => {
            if (canStart && (e.key === 'Enter' || e.key === ' ')) void start();
          }}
        >
          <div
            className="absolute w-[270px] h-[270px] rounded-full blur-2xl opacity-75 pointer-events-none"
            style={{
              background:
                'radial-gradient(circle, rgba(238,166,134,0.45) 0%, rgba(238,184,158,0.18) 55%, transparent 75%)',
            }}
          />
          <div
            className="relative w-[184px] h-[184px] rounded-full"
            style={{
              background:
                'radial-gradient(circle at 30% 28%, rgba(255,252,248,0.98) 0%, rgba(252,231,216,0.92) 32%, rgba(242,193,167,0.88) 68%, rgba(235,179,152,0.92) 100%)',
              boxShadow:
                'inset -10px -14px 28px rgba(214,142,110,0.32), inset 8px 8px 20px rgba(255,255,255,0.9), 0 18px 45px -10px rgba(217,138,108,0.35)',
              transform: `scale(${1 + Math.min(0.08, level * 0.12)})`,
              transition: 'transform 120ms linear',
            }}
          />
        </div>

        {/* Waveform SVG */}
        <svg
          width="340"
          height="36"
          viewBox="0 0 340 36"
          className={`mb-5 overflow-visible ${phase === 'speaking' ? 'animate-pulse' : ''}`}
          style={{
            transform: `scaleY(${0.55 + level * 1.1})`,
            transformOrigin: 'center',
            transition: 'transform 120ms linear',
          }}
        >
          <path
            d="M 0 18 C 35 18, 55 18, 80 18 C 102 18, 114 8, 130 8 C 146 8, 158 28, 174 28 C 190 28, 202 6, 218 6 C 234 6, 246 24, 264 24 C 282 24, 298 18, 340 18"
            fill="none"
            stroke="#B49F92"
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity={muted ? 0.35 : 0.85}
          />
          <path
            d="M 0 18 C 40 18, 60 22, 85 22 C 105 22, 118 28, 136 28 C 152 28, 162 10, 178 10 C 194 10, 204 26, 222 26 C 238 26, 250 14, 268 14 C 286 14, 302 18, 340 18"
            fill="none"
            stroke="#C9B7AA"
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity={muted ? 0.25 : 0.7}
          />
        </svg>

        {/* Status Pill */}
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-[#FDFBF7] border border-[#E5E0D6] text-[12px] text-[#4A4640] shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
          <span className="w-2 h-2 rounded-full bg-[#D98A6C]" />
          <span>Modo Live • Mãos Livres</span>
        </div>

        {/* Heading & Subtitle */}
        <h1 className="mt-4 text-[26px] font-semibold tracking-[-0.02em] text-[#1E1D1B] text-center">
          {heading}
        </h1>
        <p className="mt-1.5 text-[13px] text-[#7A756C] text-center">{subtitle}</p>

        {/* Bottom Floating Control Dock */}
        <div className="mt-10 rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_8px_28px_rgba(30,29,27,0.08)] p-1.5 flex items-center gap-1.5 flex-wrap justify-center">
          <button
            type="button"
            onClick={() => void toggleMute()}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-[12.5px] font-medium transition-colors cursor-pointer ${
              muted
                ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B]'
                : 'bg-[#FDFBF7] border-[#E8D5C9] text-[#1E1D1B] hover:bg-[#F7F3EE]'
            }`}
          >
            {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span>Mutar</span>
          </button>

          <button
            type="button"
            onClick={() => setVideoOn((v) => !v)}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-[12.5px] font-medium transition-colors cursor-pointer ${
              videoOn
                ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B]'
                : 'bg-white border-[#E5E0D6] text-[#1E1D1B] hover:bg-[#F7F5F0]'
            }`}
          >
            {videoOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
            <span>Vídeo</span>
          </button>

          <button
            type="button"
            onClick={() => setShowWidgets((w) => !w)}
            title="Alternar widgets de contexto"
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-[12.5px] font-medium transition-colors cursor-pointer ${
              showWidgets
                ? 'bg-white border-[#E5E0D6] text-[#1E1D1B] hover:bg-[#F7F5F0]'
                : 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B]'
            }`}
          >
            <Monitor className="w-4 h-4" />
            <span>Compartilhar</span>
          </button>

          <button
            type="button"
            onClick={handleExit}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#D95B48] hover:bg-[#C64D3B] text-white text-[12.5px] font-medium transition-colors cursor-pointer"
          >
            <PhoneOff className="w-4 h-4" />
            <span>Encerrar</span>
          </button>
        </div>
      </main>
    </div>
  );
}
