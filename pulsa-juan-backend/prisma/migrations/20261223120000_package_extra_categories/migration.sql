-- CreateTable
CREATE TABLE "PackageExtraCategory" (
    "packageId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PackageExtraCategory_pkey" PRIMARY KEY ("packageId","category")
);

-- CreateIndex
CREATE INDEX "PackageExtraCategory_category_idx" ON "PackageExtraCategory"("category");

-- AddForeignKey
ALTER TABLE "PackageExtraCategory" ADD CONSTRAINT "PackageExtraCategory_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "Package"("id") ON DELETE CASCADE ON UPDATE CASCADE;

