import {
  collectedDestination,
  computeTotal,
  describeSteps,
  FlowStep,
  InquiryResult,
  normalizeIndonesianMobile,
  SegmentTree,
  walkPath,
} from 'pulsa-juan-common';
import { z } from 'zod';

import { Agent, Prisma, TransactionStatus } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { otomaxRequest, otomaxRefId, otomaxOutcome } from './fulfillment/otomax';
import { audit } from './audit.service';
import { dayParam, dayRange } from '../lib/dayRange';
import { billerUsable, checkResult, checkView, claimCheck, claimNameCheck, getAgentCheck, nameCheckBillerFor, payableCheck, startAgentCheck, usableNameCheck } from './bill.service';
import { getFulfillmentProvider, PurchaseOutcome, providerFor } from './fulfillment';
import { commissionFor, packagesForAgent } from './pricing.service';
import { getPrefixEntries } from './prefix.service';
import { resolveMarkup } from './referral.service';
import { assertSaldoUsable, changeHutang, creditSaldo, debitSaldo } from './saldo.service';
import { verifyAgentPin } from './agentAuth.service';
import { assertPlusAllowed } from './kyc.service';
import { getConfig } from './config.service';
import { initialSellPrice } from './sellPrice.service';
import {
  heldOrderAlert,
  manualOrderAlert,
  queueAdminAlert,
  stuckOrderAlert,
  supplierFailedAlert,
  supplierUnreachableAlert,
} from './telegram.service';

const stepSchema = z.object({ nodeId: z.string().min(1), type: z.string().min(1) }).passthrough();

export const createTransactionSchema = z.object({
  segmentId: z.string().min(1),
  treeVersion: z.number().int(),
  steps: z.array(stepSchema).min(1).max(20),
  clientTotal: z.number().int(),
  idempotencyKey: z.string().min(8).max(64),
  /** the agent's 6-digit PIN; required when StoreConfig.requirePurchasePin is on, always checked when sent */
  pin: z.string().trim().regex(/^\d{6}$/, 'PIN 6 angka').optional(),
  /** sell price typed on the confirm screen (1.3.0+); saved for the product like an edit on the result screen */
  sellPrice: z.number().int().min(0).max(100_000_000).optional(),
  /** the NAME check the agent confirmed on the "Cek nama" page (1.6.0+, tiles with a name check) */
  nameCheckId: z.string().min(1).optional(),
});

export const inquirySchema = z.object({
  segmentId: z.string().min(1),
  nodeId: z.string().min(1),
  customerId: z.string().trim().min(1).max(40),
});

export const listSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  phone: z.string().trim().optional(),
  minAmount: z.coerce.number().int().optional(),
  maxAmount: z.coerce.number().int().optional(),
  status: z.string().optional(),
  sort: z.enum(['createdAt', 'total']).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export const adminUpdateSchema = z.object({
  status: z.enum(['SUCCESS', 'FAILED', 'REFUNDED']),
  serialNumber: z.string().trim().max(120).optional(),
  failReason: z.string().trim().max(200).optional(),
  refundReason: z.string().trim().max(200).optional(),
});

