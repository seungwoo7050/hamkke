-- AlterTable
ALTER TABLE "Moment" ADD COLUMN     "durationSec" INTEGER,
ADD COLUMN     "height" INTEGER,
ADD COLUMN     "lat" DOUBLE PRECISION,
ADD COLUMN     "lng" DOUBLE PRECISION,
ADD COLUMN     "placeName" TEXT,
ADD COLUMN     "takenAt" TIMESTAMP(3),
ADD COLUMN     "width" INTEGER;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lastSeenPatchVersion" TEXT;

-- CreateIndex
CREATE INDEX "Moment_spaceId_takenAt_idx" ON "Moment"("spaceId", "takenAt");
