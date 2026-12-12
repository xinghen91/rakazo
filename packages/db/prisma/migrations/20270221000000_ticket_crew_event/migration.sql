-- Keep all events accepted by the previous release and allow the crew review it already emits.
BEGIN;
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_check",
  ADD CONSTRAINT "ticket_events_kind_check" CHECK ("kind" IN (
    'created', 'status_changed', 'assignee_changed', 'commented', 'run_started',
    'run_failed', 'run_completed', 'linked', 'unlinked', 'moved', 'summoned', 'crew_evaluated'
  )) NOT VALID;
COMMIT;
ALTER TABLE "ticket_events" VALIDATE CONSTRAINT "ticket_events_kind_check";
