const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

/**
 * Formata bytes reais em unidade legível. Valores ausentes ou inválidos viram
 * travessão, nunca um número inventado.
 */
export function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const maximumFractionDigits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits })} ${BYTE_UNITS[unit]}`;
}

/** Formata gigabytes já convertidos pelo backend (ex.: disco total/livre). */
export function formatGb(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`;
}