export const adminListSchema = z.object({
  status: z.string().optional(),
  search: z.string().optional(),
  agentId: z.string().optional(),
  /** "1": only PENDING orders held for manual handling (Transaction.heldAt set) */
  held: z.enum(['1']).optional(),
  from: dayParam,
  to: dayParam,
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

async function loadPublished(segmentId: string) {
  const segment = await prisma.segment.findFirst({
    where: { OR: [{ id: segmentId }, { slug: segmentId }] },
    include: { publishedVersion: true },
  });
  if (!segment || !segment.isActive || !segment.publishedVersion) throw notFound('Layanan tidak ditemukan');
  if (segment.maintenanceMessage) throw badRequest(segment.maintenanceMessage, 'MAINTENANCE');
  return { segment, version: segment.publishedVersion, tree: segment.publishedVersion.tree as unknown as SegmentTree };
}

/**
 * Starts a bill check for a BillInquiry node. With a usable Biller (codes set,
 * active, OtomaX on) it goes to OtomaX and the app polls GET /agent/inquiries/:id;
 * otherwise only the dev stub (FULFILLMENT_STUB=1) answers, with no checkId.
 */
export async function inquire(agent: Agent, input: z.infer<typeof inquirySchema>) {
  const { segment, tree } = await loadPublished(input.segmentId);
  assertPlusAllowed(agent, segment);
  const node = tree.nodes[input.nodeId];
  if (!node || node.type !== 'BillInquiry') throw badRequest('Node cek tagihan tidak ditemukan');
  const biller = await prisma.biller.findUnique({ where: { key: node.product } });
  if (billerUsable(biller)) return checkView(await startAgentCheck(agent.id, biller, input.customerId));
  const result = await getFulfillmentProvider().inquire(node.product, input.customerId);
  // top-level fields kept for app 1.0.0, which reads the result directly
  return { ...result, checkId: null, status: 'READY' as const, result };
}

export async function getInquiry(agent: Agent, id: string) {
  return checkView(await getAgentCheck(agent.id, id));
}

/**
 * Place an order. With ``requireNameCheck`` (app 1.6.0+), a tile that has a name check refuses an
 * order without ``nameCheckId``; older apps never show the name page, so they skip it.
 */
export async function createTransaction(agent: Agent, input: z.infer<typeof createTransactionSchema>, opts: { requireNameCheck?: boolean } = {}) {
  const existing = await prisma.transaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing) {
    if (existing.agentId !== agent.id) throw conflict('Kunci transaksi sudah dipakai');
    return { transaction: existing, reused: true };
  }

  assertSaldoUsable(agent);
  const config = await getConfig();
  if (config.requirePurchasePin || input.pin !== undefined) await verifyAgentPin(agent.id, input.pin);

  const { segment, version, tree } = await loadPublished(input.segmentId);
  assertPlusAllowed(agent, segment);
  if (version.version !== input.treeVersion) {
    throw conflict('Layanan sudah diperbarui, silakan ulangi', 'TREE_OUTDATED', { treeVersion: version.version });
  }

  const steps = input.steps as unknown as FlowStep[];
  const [packages, prefixes, markup] = await Promise.all([packagesForAgent(tree, agent.id), getPrefixEntries(), resolveMarkup(agent.id)]);
  const ctx = { packages, prefixes };

  const walk = walkPath(tree, steps, ctx);
  if (!walk.ok) throw badRequest(walk.error.message, walk.error.code, { nodeId: walk.error.nodeId });

  // bill: the stored check is the price (no re-inquiry); dev stub only without a checkId
  let inquiry: InquiryResult | null = null;
  let bill: Awaited<ReturnType<typeof payableCheck>> | null = null;
  const inquiryStep = steps.find((s) => s.type === 'BillInquiry');
  if (inquiryStep && inquiryStep.type === 'BillInquiry') {
    const node = tree.nodes[inquiryStep.nodeId];
    if (node.type !== 'BillInquiry') throw badRequest('Alur transaksi tidak valid');
    if (inquiryStep.checkId) {
      bill = await payableCheck(agent.id, inquiryStep.checkId, node.product, inquiryStep.customerId);
      inquiry = checkResult(bill);
    } else {
      const biller = await prisma.biller.findUnique({ where: { key: node.product } });
      if (billerUsable(biller)) throw badRequest('Data tagihan tidak ditemukan, silakan cek ulang', 'CHECK_INVALID');
      inquiry = await getFulfillmentProvider().inquire(node.product, inquiryStep.customerId);
    }
  }

  const price = computeTotal(steps, tree, ctx, markup.markupTotal, inquiry);
  if (price.total !== input.clientTotal) {
    throw conflict('Harga berubah, silakan periksa kembali', 'PRICE_CHANGED', { total: price.total, breakdown: price });
  }
  const summary = describeSteps(steps, tree, ctx, inquiry);
  const phoneStep = [...steps].reverse().find((s) => s.type === 'PhoneNumberInput');
  const phoneNumber = phoneStep && phoneStep.type === 'PhoneNumberInput' ? normalizeIndonesianMobile(phoneStep.phoneNumber) : null;
  // stored as sent to the supplier (game id + zone joined)
  const customerId = collectedDestination(steps, process.env.OTOMAX_ZONE_SEPARATOR ?? '');
  const pkg = price.packageId
    ? await prisma.package.findUnique({ where: { id: price.packageId }, select: { name: true, supplierSku: true } })
    : null;
  const productCode = bill ? bill.biller.payCode : pkg?.supplierSku ?? null;
  const nameBiller = await nameCheckBillerFor(segment.id);
  const nameCheck =
    nameBiller && input.nameCheckId
      ? await usableNameCheck(agent.id, input.nameCheckId, nameBiller.id, phoneNumber ?? customerId ?? '')
      : null;
  if (nameBiller && !nameCheck && opts.requireNameCheck) throw badRequest('Cek nama pemilik akun dulu sebelum membeli', 'NAME_CHECK_REQUIRED');
  const provider = providerFor(productCode ? { supplierSku: productCode } : null);
  const sellPrice = input.sellPrice ?? (await initialSellPrice(agent, segment.id, price.packageId ?? null, price.total));
  const commissionAmount = markup.parent ? await commissionFor(markup.parent.agentId, price.packageId) : 0;

  const transaction = await prisma.$transaction(async (tx) => {
    const trx = await tx.transaction.create({
      data: {
        agentId: agent.id,
        segmentId: segment.id,
        segmentLabel: segment.label,
        treeVersionId: version.id,
        packageId: price.packageId ?? null,
        steps: steps as unknown as Prisma.InputJsonValue,
        summary: summary as unknown as Prisma.InputJsonValue,
        phoneNumber,
        customerId,
        amountBase: price.amountBase,
        adminFee: price.adminFee,
        markupTotal: price.markupTotal,
        total: price.total,
        sellPrice,
        idempotencyKey: input.idempotencyKey,
        provider: provider.name,
        fulfillmentMode: provider.mode,
        ...(bill ? { billCheckId: bill.id, supplierAdmin: bill.supplierAdmin } : {}),
        ...(nameCheck ? { nameCheckId: nameCheck.id, customerName: nameCheck.status === 'READY' ? nameCheck.customerName : null } : {}),
      },
    });
    if (bill) await claimCheck(tx, bill.id);
    if (nameCheck) await claimNameCheck(tx, nameCheck.id);
    await debitSaldo(tx, agent.id, price.total, 'PURCHASE', trx.id, `${segment.label} #${trx.trxNumber}`);
    // the agent typed a sell price on the confirm screen: remember it for this product
    if (input.sellPrice !== undefined && price.packageId) {
      await tx.agentSellPrice.upsert({
        where: { agentId_packageId: { agentId: agent.id, packageId: price.packageId } },
        update: { sellPrice: input.sellPrice },
        create: { agentId: agent.id, packageId: price.packageId, sellPrice: input.sellPrice },
      });
    }
    const commissions = [
      markup.parent ? { beneficiaryCommisionId: markup.parent.commisionId, level: 1, amount: commissionAmount } : null,
    ].filter((c): c is { beneficiaryCommisionId: string; level: number; amount: number } => !!c && c.amount > 0);
    if (commissions.length) {
      await tx.agentMarkupCommision.createMany({
        data: commissions.map((c) => ({ ...c, transactionId: trx.id, sourceAgentId: agent.id })),
      });
    }
    return trx;
  });

  if (provider.mode === 'MANUAL') queueAdminAlert(manualOrderAlert(transaction, pkg?.name ?? bill?.biller.name ?? null, agent.name));

  // fulfilment: manual → stays PENDING; OtomaX → reply may settle it right away (or a report later)
  try {
    const outcome = await provider.purchase({
      id: transaction.id,
      trxNumber: transaction.trxNumber,
      packageId: transaction.packageId,
      productCode,
      customerId,
      phoneNumber,
      total: transaction.total,
    });
    return { transaction: await applySupplierOutcome(transaction.id, outcome), reused: false };
  } catch (error) {
    // saldo is already debited and the order exists: never fail the request here
    const message = (error as Error).message ?? String(error);
    console.error(`fulfilment dispatch failed for #${transaction.trxNumber}`, message);
    const reason = `Tidak terkirim: ${message}`.slice(0, 1000);
    await prisma.transaction.update({ where: { id: transaction.id }, data: { supplierMessage: reason, heldAt: new Date(), heldReason: reason } });
    queueAdminAlert(supplierUnreachableAlert(transaction, message));
  }
  return { transaction: await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } }), reused: false };
}

