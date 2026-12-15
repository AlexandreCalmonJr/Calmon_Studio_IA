import React from 'react';
import { Layers, ChevronDown, ChevronUp } from 'lucide-react';
import { Badge, Button } from '../../components/ui';
import { DataTable, Section, type DataTableColumn } from '../../components/ui/layout';
import { getAgentLabel, getModelLabel } from '../../types';
import styles from './InferenceHistoryTable.module.css';

interface InferenceHistoryTableProps {
  recentInferences: any[];
  showTable: boolean;
  onToggleTable: () => void;
}

export const InferenceHistoryTable: React.FC<InferenceHistoryTableProps> = ({
  recentInferences,
  showTable,
  onToggleTable,
}) => {
  if (!recentInferences || recentInferences.length === 0) return null;

  const columns: Array<DataTableColumn<any>> = [
    {
      key: 'timestamp',
      header: 'Horário',
      render: (inf) => <span className={styles.time}>{new Date(inf.timestamp).toLocaleTimeString()}</span>,
    },
    {
      key: 'agent',
      header: 'Agente',
      render: (inf) => <span className={styles.agent}>{getAgentLabel(inf.agent_role)}</span>,
    },
    {
      key: 'model',
      header: 'Modelo utilizado',
      render: (inf) => <span className={styles.model}>{getModelLabel(inf.model_name)}</span>,
    },
    {
      key: 'elapsed',
      header: 'Tempo de resposta',
      render: (inf) => (
        <span className={styles.latency} data-slow={inf.elapsed_seconds > 40 || undefined}>
          {inf.elapsed_seconds}s ({inf.latency_ms} ms)
        </span>
      ),
    },
    {
      key: 'speed',
      header: 'Velocidade',
      render: (inf) => (
        <span className={styles.speed}>
          {inf.tokens_per_second > 0 ? `${inf.tokens_per_second} t/s` : '—'}
        </span>
      ),
    },
    {
      key: 'tokens',
      header: 'Tokens',
      render: (inf) => <span className={styles.tokens}>{inf.total_tokens}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (inf) => (
        <Badge tone={inf.status === 'success' ? 'success' : 'danger'}>
          {inf.status === 'success' ? 'Concluído' : 'Falha'}
        </Badge>
      ),
    },
  ];

  return (
    <Section
      panel
      icon={<Layers size={16} aria-hidden />}
      title={`Últimas chamadas a modelos LLM (${recentInferences.length})`}
      subtitle="Histórico recente de inferências com latência e consumo de tokens."
      actions={
        <Button type="button" onClick={onToggleTable} variant="ghost" size="xs" aria-expanded={showTable}>
          <span>{showTable ? 'Ocultar' : 'Exibir detalhes'}</span>
          {showTable ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
        </Button>
      }
    >
      {showTable && (
        <DataTable
          label="Últimas chamadas a modelos LLM"
          columns={columns}
          rows={recentInferences}
          getRowKey={(inf, index) => inf.id || index}
          emptyMessage="Nenhuma inferência registrada."
          dense
        />
      )}
    </Section>
  );
};
