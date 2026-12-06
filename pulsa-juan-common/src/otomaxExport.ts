import { PRODUCT_TILES } from './productTiles';
import { PackageKind, Provider, PROVIDERS } from './tree/types';

// OtomaX "Produk" export (TSV: Aktif, Kode, Nama, Provider, ..., Nominal, Hrg Beli,
// Hrg Jual, Kosong, Gangguan, ...) → Product Updater rows. "Provider" in the export
// is the OtomaX product group (ID, I, THD, SBU, DANA's D, VML, ...), mapped here to an
// app tile (an operator, or e.g. DANA / Token PLN / Mobile Legends) and a category. The app's cost is Hrg Beli: the app's reseller account is set to
// pay Hrg Beli in OtomaX (harga jual = harga beli), so all margin is set in the app.
// The market price collector (backend scripts/market-prices) writes the same layout,
// with an operator name as Provider, its own Kategori column and a "Sumber Harga" column.

export interface OtomaxExportRow {
  active: boolean;
  code: string;
  name: string;
  group: string;
  nominal: number;
  hargaBeli: number;
  hargaJual: number;
  /** Kosong or Gangguan flagged in OtomaX */
  unavailable: boolean;
  /** optional Kategori / Ket columns (market files); otherwise derived from the name */
  category?: string;
  description?: string;
  /** optional price-list columns (HARGA AGEN, KOMISI, JENIS) added to the export by hand */
  agentPrice?: number;
  commission?: number;
  kind?: PackageKind | 'NONE';
}

export type OtomaxGroupKind = 'PULSA' | 'DATA' | 'OTHER';

export interface OtomaxGroupMapping {
  /** PRODUCT_TILES key: an operator for phone products */
  tile: string;
  label: string;
  kind: OtomaxGroupKind;
  /** imported unless the admin turns it off */
  include: boolean;
  note?: string;
  /** name pattern → category, first match wins (otherwise `label`) */
  categories?: [RegExp, string][];
}

const op = (operator: Provider, label: string, kind: OtomaxGroupKind, include = true, note?: string): OtomaxGroupMapping => ({
  tile: operator,
  label,
  kind,
  include,
  ...(note ? { note } : {}),
});
const other = (tile: string, label: string, categories?: [RegExp, string][]): OtomaxGroupMapping => ({
  tile,
  label,
  kind: 'OTHER',
  include: true,
  ...(categories ? { categories } : {}),
});

/** OtomaX product groups of our center → tile + category. Groups not listed are not imported. */
export const OTOMAX_GROUPS: Record<string, OtomaxGroupMapping> = {
  I: op('INDOSAT', 'Pulsa', 'PULSA'),
  ID: op('INDOSAT', 'Data', 'DATA'),
  AV: op('INDOSAT', 'Aktivasi Voucher', 'OTHER', false, 'cek dulu sebelum dijual'),
  T: op('TRI', 'Pulsa', 'PULSA'),
  THD: op('TRI', 'Data', 'DATA'),
  TRD: op('TRI', 'Data', 'DATA'),
  AON: op('TRI', 'AON', 'OTHER'),
  TT: op('TRI', 'Telepon', 'OTHER'),
  VT: op('TRI', 'Voucher', 'OTHER', false, 'voucher isi beberapa, cek dulu'),
  S: op('TELKOMSEL', 'Pulsa', 'PULSA'),
  TM: op('TELKOMSEL', 'Pulsa Mix', 'PULSA', false, 'nominal sama dengan pulsa S'),
  SBU: op('TELKOMSEL', 'by.U', 'PULSA'),
  TDF: op('TELKOMSEL', 'Data', 'DATA'),
  TD: op('TELKOMSEL', 'Data', 'DATA'),
  TS: op('TELKOMSEL', 'SMS', 'OTHER'),
  TPT: op('TELKOMSEL', 'Telepon', 'OTHER'),
  X: op('XL', 'Pulsa', 'PULSA'),
  XD: op('XL', 'Data', 'DATA'),
  XT: op('XL', 'Telepon', 'OTHER'),
  AX: op('AXIS', 'Pulsa', 'PULSA'),
  AXD: op('AXIS', 'Data', 'DATA'),
  SM: op('SMARTFREN', 'Pulsa', 'PULSA'),
  SMD: op('SMARTFREN', 'Data', 'DATA'),
  PLN: other('PLN', 'Token PLN'),
  GOPAY: other('GOPAY', 'GoPay', [[/DRIVER/, 'GoPay Driver']]),
  D: other('DANA', 'DANA'),
  O: other('OVO', 'OVO'),
  L: other('LINKAJA', 'LinkAja'),
  SPE: other('SHOPEEPAY', 'ShopeePay'),
  GRAB: other('GRAB', 'Grab / OVO', [[/DRIVER/, 'Grab Driver']]),
  MXM: other('MAXIM', 'Saldo Driver'),
  E: other('ETOLL', 'E-Toll', [[/TAPCASH|BNI/, 'Tapcash BNI'], [/MANDIRI|E-?MONEY/, 'E-Money Mandiri'], [/BRIZZI|BRI\b/, 'Brizzi BRI']]),
  VML: other('ML', 'Diamond', [[/STARLIGHT/, 'Starlight']]),
  VFF: other('FF', 'Diamond', [[/MEMBER/, 'Membership']]),
  VPUBG: other('PUBG', 'UC'),
  VCOD: other('COD', 'CP'),
  VGR: other('GARENA', 'Shell'),
  VGC: other('GAMESCOOL', 'G-Cash'),
  VGPL: other('GPLAY', 'Gift Card'),
  VSTID: other('STEAM', 'Wallet Code'),
  MTIX: other('MTIX', 'Top Up'),
};

