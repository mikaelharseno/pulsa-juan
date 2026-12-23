import {
  PACKAGE_KINDS,
  hasBlockingErrors,
  outgoingIds,
  PackagePublic,
  packagesInCategory,
  SegmentTree,
  TreeError,
  TreeNode,
  validateTreeStructure,
} from 'pulsa-juan-common';
import { z } from 'zod';

import { Agent, Prisma, Segment } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { badRequest, conflict, notFound } from '../lib/errors';
import { randomNodeId } from '../lib/ids';
import { audit } from './audit.service';
import { billerUsable } from './bill.service';
import { packagesForTree } from './package.service';
import { packagesForAgent } from './pricing.service';
import { PLUS_ENABLED } from './kyc.service';
import { resolveMarkup } from './referral.service';

export const segmentSchema = z.object({
  slug: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/, 'Slug hanya huruf kecil/angka/-'),
  label: z.string().trim().min(1).max(40),
  iconUrl: z.string().trim().max(500).optional().nullable(),
  groupLabel: z.string().trim().max(40).optional().nullable(),
  badge: z.string().trim().max(12).optional().nullable(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
  maintenanceMessage: z.string().trim().max(200).optional().nullable(),
  requiresVerification: z.boolean().optional(),
  routeByOperator: z.boolean().optional(),
  /** with routeByOperator: open the operator tile on the chip of this kind */
  openKind: z.enum(PACKAGE_KINDS).nullable().optional(),
  /** NAME biller whose check runs before each purchase on this tile; null removes it */
  nameCheckBillerId: z.string().min(1).nullable().optional(),
});

export const reorderSchema = z.object({ ids: z.array(z.string()).min(1) });
export const duplicateSchema = z.object({
  targetSegmentId: z.string().optional(),
  newSlug: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/).optional(),
  newLabel: z.string().trim().min(1).max(40).optional(),
});

const publishedInclude = { publishedVersion: { select: { id: true, version: true, publishedAt: true } } } as const;

// ---- agent side ----

export async function listSegmentsForAgent() {
  const rows = await prisma.segment.findMany({
    // an operator-router tile ("Pulsa") has no tree of its own: the app asks the number and opens paket-<operator>
    where: { isActive: true, OR: [{ publishedVersionId: { not: null } }, { routeByOperator: true }] },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    select: { id: true, slug: true, label: true, iconUrl: true, groupLabel: true, badge: true, maintenanceMessage: true, requiresVerification: true, routeByOperator: true, openKind: true },
  });
  // Plus off: the app shows no badge and no verification redirect
  if (!PLUS_ENABLED) for (const row of rows) row.requiresVerification = false;
  const groups: { groupLabel: string; segments: typeof rows }[] = [];
  for (const row of rows) {
    const key = row.groupLabel ?? '';
    let g = groups.find((x) => x.groupLabel === key);
    if (!g) {
      g = { groupLabel: key, segments: [] };
      groups.push(g);
    }
    g.segments.push(row);
  }
  return { segments: rows, groups };
}

/**
 * `tree` as the installed apps can read it: apps up to 1.8.1 only know a package's main category, so a
 * package list of a category that also has extra packages is sent as the ordered ids of its packages.
 * Every other node is sent as it is.
 */
function listExtraCategoriesById(tree: SegmentTree, packages: Record<string, PackagePublic>): SegmentTree {
  const withExtras = new Set(Object.values(packages).flatMap((p) => p.extraCategories?.map((e) => e.category) ?? []));
  if (!withExtras.size) return tree;
  const nodes = Object.fromEntries(
    Object.entries(tree.nodes).map(([id, node]) => {
      if (node.type !== 'PackagesList' || node.source.kind !== 'CATEGORY' || !withExtras.has(node.source.category)) return [id, node];
      return [id, { ...node, source: { kind: 'IDS' as const, packageIds: packagesInCategory(packages, node.source.category).map((p) => p.id) } }];
    }),
  );
  return { ...tree, nodes };
}

export async function treeForAgent(agent: Agent, segmentId: string) {
  const segment = await prisma.segment.findFirst({
    where: { OR: [{ id: segmentId }, { slug: segmentId }], isActive: true },
    include: { publishedVersion: true, nameCheckBiller: true },
  });
  if (!segment || !segment.publishedVersion) throw notFound('Layanan tidak ditemukan');
  const nameBiller = segment.nameCheckBiller;
  const tree = segment.publishedVersion.tree as unknown as SegmentTree;
  const [allPackages, markup] = await Promise.all([packagesForAgent(tree, agent.id), resolveMarkup(agent.id)]);
  // Nonaktif packages are left out, so every app version hides them; Gangguan ones stay, greyed and not buyable
  const packages = Object.fromEntries(Object.entries(allPackages).filter(([, p]) => p.isActive || p.disrupted));
  return {
    segment: {
      id: segment.id,
      slug: segment.slug,
      label: segment.label,
      iconUrl: segment.iconUrl,
      maintenanceMessage: segment.maintenanceMessage,
      requiresVerification: PLUS_ENABLED && segment.requiresVerification,
      // 1.6.0+: run this check on the "Cek nama" page ("Apakah ini benar?") before Konfirmasi
      nameCheck: nameBiller && nameBiller.kind === 'NAME' && billerUsable(nameBiller) ? { label: nameBiller.name } : null,
    },
    treeVersion: segment.publishedVersion.version,
    treeVersionId: segment.publishedVersion.id,
    tree: listExtraCategoriesById(tree, packages),
    packages,
    markupTotal: markup.markupTotal,
  };
}

