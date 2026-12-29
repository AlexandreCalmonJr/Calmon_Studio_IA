import React from 'react';
import { Clock, Zap, Cpu, ShieldCheck } from 'lucide-react';
import { Grid } from '../../components/ui/layout';
import styles from './ModelMetricsCards.module.css';

interface ModelMetrics {
  total_inferences: number;
  total_tokens: number;
  total_savings_usd: number | null;
  average_latency_seconds: number;
  average_tokens_per_second: number;
  fastest_model: string;
  success_rate_percent: number;
  recent_inferences: any[];
}

interface ModelMetricsCardsProps {
  metrics: ModelMetrics | null;
}

type MetricTone = 'accent' | 'warning' | 'success';

export const ModelMetricsCards: React.FC<ModelMetricsCardsProps> = ({ metrics }) => {
  const cards: Array<{
    label: string;
    value: string;
    hint: string;
    tone: MetricTone;
    icon: React.ReactNode;
    compact?: boolean;
  }> = [
    {
      label: 'Latência Média Local',
      value: metrics && metrics.average_latency_seconds > 0 ? `${metrics.average_latency_seconds}s` : '—',
      hint: 'Tempo total por resposta',
      tone: 'accent',
      icon: <Clock size={18} aria-hidden />,
    },
    {
      label: 'Velocidade de Geração',
      value:
        metrics && metrics.average_tokens_per_second > 0 ? `${metrics.average_tokens_per_second} t/s` : '—',
      hint: 'Tokens por segundo na CPU',
      tone: 'warning',
      icon: <Zap size={18} aria-hidden />,
    },
    {
      label: 'Modelo Mais Veloz',
      value: metrics?.fastest_model || '—',
      hint: `Taxa de sucesso: ${
        typeof metrics?.success_rate_percent === 'number' ? `${metrics.success_rate_percent}%` : '—'
      }`,
      tone: 'success',
      icon: <Cpu size={18} aria-hidden />,
      compact: true,
    },
    {
      label: 'Economia Local-First',
      value:
        typeof metrics?.total_savings_usd === 'number' ? `$${metrics.total_savings_usd.toFixed(3)}` : '—',
      hint: 'Estimativa de custo evitado',
      tone: 'success',
      icon: <ShieldCheck size={18} aria-hidden />,
    },
  ];

  return (
    <Grid minItemWidth="panel" gap="sm">
      {cards.map((card) => (
        <div key={card.label} className={styles.metricCard} data-tone={card.tone}>
          <span className={styles.metricIcon}>{card.icon}</span>
          <div className={styles.metricBody}>
            <span className={styles.metricLabel}>{card.label}</span>
            <span className={styles.metricValue} data-compact={card.compact || undefined}>
              {card.value}
            </span>
            <span className={styles.metricHint}>{card.hint}</span>
          </div>
        </div>
      ))}
    </Grid>
  );
};
