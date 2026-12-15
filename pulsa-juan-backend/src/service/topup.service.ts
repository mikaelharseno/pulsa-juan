import { formatRp, kodeUnikBase, nextKodeUnik, toInternationalMobile } from 'pulsa-juan-common';
import { z } from 'zod';

import { Agent, AdminPermission, BankCode, Prisma, TopUpStatus } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { dayParam, dayRange } from '../lib/dayRange';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { audit } from './audit.service';
import { assertBankOffered, bankAccounts, getConfig } from './config.service';
import { pickQrisCode, qrisNominalLimit } from './qris.service';
import { changeHutang, creditSaldo } from './saldo.service';
import { queueAdminAlert, topUpClaimedAlert } from './telegram.service';

const bankChoice = z.enum(['BRI', 'BCA', 'MANDIRI', 'QRIS']);
/** Body of POST /agent/topups: the amount, plus the payment method from app 1.7.0 on (older apps send it later with PUT …/bank). */
export const createTopUpSchema = z.object({ amount: z.number().int(), bank: bankChoice.optional() });
export const selectBankSchema = z.object({ bank: bankChoice });
export const adminTopUpUpdateSchema = z.object({
  status: z.enum(['PAID', 'REJECTED']),
  reason: z.string().trim().max(200).optional(),
  credit: z.boolean().optional(),
});
export const hutangPaymentSchema = z.object({ amount: z.number().int().min(1) });

const OPEN: TopUpStatus[] = ['PENDING', 'CLAIMED'];

/**
 * Create a top-up with its kode unik. When `bank` is given the payment method is set in the same transaction,
 * so a refused method (no bank account, QRIS over its limit or unavailable) leaves no order behind.
 */
export async function createTopUp(agent: Agent, amount: number, bank?: BankCode) {
  const config = await getConfig();
  if (amount < config.topUpMin) throw badRequest(`Top up minimal ${formatRp(config.topUpMin)}`);
  if (amount > config.topUpMax) throw badRequest(`Top up maksimal ${formatRp(config.topUpMax)}`);
  if (bank && bank !== 'QRIS') assertBankOffered(config, bank);
  if (bank === 'QRIS') assertQrisAllowed(amount, await qrisNominalLimit(config.qrisMaxAmount));
  const expiresAt = new Date(Date.now() + config.topUpExpiryHours * 3600 * 1000);

  const order = await prisma.$transaction(async (tx) => {
    const created = await tx.topUpOrder.create({
      data: { agentId: agent.id, amount, kodeUnik: 0, totalTransfer: 0, expiresAt },
    });
    // kode unik: derived from the order number, then probed forward until the
    // resulting total is unique among open top-ups.
    let code = kodeUnikBase(created.orderNumber);
    for (let i = 0; i < 1000; i++) {
      const clash = await tx.topUpOrder.findFirst({
        where: { id: { not: created.id }, status: { in: OPEN }, expiresAt: { gt: new Date() }, totalTransfer: amount + code },
        select: { id: true },
      });
      if (!clash) break;
      code = nextKodeUnik(code);
    }
    const total = amount + code;
    let qrisCodeId: string | null = null;
    if (bank === 'QRIS') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${QRIS_LOCK})`;
      const qris = await pickQrisCode(tx, amount, total, created.id);
      if (!qris) throw badRequest('QRIS sedang tidak tersedia. Silakan pilih transfer bank.', 'QRIS_UNAVAILABLE');
      qrisCodeId = qris.id;
    }
    return tx.topUpOrder.update({
      where: { id: created.id },
      data: { kodeUnik: code, totalTransfer: total, ...(bank ? { bank, qrisCodeId, adminFee: 0 } : {}) },
    });
  });
  return bank ? withBankDetails(order) : order;
}

/** Refuse QRIS for an amount above `qrisMaxAmount`, the qrisNominalLimit the app is told. */
function assertQrisAllowed(amount: number, qrisMaxAmount: number) {
  if (amount > qrisMaxAmount) {
    throw badRequest(`QRIS tidak tersedia untuk nominal di atas ${formatRp(qrisMaxAmount)}. Silakan pilih transfer bank.`, 'QRIS_OVER_MAX', { qrisMaxAmount });
  }
}

async function ownTopUp(agentId: string, id: string) {
  const order = await prisma.topUpOrder.findFirst({ where: { id, agentId } });
  if (!order) throw notFound('Top up tidak ditemukan');
  return order;
}

/**
 * Agent view of a top-up: the bank account it pays to, or its QRIS image. The QRIS code's own label
 * (such as "BCA 1") stays with the admins, so agents are sent "QRIS" in its place (meeting 14 Dec).
 */
export async function withBankDetails<T extends { bank: BankCode | null; qrisCodeId?: string | null }>(order: T) {
  const config = await getConfig();
  const account = bankAccounts(config, { includeHidden: true }).find((a) => a.bank === order.bank) ?? null;
  const code =
    order.bank === 'QRIS' && order.qrisCodeId
      ? await prisma.qrisCode.findUnique({ where: { id: order.qrisCodeId }, select: { id: true, imageUrl: true } })
      : null;
  const qris = code ? { ...code, label: 'QRIS' } : null;
  return { ...order, account, qris };
}

// QRIS assignments are serialised so two agents paying at once cannot both
// take the last room under one code's monthly limit.
const QRIS_LOCK = 7_042_026;

/**
 * Picks how the agent pays. QRIS (no admin fee, only up to StoreConfig.qrisMaxAmount) reserves
 * room on the least-used static QRIS; switching back to a bank drops that reservation.
 */
export async function selectBank(agentId: string, id: string, bank: BankCode) {
  const order = await ownTopUp(agentId, id);
  if (!OPEN.includes(order.status)) throw badRequest('Top up sudah tidak bisa diubah');
  const base = Number(order.amount) + order.kodeUnik;
  if (bank !== 'QRIS') {
    const config = await getConfig();
    assertBankOffered(config, bank);
    const updated = await prisma.topUpOrder.update({ where: { id }, data: { bank, qrisCodeId: null, adminFee: 0, totalTransfer: base } });
    return withBankDetails(updated);
  }
  const { qrisMaxAmount } = await getConfig();
  assertQrisAllowed(Number(order.amount), await qrisNominalLimit(qrisMaxAmount));
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${QRIS_LOCK})`;
    const code = await pickQrisCode(tx, Number(order.amount), base, order.id);
    if (!code) throw badRequest('QRIS sedang tidak tersedia. Silakan pilih transfer bank.', 'QRIS_UNAVAILABLE');
    return tx.topUpOrder.update({ where: { id }, data: { bank, qrisCodeId: code.id, adminFee: 0, totalTransfer: base } });
  });
  return withBankDetails(updated);
}

