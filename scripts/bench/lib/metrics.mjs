/**
 * Estatística descritiva do harness de benchmark.
 *
 * Percentis usam interpolação linear (mesmo método do NumPy/R type 7). Com
 * amostras pequenas (ex.: 3 execuções) p95/p99 são apenas indicativos; o
 * relatório sempre expõe contagem, mínimo, máximo, IQR e MAD junto.
 */

/** Percentil (0..1) de uma lista de números, com interpolação linear. */
export function percentile(values, p) {
  const clean = (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  const clamped = Math.min(1, Math.max(0, p));
  const index = (sorted.length - 1) * clamped;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

export function median(values) {
  return percentile(values, 0.5);
}

/** Resumo robusto de uma série (mediana, IQR, MAD, desvio padrão amostral). */
export function summarize(values) {
  const clean = (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return { count: 0 };
  const sorted = [...clean].sort((a, b) => a - b);
  const med = percentile(sorted, 0.5);
  const q1 = percentile(sorted, 0.25);
  const q3 = percentile(sorted, 0.75);
  const mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  const variance =
    sorted.length > 1
      ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (sorted.length - 1)
      : 0;
  const mad =
    sorted.length > 0
      ? percentile(
          sorted.map((v) => Math.abs(v - med)),
          0.5,
        )
      : null;
  return {
    count: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    median: med,
    mean,
    q1,
    q3,
    iqr: q3 - q1,
    mad,
    stdev: Math.sqrt(variance),
  };
}

/** Resumo específico de latência (p50/p95/p99 + cauda). */
export function summarizeLatency(samples) {
  const summary = summarize(samples);
  if (!summary.count) return summary;
  return {
    ...summary,
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    p99: percentile(samples, 0.99),
  };
}

/** Arredonda para o número de casas informado (sem transformar null em 0). */
export function round(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Achata objetos aninhados em chaves "a.b.c" contendo apenas números finitos. */
export function flattenNumbers(input, prefix = '', output = {}) {
  if (input === null || input === undefined) return output;
  if (typeof input === 'number') {
    if (Number.isFinite(input)) output[prefix] = input;
    return output;
  }
  if (Array.isArray(input)) return output;
  if (typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      const next = prefix ? `${prefix}.${key}` : key;
      flattenNumbers(value, next, output);
    }
  }
  return output;
}

/** Soma listas de latência de vários endpoints (para um resumo agregado). */
export function concatSamples(latencyResults) {
  return (latencyResults || []).flatMap((result) => result?.samples || []);
}
