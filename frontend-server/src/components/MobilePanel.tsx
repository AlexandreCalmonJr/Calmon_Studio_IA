import { useEffect, useState } from 'react';
import { Check, Copy, QrCode, RefreshCw, Smartphone, Terminal } from 'lucide-react';
import { createPairingTicket, type CompanionPairingTicket } from '../lib/mobile';
import { Alert, Badge, Button, Card } from './ui';

type CopyTarget = 'code' | 'url' | 'sync' | 'open' | null;

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function CopyButton({
  label,
  active,
  onCopy,
}: {
  label: string;
  active: boolean;
  onCopy: () => void;
}) {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onCopy}
      icon={
        active ? (
          <Check size={13} aria-hidden="true" />
        ) : (
          <Copy size={13} aria-hidden="true" />
        )
      }
    >
      {active ? 'Copiado' : label}
    </Button>
  );
}

/**
 * Aba Celular & Mobile: gera o código curto de pareamento do companion
 * (com expiração) e instrui a abrir o projeto Android. Nenhuma credencial é
 * persistida no navegador; o bilhete vive só no estado desta tela.
 */
export function MobilePanel() {
  const [ticket, setTicket] = useState<CompanionPairingTicket | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<CopyTarget>(null);

  useEffect(() => {
    if (!ticket) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticket]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = (target: Exclude<CopyTarget, null>, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopied(target);
  };

  const generate = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await createPairingTicket(window.location.origin);
      setTicket(response.ticket);
      setNowMs(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao gerar o código de pareamento.');
    } finally {
      setLoading(false);
    }
  };

  const remaining = ticket ? Math.max(0, ticket.expiresAtMs - nowMs) : 0;
  const expired = Boolean(ticket) && remaining <= 0;
  const companionUrl = ticket
    ? `${ticket.hostUrl}/mobile-companion?code=${encodeURIComponent(ticket.code)}`
    : '';

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Parear o celular"
        description="Conecte o app companion sem digitar IP nem token longo."
        actions={<QrCode size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        <div className="flex flex-col gap-3">
          {!ticket ? (
            <p className="m-0 text-[12px] text-[#7A756C]">
              Gere um código curto de uso único. Ele vale por 90 segundos e não fica salvo neste
              navegador.
            </p>
          ) : (
            <div className="flex flex-col gap-3" role="status" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="m-0 text-[11px] uppercase tracking-wide text-[#8C877E]">Código</p>
                  <p className="m-0 font-mono text-[22px] font-semibold tracking-[0.12em] text-[#1E1D1B]">
                    {ticket.code}
                  </p>
                </div>
                <Badge tone={expired ? 'danger' : remaining < 30_000 ? 'warning' : 'success'}>
                  {expired ? 'Expirado' : `Expira em ${formatRemaining(remaining)}`}
                </Badge>
              </div>

              <p className="m-0 break-all text-[11px] text-[#7A756C]">
                Link do companion: <span className="text-[#2C2A27]">{companionUrl}</span>
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <CopyButton
                  label="Copiar código"
                  active={copied === 'code'}
                  onCopy={() => copy('code', ticket.code)}
                />
                <CopyButton
                  label="Copiar link"
                  active={copied === 'url'}
                  onCopy={() => copy('url', companionUrl)}
                />
                {expired ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={loading}
                    onClick={() => void generate()}
                    icon={<RefreshCw size={13} aria-hidden="true" />}
                  >
                    Gerar novo código
                  </Button>
                ) : null}
              </div>
            </div>
          )}

          {error ? (
            <Alert tone="danger" title="Falha no pareamento">
              {error}
            </Alert>
          ) : null}

          {!ticket || expired ? (
            <div>
              <Button variant="primary" size="sm" disabled={loading} onClick={() => void generate()}>
                {loading ? 'Gerando…' : 'Gerar código de pareamento'}
              </Button>
            </div>
          ) : null}

          <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[12px] text-[#4A4640]">
            <li>Abra o Calmon Companion no celular (ou o link acima, no mesmo celular).</li>
            <li>Digite o código exibido ou confirme o link aberto.</li>
            <li>Autorize o dispositivo; o código deixa de valer após o uso.</li>
          </ol>
          <p className="m-0 text-[11px] text-[#8C877E]">
            O celular precisa alcançar o endereço do servidor na rede local. Se você abriu o Studio
            em <span className="font-mono">127.0.0.1</span>, use o endereço da LAN para parear.
          </p>
        </div>
      </Card>

      <Card
        title="Projeto Android"
        description="App Capacitor (com.calmon.companion) empacotado a partir deste repositório."
        actions={<Smartphone size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        <div className="flex flex-col gap-3 text-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[#4A4640]">
              <Terminal size={13} aria-hidden="true" />
              Pasta do projeto: <span className="font-mono text-[#1E1D1B]">android/</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#7A756C]">Sincronizar o build web com o projeto nativo</span>
            <CopyButton
              label="Copiar comando"
              active={copied === 'sync'}
              onCopy={() => copy('sync', 'npx cap sync android')}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#7A756C]">Abrir no Android Studio</span>
            <CopyButton
              label="Copiar comando"
              active={copied === 'open'}
              onCopy={() => copy('open', 'npx cap open android')}
            />
          </div>
          <p className="m-0 text-[11px] text-[#8C877E]">
            Rode <span className="font-mono">npm run build</span> antes do sync para levar a UI
            atual ao APK.
          </p>
        </div>
      </Card>
    </div>
  );
}
