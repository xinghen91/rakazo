import { Trans, useLingui } from "@lingui/react/macro";
import type { MyTicketsInput, TicketListScope } from "@rakazo/contracts";
import { followStream, refreshQueriesAfterSignal } from "@rakazo/core";
import {
  Button,
  buttonVariants,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web/components/ui/table";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";
import { useTicketStatusLabels } from "./ticket-status";

export function MyTicketsPage() {
  const { t } = useLingui();
  const statuses = useTicketStatusLabels();
  const rail = useAppRail();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope");
  const filter: TicketListScope = scope === "board" || scope === "archived" ? scope : "open";
  const q = params.get("q")?.slice(0, 200) ?? "";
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
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <Link
          to="/app/board"
          aria-label={t`Board`}
          className={buttonVariants({ variant: "ghost", size: "icon", className: "app-no-drag" })}
        >
          <ChevronLeft />
        </Link>
        <SectionHeading as="h1" className="mr-auto">
          <Trans>My tickets across spaces</Trans>
        </SectionHeading>
        <OptionSelect<TicketListScope>
          aria-label={t`Filter tickets`}
          className="app-no-drag w-auto"
          value={filter}
          onValueChange={(value) => {
            const next = new URLSearchParams(params);
            if (value === "open") next.delete("scope");
            else next.set("scope", value);
            setParams(next, { replace: true });
          }}
          options={[
            { value: "open", label: t`Open tickets` },
            { value: "board", label: t`All tickets` },
            { value: "archived", label: t`Archived` },
          ]}
        />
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
          <Input
            name="q"
            aria-label={t`Search tickets`}
            placeholder={t`Search tickets`}
            type="search"
            defaultValue={q}
            maxLength={200}
          />
          <Button type="submit" variant="secondary">
            <Trans>Search</Trans>
          </Button>
        </form>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4">
        {tickets.isError ? <Notice tone="error">{errorText(tickets.error)}</Notice> : null}
        {tickets.isPending ? <Spinner /> : null}
        {!tickets.isError && !tickets.isPending && !rows.length ? (
          <p className="py-10 text-center text-body text-muted-foreground">
            <Trans>No matching tickets</Trans>
          </p>
        ) : null}
        {rows.length ? (
          <Table>
            <TableHeader>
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
                      <span className="text-muted-foreground">{ticket.ref}</span>
                      {ticket.title}
                    </button>
                  </TableCell>
                  <TableCell>{spaceName}</TableCell>
                  <TableCell>{statuses[ticket.status]}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
