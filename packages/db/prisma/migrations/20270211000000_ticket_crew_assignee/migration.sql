BEGIN;

-- A ticket's executor can be a crew (chat group) as well as a single agent.
-- Assigning a crew wakes its leader, matching how HiFox runs crew-delegated work.
ALTER TABLE "tickets" ADD COLUMN "assigneeGroupId" TEXT
  REFERENCES "chat_groups" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "tickets_assigneeGroupId_idx" ON "tickets" ("assigneeGroupId");
-- Only one executor at a time: a bot, or a crew, never both.
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_single_executor"
  CHECK (NOT ("assigneeBotId" IS NOT NULL AND "assigneeGroupId" IS NOT NULL));

COMMIT;