/**
 * Records a supplier reply/report on the order and settles it when final.
 * Safe to call twice for the same order (purchase reply and report racing):
 * the guarded settle turns the second one into a no-op.
 * A HELD outcome keeps the order PENDING (no refund) and marks it held for an admin.
 * With `attempt`, a report about an earlier send attempt (the order was resent since)
 * is only recorded, never applied.
 */
export async function applySupplierOutcome(id: string, outcome: PurchaseOutcome, attempt?: number) {
  const current = attempt === undefined ? null : await prisma.transaction.findUnique({ where: { id }, select: { supplierAttempt: true } });
  const stale = !!current && current.supplierAttempt !== attempt;
  const message = outcome.message === undefined ? undefined : stale ? `(laporan kiriman ke-${attempt}) ${outcome.message}` : outcome.message;
  const trx = await prisma.transaction.update({
    where: { id },
    data: {
      ...(message !== undefined ? { supplierMessage: message.slice(0, 1000) } : {}),
      ...(outcome.supplierRef && !stale ? { supplierRef: outcome.supplierRef } : {}),
    },
  });
  if (stale || outcome.status === 'PENDING' || trx.status !== 'PENDING') return trx;
  if (outcome.status === 'HELD') return holdTransaction(trx, outcome.reason);
  try {
    const settled = await settleTransaction(
      id,
      outcome.status === 'SUCCESS' ? { status: 'SUCCESS', serialNumber: outcome.serialNumber } : { status: 'FAILED', failReason: outcome.reason },
      null,
    );
    if (outcome.status === 'FAILED') queueAdminAlert(supplierFailedAlert(settled, outcome.reason));
    return settled;
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) return prisma.transaction.findUniqueOrThrow({ where: { id } });
    throw error;
  }
}

