import { Trans, useLingui } from "@lingui/react/macro";
import type { MyTicketsInput, TicketListScope, TicketStatus } from "@rakazo/contracts";
import { TICKET_STATUSES } from "@rakazo/contracts";
import { followStream, refreshQueriesAfterSignal } from "@rakazo/core";
import { Badge, Button, Input, SectionHeading, Spinner, toast } from "@rakazo/ui-web";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web/components/ui/table";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { CheckSquare, Columns3, Search, Table2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useTicketPriorityLabels } from "./tickets/ticket-priority";
import { useTicketStatusLabels } from "./tickets/ticket-status";

const DOT_BY_STATUS: Record<TicketStatus, string> = {
  todo: "bg-primary",
  doing: "bg-info",
  review: "bg-info",
  blocked: "bg-warning",
  done: "bg-success",
  closed: "bg-muted-foreground",
};

export function MyTicketsPage() {
  const { t } = useLingui();
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope");
  const filter: TicketListScope = scope === "board" || scope === "archived" ? scope : "open";
  const q = params.get("q")?.slice(0, 200) ?? "";
  const [viewMode, setViewMode] = useState<"kanban" | "table">("kanban");
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const tickets = useInfiniteQuery({
    ...queries.tickets.mine.infiniteOptions({
      input: (cursor: MyTicketsInput["cursor"] | null) => ({
        scope: filter,
        q,
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: null as MyTicketsInput["cursor"] | null,
      getNextPageParam: (page) => page.nextCursor,
    }),
    refetchOnWindowFocus: "always",
  });

  useEffect(
    () =>
      followStream(
        (signal) => queries.tickets.mineChanges.call(undefined, { signal }),
        (change) => {
          if (change === "changed") {
            void refreshQueriesAfterSignal(client, { queryKey: queries.tickets.mine.key() });
          }
        },
      ),
    [client, queries],
  );

  function openTicket(spaceId: string, id: string) {
    const destination = `/app/board?detail=${encodeURIComponent(id)}`;
    if (selectedSpaceId() === spaceId) {
      navigate(destination);
    } else if (selectSpace(spaceId)) {
      window.location.assign(destination);
    } else {
      toast.error(t`Could not switch spaces`);
    }
  }

  const rows = tickets.data?.pages.flatMap((page) => page.tickets) ?? [];
  const visibleStatuses: TicketStatus[] =
    filter === "open" ? ["todo", "doing", "review", "blocked"] : [...TICKET_STATUSES];

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header">
        <div className="flex items-center gap-2">
          <CheckSquare className="size-4 text-primary" />
          <SectionHeading as="h1" variant="heading" className="text-body font-semibold">
            <Trans>我的任务</Trans>
          </SectionHeading>
        </div>
        <div className="rk-pill-group">
          {(
            [
              { value: "open", label: t`进行中` },
              { value: "board", label: t`全部` },
              { value: "archived", label: t`已归档` },
            ] as const
          ).map((item) => (
            <button
              key={item.value}
              type="button"
              className="rk-pill"
              data-active={filter === item.value || undefined}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (item.value === "open") next.delete("scope");
                else next.set("scope", item.value);
                setParams(next, { replace: true });
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="rk-pill-group">
            <button
              type="button"
              className="rk-pill"
              data-active={viewMode === "kanban" || undefined}
              onClick={() => setViewMode("kanban")}
            >
              <Columns3 className="size-3.5" />
              <Trans>看板</Trans>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={viewMode === "table" || undefined}
              onClick={() => setViewMode("table")}
            >
              <Table2 className="size-3.5" />
              <Trans>列表</Trans>
            </button>
          </div>
          <form
            className="app-no-drag flex items-center gap-1"
            key={q}
            onSubmit={(event) => {
              event.preventDefault();
              const value = new FormData(event.currentTarget).get("q")?.toString().trim();
              const next = new URLSearchParams(params);
              if (value) next.set("q", value);
              else next.delete("q");
              setParams(next, { replace: true });
            }}
          >
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                name="q"
                size="sm"
                className="w-44 pl-8 text-body-sm"
                aria-label={t`Search tickets`}
                placeholder={t`Search tickets`}
                type="search"
                defaultValue={q}
                maxLength={200}
              />
            </div>
          </form>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-auto bg-background/40 p-4">
        {tickets.isError ? <Notice tone="error">{errorText(tickets.error)}</Notice> : null}
        {tickets.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : null}
        {!tickets.isError && !tickets.isPending && !rows.length ? (
          <p className="py-10 text-center text-body text-muted-foreground">
            <Trans>No matching tickets</Trans>
          </p>
        ) : null}
        {rows.length && viewMode === "kanban" ? (
          <div className="flex min-h-full items-start gap-3 pb-2">
            {visibleStatuses.map((status) => {
              const groupRows = rows.filter(({ ticket }) => ticket.status === status);
              return (
                <section key={status} className="rk-kanban-column">
                  <div className="flex items-center gap-2 px-1 py-0.5">
                    <span
                      aria-hidden
                      className={`size-2 shrink-0 rounded-full ${DOT_BY_STATUS[status]}`}
                    />
                    <SectionHeading
                      as="h2"
                      variant="label"
                      className="text-body-sm font-semibold text-foreground"
                    >
                      {statuses[status]}
                    </SectionHeading>
                    <span className="rounded-full bg-background/80 px-1.5 py-0.5 text-caption font-medium text-muted-foreground">
                      {groupRows.length}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {groupRows.map(({ ticket, spaceName }) => (
                      <button
                        key={ticket.id}
                        type="button"
                        data-priority={ticket.priority}
                        className="rk-kanban-card"
                        onClick={() => openTicket(ticket.spaceId, ticket.id)}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="font-mono text-caption text-muted-foreground">
                            {ticket.ref}
                          </span>
                          {ticket.priority !== "normal" ? (
                            <Badge
                              variant="outline"
                              className={
                                ticket.priority === "lowest" ? "text-muted-foreground" : undefined
                              }
                            >
                              {priorities[ticket.priority]}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="line-clamp-2 w-full text-body-sm font-medium leading-snug">
                          {ticket.title}
                        </span>
                        <span className="rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground">
                          {spaceName}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        ) : rows.length ? (
          <div className="overflow-hidden rounded-lg border bg-card">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead>
                    <Trans>Ticket</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Space</Trans>
                  </TableHead>
                  <TableHead>
                    <Trans>Status</Trans>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ ticket, spaceName }) => (
                  <TableRow key={ticket.id}>
                    <TableCell className="whitespace-normal">
                      <button
                        type="button"
                        className="flex flex-wrap gap-x-2 text-left text-foreground hover:underline"
                        onClick={() => openTicket(ticket.spaceId, ticket.id)}
                      >
                        <span className="font-mono text-caption text-muted-foreground">
                          {ticket.ref}
                        </span>
                        <span>{ticket.title}</span>
                      </button>
                    </TableCell>
                    <TableCell>{spaceName}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{statuses[ticket.status]}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
        {tickets.hasNextPage ? (
          <Button
            className="mt-4"
            variant="secondary"
            disabled={tickets.isFetchingNextPage}
            onClick={() => void tickets.fetchNextPage()}
          >
            <Trans>Load more</Trans>
          </Button>
        ) : null}
      </main>
    </div>
  );
}
