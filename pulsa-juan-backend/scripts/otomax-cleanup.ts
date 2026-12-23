/**
 * One-time OtomaX product cleanup (meeting 5 Dec 2026). Dry run unless --apply:
 *
 *   npx -y dotenv-cli -e .env.production -- npx ts-node scripts/otomax-cleanup.ts --tsv Produk-20261205.tsv --out /tmp/cleanup [--apply]
 *
 * Against the raw OtomaX "Produk" TSV it:
 * - removes every app product whose OtomaX code is not in the TSV, every market (PSR-) product
 *   included: deleted when it has no transactions, archived (hidden, history kept) otherwise
 * - brings back an archived product whose code is in the TSV
 * - adds every TSV code the app lacks, Tidak Aktif ones too (Aktif = TSV Aktif and not Kosong /
 *   Gangguan); Harga Modal = Hrg Beli, Harga Agen = Harga Modal + Rp 500 rounded up to Rp 100
 *   (the rule most current prices follow), Komisi Rp 25, JENIS from the category
 * - sets Tidak Aktif on app products the TSV marks inactive (never turns one on)
 * - sets Harga Modal = Hrg Beli on the products it keeps
 * - writes the PPOB check / pay codes on the PLN Pascabayar, Telkom and BPJS Kesehatan billers
 *   (left inactive), so the TSV upload counts those codes as known
 * - republishes the tile trees
 * It writes cleanup-report.txt, detail-produk-setelah-cleanup.csv and produk-dihapus.csv to --out.
 */
import fs from 'fs';
import path from 'path';

import { otomaxCategory, otomaxGroupMapping, PackageKind, PRODUCT_TILES, readOtomaxExport, tileOfPackage } from 'pulsa-juan-common';

import { Prisma } from '../prisma/generated';
import { prisma } from '../prisma/client';
import { audit } from '../src/service/audit.service';
import { categoryKey, MANAGED_SUPPLIER, resyncTiles, tilesWithAktifProducts } from '../src/service/productUpdater.service';

/** OtomaX PPOB check / pay codes per biller key, from Produk-20261205.tsv. */
const BILLER_CODES = [
  { key: 'PLN_POSTPAID', name: 'PLN Pascabayar', checkCode: 'CEKPLN', payCode: 'BYRPLN' },
  { key: 'TELKOM', name: 'Telkom / IndiHome', checkCode: 'CEKTLK', payCode: 'BYRTLK' },
  { key: 'BPJS_KES', name: 'BPJS Kesehatan', checkCode: 'CEKBPJSKES', payCode: 'BYRBPJSKES' },
];
/** Komisi of an added product (Package.commission's column default). */
const NEW_COMMISSION = 25;

/** Suggested Harga Agen for an added product: Harga Modal + Rp 500, rounded up to Rp 100. */
const suggestedHargaAgen = (hargaBeli: number) => Math.ceil((hargaBeli + 500) / 100) * 100;

function arg(name: string) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** CSV cell: quoted when it holds a comma, quote or line break. */
const csvCell = (v: string | number | null | undefined) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number | null | undefined)[][]) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** JENIS of a new category: the same rule the current Pulsa / SMS / Telepon categories follow. */
function kindOfCategoryLabel(label: string, groupLabel: string, groupKind: string): PackageKind | null {
  if (label === 'SMS') return 'SMS';
  if (label === 'Telepon') return 'TELEPON';
  if (groupKind === 'PULSA' && label === groupLabel) return 'PULSA';
  return null;
}

