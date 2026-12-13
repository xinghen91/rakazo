-- Allow organization-configured task_link_types (stored as `custom:<linkKey>`) alongside the
-- three built-in ticket link kinds (`parent`, `blocks`, `related`) without altering existing rows.
ALTER TABLE "ticket_links" DROP CONSTRAINT IF EXISTS "ticket_links_kind_check";
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_kind_check"
  CHECK (
    "kind" IN ('parent', 'blocks', 'related')
    OR (length("kind") <= 120 AND "kind" ~ '^custom:[a-z][a-z0-9_]*$')
  );
