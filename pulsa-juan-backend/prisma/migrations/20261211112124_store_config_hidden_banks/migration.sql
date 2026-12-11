-- AlterTable
ALTER TABLE "StoreConfig" ADD COLUMN     "hiddenBanks" "BankCode"[] DEFAULT ARRAY[]::"BankCode"[];