async function main() {
  const tsvPath = arg('--tsv');
  const outDir = arg('--out') ?? '.';
  const apply = process.argv.includes('--apply');
  if (!tsvPath) throw new Error('--tsv <Produk.tsv> is required');
  fs.mkdirSync(outDir, { recursive: true });

  const lines = fs.readFileSync(tsvPath, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const tsv = readOtomaxExport(lines.map((l) => l.split('\t')));
  const tsvByCode = new Map(tsv.map((r) => [r.code.toUpperCase(), r]));
  const billerCodes = new Set(BILLER_CODES.flatMap((b) => [b.checkCode, b.payCode]));

  const pkgs = await prisma.package.findMany({ include: { _count: { select: { transactions: true } } }, orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }] });
  const live = pkgs.filter((p) => !p.archivedAt);
  const inTsv = (p: { supplierSku: string | null }) => !!p.supplierSku && tsvByCode.has(p.supplierSku.toUpperCase());

  const remove = live.filter((p) => p.supplierName === 'Pasar' || !inTsv(p));
  const keep = live.filter((p) => !remove.includes(p));
  const restore = pkgs.filter((p) => p.archivedAt && p.supplierName !== 'Pasar' && inTsv(p));
  const known = new Set([...keep, ...restore].map((p) => p.supplierSku!.toUpperCase()));
  const takenCodes = new Set(pkgs.filter((p) => !remove.includes(p) || p._count.transactions > 0).map((p) => p.code.toUpperCase()));

  // kinds and names already used in each category, so added products line up with them
  const kindVotes = new Map<string, Map<PackageKind, number>>();
  const namesByCategory = new Map<string, Set<string>>();
  for (const p of [...keep, ...restore]) {
    if (p.kind) {
      const v = kindVotes.get(p.category) ?? new Map<PackageKind, number>();
      v.set(p.kind, (v.get(p.kind) ?? 0) + 1);
      kindVotes.set(p.category, v);
    }
    namesByCategory.set(p.category, (namesByCategory.get(p.category) ?? new Set()).add(p.name.toUpperCase()));
  }
  const maxSortByTile = new Map<string, number>();
  for (const p of keep) {
    const t = tileOfPackage(p);
    if (t) maxSortByTile.set(t.key, Math.max(maxSortByTile.get(t.key) ?? 0, p.sortOrder));
  }

  const add: (Prisma.PackageCreateInput & { tile: string; groupName: string })[] = [];
  const unmapped: string[] = [];
  const codeClash: string[] = [];
  const billerRows: string[] = [];
  for (const r of tsv) {
    const key = r.code.toUpperCase();
    if (billerCodes.has(key)) {
      billerRows.push(r.code);
      continue;
    }
    if (known.has(key)) continue;
    const mapping = otomaxGroupMapping(r.group);
    if (!mapping || !PRODUCT_TILES[mapping.tile]) {
      unmapped.push(`${r.code} (${r.group}) ${r.name}`);
      continue;
    }
    if (takenCodes.has(key)) {
      codeClash.push(r.code);
      continue;
    }
    const tile = PRODUCT_TILES[mapping.tile];
    const label = otomaxCategory(mapping, r.name || r.code);
    const category = categoryKey(tile.key, label);
    const votes = kindVotes.get(category);
    const kind = votes ? [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0] : kindOfCategoryLabel(label, mapping.label, mapping.kind);
    const names = namesByCategory.get(category) ?? new Set<string>();
    let name = r.name || r.code;
    if (names.has(name.toUpperCase())) name = `${name} (${r.code})`;
    names.add(name.toUpperCase());
    namesByCategory.set(category, names);
    add.push({
      tile: tile.key,
      groupName: r.group,
      code: r.code,
      name: name.slice(0, 120),
      category,
      provider: tile.operator ?? null,
      hargaBeli: r.hargaBeli,
      hargaAgen: suggestedHargaAgen(r.hargaBeli),
      commission: NEW_COMMISSION,
      kind,
      supplierName: MANAGED_SUPPLIER,
      supplierSku: r.code,
      isActive: r.active && !r.unavailable,
      sortOrder: 0,
    });
  }
  // added products go after a tile's current ones, cheapest first inside each category
  add.sort((a, b) => a.tile.localeCompare(b.tile) || a.category.localeCompare(b.category) || (a.hargaBeli ?? 0) - (b.hargaBeli ?? 0));
  for (const a of add) {
    const next = (maxSortByTile.get(a.tile) ?? 0) + 1;
    maxSortByTile.set(a.tile, next);
    a.sortOrder = next;
  }

  const turnOff = keep.filter((p) => {
    const r = tsvByCode.get(p.supplierSku!.toUpperCase())!;
    return p.isActive && (!r.active || r.unavailable);
  });
  const hargaModal = [...keep, ...restore]
    .map((p) => ({ p, hargaBeli: tsvByCode.get(p.supplierSku!.toUpperCase())!.hargaBeli }))
    .filter(({ p, hargaBeli }) => hargaBeli > 0 && p.hargaBeli !== hargaBeli);
  const removeDelete = remove.filter((p) => p._count.transactions === 0);
  const removeArchive = remove.filter((p) => p._count.transactions > 0);

  // ---- report ----
  const supplierOf = (p: { supplierName: string | null }) => p.supplierName ?? 'manual (tanpa supplier)';
  const count = <T,>(xs: T[], f: (x: T) => string) => Object.entries(xs.reduce<Record<string, number>>((m, x) => ({ ...m, [f(x)]: (m[f(x)] ?? 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(', ');
  const report = [
    `OtomaX cleanup ${apply ? 'APPLIED' : 'DRY RUN'} — ${new Date().toISOString()}`,
    `TSV: ${path.basename(tsvPath)}, ${tsv.length} kode (${tsv.filter((r) => r.active).length} aktif)`,
    `App sebelum: ${live.length} produk tampil, ${pkgs.length - live.length} diarsipkan`,
    '',
    `Dihapus dari app: ${remove.length} (${removeDelete.length} dihapus permanen tanpa transaksi, ${removeArchive.length} diarsipkan karena punya transaksi)`,
    `  per supplier: ${count(remove, supplierOf)}`,
    ...remove.map((p) => `  - ${p.code} · ${p.name} · ${p.category} · ${supplierOf(p)} · ${p._count.transactions} trx · ${p.isActive ? 'aktif' : 'nonaktif'}`),
    '',
    `Dikembalikan dari arsip: ${restore.length}`,
    ...restore.map((p) => `  - ${p.code} · ${p.name}`),
    '',
    `Ditambahkan: ${add.length} (${add.filter((a) => a.isActive).length} aktif, ${add.filter((a) => !a.isActive).length} tidak aktif)`,
    `  per grup OtomaX: ${count(add, (a) => a.groupName)}`,
    ...add.map((a) => `  + ${a.code} · ${a.name} · ${a.category} · modal ${a.hargaBeli} · agen ${a.hargaAgen} · ${a.kind ?? '-'} · ${a.isActive ? 'aktif' : 'TIDAK AKTIF'}`),
    '',
    `Dijadikan Tidak Aktif (TSV: Aktif 0 / Kosong / Gangguan): ${turnOff.length}`,
    ...turnOff.map((p) => `  - ${p.code} · ${p.name}`),
    '',
    `Harga Modal diganti dengan Hrg Beli: ${hargaModal.length}`,
    ...hargaModal.map(({ p, hargaBeli }) => `  ~ ${p.code} · ${p.hargaBeli} → ${hargaBeli} · agen ${p.hargaAgen}${p.hargaAgen <= hargaBeli ? ' · HARGA AGEN TIDAK DI ATAS MODAL' : ''}`),
    '',
    `Kode tagihan (PPOB) dipasang di biller, biller tetap nonaktif: ${billerRows.join(', ') || '-'}`,
    `Grup tanpa tile (tidak ditambahkan, TSV upload akan menolak kode ini): ${unmapped.length}`,
    ...unmapped.map((u) => `  ! ${u}`),
    `Kode bentrok dengan produk lain yang tetap ada: ${codeClash.join(', ') || '-'}`,
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'cleanup-report.txt'), report + '\n');

  // the result as a Detail Produk CSV (plus AKTIF, STATUS and the TSV Harga Modal, for review)
  const statusByCode = new Map<string, string>([...add.map((a) => [a.code, 'BARU'] as [string, string]), ...restore.map((p) => [p.code, 'DIKEMBALIKAN'] as [string, string])]);
  const offCodes = new Set(turnOff.map((p) => p.code));
  const result = [
    ...[...keep, ...restore].map((p) => ({ tile: tileOfPackage(p)?.key ?? '', code: p.code, name: p.name, category: p.category, description: p.description ?? '', hargaAgen: p.hargaAgen, commission: p.commission, kind: p.kind ?? '', aktif: p.isActive && !offCodes.has(p.code), modal: tsvByCode.get(p.supplierSku!.toUpperCase())!.hargaBeli })),
    ...add.map((a) => ({ tile: a.tile, code: a.code, name: a.name, category: a.category, description: '', hargaAgen: a.hargaAgen, commission: a.commission ?? NEW_COMMISSION, kind: a.kind ?? '', aktif: !!a.isActive, modal: a.hargaBeli ?? 0 })),
  ].sort((a, b) => a.tile.localeCompare(b.tile) || a.category.localeCompare(b.category) || a.modal - b.modal);
  fs.writeFileSync(
    path.join(outDir, 'detail-produk-setelah-cleanup.csv'),
    csv([
      ['OPERATOR', 'KODE PRODUK', 'NAMA', 'KATEGORI', 'KET', 'HARGA AGEN', 'KOMISI', 'JENIS', 'AKTIF', 'STATUS', 'HARGA MODAL (TSV)'],
      ...result.map((r) => [r.tile, r.code, r.name, r.category.slice(r.tile.length + 1).replace(/_/g, ' '), r.description, r.hargaAgen, r.commission, r.kind, r.aktif ? 1 : 0, statusByCode.get(r.code) ?? 'TETAP', r.modal]),
    ]),
  );
  fs.writeFileSync(
    path.join(outDir, 'produk-dihapus.csv'),
    csv([['KODE PRODUK', 'NAMA', 'KATEGORI', 'SUPPLIER', 'TRANSAKSI', 'TINDAKAN'], ...remove.map((p) => [p.code, p.name, p.category, supplierOf(p), p._count.transactions, p._count.transactions ? 'diarsipkan' : 'dihapus'])]),
  );
  console.log(report.split('\n').filter((l) => !/^ {2}/.test(l)).join('\n'));
  console.log(`\nFiles in ${path.resolve(outDir)}`);
  if (!apply) return console.log('\nDry run: nothing written to the database. Add --apply to run it.');

  // ---- apply ----
  const owner = await prisma.adminUser.findFirstOrThrow({ where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' } });
  const tilesWithAktifProductsBefore = await tilesWithAktifProducts();
  await prisma.$transaction(
    async (tx) => {
      if (removeDelete.length) await tx.package.deleteMany({ where: { id: { in: removeDelete.map((p) => p.id) } } });
      if (removeArchive.length) await tx.package.updateMany({ where: { id: { in: removeArchive.map((p) => p.id) } }, data: { archivedAt: new Date(), isActive: false } });
      for (const p of restore) {
        const r = tsvByCode.get(p.supplierSku!.toUpperCase())!;
        await tx.package.update({ where: { id: p.id }, data: { archivedAt: null, isActive: r.active && !r.unavailable } });
      }
      for (const { tile: _tile, groupName: _group, ...data } of add) await tx.package.create({ data });
      if (turnOff.length) await tx.package.updateMany({ where: { id: { in: turnOff.map((p) => p.id) } }, data: { isActive: false } });
      for (const { p, hargaBeli } of hargaModal) await tx.package.update({ where: { id: p.id }, data: { hargaBeli } });
      for (const b of BILLER_CODES) {
        await tx.biller.upsert({ where: { key: b.key }, update: { checkCode: b.checkCode, payCode: b.payCode }, create: { ...b, isActive: false } });
      }
    },
    { timeout: 120_000 },
  );
  const tiles = new Set<string>([...remove, ...keep, ...restore].map((p) => tileOfPackage(p)?.key ?? '').filter(Boolean));
  add.forEach((a) => tiles.add(a.tile));
  const segments = await resyncTiles(owner.id, [...tiles], tilesWithAktifProductsBefore);
  await audit(owner.id, 'OTOMAX_CLEANUP', 'Package', 'otomax-cleanup-20261205', {
    tsv: path.basename(tsvPath),
    deleted: removeDelete.length,
    archived: removeArchive.length,
    restored: restore.length,
    added: add.length,
    turnedOff: turnOff.length,
    hargaModal: hargaModal.length,
  });
  console.log('\nApplied. Tiles:', segments.map((s) => `${s.slug} ${s.published ? 'published' : s.categories ? 'unchanged' : 'off'}`).join(', '));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