// ---- admin side ----

export async function adminListSegments() {
  return prisma.segment.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }], include: publishedInclude });
}

export async function adminGetSegment(id: string) {
  const seg = await prisma.segment.findUnique({ where: { id }, include: { publishedVersion: true } });
  if (!seg) throw notFound('Segmen tidak ditemukan');
  const tree = (seg.draftTree ?? seg.publishedVersion?.tree ?? null) as unknown as SegmentTree | null;
  const packages = tree ? await packagesForTree(tree) : {};
  return { ...seg, packages };
}

/** Refuse a "Cek nama sebelum beli" biller that doesn't exist or is a BILL biller. */
async function assertNameCheckBiller(billerId: string | null | undefined) {
  if (!billerId) return;
  const biller = await prisma.biller.findUnique({ where: { id: billerId }, select: { kind: true } });
  if (!biller || biller.kind !== 'NAME') throw badRequest('Pilih biller jenis "Cek nama"');
}

export async function createSegment(input: z.infer<typeof segmentSchema>) {
  await assertNameCheckBiller(input.nameCheckBillerId);
  const exists = await prisma.segment.findUnique({ where: { slug: input.slug } });
  if (exists) throw conflict('Slug sudah dipakai');
  const max = await prisma.segment.aggregate({ _max: { sortOrder: true } });
  return prisma.segment.create({
    data: { ...input, sortOrder: input.sortOrder ?? (max._max.sortOrder ?? 0) + 1, isActive: input.isActive ?? false },
    include: publishedInclude,
  });
}

export async function updateSegment(id: string, input: Partial<z.infer<typeof segmentSchema>>) {
  if (input.slug) {
    const exists = await prisma.segment.findUnique({ where: { slug: input.slug } });
    if (exists && exists.id !== id) throw conflict('Slug sudah dipakai');
  }
  await assertNameCheckBiller(input.nameCheckBillerId);
  return prisma.segment.update({ where: { id }, data: input, include: publishedInclude });
}

/** Given ids come first in that order; the rest keep their relative order after them. */
export async function reorderSegments(ids: string[]) {
  const all = await prisma.segment.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }], select: { id: true } });
  const order = [...ids.filter((id) => all.some((s) => s.id === id)), ...all.map((s) => s.id).filter((id) => !ids.includes(id))];
  await prisma.$transaction(order.map((id, i) => prisma.segment.update({ where: { id }, data: { sortOrder: i + 1 } })));
  return adminListSegments();
}

export async function deleteSegment(id: string) {
  const used = await prisma.transaction.count({ where: { segmentId: id } });
  if (used > 0) throw badRequest('Segmen sudah punya transaksi; nonaktifkan saja');
  await prisma.$transaction(async (tx) => {
    await tx.segment.update({ where: { id }, data: { publishedVersionId: null } });
    await tx.segmentTreeVersion.deleteMany({ where: { segmentId: id } });
    await tx.segment.delete({ where: { id } });
  });
}

export interface ValidationReport {
  ok: boolean;
  errors: TreeError[];
}

export async function validateTree(tree: unknown, strict: boolean): Promise<ValidationReport> {
  const structural = validateTreeStructure(tree, { strict });
  if (hasBlockingErrors(structural)) return { ok: false, errors: structural };
  const packages = await packagesForTree(tree as SegmentTree);
  const errors = validateTreeStructure(tree, { strict, packages });
  return { ok: !hasBlockingErrors(errors), errors };
}

export async function saveDraft(adminId: string, id: string, tree: unknown) {
  const seg = await prisma.segment.findUnique({ where: { id } });
  if (!seg) throw notFound('Segmen tidak ditemukan');
  const report = await validateTree(tree, false);
  if (!report.ok) throw badRequest('Draf belum valid', 'TREE_INVALID', { errors: report.errors });
  const updated = await prisma.segment.update({
    where: { id },
    data: { draftTree: tree as Prisma.InputJsonValue, draftUpdatedAt: new Date() },
    include: publishedInclude,
  });
  await audit(adminId, 'SEGMENT_SAVE_DRAFT', 'Segment', id);
  return { segment: updated, warnings: report.errors };
}

