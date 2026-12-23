import crypto from 'crypto';
import { ExtraCategory, formatRp, PACKAGE_KINDS, PackageKind, PRODUCT_TILES, ProductTile, PROVIDERS, SegmentTree, tileOfPackage, TreeNode, validateTreeStructure } from 'pulsa-juan-common';
import { z } from 'zod';

import { Package, Prisma, Provider } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { badRequest } from '../lib/errors';
import { audit } from './audit.service';
import { includeExtraCategories, MAX_EXTRA_CATEGORIES, PackageWithExtras, tileScope } from './package.service';
import { createSegment, publishSegment, saveDraft } from './segment.service';

// Product Updater, two uploads (meeting 5 Dec 2026):
// 1. The "Detail Produk" CSV (one sheet per tile, or an OPERATOR column: KODE PRODUK, NAMA,
//    KATEGORI, KET, HARGA AGEN, KOMISI, JENIS) is the only way to add products and edits their
//    names, categories, descriptions, default Harga Agen and Komisi. A blank cell keeps the
//    product's current value. It never changes Harga Modal: a new product gets the Harga Modal the
//    admin types in the preview, and a product of a covered tile that the file leaves out is
//    archived ("Dihapus dari app"). Aktif / Tidak Aktif is set on the Paket page, not here.
// 2. The OtomaX "Produk" TSV export sets only Harga Modal (hargaBeli = Hrg Beli) by Kode. A TSV
//    with a Kode the app does not know is refused whole.
// Per-agent special prices (AgentPackageOverride) are never touched. Each PRODUCT_TILES entry
// ("Paket <Operator>", DANA, Token PLN, ...) is an app tile whose tree is regenerated from its
// active categories. A tile owns the packages of its operator, or (non-operator tiles) the
// provider-less packages whose category starts with "<TILE>_".

export const MANAGED_SUPPLIER = 'OtomaX';
/** Supplier name of the market (PSR-) products from before 5 Dec 2026; the upload no longer makes them, the cleanup removes them. */
const MARKET_SUPPLIER = 'Pasar';
const MANAGED_SUPPLIERS = [MANAGED_SUPPLIER, MARKET_SUPPLIER];

const ruleSchema = z.object({
  fixed: z.number().int().min(0).max(1_000_000),
  percent: z.number().min(0).max(100),
  roundTo: z.number().int().min(1).max(100_000),
});

const rowSchema = z.object({
  /** operator rows; other rows name their tile */
  provider: z.enum(PROVIDERS).nullable().optional(),
  tile: z
    .string()
    .refine((t) => !!PRODUCT_TILES[t], 'Tile tidak dikenal')
    .optional(),
  sku: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  // raw KATEGORI text, "Pulsa | Promo" for more than one; each stored category key is shortened to 60 by categoryKey()
  category: z.string().trim().min(1).max(800),
  description: z.string().trim().max(1000).optional().nullable(),
  /** Harga Modal of a new product, typed in the preview; ignored for a product the app already has */
  cost: z.number().int().min(0).nullable().optional(),
  /** HARGA AGEN; blank keeps the current price, a new product needs one */
  agentPrice: z.number().int().min(0).optional().nullable(),
  /** KOMISI; blank keeps the current commission (new products: Rp 25) */
  commission: z.number().int().min(0).max(100_000_000).optional().nullable(),
  /** JENIS; blank keeps the current kind, NONE clears it */
  kind: z.enum([...PACKAGE_KINDS, 'NONE']).optional().nullable(),
});

export const updaterSchema = z.object({
  fileName: z.string().trim().max(200).default('detail-produk.csv'),
  /** no longer used: prices come from the file (kept so older dashboards still validate) */
  rule: ruleSchema.optional(),
  rows: z
    .array(rowSchema)
    .min(1)
    .max(3000)
    .refine((rows) => rows.every((r) => r.tile || r.provider), 'Setiap baris butuh operator atau tile'),
});

export type UpdaterInput = z.infer<typeof updaterSchema>;
export type PriceRule = z.infer<typeof ruleSchema>;

/** Status of a Detail Produk row: REACTIVATED is an archived product the file brings back, ARCHIVED a product the file leaves out. */
export type RowStatus = 'NEW' | 'PRICE_CHANGED' | 'DETAILS_CHANGED' | 'UNCHANGED' | 'REACTIVATED' | 'ARCHIVED' | 'ERROR';

export interface PreviewRow {
  sku: string;
  tile: string;
  provider: Provider | null;
  name: string;
  /** main category */
  category: string;
  /** labels of the main and extra categories, as KATEGORI writes them */
  categoryLabel: string;
  status: RowStatus;
  cost: number | null;
  oldCost: number | null;
  agentPrice: number | null;
  oldAgentPrice: number | null;
  commission: number | null;
  oldCommission: number | null;
  kind: PackageKind | null;
  oldKind: PackageKind | null;
  /** true on a new product whose Harga Modal is not typed yet: apply is refused until it is */
  needsCost: boolean;
  /** Aktif state of an existing product (the upload keeps it); true for a new product */
  isActive: boolean;
  warnings: string[];
  error: string | null;
}

const SKU_RE = /^[A-Za-z0-9_.-]+$/;
/** Package.commission's column default */
const DEFAULT_COMMISSION = 25;

/** `s` cut to `max` chars with a short stable hash suffix when it is longer (keeps ids unique). */
function fit(s: string, max: number) {
  if (s.length <= max) return s;
  const hash = crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);
  return `${s.slice(0, max - 7).replace(/_+$/, '')}_${hash}`;
}

