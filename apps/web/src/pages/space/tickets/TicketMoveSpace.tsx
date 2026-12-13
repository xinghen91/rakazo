import { Trans, useLingui } from "@lingui/react/macro";
import type { Ticket } from "@rakazo/contracts";
import { Button, OptionSelect, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";

const KEEP_HERE = "";

/**
 * Move a ticket to another space in the organization. The ticket keeps its title, status and
 * priority, and takes a new number in the destination space. Its old reference stays on it.
 */
export function TicketMoveSpace({ ticket, onMoved }: { ticket: Ticket; onMoved: () => void }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [target, setTarget] = useState<string>(KEEP_HERE);
  const spaces = useQuery(queries.spaces.list.queryOptions());
  const move = useSave({
    save: (targetSpaceId: string, rpc) =>
      rpc.tickets.moveSpace({ ticketId: ticket.id, targetSpaceId }),
    stale: [queries.tickets.list.key(), queries.boards.plans.key()],
    failed: t`Could not move the ticket`,
    onSaved: () => onMoved(),
  });
  const options = (spaces.data?.spaces ?? [])
    .filter((space) => space.id !== ticket.spaceId)
    .map((space) => ({ value: space.id, label: space.name }));

  if (!options.length) return null;
  return (
    <div className="space-y-2 border-t pt-3" data-testid="ticket-move-space">
      <div className="flex items-center justify-between gap-2">
        <SectionHeading>
          <Trans>Move to another space</Trans>
        </SectionHeading>
        <span className="text-label text-muted-foreground">
          <Trans>It takes a new number there</Trans>
        </span>
      </div>
      <div className="flex items-center gap-2">
        <OptionSelect
          aria-label={t`Destination space`}
          className="min-w-0 flex-1"
          value={target}
          placeholder={t`Choose a space`}
          onValueChange={setTarget}
          disabled={move.pending}
          options={options}
        />
        {move.pending ? <Spinner /> : null}
        <Button
          size="sm"
          disabled={move.pending || target === KEEP_HERE}
          onClick={() => move.run(target)}
        >
          <Trans>Move</Trans>
        </Button>
      </div>
      {move.error ? <Notice tone="error">{errorText(move.error)}</Notice> : null}
    </div>
  );
}
