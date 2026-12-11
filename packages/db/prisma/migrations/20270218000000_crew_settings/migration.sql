BEGIN;

-- A crew's own configuration, as HiFox's crew settings panel exposes it.
ALTER TABLE "chat_groups" ADD COLUMN "description" TEXT NOT NULL DEFAULT '';
ALTER TABLE "chat_groups" ADD COLUMN "instructions" TEXT NOT NULL DEFAULT '';
ALTER TABLE "chat_groups" ADD COLUMN "sharedTaskDirectory" BOOLEAN NOT NULL DEFAULT true;

COMMIT;
