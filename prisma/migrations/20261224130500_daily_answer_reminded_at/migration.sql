-- AlterTable
ALTER TABLE "DailyAnswer" ADD COLUMN     "remindedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "DailyAnswer_remindedAt_createdAt_idx" ON "DailyAnswer"("remindedAt", "createdAt");
