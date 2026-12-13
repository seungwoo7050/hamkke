-- AlterTable
ALTER TABLE "Moment" ADD COLUMN     "metadataScannedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Moment_spaceId_metadataScannedAt_idx" ON "Moment"("spaceId", "metadataScannedAt");
