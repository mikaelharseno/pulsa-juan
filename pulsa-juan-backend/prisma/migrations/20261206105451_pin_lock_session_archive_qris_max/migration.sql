-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "pinLockedAt" TIMESTAMP(3),
ADD COLUMN     "sessionId" TEXT;

-- AlterTable
ALTER TABLE "Package" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "StoreConfig" ADD COLUMN     "qrisMaxAmount" INTEGER NOT NULL DEFAULT 400000;
