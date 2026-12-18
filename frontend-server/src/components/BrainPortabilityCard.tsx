import { useRef, useState, type ChangeEvent } from 'react';
import { Download, Upload } from 'lucide-react';
import { exportBrainPack, importBrainPack } from '../lib/storage';
import { Alert, Button, Card } from './ui';

interface BrainPortabilityCardProps {
  /** Chamado depois de importar, para as outras seções recarregarem. */
  onImported?: () => void | Promise<void>;
}

/**
 * Exportação/importação do cérebro como .calmon-pack. A importação substitui o
 * conteúdo do cérebro ativo; chaves de API nunca entram no pacote.
 */
export function BrainPortabilityCard({ onImported }: BrainPortabilityCardProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [action, setAction] = useState<'export' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleExport = async () => {
    setAction('export');
    setError(null);
    setNotice(null);
    try {
      const pack = await exportBrainPack();
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `calmon-brain-pack-${new Date().toISOString().slice(0, 10)}.calmon-pack.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setNotice('Pacote .calmon-pack exportado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao exportar o pacote.');
    } finally {
      setAction(null);
    }
  };

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAction('import');
    setError(null);
    setNotice(null);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const result = await importBrainPack(parsed);
      setNotice(result.message);
      await onImported?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao importar o pacote.');
    } finally {
      setAction(null);
    }
  };

  const busy = action !== null;

  return (
    <Card
      title="Exportação & portabilidade"
      description="Leve o cérebro entre instalações sem exportar chaves de API."
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => void handleExport()}
            icon={<Download size={13} aria-hidden="true" />}
          >
            {action === 'export' ? 'Exportando…' : 'Exportar .calmon-pack'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            icon={<Upload size={13} aria-hidden="true" />}
          >
            {action === 'import' ? 'Importando…' : 'Importar .calmon-pack'}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.calmon-pack.json"
            onChange={(event) => void handleImport(event)}
            className="hidden"
            tabIndex={-1}
          />
        </div>

        {error ? (
          <Alert tone="danger" title="Ação não concluída">
            {error}
          </Alert>
        ) : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <p className="m-0 text-[11px] text-[#8C877E]">
          A importação substitui o conteúdo do cérebro ativo conforme o pacote escolhido. Chaves de
          API nunca são incluídas na exportação.
        </p>
      </div>
    </Card>
  );
}