/**
 * Keep a PENDING order for manual handling after a supply-side failure: stamps heldAt
 * (first hold only) and heldReason, and alerts admins unless the same reason was already
 * reported (purchase reply and report carrying the same text).
 */
async function holdTransaction(trx: { id: string; heldReason: string | null }, reason: string) {
  const heldReason = reason.slice(0, 1000);
  await prisma.transaction.updateMany({ where: { id: trx.id, heldAt: null }, data: { heldAt: new Date() } });
  const held = await prisma.transaction.update({ where: { id: trx.id }, data: { heldReason } });
  if (trx.heldReason !== heldReason) queueAdminAlert(heldOrderAlert(held, heldReason));
  return held;
}

/**
 * Admin "Kirim ulang ke OtomaX": sends a PENDING OtomaX order again as a new attempt
 * (refID "<trxNumber>R<attempt>") and applies the reply like the first send.
 * An unreachable OtomaX leaves the order held and answers 502.
 */
export async function resendTransaction(id: string, adminId: string) {
  const trx = await prisma.transaction.findUnique({
    where: { id },
    include: { package: { select: { supplierSku: true } }, billCheck: { select: { biller: { select: { payCode: true } } } } },
  });
  if (!trx) throw notFound('Transaksi tidak ditemukan');
  if (trx.status !== 'PENDING' || trx.provider !== 'otomax') throw conflict('Hanya order OtomaX yang masih diproses yang bisa dikirim ulang');
  const productCode = trx.billCheck ? trx.billCheck.biller.payCode : trx.package?.supplierSku;
  const dest = trx.phoneNumber ?? trx.customerId;
  if (!productCode || !dest) throw conflict('Kode produk atau tujuan kosong');

  const { supplierAttempt: attempt } = await prisma.transaction.update({ where: { id }, data: { supplierAttempt: { increment: 1 } } });
  await audit(adminId, 'TRANSACTION_RESEND', 'Transaction', id, { attempt, refId: otomaxRefId(trx.trxNumber, attempt) });
  let message: string;
  try {
    message = await otomaxRequest(productCode, dest, otomaxRefId(trx.trxNumber, attempt));
  } catch (error) {
    const reason = `Tidak terkirim (kiriman ke-${attempt}): ${(error as Error).message}`.slice(0, 1000);
    await prisma.transaction.update({ where: { id }, data: { supplierMessage: reason, heldReason: reason } });
    throw new HttpError(502, `OtomaX tidak bisa dihubungi: ${(error as Error).message}`);
  }
  return applySupplierOutcome(id, otomaxOutcome(message), attempt);
}

