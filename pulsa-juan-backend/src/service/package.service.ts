import { PackagePublic, ProductTile, PROVIDERS, SegmentTree, sortOrderInCategory, tileOfPackage } from 'pulsa-juan-common';
import { z } from 'zod';

import { Package, PackageExtraCategory, Prisma, Provider } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { badRequest, conflict, notFound } from '../lib/errors';

/** Maximum number of extra categories per package. */
export const MAX_EXTRA_CATEGORIES = 10;

export const packageSchema = z.object({
  code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_.-]+$/, 'Kode hanya huruf/angka/_-.'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).optional().nullable(),
  /** main category */
  category: z.string().trim().min(1).max(60),
  /** every extra category of the package; left out = the stored ones stay. A new one without sortOrder goes last in its tile. */
  extraCategories: z
    .array(z.object({ category: z.string().trim().min(1).max(60), sortOrder: z.number().int().optional() }))
    .max(MAX_EXTRA_CATEGORIES, `Maksimal ${MAX_EXTRA_CATEGORIES} kategori tambahan`)
    .optional(),
  provider: z.enum(PROVIDERS).optional().nullable(),
  hargaAgen: z.number().int().min(0),
  hargaBeli: z.number().int().min(0).optional(),
  imageUrl: z.string().trim().max(500).optional().nullable(),
  supplierName: z.string().trim().max(60).optional().nullable(),
  supplierSku: z.string().trim().max(80).optional().nullable(),
  isActive: z.boolean().optional(),
  /** "Gangguan": listed in the app but not buyable */
  isDisrupted: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  /** keep hargaAgen when the Product Updater re-prices from a new sheet */
  priceLocked: z.boolean().optional(),
});

/** Type alias for a package read together with its extra categories. */
export type PackageWithExtras = Package & { extraCategories: Pick<PackageExtraCategory, 'category' | 'sortOrder'>[] };

/** Prisma include that reads a package's extra categories, by their position. */
export const includeExtraCategories = {
  extraCategories: { select: { category: true, sortOrder: true }, orderBy: [{ sortOrder: 'asc' }, { category: 'asc' }] },
} satisfies Prisma.PackageInclude;

/** Where clause for the packages a tile owns. */
export function tileScope(t: ProductTile): Prisma.PackageWhereInput {
  return t.operator ? { provider: t.operator } : { provider: null, category: { startsWith: `${t.key}_` } };
}

/** Whether `category` names a category of the tile that `p` belongs to; always true for a package of no tile. */
function isCategoryOfSameTile(p: { provider: Provider | null; category: string }, category: string) {
  const tile = tileOfPackage(p);
  return !tile || (category.startsWith(`${tile.key}_`) && tileOfPackage({ provider: p.provider, category })?.key === tile.key);
}

/** Refuse extra categories that repeat each other or the main category, or that belong to another tile. */
function assertExtraCategories(p: { provider: Provider | null; category: string }, extraCategories: { category: string }[]) {
  const seen = new Set([p.category]);
  for (const { category } of extraCategories) {
    if (seen.has(category)) throw badRequest(`Kategori ${category} sudah dipilih untuk produk ini`);
    if (!isCategoryOfSameTile(p, category)) {
      const tile = tileOfPackage(p)!;
      throw badRequest(`Kategori tambahan ${category} bukan kategori ${tile.label}: awali dengan ${tile.key}_`);
    }
    seen.add(category);
  }
}

/** Highest sortOrder in use in the tile of `p`, over main and extra categories; 0 for a package of no tile. */
async function highestSortOrderInTile(p: { provider: Provider | null; category: string }) {
  const tile = tileOfPackage(p);
  if (!tile) return 0;
  const where = { ...tileScope(tile), archivedAt: null };
  const [main, extra] = await Promise.all([
    prisma.package.aggregate({ where, _max: { sortOrder: true } }),
    prisma.packageExtraCategory.aggregate({ where: { package: where }, _max: { sortOrder: true } }),
  ]);
  return Math.max(0, main._max.sortOrder ?? 0, extra._max.sortOrder ?? 0);
}

/**
 * Rows to store for the extra categories an admin sent: a given sortOrder is used as sent, a category the
 * package already had keeps its sortOrder, and the others go last in the tile.
 */
