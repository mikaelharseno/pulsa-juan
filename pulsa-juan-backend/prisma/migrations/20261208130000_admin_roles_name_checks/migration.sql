-- CreateEnum
CREATE TYPE "AdminPermission" AS ENUM ('SUPERADMIN', 'TOPUP', 'FINANCE', 'PRODUCT', 'HARGA');

-- CreateEnum
CREATE TYPE "BillerKind" AS ENUM ('BILL', 'NAME');

-- AlterTable
ALTER TABLE "AdminUser" ADD COLUMN     "roles" "AdminPermission"[] DEFAULT ARRAY[]::"AdminPermission"[];

-- AlterTable
ALTER TABLE "Biller" ADD COLUMN     "kind" "BillerKind" NOT NULL DEFAULT 'BILL';

-- AlterTable
ALTER TABLE "Segment" ADD COLUMN     "nameCheckBillerId" TEXT;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "customerName" TEXT,
ADD COLUMN     "nameCheckId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_nameCheckId_key" ON "Transaction"("nameCheckId");

-- AddForeignKey
ALTER TABLE "Segment" ADD CONSTRAINT "Segment_nameCheckBillerId_fkey" FOREIGN KEY ("nameCheckBillerId") REFERENCES "Biller"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Fill the new roles from the old single role: OWNER becomes SUPERADMIN, ADMIN gets the four
-- working roles, STAFF gets none.
UPDATE "AdminUser" SET "roles" = ARRAY['SUPERADMIN']::"AdminPermission"[] WHERE "role" = 'OWNER';
UPDATE "AdminUser" SET "roles" = ARRAY['TOPUP','FINANCE','PRODUCT','HARGA']::"AdminPermission"[] WHERE "role" = 'ADMIN';