/** Cron: one Telegram alert per order still PENDING after ALERT_PENDING_MINUTES (default 10). */
export async function alertStuckOrders() {
  const minutes = Number(process.env.ALERT_PENDING_MINUTES) || 10;
  const stuck = await prisma.transaction.findMany({
    where: { status: 'PENDING', stuckAlertedAt: null, createdAt: { lt: new Date(Date.now() - minutes * 60_000) } },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });
  let sent = 0;
  for (const t of stuck) {
    const claimed = await prisma.transaction.updateMany({ where: { id: t.id, stuckAlertedAt: null }, data: { stuckAlertedAt: new Date() } });
    if (claimed.count === 0) continue;
    queueAdminAlert(stuckOrderAlert(t, minutes));
    sent++;
  }
  return sent;
}

export type SettleInput =
  | { status: 'SUCCESS'; serialNumber?: string }
  | { status: 'FAILED'; failReason?: string }
  | { status: 'REFUNDED'; refundReason?: string };

/**
 * Status machine: PENDING → SUCCESS | FAILED, SUCCESS → REFUNDED, each exactly once.
 * FAILED and REFUNDED credit the saldo back and void unclaimed commissions.
 */
export async function settleTransaction(id: string, input: SettleInput, adminId: string | null) {
  if (input.status === 'REFUNDED') return refundTransaction(id, input.refundReason, adminId);
  const trx = await prisma.transaction.findUnique({ where: { id } });
  if (!trx) throw notFound('Transaksi tidak ditemukan');
  const settled = await prisma.$transaction(async (tx) => {
    const res = await tx.transaction.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: input.status,
        serialNumber: input.status === 'SUCCESS' ? input.serialNumber ?? null : null,
        failReason: input.status === 'FAILED' ? input.failReason ?? null : null,
        processedById: adminId,
        processedAt: new Date(),
      },
    });
    if (res.count === 0) throw conflict('Transaksi sudah diproses');
    if (input.status === 'FAILED') {
      await creditSaldo(tx, trx.agentId, trx.total, 'REFUND', id, `Refund ${trx.segmentLabel} #${trx.trxNumber}`);
      await tx.agentMarkupCommision.updateMany({ where: { transactionId: id, status: 'UNCLAIMED' }, data: { status: 'VOIDED' } });
    }
    return tx.transaction.findUniqueOrThrow({ where: { id } });
  });
  if (adminId) await audit(adminId, `TRANSACTION_${input.status}`, 'Transaction', id, input);
  return settled;
}

/**
 * SUCCESS → REFUNDED (delivered but disputed/reversed by the supplier). The
 * agent gets the full total back. Unclaimed commissions are voided; commissions
 * already claimed are clawed back from the beneficiary's saldo, and whatever the
 * saldo cannot cover is added to their hutang.
 */
async function refundTransaction(id: string, refundReason: string | undefined, adminId: string | null) {
  const trx = await prisma.transaction.findUnique({ where: { id } });
  if (!trx) throw notFound('Transaksi tidak ditemukan');
  const refunded = await prisma.$transaction(async (tx) => {
    const res = await tx.transaction.updateMany({
      where: { id, status: 'SUCCESS' },
      data: { status: 'REFUNDED', refundReason: refundReason ?? null, refundedAt: new Date(), processedById: adminId },
    });
    if (res.count === 0) throw conflict('Hanya transaksi sukses yang bisa direfund');
    await creditSaldo(tx, trx.agentId, trx.total, 'REFUND', id, `Refund ${trx.segmentLabel} #${trx.trxNumber}`);
    await tx.agentMarkupCommision.updateMany({ where: { transactionId: id, status: 'UNCLAIMED' }, data: { status: 'VOIDED' } });

    const claimed = await tx.agentMarkupCommision.findMany({ where: { transactionId: id, status: 'CLAIMED' } });
    for (const c of claimed) {
      const beneficiary = await tx.agent.findUnique({ where: { commisionUniqueId: c.beneficiaryCommisionId } });
      await tx.agentMarkupCommision.update({ where: { id: c.id }, data: { status: 'VOIDED' } });
      if (!beneficiary) continue;
      const fromSaldo = Math.min(c.amount, Math.floor(Number(beneficiary.saldo)));
      const note = `Tarik komisi refund #${trx.trxNumber}`;
      if (fromSaldo > 0) await debitSaldo(tx, beneficiary.id, fromSaldo, 'ADJUSTMENT', id, note);
      await tx.agent.update({ where: { id: beneficiary.id }, data: { saldoKomisi: { decrement: c.amount } } });
      if (c.amount > fromSaldo) {
        await changeHutang(tx, beneficiary.id, c.amount - fromSaldo, 'REFUND_CLAWBACK', { adminId, referenceId: id, note });
      }
    }
    return tx.transaction.findUniqueOrThrow({ where: { id } });
  });
  if (adminId) await audit(adminId, 'TRANSACTION_REFUNDED', 'Transaction', id, { refundReason });
  return refunded;
}

