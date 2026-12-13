import { Trans, useLingui } from "@lingui/react/macro";
import type { ChangeTicketLink, TicketLinkDirection } from "@rakazo/contracts";
import { Button, Input, OptionSelect, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";

export function TicketLinks({
  ticketId,
  onOpen,
}: {
  ticketId: string;
  onOpen: (id: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState<TicketLinkDirection>("parent");
  const [targetId, setTargetId] = useState<string | null>(null);
  const labels: Record<TicketLinkDirection, string> = {
    parent: t`Parent ticket`,
    child: t`Child ticket`,
    blocks: t`Blocks`,
    blockedBy: t`Blocked by`,
    related: t`Related ticket`,
  };
  const links = useQuery({
    ...queries.tickets.links.queryOptions({ input: { ticketId } }),
    enabled: expanded,
  });
  const candidates = useQuery({
    ...queries.tickets.list.queryOptions({ input: { q: search } }),
    enabled: expanded && editing && Boolean(search),
  });
  const save = useSave({
    save: (input: Omit<ChangeTicketLink, "ticketId">, rpc) =>
      rpc.tickets.changeLink({ ...input, ticketId }),
    stale: [queries.tickets.links.key()],
    failed: t`Could not update ticket links`,
    onSaved: (_result, input) => {
      if (!input.remove) setEditing(false);
    },
  });

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Trans>Ticket relationships</Trans>
      </Button>
      {expanded ? (
        <>
          {links.isPending ? <Spinner /> : null}
          {links.error ? <Notice tone="error">{errorText(links.error)}</Notice> : null}
          {links.data?.map((link) => (
            <div
              key={`${link.direction}:${link.target.id}`}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="text-label text-muted-foreground">{labels[link.direction]}</span>
              <Button type="button" variant="link" onClick={() => onOpen(link.target.id)}>
                <span className="text-muted-foreground">{link.target.ref}</span>
                {link.target.title}
              </Button>
              {link.target.archived ? (
                <span className="text-label text-muted-foreground">
                  <Trans>Archived</Trans>
                </span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                disabled={save.pending}
                onClick={() =>
                  save.run({ direction: link.direction, targetId: link.target.id, remove: true })
                }
              >
                <Trans>Unlink</Trans>
              </Button>
            </div>
          ))}
          {links.data && editing ? (
            <div className="space-y-2">
              <OptionSelect<TicketLinkDirection>
                value={direction}
                aria-label={t`Relationship type`}
                options={[
                  { value: "parent", label: labels.parent },
                  { value: "child", label: labels.child },
                  { value: "blocks", label: labels.blocks },
                  { value: "blockedBy", label: labels.blockedBy },
                  { value: "related", label: labels.related },
                ]}
                onValueChange={setDirection}
              />
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSearch(draft.trim());
                  setTargetId(null);
                }}
              >
                <Input
                  type="search"
                  maxLength={200}
                  aria-label={t`Search tickets`}
                  placeholder={t`Search tickets`}
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                />
                <Button type="submit" variant="secondary">
                  <Trans>Search</Trans>
                </Button>
              </form>
              {candidates.error ? (
                <Notice tone="error">{errorText(candidates.error)}</Notice>
              ) : null}
              {search ? (
                <OptionSelect
                  value={targetId}
                  aria-label={t`Target ticket`}
                  placeholder={t`Choose a ticket`}
                  options={(candidates.data?.tickets ?? [])
                    .filter((ticket) => ticket.id !== ticketId)
                    .slice(0, 50)
                    .map((ticket) => ({
                      value: ticket.id,
                      label: t`${ticket.title} (${ticket.ref})`,
                    }))}
                  onValueChange={setTargetId}
                />
              ) : null}
              <Button
                type="button"
                disabled={!targetId || save.pending}
                onClick={() => targetId && save.run({ direction, targetId })}
              >
                <Trans>Link ticket</Trans>
              </Button>
            </div>
          ) : null}
          {links.data && !editing ? (
            <Button type="button" variant="secondary" onClick={() => setEditing(true)}>
              <Trans>Add relationship</Trans>
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
