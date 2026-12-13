import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { Button, OptionSelect, SectionHeading, Spinner, Textarea, toast } from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorCode, errorText } from "../../../lib/query/user-error";
import type { TicketCrew } from "../crews/ticket-crew-option";
import { ticketCrewOption } from "../crews/ticket-crew-option";

/**
 * Ask an agent or a crew to look at this ticket now. As in HiFox, the run starts in the
 * ticket's own conversation, and the ticket's owner and assignee stay as they were.
 */
export function TicketSummon({
  ticketId,
  bots,
  groups,
  spaceId,
  onDirty,
}: {
  ticketId: string;
  bots: Pick<Bot, "id" | "spaceId" | "name" | "archivedAt">[];
  groups: TicketCrew[];
  spaceId: string;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const pickerId = useId();
  const [target, setTarget] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState(false);
  const choices = [
    ...bots
      .filter((bot) => bot.spaceId === spaceId && !bot.archivedAt)
      .map(({ id, name }) => ({
        value: `bot:${id}`,
        label: name,
        disabled: false,
        executor: { botId: id },
      })),
    ...groups
      .filter((group) => group.spaceId === spaceId && !group.archivedAt)
      .map((group) => {
        const option = ticketCrewOption(group);
        return {
          ...option,
          value: JSON.stringify(["group", group.id, group.leaderBotId]),
          label: t`${option.label} (crew)`,
          executor: { groupId: group.id, expectedLeaderBotId: group.leaderBotId ?? undefined },
        };
      }),
  ];
  const summon = useSave({
    save: (input: { botId: string } | { groupId: string }, rpc) =>
      rpc.tickets.summon({ ticketId, ...input, message: message.trim() || undefined }),
    stale: [queries.tickets.timeline.key(), queries.tickets.conversations.key()],
    onFailed: (error, input) => {
      if ("groupId" in input && errorCode(error) === "CONFLICT") {
        setTarget(null);
        void queryClient.invalidateQueries({ queryKey: queries.groups.list.key() });
      }
    },
    onSaved: () => {
      setMessage("");
      setTarget(null);
      onDirty(false);
      setExpanded(false);
      toast.success(t`已召唤，可在任务动态中查看记录。`);
    },
  });

  const selected = choices.find((choice) => choice.value === target && !choice.disabled);
  if (target && !selected) setTarget(null);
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
            value={selected?.value ?? null}
            onValueChange={(value) => {
              summon.reset();
              setTarget(value);
            }}
            disabled={summon.pending}
            options={choices}
          />
          <Textarea
            id={`${pickerId}-message`}
            aria-label={t`What to ask`}
            value={message}
            onChange={(event) => {
              summon.reset();
              setMessage(event.target.value);
              onDirty(Boolean(event.target.value.trim()));
            }}
            placeholder={t`What should it look at on this ticket?`}
            maxLength={4_000}
            rows={2}
            disabled={summon.pending}
          />
          {summon.error ? (
            <Notice tone="error">{errorText(summon.error, t`Could not summon an agent`)}</Notice>
          ) : null}
          <div className="flex justify-end gap-2">
            {summon.pending ? <Spinner /> : null}
            <Button
              size="sm"
              disabled={summon.pending || !selected}
              onClick={() => selected && summon.run(selected.executor)}
            >
              <Trans>Start</Trans>
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
