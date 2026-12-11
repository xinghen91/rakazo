import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { Button, OptionSelect, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function TicketConversations({ ticketId, bots }: { ticketId: string; bots: Bot[] }) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const pickerId = useId();
  const [expanded, setExpanded] = useState(false);
  const [archiveId, setArchiveId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const conversations = useQuery({
    ...queries.tickets.conversations.queryOptions({ input: { ticketId } }),
    enabled: expanded,
  });
  const archive = useQuery({
    ...queries.tickets.conversationArchive.queryOptions({
      input: { ticketId, id: archiveId ?? "" },
    }),
    enabled: expanded && archiveId !== null,
  });
  const groups = useQuery({ ...queries.groups.list.queryOptions(), enabled: expanded && editing });
  const update = useSave({
    save: (action: { botId: string } | { groupId: string } | { id: string }, rpc) =>
      "id" in action
        ? rpc.tickets.unlinkConversation({ ticketId, id: action.id })
        : rpc.tickets.linkConversation({ ticketId, ...action }),
    stale: [queries.tickets.conversations.key()],
    failed: t`Could not update linked conversations`,
    onSaved: (_result, action) => {
      if ("id" in action) return;
      setEditing(false);
      setTarget(null);
    },
  });
  const date = new Intl.DateTimeFormat(i18n.locale || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const linked = new Set(
    conversations.data?.flatMap((item) =>
      item.kind === "bot"
        ? [`bot:${item.botId}`]
        : item.kind === "group"
          ? [`group:${item.groupId}`]
          : [],
    ),
  );
  const choices = [
    ...bots.map(({ id, name }) => ({ value: `bot:${id}`, label: name, action: { botId: id } })),
    ...(groups.data ?? []).map(({ id, name }) => ({
      value: `group:${id}`,
      label: name,
      action: { groupId: id },
    })),
  ].filter(({ value }) => !linked.has(value));
  const selected = choices.find((choice) => choice.value === target);
  const error = conversations.error ?? archive.error ?? (editing ? groups.error : null);

  return (
    <div className="space-y-2">
      <Button variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Trans>Ticket conversations</Trans>
      </Button>
      {expanded ? (
        <>
          {conversations.isPending || (archiveId && archive.isPending) ? <Spinner /> : null}
          {error ? <Notice tone="error">{errorText(error)}</Notice> : null}
          {conversations.data?.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-2">
              {item.kind === "imported" ? (
                <>
                  <Button
                    variant="link"
                    aria-expanded={archiveId === item.id}
                    onClick={() => setArchiveId(archiveId === item.id ? null : item.id)}
                  >
                    {item.title}
                  </Button>
                  <span className="text-label text-muted-foreground">
                    <Trans>Imported history</Trans>
                  </span>
                </>
              ) : (
                <>
                  <Link
                    to={
                      item.kind === "bot"
                        ? `/app/${encodeURIComponent(item.botId)}`
                        : `/app/g/${encodeURIComponent(item.groupId)}`
                    }
                    className="px-2 text-body text-foreground underline underline-offset-2"
                  >
                    {item.title}
                  </Link>
                  <Button
                    variant="ghost"
                    disabled={update.pending}
                    onClick={() => update.run({ id: item.id })}
                  >
                    <Trans>Unlink</Trans>
                  </Button>
                </>
              )}
            </div>
          ))}
          {archiveId && archive.data ? (
            <ol className="max-h-80 space-y-4 overflow-y-auto rounded-md border px-3 py-3">
              {archive.data.messages.map(({ at, role, text, attachmentNames }, index) => (
                <li key={`${at}:${index}`} className="space-y-1 text-body">
                  <div className="flex flex-wrap justify-between gap-2 text-label text-muted-foreground">
                    <span>{role === "assistant" ? t`Agent` : t`User`}</span>
                    <time dateTime={at}>{date.format(new Date(at))}</time>
                  </div>
                  <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
                  {attachmentNames?.length ? (
                    <div className="text-label text-muted-foreground">
                      <Trans>Attachments</Trans>
                      <ul>
                        {attachmentNames.map((name, index) => (
                          <li key={`${index}-${name}`}>{name}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {conversations.data ? (
            editing ? (
              <div className="flex flex-wrap items-center gap-2">
                <OptionSelect
                  id={pickerId}
                  aria-label={t`Choose a conversation`}
                  placeholder={t`Choose a conversation`}
                  value={target}
                  onValueChange={setTarget}
                  options={choices}
                  disabled={update.pending}
                />
                <Button
                  disabled={!selected || update.pending}
                  onClick={() => selected && update.run(selected.action)}
                >
                  <Trans>Link conversation</Trans>
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setEditing(false);
                    setTarget(null);
                  }}
                >
                  <Trans>Cancel</Trans>
                </Button>
              </div>
            ) : (
              <Button
                variant="secondary"
                disabled={update.pending}
                onClick={() => setEditing(true)}
              >
                <Trans>Link conversation</Trans>
              </Button>
            )
          ) : null}
        </>
      ) : null}
    </div>
  );
}
