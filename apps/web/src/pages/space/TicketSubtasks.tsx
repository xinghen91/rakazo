import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Input, Spinner } from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, Plus } from "lucide-react";
import { useState } from "react";
import { Notice } from "../../components/Notice";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

export function TicketSubtasks({ ticketId }: { ticketId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");

  const subtasksQuery = useQuery({
    queryKey: ["workspace", "ticket-subtasks", ticketId],
    queryFn: () => rpc.tickets.list({ parentTicketId: ticketId }),
  });

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["workspace", "ticket-subtasks", ticketId] }),
      queryClient.invalidateQueries({ queryKey: queries.tickets.list.key() }),
    ]);
  };

  const createSubtask = useMutation({
    mutationFn: (title: string) =>
      rpc.tickets.create({
        title,
        parentTicketId: ticketId,
        status: "todo",
        priority: "normal",
      }),
    onSuccess: async () => {
      setDraft("");
      await invalidate();
    },
  });

  const toggleSubtask = useMutation({
    mutationFn: (input: { id: string; done: boolean }) =>
      rpc.tickets.update({
        id: input.id,
        status: input.done ? "done" : "todo",
      }),
    onSuccess: invalidate,
  });

  const items = subtasksQuery.data?.tickets ?? [];
  const completed = items.filter((item) => item.status === "done").length;
  const pct = items.length > 0 ? Math.round((completed / items.length) * 100) : 0;

  function addItem() {
    const title = draft.trim();
    if (!title || createSubtask.isPending) return;
    createSubtask.mutate(title);
  }

  return (
    <section className="space-y-2.5 border-t pt-4" data-testid="ticket-subtasks">
      <div className="flex items-center justify-between">
        <h3 className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
          <Trans>子任务清单</Trans>
        </h3>
        {items.length > 0 ? (
          <span className="font-mono text-caption text-muted-foreground tabular-nums">
            {completed}/{items.length} ({pct}%)
          </span>
        ) : null}
      </div>

      {items.length > 0 ? (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}

      {subtasksQuery.error || createSubtask.error || toggleSubtask.error ? (
        <Notice tone="error">
          {errorText(subtasksQuery.error ?? createSubtask.error ?? toggleSubtask.error)}
        </Notice>
      ) : null}

      {subtasksQuery.isPending ? (
        <div className="flex items-center gap-2 py-2 text-caption text-muted-foreground">
          <Spinner />
          <Trans>加载子任务...</Trans>
        </div>
      ) : items.length > 0 ? (
        <ul className="space-y-1.5">
          {items.map((item) => {
            const done = item.status === "done";
            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={toggleSubtask.isPending}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-left text-body-sm hover:bg-accent/50"
                  onClick={() => toggleSubtask.mutate({ id: item.id, done: !done })}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {done ? (
                      <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
                    ) : (
                      <Circle className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span
                      className={
                        done ? "truncate line-through text-muted-foreground" : "truncate text-foreground"
                      }
                    >
                      {item.title}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-caption text-muted-foreground">
                    {item.ref}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addItem();
            }
          }}
          placeholder={t`输入子任务标题并回车添加...`}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!draft.trim() || createSubtask.isPending}
          onClick={addItem}
        >
          <Plus className="mr-1 size-3.5" />
          <Trans>添加</Trans>
        </Button>
      </div>
    </section>
  );
}
