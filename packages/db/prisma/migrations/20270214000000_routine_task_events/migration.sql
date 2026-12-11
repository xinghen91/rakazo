BEGIN;

-- A routine that starts when a ticket changes. HiFox matches these across the whole
-- organization; Rakazo spaces are the organization unit here, so it matches per Space.
ALTER TABLE "routines" ADD COLUMN "taskEvents" BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX "routines_task_events_idx"
  ON "routines" ("spaceId") WHERE "taskEvents" AND "active";

COMMIT;
