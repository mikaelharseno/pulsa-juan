import { Agent, HutangLedgerType, LedgerType, Prisma } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { badRequest, HttpError } from '../lib/errors';

type Tx = Prisma.TransactionClient;

/** A frozen saldo cannot be spent: purchases, transfers out and commission claims stop (top-ups still land). */
export function assertSaldoUsable(agent: Pick<Agent, 'saldoFrozenAt' | 'saldoFrozenReason'>) {
  if (agent.saldoFrozenAt) {
    const reason = agent.saldoFrozenReason ?? '';
    throw new HttpError(403, `Saldo Anda sedang dibekukan${reason ? `: ${reason}` : ''}. Hubungi CS.`, 'SALDO_FROZEN', { reason });
  }
}

/**
 * Atomic debit: the guarded updateMany fails (count 0) when saldo < amount,
 * so parallel purchases can never drive the balance negative.
 */
export async function debitSaldo(tx: Tx, agentId: string, amount: number, type: LedgerType, referenceId: string, note?: string) {
  if (amount <= 0) throw badRequest('Nominal tidak valid');
  const res = await tx.agent.updateMany({
    where: { id: agentId, saldo: { gte: amount } },
    data: { saldo: { decrement: amount } },
  });
  if (res.count === 0) throw badRequest('Saldo tidak cukup', 'SALDO_KURANG');
  const agent = await tx.agent.findUniqueOrThrow({ where: { id: agentId }, select: { saldo: true } });
  await tx.saldoLedger.create({
    data: { agentId, type, delta: -amount, balanceAfter: agent.saldo, referenceId, note },
  });
  return Number(agent.saldo);
}

export async function creditSaldo(tx: Tx, agentId: string, amount: number, type: LedgerType, referenceId: string, note?: string) {
  if (amount <= 0) throw badRequest('Nominal tidak valid');
  const agent = await tx.agent.update({
    where: { id: agentId },
    data: { saldo: { increment: amount } },
    select: { saldo: true },
  });
  await tx.saldoLedger.create({
    data: { agentId, type, delta: amount, balanceAfter: agent.saldo, referenceId, note },
  });
  return Number(agent.saldo);
}

/** Details of one hutang change: the admin who made it (null when the system did), its reference id, proof and note. */
export interface HutangChangeDetails {
  adminId: string | null;
  referenceId?: string | null;
  proofImageUrl?: string | null;
  note?: string;
}

/**
 * Add to an agent's hutang (positive `delta`) or pay it off (negative `delta`), and write the HutangLedger row.
 * A payment larger than the current hutang is refused; the guarded updateMany makes that safe under parallel payments.
 */
export async function changeHutang(tx: Tx, agentId: string, delta: number, type: HutangLedgerType, details: HutangChangeDetails) {
  if (delta === 0) throw badRequest('Nominal tidak valid');
  if (delta < 0) {
    const res = await tx.agent.updateMany({ where: { id: agentId, hutang: { gte: -delta } }, data: { hutang: { increment: delta } } });
    if (res.count === 0) throw badRequest('Nominal melebihi hutang agen', 'HUTANG_KURANG');
  } else {
    await tx.agent.update({ where: { id: agentId }, data: { hutang: { increment: delta } } });
  }
  const agent = await tx.agent.findUniqueOrThrow({ where: { id: agentId }, select: { hutang: true } });
  await tx.hutangLedger.create({
    data: {
      agentId,
      type,
      delta,
      hutangAfter: agent.hutang,
      referenceId: details.referenceId ?? null,
      adminId: details.adminId,
      proofImageUrl: details.proofImageUrl ?? null,
      note: details.note,
    },
  });
  return Number(agent.hutang);
}

/** Admin id inside a manual adjustment's "admin:<id>" reference, or null for any other reference. */
function adminIdOfAdjustment(referenceId: string | null) {
  return referenceId?.startsWith('admin:') ? referenceId.slice('admin:'.length) : null;
}

/**
 * Saldo mutations, newest first (agent "Riwayat Saldo" + admin detail tab). A TRANSFER row also
 * gets `transferNote`, the catatan the sender typed, for sender and receiver alike. With `includeAdminNames`
 * (admin dashboard only) a manual adjustment also gets `adminName`, the admin who made it.
 */
export async function listLedger(agentId: string, page = 1, pageSize = 30, includeAdminNames = false) {
  const [total, entries] = await Promise.all([
    prisma.saldoLedger.count({ where: { agentId } }),
    prisma.saldoLedger.findMany({ where: { agentId }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  const transferIds = entries.filter((e) => e.type === 'TRANSFER' && e.referenceId).map((e) => e.referenceId!);
  const notes = transferIds.length
    ? new Map((await prisma.saldoTransfer.findMany({ where: { id: { in: transferIds } }, select: { id: true, note: true } })).map((t) => [t.id, t.note]))
    : new Map<string, string | null>();
  // a manual adjustment stores "admin:<id>" as its reference; look up that admin's name
  const adminIds = !includeAdminNames ? [] : [...new Set(entries.map((e) => adminIdOfAdjustment(e.referenceId)).filter((id): id is string => !!id))];
  const adminNames = adminIds.length
    ? new Map((await prisma.adminUser.findMany({ where: { id: { in: adminIds } }, select: { id: true, name: true } })).map((a) => [a.id, a.name]))
    : new Map<string, string>();
  return {
    total,
    page,
    pageSize,
    entries: entries.map((e) => ({
      ...e,
      delta: Number(e.delta),
      balanceAfter: Number(e.balanceAfter),
      transferNote: e.type === 'TRANSFER' && e.referenceId ? notes.get(e.referenceId) || null : null,
      ...(includeAdminNames ? { adminName: adminNames.get(adminIdOfAdjustment(e.referenceId) ?? '') ?? null } : {}),
    })),
  };
}
