import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { Button, OptionSelect, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { MarkdownContent } from "../../../components/MarkdownContent";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { TicketInlineChatPane } from "./TicketInlineChatPane";

export function TicketConversations({
  ticketId,
  bots,
  spaceId,
  onDirty,
}: {
  ticketId: string;
  bots: Bot[];
  spaceId: string;
  onDirty: (dirty: boolean) => void;
}) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const pickerId = useId();
  const [expanded, setExpanded] = useState(false);
  const [archiveId, setArchiveId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState(new Set<string>());
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const conversations = useQuery({
    ...queries.tickets.conversations.queryOptions({ input: { ticketId } }),
    enabled: expanded,
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    if (!expanded) setChecked(false);
    else if (conversations.isSuccess && !conversations.isFetching) setChecked(true);
  }, [expanded, conversations.isSuccess, conversations.isFetching]);
  const ready = checked && conversations.isSuccess;
  const dirty = Boolean(conversations.data?.some(({ id }) => drafts.has(id)));
  useEffect(() => {
    if (!conversations.isSuccess) return;
    const visible = new Set(conversations.data.map((item) => item.id));
    if (openId && !visible.has(openId)) setOpenId(null);
    if (archiveId && !visible.has(archiveId)) setArchiveId(null);
    if (drafts.size && ![...drafts].every((id) => visible.has(id)))
      setDrafts(new Set([...drafts].filter((id) => visible.has(id))));
  }, [conversations.isSuccess, conversations.data, openId, archiveId, drafts]);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const hasArchive =
    ready && conversations.data.some((item) => item.kind === "imported" && item.id === archiveId);
  const archive = useQuery({
    ...queries.tickets.conversationArchive.queryOptions({
      input: { ticketId, id: archiveId ?? "" },
    }),
    enabled: expanded && hasArchive,
    staleTime: 0,
    refetchOnWindowFocus: "always",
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
    ...bots
      .filter((bot) => bot.spaceId === spaceId && !bot.archivedAt)
      .map(({ id, name }) => ({ value: `bot:${id}`, label: name, action: { botId: id } })),
    ...(groups.isSuccess ? groups.data : [])
      .filter((group) => group.spaceId === spaceId && !group.archivedAt)
      .map(({ id, name }) => ({
        value: `group:${id}`,
        label: name,
        action: { groupId: id },
      })),
  ].filter(({ value }) => !linked.has(value));
  const selected = choices.find((choice) => choice.value === target);
  const wrongArchive = hasArchive && archive.isSuccess && archive.data.id !== archiveId;
  const failed = conversations.error
    ? conversations
    : hasArchive && (archive.error || wrongArchive)
      ? archive
      : editing && groups.error
        ? groups
        : null;

  return (
    <div className="space-y-2" data-testid="ticket-conversations">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <ChevronDown /> : <ChevronRight />}
        <Trans>Ticket conversations</Trans>
      </Button>
      {expanded || dirty ? (
        <div hidden={!expanded} className="space-y-2">
          {(!checked && !conversations.error) || (hasArchive && archive.isPending) ? (
            <Spinner />
          ) : null}
          {failed ? (
            <Notice tone="error">
              {errorText(failed.error, t`无法核实会话，请重新读取。`)}{" "}
              <Button type="button" variant="text" onClick={() => void failed.refetch()}>
                <Trans>重试</Trans>
              </Button>
            </Notice>
          ) : null}
          {ready && !conversations.data.length && !editing ? (
            <p className="text-label text-muted-foreground">
              <Trans>暂无关联会话</Trans>
            </p>
          ) : null}
          {conversations.data?.map((item) => (
            <div hidden={!ready} key={item.id} className="flex flex-wrap items-center gap-2">
              {item.kind === "imported" ? (
                <>
                  <Button
                    variant="link"
                    aria-expanded={archiveId === item.id}
                    onClick={() => {
                      setOpenId(null);
                      setArchiveId(archiveId === item.id ? null : item.id);
                    }}
                  >
                    {item.title}
                  </Button>
                  <span className="text-label text-muted-foreground">
                    <Trans>Imported history</Trans>
                  </span>
                </>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-w-0 flex-1 justify-start"
                    aria-expanded={openId === item.id}
                    disabled={update.pending || Boolean(conversations.error)}
                    onClick={() => {
                      setArchiveId(null);
                      setOpenId(openId === item.id ? null : item.id);
                    }}
                  >
                    {openId === item.id ? <ChevronDown /> : <ChevronRight />}
                    <span className="truncate">{item.title}</span>
                  </Button>
                  <Link
                    to={
                      item.kind === "bot"
                        ? `/app/${encodeURIComponent(item.botId)}`
                        : `/app/g/${encodeURIComponent(item.groupId)}`
                    }
                    aria-label={t`打开 ${item.title} 的完整会话`}
                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ExternalLink className="size-4" />
                  </Link>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={update.pending || !conversations.isSuccess || drafts.has(item.id)}
                    onClick={() => update.run({ id: item.id })}
                  >
                    <Trans>Unlink</Trans>
                  </Button>
                  {openId === item.id || drafts.has(item.id) ? (
                    <TicketInlineChatPane
                      onRecheck={async () => {
                        const result = await conversations.refetch();
                        return result.isSuccess ? result.data : [];
                      }}
                      ticketId={ticketId}
                      item={item}
                      spaceId={spaceId}
                      open={expanded && ready && openId === item.id && !update.pending}
                      onDirty={(hasDraft) =>
                        setDrafts((previous) => {
                          const next = new Set(previous);
                          if (hasDraft) next.add(item.id);
                          else next.delete(item.id);
                          return next;
                        })
                      }
                    />
                  ) : null}
                </>
              )}
            </div>
          ))}
          {hasArchive &&
          archive.isSuccess &&
          archive.data.id === archiveId &&
          !archive.isFetching ? (
            <ol className="max-h-80 space-y-4 overflow-y-auto rounded-md border px-3 py-3">
              {archive.data.messages.map(({ at, role, text, attachmentNames }, index) => (
                <li key={`${at}:${index}`} className="space-y-1 text-body">
                  <div className="flex flex-wrap justify-between gap-2 text-label text-muted-foreground">
                    <span>{role === "assistant" ? t`Agent` : t`User`}</span>
                    <time dateTime={at}>{date.format(new Date(at))}</time>
                  </div>
                  <MarkdownContent text={text} className="text-body" />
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
          {ready ? (
            editing ? (
              <div className="flex flex-wrap items-center gap-2">
                <OptionSelect
                  id={pickerId}
                  aria-label={t`Choose a conversation`}
                  placeholder={t`Choose a conversation`}
                  value={selected?.value ?? null}
                  onValueChange={setTarget}
                  options={choices}
                  disabled={update.pending}
                />
                <Button
                  disabled={!selected || update.pending || conversations.isFetching}
                  onClick={() => selected && update.run(selected.action)}
                >
                  <Trans>Link conversation</Trans>
                </Button>
                <Button
                  variant="ghost"
                  disabled={update.pending}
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
        </div>
      ) : null}
    </div>
  );
}
