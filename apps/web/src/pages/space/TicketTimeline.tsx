import { Trans, useLingui } from "@lingui/react/macro";
import type { TicketEvent } from "@rakazo/contracts";
import { Button, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../components/Notice";
import { useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function TicketTimeline({ ticketId }: { ticketId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [expanded, setExpanded] = useState(false);
  const events = useQuery({
    ...queries.tickets.timeline.queryOptions({ input: { ticketId } }),
    enabled: expanded,
  });
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Trans>Activity</Trans>
      </Button>
      {expanded ? (
        <ol className="space-y-2 border-l pl-3">
          {events.isPending ? <Spinner /> : null}
          {events.error ? <Notice tone="error">{errorText(events.error)}</Notice> : null}
          {events.data?.map((event) => (
            <TimelineRow key={event.id} event={event} />
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function TimelineRow({ event }: { event: TicketEvent }) {
  const { t } = useLingui();
  const meta = event.metadata as Record<string, string | null>;
  let text: string;
  switch (event.kind) {
    case "created":
      text = t`Created the ticket`;
      break;
    case "status_changed":
      text = t`Moved from ${String(meta.fromStatus ?? "")} to ${String(meta.toStatus ?? "")}`;
      break;
    case "assignee_changed":
      text = t`Changed the assignee`;
      break;
    case "commented":
      text = t`Commented`;
      break;
    case "run_started":
      text = t`Started a run`;
      break;
    case "run_failed":
      text = t`Reported a failed run`;
      break;
    case "run_completed":
      text = t`Completed a run`;
      break;
    case "linked":
      text = t`Linked another ticket`;
      break;
    case "unlinked":
      text = t`Removed a ticket link`;
      break;
    case "moved":
      text = t`Moved the ticket`;
      break;
    case "summoned":
      text = t`Brought another agent into the ticket`;
      break;
    case "crew_evaluated": {
      const rating = String(meta.rating ?? "");
      const stars = "★★★★★".slice(0, Number(rating) || 0);
      text = t`Rated ${stars} ${String(meta.memberName ?? "")} ${String(meta.note ?? "")}`;
      break;
    }
  }
  return (
    <li className="text-body">
      <span className="text-muted-foreground">
        {event.actorName ?? t`System`} {text} {new Date(event.createdAt).toLocaleString()}
      </span>
    </li>
  );
}
