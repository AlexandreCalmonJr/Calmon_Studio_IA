/** Contrato do Estúdio de Pacotes (`/brand-kits`) do backend. */
import { apiJson } from './api';

export interface BrandColor {
  name: string;
  role: string;
  hex: string;
}

export interface BrandTypographyRow {
  label: string;
  spec: string;
  sample: string;
}

export interface BrandComponent {
  name: string;
  kind: string;
  files: number;
}

export interface BrandKit {
  id: string;
  name: string;
  status: 'Ativo' | 'Rascunho' | 'Arquivado';
  description: string;
  version: string;
  colors: BrandColor[];
  typography: BrandTypographyRow[];
  components: BrandComponent[];
  createdAt: string;
  updatedAt: string;
}

export interface BrandKitExport {
  kit: BrandKit;
  css: string;
  json: string;
}

export const fetchBrandKits = (): Promise<{ kits: BrandKit[] }> =>
  apiJson<{ kits: BrandKit[] }>('/brand-kits');

export const createBrandKit = (input: {
  name: string;
  description?: string;
  status?: BrandKit['status'];
}): Promise<{ kit: BrandKit }> =>
  apiJson<{ kit: BrandKit }>('/brand-kits', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updateBrandKit = (
  id: string,
  input: Partial<
    Pick<BrandKit, 'name' | 'description' | 'status' | 'colors' | 'typography' | 'components'>
  >
): Promise<{ kit: BrandKit }> =>
  apiJson<{ kit: BrandKit }>(`/brand-kits/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });

export const deleteBrandKit = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/brand-kits/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const exportBrandKit = (id: string): Promise<BrandKitExport> =>
  apiJson<BrandKitExport>(`/brand-kits/${encodeURIComponent(id)}/export`);

/** CSS de variáveis a partir da paleta real do kit. */
export function paletteToCss(kit: BrandKit): string {
  return kit.colors
    .map(
      (color) =>
        `--${color.name.toLowerCase().replace(/\s+/g, '-')}: ${color.hex};`
    )
    .join('\n');
}

export function formatKitDate(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
