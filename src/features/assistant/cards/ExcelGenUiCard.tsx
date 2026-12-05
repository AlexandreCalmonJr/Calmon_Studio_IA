import React, { useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export interface ExcelGenUiDashboardData {
  title: string;
  rowCount: number;
  kpis: Array<{ label: string; value: string }>;
  chartSeries: Array<{ label: string; value: number }>;
  rows?: Array<{ label: string; value: number }>;
}

export const ExcelGenUiCard: React.FC<{ dashboard: ExcelGenUiDashboardData }> = ({ dashboard }) => {
  const [filterText, setFilterText] = useState('');
  const tableRows = dashboard.rows || dashboard.chartSeries || [];
  const q = filterText.trim().toLowerCase();
  const filtered = q ? tableRows.filter((r) => r.label.toLowerCase().includes(q)) : tableRows;

  return (
    <article
      className="calmon-hud-spotlight-card"
      style={{ marginBottom: '10px', width: '100%', maxWidth: '540px' }}
    >
      <div className="calmon-hud-card-header">
        <span
          className="calmon-hud-card-badge"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
        >
          <BarChart3 size={13} />
          <span>{dashboard.title}</span>
        </span>
        <span className="calmon-hud-card-meta">{dashboard.rowCount} registros</span>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: '6px',
          marginBottom: '10px',
        }}
      >
        {dashboard.kpis.map((kpi) => (
          <div
            key={kpi.label}
            style={{ padding: '6px', borderRadius: '8px', background: 'rgba(15, 23, 42, 0.7)' }}
          >
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>{kpi.label}</div>
            <div style={{ fontSize: '0.9rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              {kpi.value}
            </div>
          </div>
        ))}
      </div>
      <div style={{ width: '100%', height: 150 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={dashboard.chartSeries}>
            <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} />
            <YAxis stroke="#94a3b8" fontSize={11} />
            <Tooltip />
            <Bar dataKey="value" fill="#38bdf8" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {tableRows.length > 0 && (
        <div
          style={{
            marginTop: '10px',
            borderTop: '1px solid rgba(148,163,184,0.2)',
            paddingTop: '8px',
          }}
        >
          <input
            type="text"
            className="calmon-hud-input"
            style={{ marginBottom: '6px', padding: '4px 8px', fontSize: '0.78rem' }}
            placeholder="Filtrar linhas da tabela..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            aria-label="Filtrar tabela do dashboard"
          />
          <div style={{ maxHeight: 110, overflowY: 'auto', fontSize: '0.78rem' }}>
            {filtered.slice(0, 20).map((r, idx) => (
              <div
                key={`${r.label}_${idx}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '2px 4px',
                  borderBottom: '1px solid rgba(148,163,184,0.1)',
                }}
              >
                <span>{r.label}</span>
                <strong className="tabular-nums">{r.value}</strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </article>
  );
};
