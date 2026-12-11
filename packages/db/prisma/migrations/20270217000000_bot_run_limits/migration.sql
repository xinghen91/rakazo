BEGIN;

-- HiFox-style run limits on an Agent: how many of its tasks and chats may run
-- at once, how long one run may take, and how long a queued run waits.
ALTER TABLE "bots" ADD COLUMN "maxTaskConcurrency" INTEGER NOT NULL DEFAULT 50;
ALTER TABLE "bots" ADD COLUMN "maxChatConcurrency" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "bots" ADD COLUMN "maxRunMinutes" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "bots" ADD COLUMN "queueTimeoutHours" INTEGER NOT NULL DEFAULT 24;

COMMIT;