/** Category order inside an operator tile; unknown categories go last. */
const CATEGORY_ORDER = [
  'Pulsa', 'Pulsa Mix', 'by.U', 'Data Harian', 'Data Mingguan', 'Data Bulanan', 'Data', '5G', 'HiFi Air', 'AON',
  'Aktivasi Voucher', 'Voucher', 'Telepon', 'SMS', 'Masa Aktif',
];

const clean = (s: string) => (s ?? '').replace(/\s+/g, ' ').trim();
const num = (s: string) => {
  const n = Number(clean(s).replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/** Provider column → mapping: an OtomaX group, or an operator name (market files carry their own Kategori). */
export function otomaxGroupMapping(group: string): OtomaxGroupMapping | null {
  if (OTOMAX_GROUPS[group]) return OTOMAX_GROUPS[group];
  if ((PROVIDERS as readonly string[]).includes(group)) return { tile: group, label: 'Kategori dari file', kind: 'OTHER', include: true };
  return null;
}

/** True when the header row is an OtomaX product export. */
/**
 * JENIS cell → kind. Blank = keep the product's current kind (undefined);
 * "-" / "KOSONG" / "LAINNYA" = clear it ('NONE').
 */
export function parseKind(cell: string): PackageKind | 'NONE' | undefined {
  const v = cell.trim().toUpperCase();
  if (!v) return undefined;
  if (v === 'PULSA') return 'PULSA';
  if (v === 'SMS') return 'SMS';
  if (v === 'TELEPON' || v === 'TELP' || v === 'NELPON') return 'TELEPON';
  return 'NONE';
}

export function isOtomaxExport(header: string[]) {
  const h = header.map((c) => clean(c).toUpperCase());
  return ['KODE', 'NAMA', 'PROVIDER', 'HRG BELI'].every((c) => h.includes(c));
}

/** Same layout written by the market price collector: codes are other sellers' codes (manual products). */
export function isMarketExport(header: string[]) {
  return isOtomaxExport(header) && header.some((c) => clean(c).toUpperCase() === 'SUMBER HARGA');
}

export function readOtomaxExport(rows: string[][]): OtomaxExportRow[] {
  const headerIdx = rows.findIndex(isOtomaxExport);
  if (headerIdx < 0) throw new Error('Bukan file ekspor produk OtomaX (kolom Kode / Nama / Provider / Hrg Beli tidak ditemukan)');
  const h = rows[headerIdx].map((c) => clean(c).toUpperCase());
  const col = (name: string) => h.indexOf(name);
  const c = {
    active: col('AKTIF'), code: col('KODE'), name: col('NAMA'), group: col('PROVIDER'), nominal: col('NOMINAL'),
    beli: col('HRG BELI'), jual: col('HRG JUAL'), kosong: col('KOSONG'), gangguan: col('GANGGUAN'),
    category: col('KATEGORI'), description: h.findIndex((x) => x === 'KET' || x === 'KETERANGAN'),
    agentPrice: col('HARGA AGEN'), commission: col('KOMISI'), kind: col('JENIS'),
  };
  const optNum = (r: string[], i: number) => {
    const v = i >= 0 ? clean(r[i] ?? '') : '';
    return v ? num(v) : undefined;
  };
  const opt = (r: string[], i: number) => (i >= 0 ? clean(r[i] ?? '') || undefined : undefined);
  const flag = (r: string[], i: number) => i >= 0 && clean(r[i] ?? '') === '1';
  return rows
    .slice(headerIdx + 1)
    .filter((r) => clean(r[c.code] ?? ''))
    .map((r) => ({
      active: c.active < 0 || clean(r[c.active] ?? '') === '1',
      code: clean(r[c.code]),
      name: clean(r[c.name] ?? ''),
      group: clean(r[c.group] ?? '').toUpperCase(),
      nominal: c.nominal >= 0 ? num(r[c.nominal] ?? '') : 0,
      hargaBeli: c.beli >= 0 ? num(r[c.beli] ?? '') : 0,
      hargaJual: c.jual >= 0 ? num(r[c.jual] ?? '') : 0,
      unavailable: flag(r, c.kosong) || flag(r, c.gangguan),
      category: opt(r, c.category),
      description: opt(r, c.description),
      agentPrice: optNum(r, c.agentPrice),
      commission: optNum(r, c.commission),
      kind: parseKind(c.kind >= 0 ? r[c.kind] ?? '' : ''),
    }));
}

/** Validity in days from names like "7GB/1 H", "5 HARI", "(7Hari)", "30hr", "1GB(24Jam)". */
export function validityDays(name: string): number | null {
  const n = name.toUpperCase();
  const days = /(\d+)\s*(?:HARI|HR|H)\b/.exec(n) ?? /(\d+)\s*HARI/.exec(n);
  if (days) return Number(days[1]);
  const hours = /(\d+)\s*JAM/.exec(n);
  return hours ? Math.max(1, Math.ceil(Number(hours[1]) / 24)) : null;
}

/** Category of one product: keyword categories first, then data by validity. */
export function otomaxCategory(group: OtomaxGroupMapping, name: string): string {
  const n = name.toUpperCase();
  const hasQuota = /\d\s*(GB|MB)\b|\bGB\b/.test(n);
  if (group.categories) return group.categories.find(([re]) => re.test(n))?.[1] ?? group.label;
  if (/MASA AKTIF/.test(n)) return 'Masa Aktif';
  if (group.kind === 'OTHER') return group.label;
  if (!hasQuota && /\bSMS\b/.test(n)) return 'SMS';
  if (!hasQuota && /TELP|TELEPON|OBROL|NELP|MENIT|\bMNT\b/.test(n)) return 'Telepon';
  if (group.kind === 'PULSA') return group.label;
  if (/HIFI/.test(n)) return 'HiFi Air';
  if (/\b5G\b/.test(n)) return '5G';
  if (/\bAON\b/.test(n)) return 'AON';
  const days = validityDays(n);
  if (days === null) return group.label;
  return days <= 3 ? 'Data Harian' : days <= 14 ? 'Data Mingguan' : 'Data Bulanan';
}

export type SkipReason = 'INACTIVE' | 'UNAVAILABLE' | 'EXCLUDED' | 'UNSUPPORTED' | 'DUPLICATE' | 'NO_PRICE';

export interface OtomaxImportRow {
  /** operator tiles only */
  provider: Provider | null;
  tile: string;
  sku: string;
  name: string;
  category: string;
  description: string;
  cost: number;
  agentPrice?: number;
  commission?: number;
  kind?: PackageKind | 'NONE';
}

export interface OtomaxGroupSummary {
  group: string;
  mapping: OtomaxGroupMapping | null;
  include: boolean;
  total: number;
  imported: number;
  skipped: Partial<Record<SkipReason, number>>;
  examples: string[];
}

/**
 * Rows to import + a per-group summary. `include` overrides the default on/off per group.
 * Identical products inside one operator (same name and price, e.g. I5/IH5/IZ5) are
 * imported once; products sharing a name at different prices get the nominal appended.
 */
export function planOtomaxImport(rows: OtomaxExportRow[], include: Record<string, boolean> = {}) {
  const groups = new Map<string, OtomaxGroupSummary>();
  const picked: (OtomaxImportRow & { order: number; group: string; nominal: number; fromFile: boolean })[] = [];
  const seen = new Set<string>();
  rows.forEach((r, order) => {
    const mapping = otomaxGroupMapping(r.group);
    let g = groups.get(r.group);
    if (!g) {
      g = { group: r.group, mapping, include: mapping ? include[r.group] ?? mapping.include : false, total: 0, imported: 0, skipped: {}, examples: [] };
      groups.set(r.group, g);
    }
    g.total++;
    if (g.examples.length < 3 && r.active) g.examples.push(`${r.code} ${r.name}`.trim());
    const skip = (reason: SkipReason) => {
      g!.skipped[reason] = (g!.skipped[reason] ?? 0) + 1;
    };
    if (!mapping) return skip('UNSUPPORTED');
    if (!g.include) return skip('EXCLUDED');
    if (!r.active) return skip('INACTIVE');
    if (r.unavailable) return skip('UNAVAILABLE');
    if (r.hargaBeli <= 0) return skip('NO_PRICE');
    const name = r.name || r.code;
    const key = `${mapping.tile}|${name.toUpperCase()}|${r.hargaBeli}`;
    if (seen.has(key)) return skip('DUPLICATE');
    seen.add(key);
    g.imported++;
    picked.push({
      provider: PRODUCT_TILES[mapping.tile]?.operator ?? null,
      tile: mapping.tile,
      sku: r.code,
      name,
      category: r.category ?? otomaxCategory(mapping, name),
      description: r.description ?? '',
      cost: r.hargaBeli,
      agentPrice: r.agentPrice,
      commission: r.commission,
      kind: r.kind,
      order,
      group: r.group,
      nominal: r.nominal,
      fromFile: !!r.category,
    });
  });

  // same name, different price in one category ("TSel", "TSel MIX Mochan") → add the nominal or code
  const nameKey = (p: { tile: string; category: string; name: string }) => `${p.tile}|${p.category}|${p.name.toUpperCase()}`;
  const nameCount = new Map<string, number>();
  for (const p of picked) nameCount.set(nameKey(p), (nameCount.get(nameKey(p)) ?? 0) + 1);
  for (const p of picked) {
    if ((nameCount.get(nameKey(p)) ?? 0) > 1) p.name = `${p.name} ${p.nominal > 0 ? `${p.nominal}K` : p.sku}`;
  }

  // known categories in CATEGORY_ORDER, others (market files) in the order they first appear
  const firstSeen = new Map<string, number>();
  for (const p of picked) if (!firstSeen.has(p.category)) firstSeen.set(p.category, p.order);
  const rank = (c: string) => {
    const i = CATEGORY_ORDER.indexOf(c);
    return i < 0 ? CATEGORY_ORDER.length + (firstSeen.get(c) ?? 0) : i;
  };
  // inside a category: cheapest first, except categories given by the file (market files keep their order)
  picked.sort(
    (a, b) =>
      a.tile.localeCompare(b.tile) ||
      rank(a.category) - rank(b.category) ||
      (a.fromFile && b.fromFile ? 0 : a.cost - b.cost) ||
      a.order - b.order,
  );
  const importRows: OtomaxImportRow[] = picked.map(({ provider, tile, sku, name, category, description, cost, agentPrice, commission, kind }) => ({
    provider, tile, sku, name, category, description, cost,
    ...(agentPrice !== undefined ? { agentPrice } : {}),
    ...(commission !== undefined ? { commission } : {}),
    ...(kind !== undefined ? { kind } : {}),
  }));
  return { rows: importRows, groups: [...groups.values()] };
}
