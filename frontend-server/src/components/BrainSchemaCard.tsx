import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { fetchBrainSchema, type BrainSchemaResponse } from '../lib/storage';
import {
  Alert,
  Badge,
  Button,
  Card,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableWrap,
  Td,
  Th,
} from './ui';

/** Tabelas e contagem de linhas do banco ativo, direto de GET /brain/schema. */
export function BrainSchemaCard() {
  const [schema, setSchema] = useState<BrainSchemaResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSchema(await fetchBrainSchema());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar o schema.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const totalRows = schema?.tables.reduce((sum, table) => sum + table.rows, 0) ?? 0;

  return (
    <Card
      title="Schema do banco"
      description={
        schema
          ? `${schema.mode} · ${schema.journal_mode.toUpperCase()} · ${schema.storage_path}`
          : 'Tabelas e contagem de linhas do banco ativo.'
      }
      actions={
        <div className="flex items-center gap-2">
          <Badge tone="neutral">
            {schema ? `${schema.tables.length} tabelas` : 'sem dados'}
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar schema"
            icon={
              loading ? (
                <Spinner label="Atualizando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          />
        </div>
      }
    >
      {error ? (
        <Alert tone="danger" title="Schema indisponível">
          {error}
        </Alert>
      ) : loading && !schema ? (
        <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
          <Spinner label="Carregando schema" />
          Carregando tabelas…
        </div>
      ) : !schema || schema.tables.length === 0 ? (
        <p className="m-0 text-[12px] text-[#8C877E]">Nenhuma tabela reportada.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <TableWrap className="max-h-80 overflow-y-auto rounded-xl border border-[#EAE6DF]">
            <Table>
              <TableHead>
                <TableRow>
                  <Th>Tabela</Th>
                  <Th className="text-right">Linhas</Th>
                </TableRow>
              </TableHead>
              <TableBody>
                {schema.tables.map((table) => (
                  <TableRow key={table.table}>
                    <Td>
                      <code className="text-[11.5px]">{table.table}</code>
                    </Td>
                    <Td className="text-right">{table.rows.toLocaleString('pt-BR')}</Td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrap>
          <p className="m-0 text-[11px] text-[#8C877E]">
            {schema.tables.length} tabelas · {totalRows.toLocaleString('pt-BR')} linhas no total ·
            schema {schema.schema_version}
          </p>
        </div>
      )}
    </Card>
  );
}
