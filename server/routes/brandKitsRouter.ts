/**
 * Brand kits do Estúdio de Pacotes.
 *
 * Persistidos no namespace `brand_kits` do cérebro SQLite. Cada kit guarda
 * paleta, escala tipográfica e componentes declarados pelo usuário, com
 * exportação em CSS e JSON pronta para download.
 */
import crypto from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import { nowIso, persistStateNamespace, requireAuth } from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';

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

const NAMESPACE = 'brand_kits';
const MAX_KITS = 40;
const STATUSES: BrandKit['status'][] = ['Ativo', 'Rascunho', 'Arquivado'];

const clean = (value: unknown, max: number): string => String(value ?? '').trim().slice(0, max);

function cleanColors(value: unknown): BrandColor[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      const hex = clean(record.hex, 9);
      return {
        name: clean(record.name, 60),
        role: clean(record.role, 60),
        hex: /^#[0-9a-fA-F]{3,8}$/.test(hex) ? hex : '#000000',
      };
    })
    .filter((item) => item.name)
    .slice(0, 40);
}

function cleanTypography(value: unknown): BrandTypographyRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      return {
        label: clean(record.label, 80),
        spec: clean(record.spec, 80),
        sample: clean(record.sample, 180),
      };
    })
    .filter((item) => item.label)
    .slice(0, 24);
}

function cleanComponents(value: unknown): BrandComponent[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      return {
        name: clean(record.name, 80),
        kind: clean(record.kind, 40) || 'UI',
        files: Math.max(0, Number(record.files) || 0),
      };
    })
    .filter((item) => item.name)
    .slice(0, 60);
}

function kitToCss(kit: BrandKit): string {
  const lines = kit.colors.map(
    (color) =>
      `  --brand-${color.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}: ${color.hex};`
  );
  return `:root {\n${lines.join('\n')}\n}`;
}

export function createBrandKitsRouter(deps: { store: LocalSqliteBrainStore }): Router {
  const router = express.Router();
  const { store } = deps;
  const loaded = store.loadStateNamespace<BrandKit[]>(NAMESPACE);
  let kits: BrandKit[] = Array.isArray(loaded) ? loaded : [];

  const persist = () => persistStateNamespace(store, NAMESPACE, kits.slice(0, MAX_KITS));

  // O Axum pode ser o escritor deste domínio (CALMON_RUST_WRITES=brand-kits):
  // relê o namespace a cada requisição para nunca responder com memória velha.
  router.use((_req: Request, _res: Response, next) => {
    const current = store.loadStateNamespace<BrandKit[]>(NAMESPACE);
    kits = Array.isArray(current) ? current : [];
    next();
  });

  const findKit = (id: string) => kits.find((kit) => kit.id === id) ?? null;

  router.get('/brand-kits', requireAuth, (_req: Request, res: Response) => {
    res.json({ kits });
  });

  router.post('/brand-kits', requireAuth, (req: Request, res: Response) => {
    const name = clean(req.body?.name, 80);
    if (!name) {
      res.status(400).json({ detail: 'Informe o nome do kit.' });
      return;
    }
    const now = nowIso();
    const kit: BrandKit = {
      id: `kit_${crypto.randomBytes(5).toString('hex')}`,
      name,
      status: STATUSES.includes(req.body?.status) ? req.body.status : 'Rascunho',
      description: clean(req.body?.description, 400),
      version: 'v1.0',
      colors: cleanColors(req.body?.colors),
      typography: cleanTypography(req.body?.typography),
      components: cleanComponents(req.body?.components),
      createdAt: now,
      updatedAt: now,
    };
    kits = [kit, ...kits].slice(0, MAX_KITS);
    persist();
    res.status(201).json({ kit });
  });

  router.put('/brand-kits/:id', requireAuth, (req: Request, res: Response) => {
    const kit = findKit(String(req.params.id || ''));
    if (!kit) {
      res.status(404).json({ detail: 'Kit não encontrado.' });
      return;
    }
    if (req.body?.name !== undefined) kit.name = clean(req.body.name, 80) || kit.name;
    if (req.body?.description !== undefined) kit.description = clean(req.body.description, 400);
    if (req.body?.status !== undefined && STATUSES.includes(req.body.status)) {
      kit.status = req.body.status;
    }
    if (req.body?.colors !== undefined) kit.colors = cleanColors(req.body.colors);
    if (req.body?.typography !== undefined) kit.typography = cleanTypography(req.body.typography);
    if (req.body?.components !== undefined) kit.components = cleanComponents(req.body.components);
    kit.version = `v1.${Math.min(99, Number(kit.version.replace(/^v1\./, '')) + 1 || 1)}`;
    kit.updatedAt = nowIso();
    persist();
    res.json({ kit });
  });

  router.delete('/brand-kits/:id', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const before = kits.length;
    kits = kits.filter((kit) => kit.id !== id);
    if (kits.length === before) {
      res.status(404).json({ detail: 'Kit não encontrado.' });
      return;
    }
    persist();
    res.json({ deleted: true, id });
  });

  router.get('/brand-kits/:id/export', requireAuth, (req: Request, res: Response) => {
    const kit = findKit(String(req.params.id || ''));
    if (!kit) {
      res.status(404).json({ detail: 'Kit não encontrado.' });
      return;
    }
    res.json({ kit, css: kitToCss(kit), json: JSON.stringify(kit, null, 2) });
  });

  return router;
}