/** "via Bank BRI" / "via QRIS" for messages. */
function payVia(bank: BankCode | null) {
  return bank === 'QRIS' ? 'QRIS' : `Bank ${bank ?? '-'}`;
}

/** "Saya sudah bayar": marks CLAIMED and returns the wa.me hand-off. */
export async function claimTopUp(agent: Agent, id: string) {
  const order = await ownTopUp(agent.id, id);
  if (!OPEN.includes(order.status)) throw badRequest('Top up sudah diproses');
  if (!order.bank) throw badRequest('Pilih bank terlebih dahulu');
  const updated = await prisma.topUpOrder.update({
    where: { id },
    data: { status: 'CLAIMED', claimedAt: order.claimedAt ?? new Date() },
  });
  // re-sending the WhatsApp confirmation must not re-alert the admins
  if (!order.claimedAt) {
    const qrisCode = updated.qrisCodeId ? await prisma.qrisCode.findUnique({ where: { id: updated.qrisCodeId }, select: { label: true } }) : null;
    const via = updated.bank === 'QRIS' ? `QRIS${qrisCode ? ` (${qrisCode.label})` : ''}` : updated.bank;
    queueAdminAlert(topUpClaimedAlert({ orderNumber: updated.orderNumber, totalTransfer: Number(updated.totalTransfer), bank: via }, agent));
  }
  const config = await getConfig();
  const waNumber = toInternationalMobile(config.csFinanceWhatsapp || config.csWhatsapp);
  const waText =
    `Permisi kak, saya baru transfer sebesar ${formatRp(Number(updated.totalTransfer))} via ${payVia(updated.bank)}` +
    ` untuk top up saldo #${updated.orderNumber} a.n. ${agent.name}`;
  const waUrl = waNumber ? `https://wa.me/${waNumber}?text=${encodeURIComponent(waText)}` : null;
  return { ...(await withBankDetails(updated)), waText, waUrl };
}

export const agentTopUpListSchema = z.object({
  from: dayParam,
  to: dayParam,
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * The agent's top-up orders, newest first, filtered by WIB day. Without page/pageSize it returns
 * the latest 100, which is what apps before 1.6.0 expect.
 */
export async function listTopUps(agentId: string, q: z.infer<typeof agentTopUpListSchema> = {}) {
  const where: Prisma.TopUpOrderWhereInput = { agentId };
  if (q.from || q.to) where.createdAt = dayRange(q.from, q.to);
  const pageSize = q.pageSize ?? 100;
  const page = q.page ?? 1;
  return prisma.topUpOrder.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize });
}

/** One top-up order of the agent, or null when it isn't theirs. */
export async function getTopUpForAgent(agentId: string, id: string) {
  return prisma.topUpOrder.findFirst({ where: { id, agentId } });
}

