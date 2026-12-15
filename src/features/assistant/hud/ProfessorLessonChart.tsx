import React from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export interface ProfessorLessonChartProps {
  series: Array<{ label: string; value: number }>;
}

/**
 * Gráfico do Modo Professor isolado para carregar o recharts sob demanda
 * (o HUD importa este módulo via React.lazy).
 */
export const ProfessorLessonChart: React.FC<ProfessorLessonChartProps> = ({ series }) => (
  <ResponsiveContainer width="100%" height="100%">
    <BarChart data={series}>
      <XAxis dataKey="label" stroke="var(--text-muted)" fontSize={11} />
      <YAxis stroke="var(--text-muted)" fontSize={11} />
      <Tooltip />
      <Bar dataKey="value" fill="var(--success-color)" radius={[4, 4, 0, 0]} />
    </BarChart>
  </ResponsiveContainer>
);