export async function listForAgent(agentId: string, q: z.infer<typeof listSchema>) {
  const page = q.page ?? 1;
  const pageSize = q.pageSize ?? 25;
  const where: Prisma.TransactionWhereInput = { agentId };
  const range = dayRange(q.from, q.to);
  if (range.gte || range.lt) where.createdAt = { gte: range.gte, lt: range.lt };
  if (q.phone) where.phoneNumber = { contains: normalizeIndonesianMobile(q.phone) || q.phone };
  if (q.minAmount !== undefined || q.maxAmount !== undefined) where.total = { gte: q.minAmount, lte: q.maxAmount };
  if (q.status && q.status !== 'ALL') where.status = q.status as TransactionStatus;
  const orderBy = { [q.sort ?? 'createdAt']: q.dir ?? 'desc' } as Prisma.TransactionOrderByWithRelationInput;
  const [total, transactions] = await Promise.all([
    prisma.transaction.count({ where }),
    prisma.transaction.findMany({ where, orderBy, skip: (page - 1) * pageSize, take: pageSize, include: { segment: { select: { slug: true, iconUrl: true } } } }),
  ]);
  return { total, page, pageSize, transactions: transactions.map(forAgent) };
}

export async function getForAgent(agentId: string, id: string) {
  const trx = await prisma.transaction.findFirst({ where: { id, agentId }, include: { segment: { select: { slug: true, iconUrl: true } } } });
  if (!trx) throw notFound('Transaksi tidak ditemukan');
  return forAgent(trx);
}

/**
 * Supplier wording as the agent may see it: OtomaX replies carry our center's
 * own saldo and trx refs ("T#991 R#12 … GAGAL. Nomor salah. Saldo 100.000 - …").
 */
