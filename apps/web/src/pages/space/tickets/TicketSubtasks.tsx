import { Trans, useLingui } from "@lingui/react/macro";
import type { Ticket } from "@rakazo/contracts";
import { TICKET_TITLE_MAX_LENGTH } from "@rakazo/contracts";
import { isRetryableError } from "@rakazo/core";
import { Button, FormActions, Input, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useTicketStatusLabels } from "./ticket-status";

type OpenTicket = (ticketId: string) => void;
type Child = Pick<Ticket, "id" | "title" | "ref"> & { archived: boolean };

function SubtaskRow({ child, path, onOpen }: { child: Child; path: string[]; onOpen: OpenTicket }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [expanded, setExpanded] = useState(false);
  const statuses = useTicketStatusLabels();
  const ticket = useQuery({
    ...queries.tickets.get.queryOptions({ input: { id: child.id } }),
    enabled: !child.archived,
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
    refetchOnReconnect: "always",
  });
  const space = useBoundSpaceId();
  const row = ticket.data;
  const mismatch = row && (row.id !== child.id || (space && row.spaceId !== space));
  if (!child.archived && (ticket.error || mismatch))
    return (
      <li>
        <Notice tone="error">
          {ticket.error ? errorText(ticket.error) : t`当前空间无法读取子任务。`}
          <Button type="button" size="xs" variant="ghost" onClick={() => void ticket.refetch()}>
            <Trans>重试读取状态</Trans>
          </Button>
        </Notice>
      </li>
    );
  const archived = child.archived || row?.archivedAt;
  const title = child.archived ? child.title : (row?.title ?? child.title);
  return (
    <li>
      <div className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={expanded ? t`收起 ${title} 的子任务` : t`展开 ${title} 的子任务`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-w-0 flex-1 justify-start"
          onClick={() => onOpen(child.id)}
        >
          <span className="shrink-0 text-caption text-muted-foreground">{child.ref}</span>
          <span className="truncate">{title}</span>
        </Button>
        <span className="shrink-0 text-label text-muted-foreground">
          {archived ? (
            t`已归档`
          ) : row ? (
            row.triagePending ? (
              t`待分拣`
            ) : (
              statuses[row.status]
            )
          ) : (
            <Spinner />
          )}
        </span>
      </div>
      {expanded ? (
        <div className="ml-2 border-l pl-2">
          <SubtaskBranch ticketId={child.id} path={path} onOpen={onOpen} />
        </div>
      ) : null}
    </li>
  );
}

function SubtaskBranch({
  ticketId,
  path,
  onOpen,
}: {
  ticketId: string;
  path: string[];
  onOpen: OpenTicket;
}) {
  const queries = useSpaceQueries();
  const [limit, setLimit] = useState(10);
  const links = useQuery({
    ...queries.tickets.links.queryOptions({ input: { ticketId } }),
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
    refetchOnReconnect: "always",
  });
  if (links.isPending) return <Spinner />;
  if (links.error)
    return (
      <Notice tone="error">
        {errorText(links.error)}
        <Button type="button" variant="ghost" size="xs" onClick={() => void links.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  const ancestors = [...path, ticketId];
  const children = links.data.filter(
    ({ direction, target }) => direction === "child" && !ancestors.includes(target.id),
  );
  if (!children.length)
    return path.length ? (
      <p className="py-1 text-label text-muted-foreground">
        <Trans>没有下级子任务</Trans>
      </p>
    ) : null;
  return (
    <>
      <ul className="space-y-1">
        {children.slice(0, limit).map(({ target }) => (
          <SubtaskRow key={target.id} child={target} path={ancestors} onOpen={onOpen} />
        ))}
      </ul>
      {children.length > limit ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => setLimit(limit + 10)}>
          <Trans>显示更多子任务</Trans>
        </Button>
      ) : null}
    </>
  );
}

export function TicketSubtasks({
  ticketId,
  archived,
  onOpen,
  onDirty,
}: {
  ticketId: string;
  archived: boolean;
  onOpen: OpenTicket;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const space = useBoundSpaceId();
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  // Creating a ticket and attaching its parent are separate writes. Keep the receipt on failure.
  const [uncertain, setUncertain] = useState(false);
  const [created, setCreated] = useState<Pick<Ticket, "id" | "ref"> | null>(null);
  function closeEditor() {
    setUncertain(false);
    setTitle("");
    setCreated(null);
    setAdding(false);
    onDirty(false);
  }
  const add = useSave({
    save: async (_input, rpc) => {
      let child = created;
      if (!child) {
        const saved = await rpc.tickets
          .create({ title: title.trim(), assigneeBotId: null })
          .catch((error: unknown) => {
            if (isRetryableError(error)) {
              setUncertain(true);
              void client.invalidateQueries({ queryKey: queries.tickets.list.key() });
            }
            throw error;
          });
        if (saved.id === ticketId || saved.spaceId !== space) {
          setUncertain(true);
          throw new Error(t`无法核实新建任务所在空间，请检查任务列表。`);
        }
        child = { id: saved.id, ref: saved.ref };
        setCreated(child);
        void client.invalidateQueries({ queryKey: queries.tickets.list.key() });
      } else {
        const parent = (await rpc.tickets.links({ ticketId: child.id })).find(
          (link) => link.direction === "parent",
        );
        if (parent?.target.id === ticketId) return;
        if (parent) throw new Error(t`子任务已有其他父任务，请先检查任务关系。`);
      }
      await rpc.tickets.changeLink({ ticketId, direction: "child", targetId: child.id });
    },
    stale: [queries.tickets.links.key(), queries.tickets.timeline.key()],
    onSaved: closeEditor,
  });
  return (
    <section className="space-y-2 border-t pt-3" data-testid="ticket-subtasks">
      <div className="flex items-center justify-between gap-2">
        <SectionHeading>
          <Trans>子任务</Trans>
        </SectionHeading>
        {!archived && !adding ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              add.reset();
              setAdding(true);
            }}
          >
            <Plus />
            <Trans>添加子任务</Trans>
          </Button>
        ) : null}
      </div>
      <SubtaskBranch ticketId={ticketId} path={[]} onOpen={onOpen} />
      {adding ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim() && !archived && !uncertain && !add.pending) add.run();
          }}
        >
          {created ? (
            <p className="text-body">
              <Trans>已创建 {created.ref}，待关联到当前任务。</Trans>
            </p>
          ) : (
            <Input
              aria-label={t`子任务标题`}
              placeholder={t`子任务标题`}
              value={title}
              maxLength={TICKET_TITLE_MAX_LENGTH}
              disabled={add.pending || archived || uncertain}
              onChange={(event) => {
                setTitle(event.target.value);
                onDirty(Boolean(event.target.value.trim()));
              }}
            />
          )}
          {uncertain && !created ? (
            <Notice tone="warning">
              <Trans>创建结果未确认，请先核对任务列表，避免重复创建。</Trans>
            </Notice>
          ) : null}
          {add.error ? <Notice tone="error">{errorText(add.error)}</Notice> : null}
          <FormActions>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={add.pending}
              onClick={closeEditor}
            >
              {created ? <Trans>保留为独立任务</Trans> : <Trans>取消</Trans>}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={!title.trim() || add.pending || archived || uncertain}
            >
              {add.pending ? <Spinner /> : null}
              {created ? <Trans>重试关联</Trans> : <Trans>添加</Trans>}
            </Button>
          </FormActions>
        </form>
      ) : null}
    </section>
  );
}
