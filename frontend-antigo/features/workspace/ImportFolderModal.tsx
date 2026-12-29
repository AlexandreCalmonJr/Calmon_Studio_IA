import React, { useState } from 'react';
import { FolderSearch } from 'lucide-react';
import { Modal } from '../../shared/common/Modal';
import { importExternalFolder } from '../../api';
import { Alert, Button, Input } from '../../components/ui';
import styles from './ImportFolderModal.module.css';

interface ImportFolderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
}

export const ImportFolderModal: React.FC<ImportFolderModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const [importPath, setImportPath] = useState('');
  const [importName, setImportName] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importPath.trim()) return;

    setImporting(true);
    setImportError(null);
    try {
      await importExternalFolder(importPath.trim(), importName.trim() || undefined);
      setImportPath('');
      setImportName('');
      onClose();
      await onSuccess();
    } catch (err: any) {
      setImportError(err.message || 'Falha ao importar diretório do computador');
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Anexar Pasta do Computador à Calmon IA"
      maxWidth="md"
    >
      <form onSubmit={handleImportSubmit} className={styles.form}>
        <p className={styles.intro}>
          Informe o caminho absoluto de qualquer pasta ou projeto no seu computador (ex:{' '}
          <code>C:\meus-projetos\api-python</code> ou <code>D:\workspace\app-java</code>). O calmon registrará os
          arquivos com permissões seguras para auditoria e edição pelo chat.
        </p>

        <Input
          id="import-folder-path"
          label="Caminho da Pasta no Computador"
          type="text"
          required
          placeholder="Ex: C:\Users\SeuUsuario\Projetos\meu-backend"
          value={importPath}
          onChange={(e) => setImportPath(e.target.value)}
          className={styles.monoInput}
        />

        <Input
          id="import-folder-name"
          label="Nome de Identificação (Opcional)"
          type="text"
          placeholder="Ex: API de Autenticação"
          value={importName}
          onChange={(e) => setImportName(e.target.value)}
        />

        {importError && <Alert tone="danger">{importError}</Alert>}

        <div className={styles.actions}>
          <Button type="button" onClick={onClose} variant="ghost" size="sm" disabled={importing}>
            Cancelar
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={importing || !importPath.trim()}
          >
            <FolderSearch size={14} aria-hidden="true" />
            <span>{importing ? 'Escaneando Pasta…' : 'Anexar e Escanear'}</span>
          </Button>
        </div>
      </form>
    </Modal>
  );
};