export function agentFailReason(reason: string | null) {
  if (!reason) return reason;
  const cleaned = reason
    .replace(/\b(?:sisa\s+)?saldo\b[\s\S]*$/i, '')
    .replace(/\b[TR]#\S+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.,;:-]+$/, '');
  return cleaned || 'Gagal diproses oleh supplier';
}

/** Milliseconds a PENDING order may take before the app shows it as "Menunggu Proses". */
export const AWAITING_PROCESS_AFTER_MS = 8000;

/**
 * Order as the agent app gets it: no raw supplier messages or refs. `awaitingProcess`
 * is true for a PENDING order that is held or older than AWAITING_PROCESS_AFTER_MS;
 * the app then shows "Menunggu Proses" and asks the agent to contact CS.
 */
export function forAgent<
  T extends {
    failReason: string | null;
    status: string;
    createdAt: Date;
    heldAt?: Date | null;
    heldReason?: string | null;
    supplierMessage?: string | null;
    supplierRef?: string | null;
  },
>(trx: T) {
  const { supplierMessage: _m, supplierRef: _r, heldReason: _h, ...rest } = trx;
  const awaitingProcess =
    trx.status === 'PENDING' && (!!trx.heldAt || Date.now() - trx.createdAt.getTime() > AWAITING_PROCESS_AFTER_MS);
  return { ...rest, failReason: agentFailReason(trx.failReason), awaitingProcess };
}

/**
 * Spending recap: PENDING + SUCCESS count as spent (FAILED was refunded).
 * Income counts SUCCESS only: omzet = what the agent charged (sellPrice),
 * modal = what we charged, plus mitra commissions earned in the range.
 */
export async function rekap(agent: Pick<Agent, 'id' | 'commisionUniqueId'>, from?: string, to?: string) {
  const range = dayRange(from, to);
  const createdAt = { gte: range.gte, lt: range.lt };
  const [rows, commissions] = await Promise.all([
    prisma.transaction.findMany({
      where: { agentId: agent.id, status: { in: ['PENDING', 'SUCCESS'] }, createdAt },
      select: { total: true, sellPrice: true, createdAt: true, segmentLabel: true, status: true },
    }),
    prisma.agentMarkupCommision.aggregate({
      where: { beneficiaryCommisionId: agent.commisionUniqueId, status: { not: 'VOIDED' }, transaction: { status: 'SUCCESS' }, createdAt },
      _sum: { amount: true },
      _count: true,
    }),
  ]);
  type Bucket = { totalSpent: number; count: number; profit: number };
  const byDay: Record<string, Bucket & { date: string }> = {};
  const bySegment: Record<string, Bucket & { segmentLabel: string }> = {};
  let totalSpent = 0;
  const income = { count: 0, omzet: 0, modal: 0, profit: 0, commission: commissions._sum.amount ?? 0, commissionCount: commissions._count, total: 0 };
  for (const r of rows) {
    // Asia/Jakarta day bucket (UTC+7)
    const date = new Date(r.createdAt.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const profit = r.status === 'SUCCESS' ? (r.sellPrice ?? r.total) - r.total : 0;
    totalSpent += r.total;
    byDay[date] = byDay[date] ?? { date, totalSpent: 0, count: 0, profit: 0 };
    byDay[date].totalSpent += r.total;
    byDay[date].count++;
    byDay[date].profit += profit;
    bySegment[r.segmentLabel] = bySegment[r.segmentLabel] ?? { segmentLabel: r.segmentLabel, totalSpent: 0, count: 0, profit: 0 };
    bySegment[r.segmentLabel].totalSpent += r.total;
    bySegment[r.segmentLabel].count++;
    bySegment[r.segmentLabel].profit += profit;
    if (r.status === 'SUCCESS') {
      income.count++;
      income.omzet += r.sellPrice ?? r.total;
      income.modal += r.total;
      income.profit += profit;
    }
  }
  income.total = income.profit + income.commission;
  return {
    totalSpent,
    count: rows.length,
    income,
    byDay: Object.values(byDay).sort((a, b) => (a.date < b.date ? 1 : -1)),
    bySegment: Object.values(bySegment).sort((a, b) => b.totalSpent - a.totalSpent),
  };
}

/** Admin order log: newest first, all statuses unless filtered. */
export async function adminList(q: z.infer<typeof adminListSchema>) {
  const page = q.page ?? 1;
  const pageSize = Math.min(q.pageSize ?? 50, 200);
  const where: Prisma.TransactionWhereInput = {};
  if (q.status && q.status !== 'ALL') where.status = q.status as TransactionStatus;
  if (q.agentId) where.agentId = q.agentId;
  if (q.held === '1') {
    where.status = 'PENDING';
    where.heldAt = { not: null };
  }
  if (q.from || q.to) where.createdAt = dayRange(q.from, q.to);
  if (q.search) {
    const n = Number(q.search);
    where.OR = [
      { phoneNumber: { contains: q.search } },
      { customerId: { contains: q.search } },
      { agent: { name: { contains: q.search, mode: 'insensitive' } } },
      { agent: { phone: { contains: q.search } } },
      { serialNumber: { contains: q.search } },
      ...(Number.isInteger(n) && n > 0 && n < 2 ** 31 ? [{ trxNumber: n }] : []),
    ];
  }
  const [total, transactions] = await Promise.all([
    prisma.transaction.count({ where }),
    prisma.transaction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        agent: { select: { id: true, name: true, phone: true } },
        package: { select: { code: true, name: true, supplierSku: true } },
        billCheck: {
          select: { number: true, customerName: true, periode: true, amountDue: true, supplierAdmin: true, ourFee: true, biller: { select: { key: true, name: true, payCode: true } } },
        },
      },
    }),
  ]);
  return { total, page, pageSize, transactions };
}
