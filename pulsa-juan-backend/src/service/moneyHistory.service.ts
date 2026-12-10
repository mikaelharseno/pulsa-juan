import { z } from 'zod';

import { Prisma } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { dayParam, dayRange } from '../lib/dayRange';
import { notFound } from '../lib/errors';

export const moneyHistorySchema = z.object({
  from: dayParam,
  to: dayParam,
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

/** Kind of one money-history row: a paid top-up, or one HutangLedger type. */
export type MoneyHistoryKind = 'TOPUP' | 'CREDIT_TOPUP' | 'PAYMENT' | 'REFUND_CLAWBACK' | 'TRANSFER_REVERSAL' | 'OPENING_BALANCE';

interface MoneyHistoryRow {
  id: string;
  kind: MoneyHistoryKind;
  at: Date;
  moneyIn: Prisma.Decimal;
  saldoIn: Prisma.Decimal;
  hutangDelta: Prisma.Decimal;
  hutangAfter: Prisma.Decimal | null;
  topUpNumber: number | null;
  bank: string | null;
  proofImageUrl: string | null;
  note: string | null;
  adminName: string | null;
  adminEmail: string | null;
}

interface MoneyTotalsRow {
  rows: bigint;
  topUpMoneyIn: Prisma.Decimal | null;
  hutangAdded: Prisma.Decimal | null;
  hutangPaid: Prisma.Decimal | null;
}

/**
 * The money between one agent and the company, newest first: every paid top-up (money in, unless it was
 * confirmed on credit) and every HutangLedger row (hutang added or paid), each with the admin who processed
 * it. A credit top-up appears once, as its CREDIT_TOPUP hutang row. `totals` covers the whole date range.
 */
export async function listMoneyHistory(agentId: string, q: z.infer<typeof moneyHistorySchema>) {
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, select: { hutang: true } });
  if (!agent) throw notFound('Agen tidak ditemukan');
  const page = q.page ?? 1;
  const pageSize = q.pageSize ?? 50;
  const { gte, lt } = dayRange(q.from, q.to);

  const rows = Prisma.sql`
    SELECT t."id", 'TOPUP' AS "kind", t."paidAt" AS "at",
           t."totalTransfer" AS "moneyIn", t."totalTransfer" - t."adminFee" AS "saldoIn",
           0::numeric AS "hutangDelta", NULL::numeric AS "hutangAfter",
           t."orderNumber" AS "topUpNumber", t."bank"::text AS "bank", t."proofImageUrl", NULL AS "note",
           a."name" AS "adminName", a."email" AS "adminEmail"
    FROM "TopUpOrder" t
    LEFT JOIN "AdminUser" a ON a."id" = t."confirmedById"
    WHERE t."agentId" = ${agentId} AND t."status" = 'PAID' AND NOT t."isCredit"
    UNION ALL
    SELECT h."id", h."type"::text, h."createdAt",
           CASE WHEN h."type" = 'PAYMENT' THEN -h."delta" ELSE 0 END,
           CASE WHEN h."type" = 'CREDIT_TOPUP' THEN h."delta" ELSE 0 END,
           h."delta", h."hutangAfter",
           t."orderNumber", t."bank"::text, h."proofImageUrl", h."note",
           a."name", a."email"
    FROM "HutangLedger" h
    LEFT JOIN "AdminUser" a ON a."id" = h."adminId"
    LEFT JOIN "TopUpOrder" t ON h."type" = 'CREDIT_TOPUP' AND t."id" = h."referenceId"
    WHERE h."agentId" = ${agentId}`;
  // timestamp columns hold UTC, so each bound goes in as an ISO string read back in UTC
  const start = gte?.toISOString() ?? null;
  const end = lt?.toISOString() ?? null;
  const inRange = Prisma.sql`
    WHERE (${start}::text IS NULL OR r."at" >= (${start}::timestamptz AT TIME ZONE 'UTC'))
      AND (${end}::text IS NULL OR r."at" < (${end}::timestamptz AT TIME ZONE 'UTC'))`;

  const [entries, [totals]] = await Promise.all([
    prisma.$queryRaw<MoneyHistoryRow[]>`
      SELECT * FROM (${rows}) r ${inRange}
      ORDER BY r."at" DESC, r."id" DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    prisma.$queryRaw<MoneyTotalsRow[]>`
      SELECT COUNT(*) AS "rows",
             SUM(CASE WHEN r."kind" = 'TOPUP' THEN r."moneyIn" ELSE 0 END) AS "topUpMoneyIn",
             SUM(GREATEST(r."hutangDelta", 0)) AS "hutangAdded",
             SUM(GREATEST(-r."hutangDelta", 0)) AS "hutangPaid"
      FROM (${rows}) r ${inRange}`,
  ]);

  const topUpMoneyIn = Number(totals.topUpMoneyIn ?? 0);
  const hutangPaid = Number(totals.hutangPaid ?? 0);
  return {
    total: Number(totals.rows),
    page,
    pageSize,
    totals: {
      topUpMoneyIn,
      hutangAdded: Number(totals.hutangAdded ?? 0),
      hutangPaid,
      moneyIn: topUpMoneyIn + hutangPaid,
      hutangNow: Number(agent.hutang),
    },
    entries: entries.map((e) => ({
      ...e,
      moneyIn: Number(e.moneyIn),
      saldoIn: Number(e.saldoIn),
      hutangDelta: Number(e.hutangDelta),
      hutangAfter: e.hutangAfter === null ? null : Number(e.hutangAfter),
    })),
  };
}
