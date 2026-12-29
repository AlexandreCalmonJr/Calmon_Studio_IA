import React from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export interface ExcelGenUiChartProps {
  data: Array<{ label: string; value: number }>;
}

/**
 * Gráfico do dashboard GenUI isolado para carregar o recharts sob demanda.
 * O ExcelGenUiCard importa este módulo via React.lazy, então consumidores
 * estáticos do card (ex.: ChatMaster) não puxam o chunk de charts.
 */
export const ExcelGenUiChart: React.FC<ExcelGenUiChartProps> = ({ data }) => (
  <ResponsiveContainer width="100%" height="100%">
    <BarChart data={data}>
      <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} />
      <YAxis stroke="#94a3b8" fontSize={11} />
      <Tooltip />
      <Bar dataKey="value" fill="#38bdf8" radius={[4, 4, 0, 0]} />
    </BarChart>
  </ResponsiveContainer>
);
