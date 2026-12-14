import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { TicketConversationSummary } from "@rakazo/contracts";
import type { ComposerMention } from "@rakazo/core";
import { CHAT_MOVED_ERROR_CODE, THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import {
  ClientError,
  canRetryRun,
  createRefreshCoalescer,
  followStream,
  isBackgroundRunTrigger,
  isRunWorking,
  needsThreadSnapshotAfterEvent,
  newClientId,
  selectableMessageText,
  userVisibleMessages,
} from "@rakazo/core";
import { runStatusLabel } from "@rakazo/i18n/activity";
import { Button, FormActions, Spinner } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { MentionTextarea } from "../../../components/MentionTextarea";
import { Notice } from "../../../components/Notice";
import { formatRelativeTime } from "../../../lib/locale/relative-time";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";

type Conversation = Exclude<TicketConversationSummary, { kind: "imported" }>;
type Draft = {
  text: string;
  clientNonce: string;
  expectedThreadId: string;
  mentions: ComposerMention[];
};

export function TicketInlineChatPane({
  ticketId,
  onRecheck,
  item,
  open,
  spaceId,
  onDirty,
}: {
  ticketId: string;
  onRecheck: () => Promise<TicketConversationSummary[]>;
  item: Conversation;
  open: boolean;
  spaceId: string;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const userId = useQueryUserId();
  const botId = item.kind === "bot" ? item.botId : undefined;
  const groupId = item.kind === "group" ? item.groupId : undefined;
  const botsQuery = useQuery({
    ...queries.bots.list.queryOptions(),
    enabled: open,
  });
  const groupsQuery = useQuery({
    ...queries.groups.list.queryOptions(),
    enabled: open && item.kind === "group",
  });
  const membersQuery = useQuery({
    ...queries.spaces.members.list.queryOptions({ input: { spaceId } }),
    enabled: open,
  });
  const groupBots = useMemo(
    () =>
      (groupsQuery.data ?? []).find((group) => group.id === groupId)?.members.map((member) => ({
        id: member.botId,
        name: member.name,
        color: member.color,
        avatarSet: member.avatarSet,
      })) ?? [],
    [groupId, groupsQuery.data],
  );
  const spacePeople = useMemo(
    () =>
      (membersQuery.data?.members ?? []).map((member) => ({
        id: member.userId,
        name: member.name,
        email: member.email,
      })),
    [membersQuery.data],
  );
  // A crew chat names only that crew's agents, per the crew page rule.
  const groupPeople = useMemo(() => [] as typeof spacePeople, []);
  const target = useMemo(() => (botId ? { botId } : { groupId }), [botId, groupId]);
  const options = queries.threads.get.queryOptions({ input: target });
  function stillLinked(links: TicketConversationSummary[]) {
    return links.some(
      (link) =>
        link.id === item.id &&
        ((link.kind === "bot" && link.botId === botId) ||
          (link.kind === "group" && link.groupId === groupId)),
    );
  }
  async function checkLink(rpc: RpcClient) {
    if (!stillLinked(await rpc.tickets.conversations({ ticketId })))
      throw new ClientError("FORBIDDEN", t`此会话已取消关联或不可访问。`);
  }
  const thread = useQuery({
    ...options,
    enabled: open,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const snapshot = thread.data;
  const threadId = snapshot?.threadId;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pickedMentions, setPickedMentions] = useState<ComposerMention[]>([]);
  const [refused, setRefused] = useState(false);
  const [reconnect, setReconnect] = useState(0);
  const [verifiedThread, setVerifiedThread] = useState<string>();
  useEffect(() => {
    if (!open) setVerifiedThread(undefined);
    else if (thread.isFetchedAfterMount && !thread.isFetching && thread.isSuccess)
      setVerifiedThread(threadId);
  }, [open, thread.isFetchedAfterMount, thread.isFetching, thread.isSuccess, threadId]);
  const wrongTarget =
    snapshot &&
    (snapshot.spaceId !== spaceId ||
      snapshot.messages.some((message) => message.threadId !== threadId) ||
      snapshot.botId !== botId ||
      snapshot.groupId !== groupId ||
      (draft && draft.expectedThreadId !== threadId));

  const send = useSave({
    save: async (message: Draft, rpc) => {
      await checkLink(rpc);
      const { mentions, ...fields } = message;
      return rpc.threads.send({
        ...target,
        ...fields,
        mentions: mentions.flatMap((mention) =>
          mention.kind === "bot" || mention.kind === "member"
            ? [{ kind: mention.kind, id: mention.id }]
            : [],
        ),
      });
    },
    stale: [options.queryKey],
    onSaved: () => {
      setDraft(null);
      setPickedMentions([]);
      onDirty(false);
    },
  });
  const retry = useSave({
    save: async (runId: string, rpc) => {
      await checkLink(rpc);
      return rpc.threads.retry({ ...target, runId });
    },
    stale: [options.queryKey],
  });
  const blocked = [send.error, retry.error].find((error) => {
    const code = errorCode(error);
    return (
      code === CHAT_MOVED_ERROR_CODE ||
      code === "FORBIDDEN" ||
      code === "NOT_FOUND" ||
      code === "UNAUTHORIZED"
    );
  });
  const live =
    open &&
    verifiedThread === threadId &&
    thread.isFetchedAfterMount &&
    !thread.error &&
    !blocked &&
    !wrongTarget;
  useEffect(() => {
    if (!live || !threadId) return;
    const queryKey = queries.threads.get.queryKey({ input: target });
    let cursor = client.getQueryData(queryKey)?.cursor ?? -1;
    const refresh = createRefreshCoalescer(() =>
      client.invalidateQueries({ queryKey, exact: true }),
    );
    let connected = false;
    const stop = followStream(
      async (signal) => {
        const stream = await queries.threads.subscribe.call({ ...target, cursor }, { signal });
        if (!signal.aborted) {
          setRefused(false);
          if (connected) void refresh.invalidate();
          connected = true;
        }
        return stream;
      },
      (frame) => {
        if (
          frame.type === "heartbeat" ||
          frame.threadId !== threadId ||
          frame.spaceId !== spaceId ||
          frame.seq <= cursor
        )
          return;
        cursor = frame.seq;
        if (
          frame.type === "thread.cleared" ||
          frame.type === "thread.message.created" ||
          frame.type === "thread.message.updated" ||
          frame.type === "run.started" ||
          needsThreadSnapshotAfterEvent(frame)
        )
          void refresh.invalidate();
      },
      () => setRefused(true),
    );
    return () => {
      stop();
      refresh.dispose();
    };
  }, [client, queries, live, spaceId, threadId, target, reconnect]);

  const run = snapshot?.run;
  const log = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);
  const lastMessageId = snapshot?.messages.at(-1)?.id;
  useEffect(() => {
    if (open && log.current && atEnd.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, lastMessageId]);
  if (!open) return null;
  if (thread.error || wrongTarget || blocked)
    return (
      <Notice tone="error">
        {thread.error
          ? errorText(thread.error)
          : blocked
            ? errorText(blocked, t`无法核实会话权限，请重新读取。`)
            : t`会话已变更，请重新关联后再回复。`}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={thread.isFetching}
          onClick={async () => {
            if (!stillLinked(await onRecheck())) return;
            const refreshed = await thread.refetch();
            if (!refreshed.isSuccess) return;
            send.reset();
            retry.reset();
          }}
        >
          <Trans>重新读取</Trans>
        </Button>
        {draft ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={send.pending}
            onClick={() => {
              setDraft(null);
              onDirty(false);
            }}
          >
            <Trans>放弃草稿</Trans>
          </Button>
        ) : null}
      </Notice>
    );
  if (!snapshot || !live) return <Spinner />;
  const runs = (snapshot.activeRuns?.length ? snapshot.activeRuns : run ? [run] : []).filter(
    (current) => current.threadId === threadId,
  );
  const messages = userVisibleMessages(snapshot.messages, {
    backgroundRunIds: runs
      .filter(({ trigger }) => isBackgroundRunTrigger(trigger))
      .map(({ id }) => id),
  });
  const name = (id?: string) =>
    botId
      ? item.title
      : (snapshot.members?.find((member) => member.botId === id)?.name ?? t`Agent`);
  const pending = send.pending || retry.pending;
  return (
    <div
      className="w-full min-w-0 space-y-2 rounded-lg border p-3"
      data-testid="ticket-inline-chat"
    >
      {refused ? (
        <Notice tone="warning">
          <Trans>实时更新已断开。</Trans>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              void thread.refetch();
              setReconnect((value) => value + 1);
            }}
          >
            <Trans>重新连接</Trans>
          </Button>
        </Notice>
      ) : null}
      {messages.length ? (
        <ol
          ref={log}
          aria-label={t`${item.title} 的消息`}
          className="max-h-72 space-y-3 overflow-y-auto overscroll-contain pr-1"
          onScroll={({ currentTarget: el }) => {
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          }}
        >
          {messages.map((message) => {
            const text = selectableMessageText(message);
            return (
              <li key={message.id} className="min-w-0 space-y-1 wrap-anywhere text-body">
                <div className="flex items-center justify-between gap-2 text-label text-muted-foreground">
                  <span className="truncate font-medium">
                    {message.role === "bot"
                      ? name(message.botId)
                      : message.role === "system"
                        ? t`System`
                        : (message.author?.name ?? t`User`)}
                  </span>
                  <time className="shrink-0" dateTime={message.createdAt}>
                    {formatRelativeTime(message.createdAt)}
                  </time>
                </div>
                {text ? (
                  <ChatMarkdown>{text}</ChatMarkdown>
                ) : (
                  <span className="text-muted-foreground">
                    <Trans>请在完整会话中查看此消息</Trans>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="text-label text-muted-foreground">
          <Trans>暂无消息</Trans>
        </p>
      )}
      {runs.map((current) => (
        <div
          key={current.id}
          role="status"
          className="flex flex-wrap items-center gap-2 text-label text-muted-foreground"
        >
          {isRunWorking(current.status) ? <Spinner /> : null}
          <span>{name(current.botId)}</span>
          <span>{runStatusLabel(current.status)}</span>
          {current.status === "failed" && current.error ? errorText(current.error) : null}
          {canRetryRun(current, userId) ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={pending}
              onClick={() => {
                send.reset();
                retry.run(current.id);
              }}
            >
              <Trans>重试回复</Trans>
            </Button>
          ) : null}
        </div>
      ))}
      {retry.error || send.error ? (
        <Notice tone="error">{errorText(retry.error ?? send.error)}</Notice>
      ) : null}
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft?.text.trim() && !pending) {
            atEnd.current = true;
            retry.reset();
            send.run(draft);
          }
        }}
      >
        <MentionTextarea
          value={draft?.text ?? ""}
          onChange={(value) => {
            send.reset();
            setDraft(
              value
                ? {
                    text: value,
                    clientNonce: newClientId(),
                    expectedThreadId: snapshot.threadId,
                    mentions: pickedMentions,
                  }
                : null,
            );
            onDirty(Boolean(value));
          }}
          onMentionsChange={(mentions) => {
            setPickedMentions(mentions);
            if (draft) {
              setDraft({ ...draft, text: draft.text, mentions });
            }
          }}
          bots={item.kind === "group" ? groupBots : (botsQuery.data ?? [])}
          members={item.kind === "group" ? groupPeople : spacePeople}
          placeholder={t`回复 ${item.title}，@成员指派任务`}
          disabled={pending}
          maxLength={THREAD_MESSAGE_TEXT_MAX_LENGTH}
          textareaClassName="min-h-20"
        />
        <FormActions>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={pending || !draft?.text.trim()}
          >
            {send.pending ? <Spinner /> : null}
            {send.error ? <Trans>重试发送</Trans> : <Trans>发送</Trans>}
          </Button>
        </FormActions>
      </form>
    </div>
  );
}