export async function publishSegment(adminId: string, id: string) {
  const seg = await prisma.segment.findUnique({ where: { id }, include: { publishedVersion: true } });
  if (!seg) throw notFound('Segmen tidak ditemukan');
  if (!seg.draftTree) throw badRequest('Belum ada draf untuk dipublikasikan');
  const report = await validateTree(seg.draftTree, true);
  if (!report.ok) throw badRequest('Draf belum valid untuk dipublikasikan', 'TREE_INVALID', { errors: report.errors });
  const last = await prisma.segmentTreeVersion.aggregate({ where: { segmentId: id }, _max: { version: true } });
  const version = (last._max.version ?? 0) + 1;
  const updated = await prisma.$transaction(async (tx) => {
    const v = await tx.segmentTreeVersion.create({
      data: { segmentId: id, version, tree: seg.draftTree as Prisma.InputJsonValue, publishedBy: adminId },
    });
    return tx.segment.update({ where: { id }, data: { publishedVersionId: v.id }, include: publishedInclude });
  });
  await audit(adminId, 'SEGMENT_PUBLISH', 'Segment', id, { version });
  return updated;
}

export async function listVersions(id: string) {
  return prisma.segmentTreeVersion.findMany({
    where: { segmentId: id },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, publishedAt: true, publishedBy: true },
  });
}

export async function restoreVersion(adminId: string, id: string, versionId: string) {
  const v = await prisma.segmentTreeVersion.findFirst({ where: { id: versionId, segmentId: id } });
  if (!v) throw notFound('Versi tidak ditemukan');
  const updated = await prisma.segment.update({
    where: { id },
    data: { draftTree: v.tree as Prisma.InputJsonValue, draftUpdatedAt: new Date() },
    include: publishedInclude,
  });
  await audit(adminId, 'SEGMENT_RESTORE_VERSION', 'Segment', id, { version: v.version });
  return updated;
}

export async function discardDraft(id: string) {
  const seg = await prisma.segment.findUnique({ where: { id }, include: { publishedVersion: true } });
  if (!seg) throw notFound('Segmen tidak ditemukan');
  return prisma.segment.update({
    where: { id },
    data: { draftTree: (seg.publishedVersion?.tree as Prisma.InputJsonValue | undefined) ?? Prisma.DbNull, draftUpdatedAt: null },
    include: publishedInclude,
  });
}

/** Deep copy with every node id remapped so two segments never share ids by accident. */
export function remapTree(tree: SegmentTree): SegmentTree {
  const map: Record<string, string> = {};
  for (const id of Object.keys(tree.nodes)) map[id] = randomNodeId();
  const nodes: Record<string, TreeNode> = {};
  for (const [id, node] of Object.entries(tree.nodes)) {
    const copy = JSON.parse(JSON.stringify(node)) as TreeNode;
    copy.id = map[id];
    switch (copy.type) {
      case 'ListNode':
        copy.rows = copy.rows.map((r) => ({ ...r, childId: map[r.childId] ?? r.childId }));
        break;
      case 'PhoneNumberInput':
        copy.branches = Object.fromEntries(Object.entries(copy.branches).map(([p, c]) => [p, c ? map[c] ?? c : c]));
        copy.defaultChildId = copy.defaultChildId ? map[copy.defaultChildId] ?? copy.defaultChildId : null;
        break;
      default:
        copy.nextId = copy.nextId ? map[copy.nextId] ?? copy.nextId : null;
    }
    nodes[copy.id] = copy;
  }
  // sanity: every outgoing id must still resolve
  for (const n of Object.values(nodes)) for (const o of outgoingIds(n)) if (!nodes[o]) throw new Error('remap failed');
  return { schemaVersion: 1, rootId: map[tree.rootId], nodes };
}

export async function duplicateSegment(adminId: string, id: string, input: z.infer<typeof duplicateSchema>) {
  const src = await prisma.segment.findUnique({ where: { id }, include: { publishedVersion: true } });
  if (!src) throw notFound('Segmen tidak ditemukan');
  const source = (src.draftTree ?? src.publishedVersion?.tree) as unknown as SegmentTree | null;
  if (!source) throw badRequest('Segmen sumber belum punya alur');
  const tree = remapTree(source) as unknown as Prisma.InputJsonValue;
  let result: Segment;
  if (input.targetSegmentId) {
    result = await prisma.segment.update({ where: { id: input.targetSegmentId }, data: { draftTree: tree, draftUpdatedAt: new Date() } });
  } else {
    const slug = input.newSlug ?? `${src.slug}-copy`;
    const exists = await prisma.segment.findUnique({ where: { slug } });
    if (exists) throw conflict('Slug sudah dipakai');
    const max = await prisma.segment.aggregate({ _max: { sortOrder: true } });
    result = await prisma.segment.create({
      data: {
        slug,
        label: input.newLabel ?? `${src.label} (salinan)`,
        iconUrl: src.iconUrl,
        groupLabel: src.groupLabel,
        sortOrder: (max._max.sortOrder ?? 0) + 1,
        isActive: false,
        draftTree: tree,
        draftUpdatedAt: new Date(),
      },
    });
  }
  await audit(adminId, 'SEGMENT_DUPLICATE', 'Segment', id, { targetSegmentId: result.id });
  return result;
}
