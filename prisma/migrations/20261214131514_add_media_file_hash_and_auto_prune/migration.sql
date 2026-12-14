-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "fileHash" TEXT;

-- AlterTable
ALTER TABLE "Moment" ADD COLUMN     "fileHash" TEXT;

-- AlterTable
ALTER TABLE "Space" ADD COLUMN     "autoPruneChatMedia" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Message_spaceId_fileHash_idx" ON "Message"("spaceId", "fileHash");

-- CreateIndex
CREATE INDEX "Moment_spaceId_fileHash_idx" ON "Moment"("spaceId", "fileHash");
