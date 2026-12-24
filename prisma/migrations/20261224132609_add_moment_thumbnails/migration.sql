-- AlterTable
ALTER TABLE "Moment" ADD COLUMN     "thumbAttemptedAt" TIMESTAMP(3),
ADD COLUMN     "thumbSize" INTEGER,
ADD COLUMN     "thumbUrl" TEXT;
