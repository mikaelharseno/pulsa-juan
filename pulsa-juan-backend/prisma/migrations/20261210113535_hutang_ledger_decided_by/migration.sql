-- CreateEnum
CREATE TYPE "HutangLedgerType" AS ENUM ('CREDIT_TOPUP', 'PAYMENT', 'REFUND_CLAWBACK', 'TRANSFER_REVERSAL', 'OPENING_BALANCE');

-- CreateTable
CREATE TABLE "HutangLedger" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "type" "HutangLedgerType" NOT NULL,
    "delta" DECIMAL(14,2) NOT NULL,
    "hutangAfter" DECIMAL(14,2) NOT NULL,
    "referenceId" TEXT,
    "adminId" TEXT,
    "proofImageUrl" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HutangLedger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HutangLedger_agentId_createdAt_idx" ON "HutangLedger"("agentId", "createdAt");

-- AddForeignKey
ALTER TABLE "HutangLedger" ADD CONSTRAINT "HutangLedger_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HutangLedger" ADD CONSTRAINT "HutangLedger_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TopUpOrder" ADD CONSTRAINT "TopUpOrder_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: one CREDIT_TOPUP row per top-up confirmed on credit
INSERT INTO "HutangLedger" ("id", "agentId", "type", "delta", "hutangAfter", "referenceId", "adminId", "note", "createdAt")
SELECT 'hl' || md5(t."id" || 'credit'), t."agentId", 'CREDIT_TOPUP', t."totalTransfer" - t."adminFee", 0, t."id", t."confirmedById",
       'Top up kredit #' || t."orderNumber", COALESCE(t."paidAt", t."updatedAt")
FROM "TopUpOrder" t
WHERE t."isCredit" AND t."status" = 'PAID';

-- Backfill: one PAYMENT row per hutang payment in the admin audit log
INSERT INTO "HutangLedger" ("id", "agentId", "type", "delta", "hutangAfter", "adminId", "proofImageUrl", "note", "createdAt")
SELECT 'hl' || md5(l."id" || 'payment'), l."targetId", 'PAYMENT', -((l."payload"->>'amount')::numeric), 0, l."adminId",
       l."payload"->>'proofImageUrl', 'Pembayaran hutang', l."createdAt"
FROM "AdminAuditLog" l
JOIN "Agent" a ON a."id" = l."targetId"
WHERE l."action" = 'HUTANG_PAYMENT' AND l."payload" ? 'amount';

-- Backfill: an OPENING_BALANCE row for hutang the rows above do not explain, dated before the agent's first row
INSERT INTO "HutangLedger" ("id", "agentId", "type", "delta", "hutangAfter", "note", "createdAt")
SELECT 'hl' || md5(a."id" || 'opening'), a."id", 'OPENING_BALANCE', a."hutang" - COALESCE(s.total, 0), 0,
       'Saldo awal hutang (sebelum riwayat)', COALESCE(s.first_at - interval '1 second', a."createdAt")
FROM "Agent" a
LEFT JOIN (SELECT "agentId", SUM("delta") AS total, MIN("createdAt") AS first_at FROM "HutangLedger" GROUP BY "agentId") s ON s."agentId" = a."id"
WHERE a."hutang" <> COALESCE(s.total, 0);

-- Backfill: hutangAfter is the running total of each agent's rows
UPDATE "HutangLedger" h SET "hutangAfter" = r.running
FROM (
  SELECT "id", SUM("delta") OVER (PARTITION BY "agentId" ORDER BY "createdAt", "id") AS running FROM "HutangLedger"
) r
WHERE r."id" = h."id";
