BEGIN;

ALTER TABLE "tickets"
    ADD COLUMN "triagePending" BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN "triageSnoozedUntil" TIMESTAMP(3);
CREATE INDEX "tickets_boardId_triagePending_triageSnoozedUntil_idx"
    ON "tickets" ("boardId", "triagePending", "triageSnoozedUntil");

COMMIT;
