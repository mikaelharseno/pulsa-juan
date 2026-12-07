-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "heldReason" TEXT,
ADD COLUMN     "supplierAttempt" INTEGER NOT NULL DEFAULT 1;
