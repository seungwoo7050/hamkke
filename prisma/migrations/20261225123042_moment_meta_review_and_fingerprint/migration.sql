-- CreateEnum
CREATE TYPE "MetaReviewStatus" AS ENUM ('normal', 'suspect', 'verified');

-- CreateEnum
CREATE TYPE "MetaFieldSource" AS ENUM ('exif', 'manual', 'synced', 'inferred');

-- CreateEnum
CREATE TYPE "TakenAtPrecision" AS ENUM ('exact', 'dateOnly');

-- AlterTable
ALTER TABLE "Moment" ADD COLUMN     "locationSource" "MetaFieldSource",
ADD COLUMN     "metaFlaggedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "metaFlaggedReason" TEXT,
ADD COLUMN     "metaStatus" "MetaReviewStatus" NOT NULL DEFAULT 'normal',
ADD COLUMN     "metaVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "metadataScanFailedAt" TIMESTAMP(3),
ADD COLUMN     "takenAtPrecision" "TakenAtPrecision" NOT NULL DEFAULT 'exact',
ADD COLUMN     "takenAtSource" "MetaFieldSource",
ADD COLUMN     "visualHashes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "Moment_spaceId_metaStatus_idx" ON "Moment"("spaceId", "metaStatus");
