import React, { lazy, Suspense, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, QrCode, Smartphone, Wifi } from 'lucide-react';
import { Alert, Button, Input, Tabs } from '../../../components/ui';
import { FormField, Grid, PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { notify } from '../../../shared/common/Toast';
import { emitAppEvent } from '../../../shared/state/appBus';
import styles from './MobileSection.module.css';

const AndroidMobileHubView = lazy(() =>
  import('../../mobile/AndroidMobileHubView').then((m) => ({ default: m.AndroidMobileHubView })),
);

export interface MobileSectionProps {
  mobileSubMode: 'pairing' | 'android_app';
  setMobileSubMode: (mode: 'pairing' | 'android_app') => void;
}

export const MobileSection: React.FC<MobileSectionProps> = ({
  mobileSubMode,
  setMobileSubMode,
}) => {
  const [mobileDiscovery, setMobileDiscovery] = useState<{
    server_url: string;
    local_ip: string;
    api_port: number;
    udp_beacon_port: number;
    status: string;
  } | null>(null);
  const [mobilePairDeviceName, setMobilePairDeviceName] = useState('Meu Celular Android');
  const [mobilePairToken, setMobilePairToken] = useState('');
  const [mobilePairQr, setMobilePairQr] = useState('');
  const [mobilePairLoading, setMobilePairLoading] = useState(false);
  const [mobilePairCopied, setMobilePairCopied] = useState(false);

  useEffect(() => {
    fetch('/api/v1/system/discovery')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.server_url) {
          setMobileDiscovery(data);
        }
      })
      .catch(() => {});
  }, []);

  const handleGenerateMobilePair = async () => {
    setMobilePairLoading(true);
    try {
      const response = await fetch('/api/v1/mobile/pair', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ device_name: mobilePairDeviceName.trim() || 'Android Device' }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || 'Não foi possível gerar o pareamento.');
      }
      if (data.device_token) {
        setMobilePairToken(data.device_token);
        const qrPayload =
          data.pairing_payload ||
          JSON.stringify({
            hub: 'calmon-hub',
            v: '3.0.1',
            url: data.server_url || mobileDiscovery?.server_url || window.location.origin,
            token: data.device_token,
            device_name: mobilePairDeviceName.trim(),
          });
        const qrUrl = await QRCode.toDataURL(qrPayload, {
          width: 240,
          margin: 2,
          color: { dark: '#000000', light: '#ffffff' }, // ds-allow-literal: contraste próprio do QR Code
        });
        setMobilePairQr(qrUrl);
        notify('QR Code de pareamento gerado.', 'success');
      }
    } catch (err: any) {
      notify(err.message || 'Falha ao emparelhar dispositivo', 'error');
    } finally {
      setMobilePairLoading(false);
    }
  };

  return (
    <>
      <PageHeader
        icon={<Smartphone size={18} aria-hidden />}
        title="Celular & Mobile"
        subtitle="Conecte seu smartphone via QR Code / rede local (LAN) ou gerencie o aplicativo Android."
      />

      <Tabs
        aria-label="Modo de celular e mobile"
        value={mobileSubMode}
        onChange={setMobileSubMode}
        items={[
          { id: 'pairing', label: 'Pareamento QR & LAN', icon: <QrCode size={14} aria-hidden /> },
          { id: 'android_app', label: 'App Mobile (Android)', icon: <Smartphone size={14} aria-hidden /> },
        ]}
      />

      {mobileSubMode === 'android_app' ? (
        <div className={styles.embedded}>
          <Suspense fallback={<Alert tone="info">A carregar App Mobile (Android)...</Alert>}>
            <AndroidMobileHubView />
          </Suspense>
        </div>
      ) : (
        <>
          <Section panel title="Servidor na rede local" subtitle="Descoberta automática por beacon UDP.">
            <div className={styles.row}>
              <div className={styles.statusGroup}>
                <span className={styles.statusIcon} data-online={Boolean(mobileDiscovery?.server_url)}>
                  <Wifi size={18} aria-hidden />
                </span>
                <div className={styles.statusInfo}>
                  <span className={styles.statusTitleLine}>
                    <strong className={styles.statusTitle}>
                      Servidor Calmon Studio na Rede Local
                    </strong>
                    <span
                      className={styles.statusText}
                      data-online={Boolean(mobileDiscovery?.server_url)}
                    >
                      <span className={styles.statusDot} aria-hidden />
                      {mobileDiscovery?.server_url ? 'Online' : 'Indisponível'}
                    </span>
                  </span>
                  <span className={styles.rowDesc}>
                    {mobileDiscovery?.server_url
                      ? `Beacon UDP ativo na porta ${mobileDiscovery.udp_beacon_port} · Descoberta por broadcast na LAN`
                      : 'Descoberta automática indisponível. Utilize o pareamento por QR Code abaixo.'}
                  </span>
                </div>
              </div>

              {mobileDiscovery?.server_url && (
                <Button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(mobileDiscovery.server_url);
                    notify('URL do servidor copiada.', 'success');
                  }}
                  variant="secondary"
                  size="sm"
                >
                  <Copy size={14} aria-hidden />
                  <span>Copiar URL</span>
                </Button>
              )}
            </div>

            <Grid minItemWidth="panel" gap="sm">
              <div className={styles.infoCard}>
                <span className={styles.infoLabel}>IP na Rede Local (LAN)</span>
                <span className={styles.infoValue}>{mobileDiscovery?.local_ip || '—'}</span>
              </div>
              <div className={styles.infoCard}>
                <span className={styles.infoLabel}>Porta API REST &amp; WS</span>
                <span className={styles.infoValue}>{mobileDiscovery?.api_port ?? '—'}</span>
              </div>
              <div className={styles.infoCard}>
                <span className={styles.infoLabel}>Descoberta UDP</span>
                <span
                  className={styles.infoValue}
                  data-tone={mobileDiscovery ? 'success' : 'danger'}
                >
                  {mobileDiscovery ? `Porta ${mobileDiscovery.udp_beacon_port} (Ativo)` : 'Indisponível'}
                </span>
              </div>
            </Grid>
          </Section>

          <Section
            panel
            title="Pareamento por QR Code Instantâneo"
            subtitle="Conecte o aplicativo do celular sem precisar digitar IP nem tokens longos manualmente."
          >
            {!mobilePairQr ? (
              <>
                <FormField
                  id="mobile-device-name"
                  label="Identificação do Smartphone"
                  className={styles.deviceField}
                >
                  <Input
                    id="mobile-device-name"
                    type="text"
                    value={mobilePairDeviceName}
                    onChange={(e) => setMobilePairDeviceName(e.target.value)}
                    placeholder="Ex: Samsung Galaxy S24, Pixel 8..."
                  />
                </FormField>

                <Toolbar label="Ações de pareamento do celular">
                  <Button
                    type="button"
                    disabled={mobilePairLoading}
                    onClick={handleGenerateMobilePair}
                    variant="primary"
                    size="sm"
                  >
                    <QrCode size={15} aria-hidden />
                    <span>{mobilePairLoading ? 'Gerando Pareamento…' : 'Gerar QR Code de Pareamento'}</span>
                  </Button>
                </Toolbar>
              </>
            ) : (
              <div className={styles.qrPanel}>
                <p className={styles.qrText}>
                  Aponte o app calmon Mobile para a tela ou use{' '}
                  <strong>&quot;Parear via QR Code&quot;</strong> no celular.
                </p>

                <img src={mobilePairQr} alt="QR Code de Pareamento calmon" className={styles.qrImage} />

                <FormField
                  id="mobile-pair-token"
                  label="Token de Pareamento Gerado (Cópia Manual)"
                  className={styles.tokenField}
                >
                  <div className={styles.tokenRow}>
                    <Input
                      id="mobile-pair-token"
                      readOnly
                      value={mobilePairToken}
                      className={styles.tokenInput}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <Button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(mobilePairToken);
                        setMobilePairCopied(true);
                        notify('Token copiado para a área de transferência.', 'success');
                        setTimeout(() => setMobilePairCopied(false), 2000);
                      }}
                      variant={mobilePairCopied ? 'success' : 'secondary'}
                      size="sm"
                      className={styles.tokenCopy}
                    >
                      {mobilePairCopied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                      <span>{mobilePairCopied ? 'Copiado' : 'Copiar'}</span>
                    </Button>
                  </div>
                </FormField>

                <Button
                  type="button"
                  onClick={() => {
                    setMobilePairQr('');
                    setMobilePairToken('');
                  }}
                  variant="ghost"
                  size="xs"
                >
                  Gerar outro QR Code
                </Button>
              </div>
            )}

            <div className={styles.row}>
              <span className={styles.rowDesc}>
                Precisa gerenciar dispositivos conectados à sua conta ou revogar tokens?
              </span>
              <Button
                type="button"
                onClick={() => emitAppEvent('calmon:open-android-pairing')}
                variant="secondary"
                size="sm"
              >
                Abrir Modal de Dispositivos
              </Button>
            </div>
          </Section>
        </>
      )}
    </>
  );
};
