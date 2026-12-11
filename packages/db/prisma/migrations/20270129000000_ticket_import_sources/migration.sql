ALTER TABLE "tickets" ADD COLUMN "sourceKey" TEXT, ADD COLUMN "sourceRef" TEXT;
CREATE UNIQUE INDEX "tickets_boardId_sourceKey_key" ON "tickets"("boardId", "sourceKey");
