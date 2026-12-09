import React, { useEffect, useState, useRef } from 'react';
import { Shield, Download, Upload, Trash2 } from 'lucide-react';
import { apiFetch } from '../../services/chat/sessionTransport';
import { API_BASE } from '../../services/api/client';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

type AutonomyLevel = 'assisted' | 'semi_autonomous' | 'policy_autonomous';
type PrivacyMode = 'air_gapped' | 'hybrid_redacted' | 'cloud_full';

export const GovernancePrivacyPanel: React.FC = () => {
  const [autonomyLevel, setAutonomyLevel] = useState<AutonomyLevel>('semi_autonomous');
  const [privacyMode, setPrivacyMode] = useState<PrivacyMode>('hybrid_redacted');
  const [auditRows, setAuditRows] = useState<Array<{ id: string; event: string; detail: string; created_at: string }>>([]);
  const [memoryCount, setMemoryCount] = useState<number>(0);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = async () => {
    try {
      const [gRes, aRes, mRes] = await Promise.all([
        apiFetch(`${API_BASE}/assistant/governance`),
        apiFetch(`${API_BASE}/assistant/brain/audit`),
        apiFetch(`${API_BASE}/assistant/brain/memories`),
      ]);
      if (gRes.ok) {
        const g = (await gRes.json()) as { autonomyLevel: AutonomyLevel; privacyMode: PrivacyMode };
        setAutonomyLevel(g.autonomyLevel);
        setPrivacyMode(g.privacyMode);
      }
      if (aRes.ok) {
        const a = (await aRes.json()) as { audit?: typeof auditRows };
        setAuditRows(a.audit || []);
      }
      if (mRes.ok) {
        const m = (await mRes.json()) as { memories?: unknown[] };
        setMemoryCount(m.memories?.length || 0);
      }
    } catch {
      // fallback silencioso
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const savePrefs = async (nextAutonomy: AutonomyLevel, nextPrivacy: PrivacyMode) => {
    setAutonomyLevel(nextAutonomy);
    setPrivacyMode(nextPrivacy);
    try {
      const res = await apiFetch(`${API_BASE}/assistant/governance`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autonomyLevel: nextAutonomy, privacyMode: nextPrivacy }),
      });
      if (res.ok) {
        notify('Preferências de autonomia e privacidade atualizadas.', 'success');
        void loadData();
      }
    } catch {
      notify('Erro ao salvar preferências de governança.', 'error');
    }
  };

  const handleExportBackup = async () => {
    try {
      const res = await apiFetch(`${API_BASE}/assistant/brain/backup`);
      if (!res.ok) throw new Error('Falha ao exportar');
      const snap = await res.json();
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `calmon-brain-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify('Backup com integridade SHA-256 exportado.', 'success');
    } catch {
      notify('Não foi possível exportar o backup.', 'error');
    }
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await apiFetch(`${API_BASE}/assistant/brain/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = (await res.json()) as { ok?: boolean; restoredCount?: number; detail?: string };
      if (!res.ok) {
        notify(data.detail || 'Falha na verificação SHA-256 do backup.', 'error');
        return;
      }
      notify(`Backup restaurado (${data.restoredCount || 0} memórias).`, 'success');
      void loadData();
    } catch {
      notify('Arquivo de backup inválido.', 'error');
    }
  };

  const handleClearMemories = async () => {
    try {
      const res = await apiFetch(`${API_BASE}/assistant/brain/memories`, { method: 'DELETE' });
      if (res.ok) {
        notify('Cache de memórias limpo com sucesso.', 'success');
        void loadData();
      }
    } catch {
      notify('Falha ao limpar memórias.', 'error');
    }
  };

  return (
    <section className="calmon-settings-card" style={{ gap: '14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <Shield size={16} />
          <div>
            <h3 style={{ margin: 0, fontSize: '0.96rem' }}>Autonomia, Privacidade &amp; Backup do Cérebro</h3>
            <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Controle o nível de autonomia, redação automática de PII e snapshot SHA-256 ({memoryCount} memórias locais).
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <input ref={restoreInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={(e) => void handleRestoreFile(e)} />
          <Button type="button"
            variant="secondary"
            size="sm" onClick={() => void handleExportBackup()}>
            <Download size={13} />
            <span>Exportar Backup</span>
          </Button>
          <Button type="button"
            variant="ghost"
            size="sm" onClick={() => restoreInputRef.current?.click()}>
            <Upload size={13} />
            <span>Restaurar</span>
          </Button>
          <Button type="button"
            variant="ghost"
            size="sm" onClick={() => void handleClearMemories()}>
            <Trash2 size={13} />
            <span>Limpar Memórias</span>
          </Button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
        <div>
          <label className="user-profile-field-label" htmlFor="calmon-autonomy-dial">
            Seletor de Autonomia
          </label>
          <select
            id="calmon-autonomy-dial"
            className="calmon-select"
            value={autonomyLevel}
            onChange={(e) => void savePrefs(e.target.value as AutonomyLevel, privacyMode)}
          >
            <option value="assisted">Assistido (só sugere e pede confirmação)</option>
            <option value="semi_autonomous">Semi-autônomo (confirma ações críticas)</option>
            <option value="policy_autonomous">Autônomo por Políticas</option>
          </select>
        </div>

        <div>
          <label className="user-profile-field-label" htmlFor="calmon-privacy-mode">
            Modo de Privacidade
          </label>
          <select
            id="calmon-privacy-mode"
            className="calmon-select"
            value={privacyMode}
            onChange={(e) => void savePrefs(autonomyLevel, e.target.value as PrivacyMode)}
          >
            <option value="air_gapped">100% Local (Air-Gapped)</option>
            <option value="hybrid_redacted">Híbrido com Redação Automática de PII</option>
            <option value="cloud_full">Nuvem Completa</option>
          </select>
        </div>
      </div>

      {auditRows.length > 0 && (
        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', maxHeight: 110, overflowY: 'auto' }}>
          <strong>Trilha de Auditoria:</strong>
          {auditRows.slice(0, 6).map((row) => (
            <div key={row.id}>
              • {row.event}: {row.detail}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