async function extraCategoryRows(
  p: { provider: Provider | null; category: string },
  sent: { category: string; sortOrder?: number }[],
  stored: { category: string; sortOrder: number }[],
) {
  assertExtraCategories(p, sent);
  let last = await highestSortOrderInTile(p);
  return sent.map(({ category, sortOrder }) => ({
    category,
    sortOrder: sortOrder ?? stored.find((s) => s.category === category)?.sortOrder ?? ++last,
  }));
}

export function toPublic(p: PackageWithExtras): PackagePublic {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    category: p.category,
    ...(p.extraCategories.length ? { extraCategories: p.extraCategories } : {}),
    provider: p.provider,
    hargaAgen: p.hargaAgen,
    imageUrl: p.imageUrl,
    // a Gangguan package is sent as not active, so every app version greys it and no order for it is accepted
    isActive: p.isActive && !p.isDisrupted,
    disrupted: p.isDisrupted,
    sortOrder: p.sortOrder,
  };
}

/** Every package a tree can show: explicit ids plus whole categories (as main or extra category). */
export async function packagesForTree(tree: SegmentTree): Promise<Record<string, PackagePublic>> {
  const ids = new Set<string>();
  const categories = new Set<string>();
  for (const node of Object.values(tree.nodes)) {
    if (node.type !== 'PackagesList') continue;
    if (node.source.kind === 'IDS') node.source.packageIds.forEach((id) => ids.add(id));
    else categories.add(node.source.category);
  }
  if (ids.size === 0 && categories.size === 0) return {};
  const inCategories = { category: { in: Array.from(categories) } };
  const rows = await prisma.package.findMany({
    where: { archivedAt: null, OR: [{ id: { in: Array.from(ids) } }, inCategories, { extraCategories: { some: inCategories } }] },
    include: includeExtraCategories,
  });
  return Object.fromEntries(rows.map((p) => [p.id, toPublic(p)]));
}

/** Packages for the Paket page. With `category`: the ones that have it as main or extra category, by their position in it. */
export async function listPackages(filter: { category?: string; q?: string } = {}) {
  const { category, q } = filter;
  const and: Prisma.PackageWhereInput[] = [{ archivedAt: null }];
  if (category) and.push({ OR: [{ category }, { extraCategories: { some: { category } } }] });
  if (q) and.push({ OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] });
  const rows = await prisma.package.findMany({
    where: { AND: and },
    include: includeExtraCategories,
    orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }, { hargaAgen: 'asc' }],
  });
  if (!category) return rows;
  return rows.sort((a, b) => sortOrderInCategory(a, category)! - sortOrderInCategory(b, category)! || a.hargaAgen - b.hargaAgen);
}

/** Every category in use with its number of packages, main and extra together. */
export async function listCategories() {
  const [main, extra] = await Promise.all([
    prisma.package.groupBy({ by: ['category'], where: { archivedAt: null }, _count: { _all: true } }),
    prisma.packageExtraCategory.groupBy({ by: ['category'], where: { package: { archivedAt: null } }, _count: { _all: true } }),
  ]);
  const counts = new Map(main.map((r) => [r.category, r._count._all]));
  for (const r of extra) counts.set(r.category, (counts.get(r.category) ?? 0) + r._count._all);
  return [...counts].map(([category, count]) => ({ category, count })).sort((a, b) => (a.category < b.category ? -1 : 1));
}

export async function createPackage(input: z.infer<typeof packageSchema>) {
  const exists = await prisma.package.findUnique({ where: { code: input.code } });
  if (exists) throw conflict('Kode paket sudah ada');
  const { extraCategories = [], ...data } = input;
  const rows = extraCategories.length ? await extraCategoryRows({ provider: data.provider ?? null, category: data.category }, extraCategories, []) : [];
  return prisma.package.create({ data: { ...data, hargaBeli: data.hargaBeli ?? 0, extraCategories: { create: rows } }, include: includeExtraCategories });
}

/**
 * Saves the sent fields of a package.
 * - `extraCategories` sent: they replace the stored ones.
 * - Left out: the stored ones stay, except one that the new main category or operator makes invalid
 *   (now the main category itself, or a category of another tile).
 */
