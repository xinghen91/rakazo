-- History and the contiguous change ledger advance independently. Pre-existing
-- cursors start with one catch-up pass, including spaces with only live writes.
ALTER TABLE learning_cursors
  ADD COLUMN "historyThrough" timestamp(3),
  ADD COLUMN "historyAt" timestamp(3),
  ADD COLUMN "historyObjectId" text,
  ADD COLUMN "historyCompletedAt" timestamp(3),
  ADD COLUMN "historyScope" text,
  ADD COLUMN "historyGeneration" bigint NOT NULL DEFAULT 0,
  ADD COLUMN "historyRetryAt" timestamp(3),
  ADD COLUMN "historyFailures" integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT learning_history_position CHECK (
    ("historyAt" IS NULL) = ("historyObjectId" IS NULL)
    AND ("historyAt" IS NULL OR ("historyThrough" IS NOT NULL AND "historyAt" <= "historyThrough"))
    AND ("historyCompletedAt" IS NULL OR ("historyThrough" IS NOT NULL AND "historyAt" IS NULL))
  ),
  ADD CONSTRAINT learning_history_counters CHECK ("historyGeneration" >= 0 AND "historyFailures" >= 0);