export async function adminListTopUps(q: { status?: string; search?: string; agentId?: string; from?: string; to?: string; page?: number; pageSize?: number }) {
  const page = q.page ?? 1;
  const pageSize = Math.min(q.pageSize ?? 50, 200);
  const where: Prisma.TopUpOrderWhereInput = {};
  if (q.from || q.to) where.createdAt = dayRange(q.from, q.to);
  // the default view leaves out open top-ups with no payment method: only apps older than 1.7.0 make
  // them, the agent can neither pay nor claim one, and each expires on its own
  if (q.status === 'OPEN' || !q.status) Object.assign(where, { status: { in: OPEN }, bank: { not: null } });
  else if (q.status !== 'ALL') where.status = q.status as TopUpStatus;
  if (q.agentId) where.agentId = q.agentId;
  if (q.search) {
    const n = Number(q.search.replace(/\./g, ''));
    where.OR = [
      { agent: { name: { contains: q.search, mode: 'insensitive' } } },
      { agent: { phone: { contains: q.search } } },
      ...(Number.isInteger(n) && n > 0 ? [{ orderNumber: n }, { totalTransfer: n }] : []),
    ];
  }
  const [total, topUps] = await Promise.all([
    prisma.topUpOrder.count({ where }),
    prisma.topUpOrder.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        agent: { select: { id: true, name: true, phone: true, email: true } },
        qrisCode: { select: { id: true, label: true } },
        decidedBy: { select: { id: true, name: true, email: true } },
      },
    }),
  ]);
  return { total, page, pageSize, topUps };
}

export interface ConfirmInput {
  status: 'PAID' | 'REJECTED';
  reason?: string;
  credit?: boolean;
  proofImageUrl?: string | null;
}

export async function adminUpdateTopUp(admin: { adminId: string; roles: AdminPermission[] }, id: string, input: ConfirmInput) {
  const order = await prisma.topUpOrder.findUnique({ where: { id } });
  if (!order) throw notFound('Top up tidak ditemukan');

  if (input.status === 'REJECTED') {
    const res = await prisma.topUpOrder.updateMany({
      where: { id, status: { in: OPEN } },
      data: { status: 'REJECTED', rejectReason: input.reason ?? null, decidedById: admin.adminId },
    });
    if (res.count === 0) throw conflict('Top up sudah diproses');
    await audit(admin.adminId, 'TOPUP_REJECT', 'TopUpOrder', id, { reason: input.reason });
    return prisma.topUpOrder.findUniqueOrThrow({ where: { id } });
  }

  const credit = !!input.credit;
  if (credit && !admin.roles.some((r) => r === 'TOPUP' || r === 'SUPERADMIN')) throw forbidden('Konfirmasi kredit (hutang) hanya untuk admin TOPUP');
  if (!credit && !input.proofImageUrl) throw badRequest('Bukti mutasi bank wajib diunggah', 'PROOF_REQUIRED');

  // the agent is credited the full transfer, kode unik included (100.000 + 123 → 100.123),
  // minus the QRIS admin fee when there is one
  const amount = Number(order.totalTransfer) - order.adminFee;
  const updated = await prisma.$transaction(async (tx) => {
    const res = await tx.topUpOrder.updateMany({
      where: { id, status: { in: OPEN } },
      data: {
        status: 'PAID',
        paidAt: new Date(),
        decidedById: admin.adminId,
        proofImageUrl: input.proofImageUrl ?? null,
        isCredit: credit,
      },
    });
    if (res.count === 0) throw conflict('Top up sudah diproses');
    await creditSaldo(tx, order.agentId, amount, 'TOPUP', id, credit ? `Top up kredit (hutang) #${order.orderNumber}` : `Top up #${order.orderNumber}`);
    if (credit) {
      await changeHutang(tx, order.agentId, amount, 'CREDIT_TOPUP', {
        adminId: admin.adminId,
        referenceId: id,
        note: `Top up kredit #${order.orderNumber}`,
      });
    }
    return tx.topUpOrder.findUniqueOrThrow({ where: { id } });
  });
  await audit(admin.adminId, credit ? 'TOPUP_CONFIRM_CREDIT' : 'TOPUP_CONFIRM', 'TopUpOrder', id, { amount, proofImageUrl: input.proofImageUrl });
  return updated;
}

export async function hutangPayment(adminId: string, agentId: string, amount: number, proofImageUrl?: string | null) {
  await prisma.$transaction((tx) => changeHutang(tx, agentId, -amount, 'PAYMENT', { adminId, proofImageUrl, note: 'Pembayaran hutang' }));
  await audit(adminId, 'HUTANG_PAYMENT', 'Agent', agentId, { amount, proofImageUrl });
  return prisma.agent.findUniqueOrThrow({ where: { id: agentId }, select: { id: true, hutang: true } });
}

/** Cron: PENDING top-ups past expiry become EXPIRED (CLAIMED ones wait for the admin). */
export async function expireStaleTopUps() {
  const res = await prisma.topUpOrder.updateMany({
    where: { status: 'PENDING', expiresAt: { lt: new Date() } },
    data: { status: 'EXPIRED' },
  });
  if (res.count) console.log(`expired ${res.count} stale top-ups`);
  return res.count;
}