/** `tile` is a PRODUCT_TILES key (an operator for phone products). */
export function categoryKey(tile: string, kategori: string) {
  const slug = kategori.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'LAINNYA';
  // Package.category is edited on the Paket page (max 60)
  return fit(`${tile}_${slug}`, 60);
}

/** Separator between the categories in a KATEGORI cell. */
const KATEGORI_SEPARATOR = '|';

/** The KATEGORI texts of one cell, main category first; a category written twice counts once. */
export function splitKategori(tile: string, cell: string): string[] {
  const textByKey = new Map<string, string>();
  for (const text of cell.split(KATEGORI_SEPARATOR).map((t) => t.trim()).filter(Boolean)) {
    if (!textByKey.has(categoryKey(tile, text))) textByKey.set(categoryKey(tile, text), text);
  }
  return textByKey.size ? [...textByKey.values()] : [cell.trim()];
}

/** Row → its tile (rows from operator sheets only carry the provider). */
function rowTile(r: { tile?: string | null; provider?: Provider | null }): ProductTile {
  return PRODUCT_TILES[(r.tile ?? r.provider)!];
}

function inTile(p: { provider: Provider | null; category: string }, t: ProductTile) {
  return t.operator ? p.provider === t.operator : !p.provider && p.category.startsWith(`${t.key}_`);
}

/** Tree node ids are limited to 40 chars of [A-Za-z0-9_-]. */
const nodeId = (prefix: string, key: string) => fit(`${prefix}_${key.toLowerCase()}`, 40);

const LABELS: Record<string, string> = { HIFI: 'HiFi Air', 'HIFI AIR': 'HiFi Air', TELP: 'Telepon', AON: 'AON', '5G': '5G', SMS: 'SMS', 'BY.U': 'by.U' };