export async function updatePackage(id: string, input: Partial<z.infer<typeof packageSchema>>) {
  if (input.code) {
    const exists = await prisma.package.findUnique({ where: { code: input.code } });
    if (exists && exists.id !== id) throw conflict('Kode paket sudah ada');
  }
  // priceLocked is no longer used (the Product Updater file sets every default price)
  const { priceLocked: _unused, extraCategories: sent, ...data } = input;
  const stored = await prisma.package.findUniqueOrThrow({ where: { id }, include: includeExtraCategories });
  const p = { provider: data.provider === undefined ? stored.provider : data.provider, category: data.category ?? stored.category };
  const rows = sent
    ? await extraCategoryRows(p, sent, stored.extraCategories)
    : stored.extraCategories.filter((e) => e.category !== p.category && isCategoryOfSameTile(p, e.category));
  return prisma.package.update({ where: { id }, data: { ...data, extraCategories: { deleteMany: {}, create: rows } }, include: includeExtraCategories });
}

/** Body of a move: the category to move in and the way to go. */
export const movePackageSchema = z.object({ category: z.string().trim().min(1).max(60), direction: z.enum(['UP', 'DOWN']) });

/**
 * Moves a package one place up or down in `category`, as the Paket page lists it (Nonaktif ones included).
 * - It changes places with its neighbour. Packages with an equal sortOrder get different ones, so the move
 *   shows; the lowest sortOrder of the category stays the same.
 * - Already first (UP) or last (DOWN): nothing changes.
 * Only positions in `category` change; the package's other categories keep theirs.
 */
export async function movePackage(id: string, { category, direction }: z.infer<typeof movePackageSchema>) {
  const listed = await listPackages({ category });
  const from = listed.findIndex((p) => p.id === id);
  if (from < 0) throw notFound('Produk tidak ada di kategori ini');
  const to = direction === 'UP' ? from - 1 : from + 1;
  const moved = listed[from];
  if (to < 0 || to >= listed.length) return moved;
  const sortOrders = listed.map((p) => sortOrderInCategory(p, category)!);
  for (let i = 1; i < sortOrders.length; i++) sortOrders[i] = Math.max(sortOrders[i], sortOrders[i - 1] + 1);
  [listed[from], listed[to]] = [listed[to], listed[from]];
  await prisma.$transaction(
    listed.flatMap((p, i): Prisma.PrismaPromise<unknown>[] => {
      const sortOrder = sortOrders[i];
      if (sortOrderInCategory(p, category) === sortOrder) return [];
      if (p.category === category) return [prisma.package.update({ where: { id: p.id }, data: { sortOrder } })];
      return [prisma.packageExtraCategory.update({ where: { packageId_category: { packageId: p.id, category } }, data: { sortOrder } })];
    }),
  );
  return moved;
}

export async function deletePackage(id: string) {
  const used = await prisma.transaction.count({ where: { packageId: id } });
  if (used > 0) throw badRequest('Paket sudah dipakai transaksi; nonaktifkan saja');
  await prisma.package.delete({ where: { id } });
}

/** CSV paste import: code,name,category,provider,hargaAgen,hargaBeli,sortOrder (header optional). Upserts by code. */
export async function importPackagesCsv(csv: string) {
  const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let imported = 0;
  const errors: string[] = [];
  for (const [i, line] of lines.entries()) {
    const cols = line.split(/[,;\t]/).map((c) => c.trim());
    if (i === 0 && /^code$/i.test(cols[0])) continue;
    const [code, name, category, provider, hargaAgen, hargaBeli, sortOrder] = cols;
    const parsed = packageSchema.safeParse({
      code,
      name,
      category,
      provider: provider || null,
      hargaAgen: Number(hargaAgen),
      hargaBeli: hargaBeli ? Number(hargaBeli) : 0,
      sortOrder: sortOrder ? Number(sortOrder) : 0,
    });
    if (!parsed.success) {
      errors.push(`Baris ${i + 1}: ${parsed.error.issues[0].message}`);
      continue;
    }
    const { extraCategories: _notInThisCsv, ...data } = parsed.data;
    await prisma.package.upsert({
      where: { code: data.code },
      // the main category in the CSV may be one of the stored extra ones
      update: { ...data, hargaBeli: data.hargaBeli ?? 0, extraCategories: { deleteMany: { category: data.category } } },
      create: { ...data, hargaBeli: data.hargaBeli ?? 0 },
    });
    imported++;
  }
  return { imported, errors };
}
