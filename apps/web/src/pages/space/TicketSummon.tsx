import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, Group } from "@rakazo/contracts";
import { Button, OptionSelect, SectionHeading, Spinner, Textarea } from "@rakazo/ui-web";
import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

const SUMMON_NONE = "";

/**
 * Ask an agent or a crew to look at this ticket now. As in Rakazo, the run starts in the
 * ticket's own conversation, and the ticket's owner and assignee stay as they were.
 */
export function TicketSummon({
  ticketId,
  bots,
  groups,
}: {
  ticketId: string;
  bots: Bot[];
  groups: Group[];
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const pickerId = useId();
  const [target, setTarget] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState(false);
  const choices = [
    ...bots.map(({ id, name }) => ({ value: `bot:${id}`, label: name })),
    ...groups.map(({ id, name }) => ({ value: `group:${id}`, label: t`${name} (crew)` })),
  ];
  const summon = useSave({
    save: (input: { botId: string } | { groupId: string }, rpc) =>
      rpc.tickets.summon({ ticketId, ...input, message: message.trim() || undefined }),
    stale: [queries.tickets.timeline.key()],
    failed: t`Could not summon an agent`,
    onSaved: (result) => {
      setMessage("");
      setExpanded(false);
      navigate(`/app/${encodeURIComponent(result.botId)}`);
    },
  });

  const selected = choices.some((choice) => choice.value === target) ? target : SUMMON_NONE;
  const parsed = target ? target.split(":") : null;
  const executor =
    parsed?.[0] === "bot" && parsed[1]
      ? { botId: parsed[1] }
      : parsed?.[0] === "group" && parsed[1]
        ? { groupId: parsed[1] }
        : null;

  return (
    <section className="space-y-3 border-t pt-3" data-testid="ticket-summon">
      <div className="flex items-center justify-between gap-2">
        <SectionHeading>
          <Trans>Summon an agent</Trans>
        </SectionHeading>
        <Button variant="outline" size="xs" onClick={() => setExpanded((value) => !value)}>
          {expanded ? <Trans>Hide</Trans> : <Trans>Summon</Trans>}
        </Button>
      </div>
      {expanded ? (
        <div className="space-y-2.5">
          <OptionSelect
            aria-label={t`Who to ask`}
            placeholder={t`Choose an agent or crew`}
            value={selected}
            onValueChange={setTarget}
            disabled={summon.pending}
            options={choices}
          />
          <Textarea
            id={`${pickerId}-message`}
            aria-label={t`What to ask`}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={t`What should it look at on this ticket?`}
            maxLength={4_000}
            rows={2}
            disabled={summon.pending}
          />
          {summon.error ? <Notice tone="error">{errorText(summon.error)}</Notice> : null}
          <div className="flex justify-end gap-2">
            {summon.pending ? <Spinner /> : null}
            <Button
              size="sm"
              disabled={summon.pending || !executor}
              onClick={() => executor && summon.run(executor)}
            >
              <Trans>Start</Trans>
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
