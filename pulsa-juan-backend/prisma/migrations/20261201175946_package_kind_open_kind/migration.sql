-- CreateEnum
CREATE TYPE "PackageKind" AS ENUM ('PULSA', 'SMS', 'TELEPON');

-- AlterTable
ALTER TABLE "Package" ADD COLUMN     "kind" "PackageKind";

-- AlterTable
ALTER TABLE "Segment" ADD COLUMN     "openKind" "PackageKind";