export function categoryLabel(kategori: string) {
  const key = kategori.trim().toUpperCase();
  if (LABELS[key]) return LABELS[key];
  // already cased (OtomaX group labels like "Tapcash BNI", market files): keep it; ALL-CAPS sheet labels get title case
  if (/[a-z]/.test(kategori)) return kategori.trim().replace(/\s+/g, ' ');
  return key
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (/\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

interface Planned {
  rows: PreviewRow[];
  /** each package to write, with `active` = whether it is Aktif after the apply (tile trees list only those) */
  upserts: { existing: PackageWithExtras | null; tile: string; active: boolean; data: Prisma.PackageCreateInput; extraCategories: ExtraCategory[] }[];
  archive: Package[];
  tiles: ProductTile[];
  categoryLabels: Record<string, string>;
}

/** Whether two lists of extra categories name the same categories, in any order. */
function sameCategories(a: ExtraCategory[], b: ExtraCategory[]) {
  return a.length === b.length && a.every((x) => b.some((y) => y.category === x.category));
}

/** Stand-in sortOrder of an extra category that `numberNewExtraCategories` still has to number. */
const NOT_NUMBERED = Number.MIN_SAFE_INTEGER;

/** Number the new extra categories of one tile's upserts, in file order, after the highest sortOrder of those upserts. */
function numberNewExtraCategories(upserts: Planned['upserts']) {
  const extras = upserts.flatMap((u) => u.extraCategories);
  let last = Math.max(0, ...upserts.map((u) => u.data.sortOrder ?? 0), ...extras.map((e) => e.sortOrder));
  for (const e of extras) if (e.sortOrder === NOT_NUMBERED) e.sortOrder = ++last;
}

/** Label of a stored category key when no tile tree or file names it: TELKOMSEL_DATA_FLASH → "Data Flash". */
function labelOfCategoryKey(t: ProductTile, category: string) {
  return categoryLabel(category.replace(`${t.key}_`, '').replace(/_/g, ' '));
}

async function plan(input: UpdaterInput): Promise<Planned> {
  const tiles = Array.from(new Set(input.rows.map(rowTile)));
  const codes = input.rows.map((r) => r.sku);
  const existingRows = await prisma.package.findMany({
    where: { OR: [{ code: { in: codes } }, ...tiles.map((t) => ({ supplierName: MANAGED_SUPPLIER, archivedAt: null, ...tileScope(t) }))] },
    include: includeExtraCategories,
  });
  const byCode = new Map(existingRows.map((p) => [p.code, p]));

  const rows: PreviewRow[] = [];
  const upserts: Planned['upserts'] = [];
  const seen = new Set<string>();
  const categoryLabels: Record<string, string> = {};
  const sortByTile: Record<string, number> = {};

  for (const r of input.rows) {
    const tile = rowTile(r);
    const provider = tile.operator ?? null;
    const kategori = splitKategori(tile.key, r.category);
    const [category, ...extraKeys] = kategori.map((k) => categoryKey(tile.key, k));
    for (const k of kategori) categoryLabels[categoryKey(tile.key, k)] = categoryLabel(k);
    const code = r.sku;
    const existing = byCode.get(code) ?? null;
    const base: PreviewRow = {
      sku: r.sku,
      tile: tile.key,
      provider,
      name: r.name,
      category,
      categoryLabel: kategori.map(categoryLabel).join(` ${KATEGORI_SEPARATOR} `),
      status: 'ERROR',
      cost: existing?.hargaBeli ?? (r.cost || null),
      oldCost: existing?.hargaBeli ?? null,
      agentPrice: null,
      oldAgentPrice: existing?.hargaAgen ?? null,
      commission: null,
      oldCommission: existing?.commission ?? null,
      kind: null,
      oldKind: existing?.kind ?? null,
      needsCost: false,
      isActive: existing ? existing.isActive || !!existing.archivedAt : true,
      warnings: [],
      error: null,
    };
    if (seen.has(code)) {
      rows.push({ ...base, error: 'Kode produk dobel di file' });
      continue;
    }
    seen.add(code);
    if (!SKU_RE.test(code) || code.length > 40) {
      rows.push({ ...base, error: 'Kode produk hanya boleh huruf/angka/_-. (maks. 40 karakter)' });
      continue;
    }
    if (existing && existing.supplierName !== MANAGED_SUPPLIER) {
      rows.push({ ...base, error: `Kode sudah dipakai paket lain (${existing.name})` });
      continue;
    }
    // Harga Modal of an existing product only changes through the OtomaX TSV
    const cost = existing ? existing.hargaBeli : r.cost || 0;
    const agentPrice = r.agentPrice || existing?.hargaAgen || 0;
    if (agentPrice <= 0) {
      rows.push({ ...base, error: 'Harga agen kosong (produk baru)' });
      continue;
    }
    const commission = r.commission ?? existing?.commission ?? DEFAULT_COMMISSION;
    if (extraKeys.length > MAX_EXTRA_CATEGORIES) {
      rows.push({ ...base, error: `Maksimal ${MAX_EXTRA_CATEGORIES} kategori tambahan` });
      continue;
    }
    const kind: PackageKind | null = r.kind === 'NONE' ? null : r.kind ?? existing?.kind ?? null;
    sortByTile[tile.key] = (sortByTile[tile.key] ?? 0) + 1;
    const restored = !!existing?.archivedAt;
    const data: Prisma.PackageCreateInput = {
      code,
      name: r.name,
      description: r.description || null,
      category,
      provider,
      hargaAgen: agentPrice,
      commission,
      kind,
      supplierName: MANAGED_SUPPLIER,
      supplierSku: code,
      sortOrder: sortByTile[tile.key],
      // a new product starts Aktif; an archived one comes back Aktif; otherwise Aktif stays as set on the Paket page
      ...(existing ? (restored ? { archivedAt: null, isActive: true } : {}) : { hargaBeli: cost, isActive: true }),
    };

    // a category the product already had as an extra one keeps its position; the new ones are numbered below
    const extraCategories = extraKeys.map((k) => ({ category: k, sortOrder: existing?.extraCategories.find((e) => e.category === k)?.sortOrder ?? NOT_NUMBERED }));
    const removedExtras = (existing?.extraCategories ?? []).filter((e) => e.category !== category && !extraKeys.includes(e.category));
    let status: RowStatus = 'NEW';
    if (existing) {
      const priceChanged = existing.hargaAgen !== agentPrice || existing.commission !== commission;
      const detailsChanged =
        existing.name !== data.name ||
        (existing.description ?? null) !== data.description ||
        existing.category !== category ||
        existing.provider !== provider ||
        (existing.kind ?? null) !== kind ||
        !sameCategories(existing.extraCategories, extraCategories);
      // the new position (sortOrder) is saved too, but renumbering alone is not reported as a change
      status = restored ? 'REACTIVATED' : priceChanged ? 'PRICE_CHANGED' : detailsChanged ? 'DETAILS_CHANGED' : 'UNCHANGED';
    }
    const needsCost = !existing && cost <= 0;
    const warnings: string[] = [];
    if (needsCost) warnings.push('Produk baru: isi Harga Modal');
    else if (agentPrice <= cost) warnings.push(`Harga agen ${formatRp(agentPrice)} tidak di atas modal ${formatRp(cost)}`);
    else if (agentPrice - cost < commission) warnings.push(`Margin ${formatRp(agentPrice - cost)} lebih kecil dari komisi ${formatRp(commission)}`);
    if (removedExtras.length && !restored) warnings.push(`Kategori tambahan dihapus: ${removedExtras.map((e) => labelOfCategoryKey(tile, e.category)).join(', ')}`);
    rows.push({ ...base, status, cost: cost || null, agentPrice, commission, kind, needsCost, warnings });
    upserts.push({ existing, tile: tile.key, active: base.isActive, data, extraCategories });
  }
  for (const t of tiles) numberNewExtraCategories(upserts.filter((u) => u.tile === t.key));

  // one JENIS per category: the chip in the app carries one kind
  const kindsByCategory = new Map<string, Set<PackageKind>>();
  for (const u of upserts) {
    const k = u.data.kind as PackageKind | null | undefined;
    if (!k) continue;
    if (!kindsByCategory.has(u.data.category)) kindsByCategory.set(u.data.category, new Set());
    kindsByCategory.get(u.data.category)!.add(k);
  }
  for (const r of rows) {
    const kinds = kindsByCategory.get(r.category);
    if (kinds && kinds.size > 1) r.warnings.push(`Jenis berbeda dalam satu kategori (${[...kinds].join(', ')}): kategori memakai jenis yang paling banyak`);
  }

  const archive = existingRows.filter((p) => p.supplierName === MANAGED_SUPPLIER && !p.archivedAt && tiles.some((t) => inTile(p, t)) && !seen.has(p.code));
  for (const p of archive) {
    rows.push({
      sku: p.code,
      tile: (tiles.find((t) => inTile(p, t)) ?? PRODUCT_TILES[p.provider!]).key,
      provider: p.provider,
      name: p.name,
      category: p.category,
      categoryLabel: p.category,
      status: 'ARCHIVED',
      cost: null,
      oldCost: p.hargaBeli,
      agentPrice: null,
      oldAgentPrice: p.hargaAgen,
      commission: null,
      oldCommission: p.commission,
      kind: null,
      oldKind: p.kind,
      needsCost: false,
      isActive: p.isActive,
      warnings: ['Tidak ada di file: dihapus dari app (riwayat transaksi tetap)'],
      error: null,
    });
  }
  return { rows, upserts, archive, tiles, categoryLabels };
}

/** How many default prices / commissions the upload changes (history + audit). */
function priceChanges(rows: PreviewRow[]) {
  const live = rows.filter((r) => r.status !== 'ERROR' && r.status !== 'ARCHIVED');
  return {
    agentPrice: live.filter((r) => r.oldAgentPrice !== null && r.agentPrice !== r.oldAgentPrice).length,
    commission: live.filter((r) => r.oldCommission !== null && r.commission !== r.oldCommission).length,
  };
}

function summarize(rows: PreviewRow[]) {
  const counts: Record<RowStatus, number> = { NEW: 0, PRICE_CHANGED: 0, DETAILS_CHANGED: 0, UNCHANGED: 0, REACTIVATED: 0, ARCHIVED: 0, ERROR: 0 };
  for (const r of rows) counts[r.status]++;
  return counts;
}

export async function previewUpdate(input: UpdaterInput) {
  const p = await plan(input);
  return { rows: p.rows, summary: summarize(p.rows), tiles: await projectTiles(p) };
}

// ---- app tiles ----

interface TileCategory {
  key: string;
  label: string;
  count: number;
  minPrice: number;
  /** the JENIS most of its products have */
  kind: PackageKind | null;
}

/** Tree text fields are capped at 80 chars. */
const clip = (t: string, max = 80) => (t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`);
/** ListNode allows 50 rows: 49 categories + a "Kategori lainnya" row to the next page. */
const ROWS_PER_PAGE = 49;

const ID_FIELDS: Record<Exclude<ProductTile['input'], 'OPERATOR_PHONE' | 'PHONE'>, { placeholder: string; regex: string; minLength: number; maxLength: number }> = {
  METER: { placeholder: '11–12 digit', regex: '^[0-9]{11,12}$', minLength: 11, maxLength: 12 },
  CARD: { placeholder: '16 digit', regex: '^[0-9]{16}$', minLength: 16, maxLength: 16 },
  GAME_ID: { placeholder: 'contoh: 123456789', regex: '^[0-9]{4,20}$', minLength: 4, maxLength: 20 },
  GAME_ID_ZONE: { placeholder: 'contoh: 123456789', regex: '^[0-9]{4,20}$', minLength: 4, maxLength: 20 },
};

/** The tile's first node: a phone (locked to the operator on operator tiles) or the id OtomaX needs as dest. */
function inputNode(t: ProductTile, childId: string): TreeNode {
  if (t.input === 'OPERATOR_PHONE' || t.input === 'PHONE') {
    return {
      id: 'phone',
      type: 'PhoneNumberInput',
      title: t.label,
      label: t.inputLabel,
      allowedProviders: t.operator ? [t.operator] : null,
      branches: {},
      defaultChildId: childId,
    };
  }
  const f = ID_FIELDS[t.input];
  return {
    id: 'idinput',
    type: 'CustomerIdInput',
    title: t.label,
    fields: [
      { key: 'customerId', label: t.inputLabel, placeholder: f.placeholder, regex: f.regex, minLength: f.minLength, maxLength: f.maxLength, keyboard: 'numeric', required: true },
      ...(t.input === 'GAME_ID_ZONE'
        ? [{ key: 'secondaryId' as const, label: 'Zone ID', placeholder: 'contoh: 1234', regex: '^[0-9]{2,6}$', minLength: 2, maxLength: 6, keyboard: 'numeric' as const, required: true }]
        : []),
    ],
    nextId: childId,
  };
}

/**
 * Tree: input → category list (paged when > 50; skipped on non-operator tiles with one category) → packages of that category.
 */
export function buildTileTree(t: ProductTile, categories: TileCategory[]): SegmentTree {
  const pages = Math.max(1, Math.ceil(categories.length / ROWS_PER_PAGE));
  const pageId = (i: number) => (i === 0 ? 'cat' : `cat_${i + 1}`);
  // operator tiles always list their categories (their trees stay stable as categories come and go)
  const single = !t.operator && categories.length === 1;
  const input = inputNode(t, single ? nodeId('pk', categories[0].key) : 'cat');
  const nodes: SegmentTree['nodes'] = { [input.id]: input };
  for (let i = 0; !single && i < pages; i++) {
    const slice = categories.slice(i * ROWS_PER_PAGE, (i + 1) * ROWS_PER_PAGE);
    const rows = slice.map((c) => ({
      id: nodeId('r', c.key),
      label: clip(c.label),
      sublabel: `${c.count} paket · mulai ${formatRp(c.minPrice)}`,
      childId: nodeId('pk', c.key),
      isActive: true,
    }));
    if (i < pages - 1) {
      const rest = categories.length - (i + 1) * ROWS_PER_PAGE;
      rows.push({ id: `r_more_${i + 2}`, label: 'Kategori lainnya…', sublabel: `${rest} kategori lagi`, childId: pageId(i + 1), isActive: true });
    }
    nodes[pageId(i)] = { id: pageId(i), type: 'ListNode', title: i === 0 ? 'Pilih Kategori' : `Pilih Kategori (${i + 1})`, rows };
  }
  for (const c of categories) {
    nodes[nodeId('pk', c.key)] = {
      id: nodeId('pk', c.key),
      type: 'PackagesList',
      title: clip(single ? t.label : `${t.brand} · ${c.label}`),
      source: { kind: 'CATEGORY', category: c.key },
      nextId: null,
      ...(c.kind ? { kind: c.kind } : {}),
    };
  }
  return { schemaVersion: 1, rootId: input.id, nodes } as SegmentTree;
}

/**
 * Categories of a tile's active packages, by the lowest sortOrder in each; on a tie a main category
 * comes before an extra one. Only main categories count for a category's JENIS.
 */
function groupCategories(
  t: ProductTile,
  pkgs: { category: string; sortOrder: number; hargaAgen: number; kind: PackageKind | null; extraCategories: ExtraCategory[] }[],
  labels: Record<string, string>,
): TileCategory[] {
  const placements = pkgs
    .flatMap((p) => [
      { category: p.category, sortOrder: p.sortOrder, hargaAgen: p.hargaAgen, kind: p.kind, isExtra: false },
      ...p.extraCategories.map((e) => ({ ...e, hargaAgen: p.hargaAgen, kind: null, isExtra: true })),
    ])
    .sort((a, b) => a.sortOrder - b.sortOrder || Number(a.isExtra) - Number(b.isExtra));
  const categories: TileCategory[] = [];
  const votes = new Map<string, Map<PackageKind, number>>();
  for (const p of placements) {
    let c = categories.find((x) => x.key === p.category);
    if (!c) {
      c = { key: p.category, label: labels[p.category] ?? labelOfCategoryKey(t, p.category), count: 0, minPrice: p.hargaAgen, kind: null };
      categories.push(c);
    }
    c.count++;
    c.minPrice = Math.min(c.minPrice, p.hargaAgen);
    if (p.kind) {
      if (!votes.has(c.key)) votes.set(c.key, new Map());
      const v = votes.get(c.key)!;
      v.set(p.kind, (v.get(p.kind) ?? 0) + 1);
    }
  }
  for (const c of categories) {
    const v = votes.get(c.key);
    if (v) c.kind = [...v.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  return categories;
}

/**
 * Category labels of a published tile tree (category → row label). Categories not in
 * the uploaded file (e.g. market products on an OtomaX import) keep these names.
 */
function publishedLabels(tree: unknown): Record<string, string> {
  const nodes = (tree as SegmentTree | null)?.nodes;
  if (!nodes) return {};
  const labels: Record<string, string> = {};
  for (const n of Object.values(nodes)) {
    if (n.type !== 'ListNode') continue;
    for (const r of n.rows) {
      const child = nodes[r.childId];
      if (child?.type === 'PackagesList' && child.source.kind === 'CATEGORY') labels[child.source.category] = r.label;
    }
  }
  return labels;
}

/**
 * The tiles as they would look after applying `p`, validated up front so an
 * apply never commits packages whose tile tree cannot be published.
 */
async function projectTiles(p: Planned) {
  const tiles = [];
  for (const t of p.tiles) {
    const current = await prisma.package.findMany({
      where: { ...tileScope(t), supplierName: { in: MANAGED_SUPPLIERS }, isActive: true, archivedAt: null },
      select: { code: true, category: true, hargaAgen: true, sortOrder: true, supplierName: true, kind: true, ...includeExtraCategories },
    });
    const byCode = new Map(current.map((c) => [c.code, c]));
    for (const d of p.archive) byCode.delete(d.code);
    for (const u of p.upserts) {
      if (u.tile !== t.key) continue;
      if (!u.active) {
        byCode.delete(u.data.code);
        continue;
      }
      byCode.set(u.data.code, { code: u.data.code, category: u.data.category, hargaAgen: u.data.hargaAgen, sortOrder: u.data.sortOrder ?? 0, supplierName: u.data.supplierName ?? null, kind: (u.data.kind as PackageKind | null | undefined) ?? null, extraCategories: u.extraCategories });
    }
    const pkgs = [...byCode.values()];
    const segment = await prisma.segment.findUnique({ where: { slug: t.slug }, include: { publishedVersion: true } });
    const categories = groupCategories(t, pkgs, { ...publishedLabels(segment?.publishedVersion?.tree), ...p.categoryLabels });
    const errors = categories.length
      ? validateTreeStructure(buildTileTree(t, categories), { strict: false })
          .filter((e) => e.severity === 'error')
          .map((e) => `${e.nodeId ?? ''} ${e.field ?? ''}: ${e.message}`.trim())
      : [];
    const marketProducts = pkgs.filter((x) => x.supplierName === MARKET_SUPPLIER).length;
    tiles.push({ tile: t.key, provider: t.operator ?? null, label: t.label, slug: t.slug, categories: categories.length, products: pkgs.length, marketProducts, errors });
  }
  return tiles;
}

/** JSON with sorted keys: Postgres JSONB does not keep key order, so plain stringify never matches. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Set of the keys of every tile that has an Aktif OtomaX product right now. Read it before a change
 * to the products: `syncTileSegment` needs it to tell why a tile is off.
 */
export async function tilesWithAktifProducts(): Promise<Set<string>> {
  const active = await prisma.package.findMany({
    where: { supplierName: { in: MANAGED_SUPPLIERS }, isActive: true, archivedAt: null },
    distinct: ['provider', 'category'],
    select: { provider: true, category: true },
  });
  return new Set(active.flatMap((p) => tileOfPackage(p)?.key ?? []));
}

/**
 * Ensures the tile's segment exists and publishes a new tree version when it changed.
 * - No Aktif product left: the tile is turned off.
 * - The tile is off and had no Aktif product before the change (`hadAktifProducts` false): it was
 *   off for lack of products, so it is turned on.
 * - The tile is off although it had Aktif products: an admin turned it off, so it stays off.
 */
async function syncTileSegment(adminId: string, t: ProductTile, categoryLabels: Record<string, string>, hadAktifProducts: boolean) {
  const active = await prisma.package.findMany({
    where: { ...tileScope(t), supplierName: { in: MANAGED_SUPPLIERS }, isActive: true, archivedAt: null },
    orderBy: { sortOrder: 'asc' },
    select: { category: true, sortOrder: true, hargaAgen: true, kind: true, ...includeExtraCategories },
  });
  const slug = t.slug;
  const tile = t.key;
  let segment = await prisma.segment.findUnique({ where: { slug }, include: { publishedVersion: true } });
  if (active.length === 0) {
    if (segment?.isActive) await prisma.segment.update({ where: { id: segment.id }, data: { isActive: false } });
    return { tile, slug, published: false, categories: 0, isActive: false };
  }
  const categories = groupCategories(t, active, { ...publishedLabels(segment?.publishedVersion?.tree), ...categoryLabels });
  const tree = buildTileTree(t, categories);
  if (!segment) {
    // e-wallet top-ups are cash-like: identity check ("Plus"), same as the seeded GoPay tile
    await createSegment({ slug, label: t.label, iconUrl: t.icon, groupLabel: t.groupLabel, isActive: true, requiresVerification: t.groupLabel === 'E-Wallet' });
    segment = await prisma.segment.findUniqueOrThrow({ where: { slug }, include: { publishedVersion: true } });
  }
  const unchanged = canonical(segment.publishedVersion?.tree ?? null) === canonical(tree);
  const isActive = segment.isActive || !hadAktifProducts;
  if (isActive !== segment.isActive) await prisma.segment.update({ where: { id: segment.id }, data: { isActive } });
  if (unchanged) return { tile, slug, published: false, categories: categories.length, isActive };
  await saveDraft(adminId, segment.id, tree);
  const published = await publishSegment(adminId, segment.id);
  return { tile, slug, published: true, version: published.publishedVersion?.version ?? null, categories: categories.length, isActive };
}

/**
 * Republishes the tile tree of an OtomaX package after the Paket page flips its Aktif switch, so a
 * category whose products are all Tidak Aktif leaves the app and comes back with its first Aktif
 * product. A package of no tile is left alone. `tilesWithAktifProductsBefore` is `tilesWithAktifProducts()` read
 * before the flip.
 */
export async function syncTileOfPackage(adminId: string, p: { provider: Provider | null; category: string; supplierName: string | null }, tilesWithAktifProductsBefore: Set<string>) {
  if (!p.supplierName || !MANAGED_SUPPLIERS.includes(p.supplierName)) return null;
  const tile = tileOfPackage(p);
  return tile ? syncTileSegment(adminId, tile, {}, tilesWithAktifProductsBefore.has(tile.key)) : null;
}

/**
 * Republishes the tree of each tile in `tileKeys` from its Aktif packages (a tile left with none is
 * turned off). `tilesWithAktifProductsBefore` is `tilesWithAktifProducts()` read before the packages changed.
 */
export async function resyncTiles(adminId: string, tileKeys: string[], tilesWithAktifProductsBefore: Set<string>) {
  const results = [];
  for (const key of tileKeys) if (PRODUCT_TILES[key]) results.push(await syncTileSegment(adminId, PRODUCT_TILES[key], {}, tilesWithAktifProductsBefore.has(key)));
  return results;
}

export async function applyUpdate(adminId: string, input: UpdaterInput) {
  const p = await plan(input);
  const missingCost = p.rows.filter((r) => r.needsCost);
  if (missingCost.length) {
    throw badRequest(`Isi Harga Modal untuk ${missingCost.length} produk baru (${missingCost.slice(0, 5).map((r) => r.sku).join(', ')})`, 'NEW_PRODUCT_COST_MISSING', { codes: missingCost.map((r) => r.sku) });
  }
  const summary = summarize(p.rows);
  const tiles = await projectTiles(p);
  const broken = tiles.filter((t) => t.errors.length);
  if (broken.length) {
    throw badRequest(`Tile ${broken.map((t) => t.slug).join(', ')} tidak valid: ${broken[0].errors[0]}`, 'TILE_INVALID', { tiles });
  }
  const tilesWithAktifProductsBefore = await tilesWithAktifProducts();
  await prisma.$transaction(async (tx) => {
    for (const u of p.upserts) {
      if (u.existing) {
        const extraCategories = sameCategories(u.existing.extraCategories, u.extraCategories) ? undefined : { deleteMany: {}, create: u.extraCategories };
        await tx.package.update({ where: { id: u.existing.id }, data: { ...u.data, extraCategories } });
      } else await tx.package.create({ data: { ...u.data, extraCategories: { create: u.extraCategories } } });
    }
    if (p.archive.length) {
      await tx.package.updateMany({ where: { id: { in: p.archive.map((d) => d.id) } }, data: { archivedAt: new Date(), isActive: false } });
    }
  }, { timeout: 60_000 });

  const segments = [];
  for (const t of p.tiles) segments.push(await syncTileSegment(adminId, t, p.categoryLabels, tilesWithAktifProductsBefore.has(t.key)));

  const record = await prisma.productUpdate.create({
    data: { adminId, fileName: input.fileName, summary: { source: 'DETAIL_PRODUK', counts: summary, priceChanges: priceChanges(p.rows), tiles: p.tiles.map((t) => t.key), segments } as Prisma.InputJsonValue },
  });
  await audit(adminId, 'PRODUCT_UPDATE', 'ProductUpdate', record.id, { fileName: input.fileName, counts: summary, priceChanges: priceChanges(p.rows) });
  return { id: record.id, rows: p.rows, summary, segments };
}

export async function listUpdates() {
  const rows = await prisma.productUpdate.findMany({ orderBy: { createdAt: 'desc' }, take: 30 });
  const admins = await prisma.adminUser.findMany({ where: { id: { in: rows.map((r) => r.adminId) } }, select: { id: true, name: true, email: true } });
  const byId = Object.fromEntries(admins.map((a) => [a.id, a]));
  return rows.map((r) => ({ ...r, admin: byId[r.adminId] ?? null }));
}

export async function currentRule(): Promise<PriceRule> {
  const c = await prisma.storeConfig.findUnique({ where: { id: 'singleton' } });
  return { fixed: c?.productMarginFixed ?? 0, percent: c?.productMarginPercent ?? 0, roundTo: c?.productPriceRoundTo ?? 100 };
}

/**
 * "Unduh CSV detail produk (tidak termasuk harga modal)": every OtomaX package that is not
 * archived, Aktif or not, in the Detail Produk upload format (OPERATOR = tile key, KATEGORI turns
 * back into the same category key), so the file can be edited and uploaded again.
 */
export async function exportDetailProduk() {
  const pkgs = await prisma.package.findMany({
    where: { supplierName: MANAGED_SUPPLIER, archivedAt: null },
    include: includeExtraCategories,
    // the app's order: an upload numbers each tile's rows 1, 2, 3… in file order
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });
  const byTile = new Map<string, { tile: ProductTile; pkgs: PackageWithExtras[] }>();
  for (const p of pkgs) {
    const tile = tileOfPackage(p);
    if (!tile) continue;
    if (!byTile.has(tile.key)) byTile.set(tile.key, { tile, pkgs: [] });
    byTile.get(tile.key)!.pkgs.push(p);
  }
  // KATEGORI = the chip label agents see ("by.U", "Grab / Ovo"), so an upload keeps it;
  // the key text only when the label no longer leads back to the same category
  const segments = await prisma.segment.findMany({ where: { slug: { in: [...byTile.values()].map((t) => t.tile.slug) } }, include: { publishedVersion: true } });
  const labelsBySlug = new Map(segments.map((sg) => [sg.slug, publishedLabels(sg.publishedVersion?.tree)]));
  const kategoriOf = (tile: ProductTile, category: string) => {
    const label = labelsBySlug.get(tile.slug)?.[category];
    return label && !label.includes(KATEGORI_SEPARATOR) && categoryKey(tile.key, label) === category ? label : category.slice(tile.key.length + 1).replace(/_/g, ' ');
  };
  const rows = [];
  for (const { tile, pkgs: tilePkgs } of byTile.values()) for (const p of tilePkgs) {
    rows.push({
      operator: tile.key,
      code: p.code,
      name: p.name,
      category: [p.category, ...p.extraCategories.map((e) => e.category)].map((c) => kategoriOf(tile, c)).join(` ${KATEGORI_SEPARATOR} `),
      description: p.description ?? '',
      hargaAgen: p.hargaAgen,
      commission: p.commission,
      kind: p.kind ?? '',
    });
  }
  return { rows };
}

// ---- OtomaX TSV: Harga Modal only ----

export const otomaxHargaModalSchema = z.object({
  fileName: z.string().trim().max(200).default('Produk.tsv'),
  rows: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(40),
        name: z.string().trim().max(200).default(''),
        /** OtomaX product group (the TSV's Provider column) */
        group: z.string().trim().max(40).default(''),
        /** Hrg Beli; negative on postpaid PPOB codes */
        hargaBeli: z.number().int(),
      }),
    )
    .min(1)
    .max(5000),
});
export type OtomaxHargaModalInput = z.infer<typeof otomaxHargaModalSchema>;

/** Status of a Harga Modal row: SKIPPED is a Hrg Beli of 0 or less on a product, BILLER a PPOB check / pay code. */
export type HargaModalRowStatus = 'CHANGED' | 'UNCHANGED' | 'SKIPPED' | 'BILLER';

export interface HargaModalPreviewRow {
  /** OtomaX code (Kode) */
  code: string;
  /** app package code; differs from `code` only on a market product an admin gave an OtomaX code */
  packageCode: string | null;
  name: string;
  status: HargaModalRowStatus;
  oldCost: number | null;
  cost: number;
  hargaAgen: number | null;
  archived: boolean;
  warnings: string[];
}

/** Matches each TSV Kode to the packages whose OtomaX code it is, and to the billers' check / pay codes. */
async function planOtomaxHargaModal(input: OtomaxHargaModalInput) {
  const pkgs = await prisma.package.findMany({
    where: { supplierSku: { not: null } },
    select: { id: true, code: true, name: true, supplierSku: true, hargaBeli: true, hargaAgen: true, archivedAt: true },
  });
  const billers = await prisma.biller.findMany({ select: { name: true, checkCode: true, payCode: true } });
  const billerByCode = new Map<string, string>();
  for (const b of billers) for (const c of [b.checkCode, b.payCode]) if (c) billerByCode.set(c.toUpperCase(), b.name);
  const pkgsByCode = new Map<string, typeof pkgs>();
  for (const p of pkgs) {
    const k = p.supplierSku!.toUpperCase();
    pkgsByCode.set(k, [...(pkgsByCode.get(k) ?? []), p]);
  }

  const rows: HargaModalPreviewRow[] = [];
  const unknown: { code: string; name: string; group: string }[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();
  const changes: { id: string; hargaBeli: number }[] = [];
  for (const r of input.rows) {
    const key = r.code.toUpperCase();
    if (seen.has(key)) {
      duplicates.push(r.code);
      continue;
    }
    seen.add(key);
    const matched = pkgsByCode.get(key);
    const biller = billerByCode.get(key);
    if (!matched?.length && biller) {
      rows.push({ code: r.code, packageCode: null, name: `${biller} (tagihan)`, status: 'BILLER', oldCost: null, cost: r.hargaBeli, hargaAgen: null, archived: false, warnings: [] });
      continue;
    }
    if (!matched?.length) {
      unknown.push({ code: r.code, name: r.name, group: r.group });
      continue;
    }
    for (const p of matched) {
      const warnings: string[] = [];
      let status: HargaModalRowStatus;
      if (r.hargaBeli <= 0) {
        status = 'SKIPPED';
        warnings.push('Hrg Beli di TSV 0 atau minus: Harga Modal tidak diubah');
      } else {
        status = p.hargaBeli === r.hargaBeli ? 'UNCHANGED' : 'CHANGED';
        if (status === 'CHANGED') changes.push({ id: p.id, hargaBeli: r.hargaBeli });
        if (p.hargaAgen <= r.hargaBeli) warnings.push(`Harga agen ${formatRp(p.hargaAgen)} tidak di atas modal baru ${formatRp(r.hargaBeli)}`);
      }
      rows.push({ code: r.code, packageCode: p.code, name: p.name, status, oldCost: p.hargaBeli, cost: r.hargaBeli, hargaAgen: p.hargaAgen, archived: !!p.archivedAt, warnings });
    }
  }
  // products the app sells whose OtomaX code the TSV does not carry: warned, Harga Modal kept
  const missing = pkgs.filter((p) => !p.archivedAt && !seen.has(p.supplierSku!.toUpperCase())).map((p) => ({ code: p.supplierSku!, packageCode: p.code, name: p.name, hargaBeli: p.hargaBeli }));
  const summary = {
    changed: rows.filter((r) => r.status === 'CHANGED').length,
    unchanged: rows.filter((r) => r.status === 'UNCHANGED').length,
    skipped: rows.filter((r) => r.status === 'SKIPPED').length,
    billers: rows.filter((r) => r.status === 'BILLER').length,
    missing: missing.length,
  };
  const rejected = unknown.length > 0 || duplicates.length > 0;
  return { rejected, unknown, duplicates, rows, missing, summary, changes };
}

export async function previewOtomaxHargaModal(input: OtomaxHargaModalInput) {
  const { changes: _changes, ...preview } = await planOtomaxHargaModal(input);
  return preview;
}

/** Writes Hrg Beli as Harga Modal; refuses the whole TSV when it has a Kode the app does not know or a Kode twice. */
export async function applyOtomaxHargaModal(adminId: string, input: OtomaxHargaModalInput) {
  const p = await planOtomaxHargaModal(input);
  if (p.unknown.length) {
    throw badRequest(`TSV ditolak: ${p.unknown.length} kode belum ada di app (${p.unknown.slice(0, 5).map((u) => u.code).join(', ')}). Tambahkan dulu lewat CSV Detail Produk.`, 'OTOMAX_UNKNOWN_CODES', { unknown: p.unknown });
  }
  if (p.duplicates.length) throw badRequest(`TSV ditolak: kode dobel (${p.duplicates.slice(0, 5).join(', ')})`, 'OTOMAX_DUPLICATE_CODES', { duplicates: p.duplicates });
  await prisma.$transaction(async (tx) => {
    for (const c of p.changes) await tx.package.update({ where: { id: c.id }, data: { hargaBeli: c.hargaBeli } });
  }, { timeout: 60_000 });
  const counts = { NEW: 0, PRICE_CHANGED: p.summary.changed, DETAILS_CHANGED: 0, UNCHANGED: p.summary.unchanged, REACTIVATED: 0, ARCHIVED: 0, ERROR: 0 };
  const record = await prisma.productUpdate.create({
    data: { adminId, fileName: input.fileName, summary: { source: 'OTOMAX_TSV', counts, hargaModal: p.summary } as Prisma.InputJsonValue },
  });
  await audit(adminId, 'PRODUCT_MODAL_UPDATE', 'ProductUpdate', record.id, { fileName: input.fileName, ...p.summary });
  return { id: record.id, rows: p.rows, missing: p.missing, summary: p.summary };
}
