import { Trans, useLingui } from "@lingui/react/macro";
import type {
  BoardTableColumn,
  Bot,
  Group,
  Ticket,
  TicketField,
  TicketFieldValue,
  TicketPriority,
  TicketStatus,
  TicketWorkflow,
} from "@rakazo/contracts";
import { BOARD_TABLE_COLUMNS, isTicketCompletedStatus, TICKET_STATUSES } from "@rakazo/contracts";
import { Badge, Button, SectionHeading, useColumnDrag } from "@rakazo/ui-web";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@rakazo/ui-web/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web/components/ui/table";
import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";
import { useTicketPriorityLabels } from "./ticket-priority";
import { useTicketStatusLabels } from "./ticket-status";

const TICKET_DRAG_TYPE = "application/x-rakazo-ticket";

const badgeColors = {
  success: { surface: "bg-success/10", dot: "bg-success" },
  warning: { surface: "bg-warning/10", dot: "bg-warning" },
  destructive: { surface: "bg-destructive/10", dot: "bg-destructive" },
};

const statusTones: Partial<Record<TicketStatus, keyof typeof badgeColors>> = {
  blocked: "warning",
  done: "success",
};

const priorityTones: Partial<Record<TicketPriority, keyof typeof badgeColors>> = {
  high: "warning",
  urgent: "destructive",
};

function TicketBadge({ tone, children }: { tone?: keyof typeof badgeColors; children: ReactNode }) {
  const colors = tone ? badgeColors[tone] : undefined;
  return (
    <Badge variant="secondary" className={colors ? `${colors.surface} text-foreground` : undefined}>
      {colors ? <span aria-hidden className={`size-1.5 rounded-full ${colors.dot}`} /> : null}
      {children}
    </Badge>
  );
}

type TicketViewProps = {
  tickets: Ticket[];
  bots: Bot[];
  groups?: Group[];
  onOpen: (id: string) => void;
  changing: boolean;
  onArchive: (id: string, archived: boolean) => void;
  workflows?: TicketWorkflow[];
};

function TicketActions({
  ticket,
  changing,
  onArchive,
  moves,
  onMove,
}: Pick<TicketViewProps, "changing" | "onArchive"> & {
  ticket: Ticket;
  moves?: ReadonlyArray<{ key: string; name: string; category: TicketStatus }>;
  onMove?: (key: string, status: TicketStatus) => void;
}) {
  const { t } = useLingui();
  if (ticket.archivedAt === undefined && !moves?.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={t`Actions for ${ticket.ref}`}
            disabled={changing}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {moves?.map(({ key, name, category }) => (
          <DropdownMenuItem key={key} onClick={() => onMove?.(key, category)}>
            {t`Move to ${name}`}
          </DropdownMenuItem>
        ))}
        {ticket.archivedAt === undefined ? null : (
          <DropdownMenuItem onClick={() => onArchive(ticket.id, !ticket.archivedAt)}>
            {ticket.archivedAt ? <Trans>Restore ticket</Trans> : <Trans>Archive ticket</Trans>}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BoardColumns({
  tickets,
  bots,
  groups,
  onOpen,
  openOnly,
  changing,
  onArchive,
  onMove,
  workflow,
  workflows,
}: TicketViewProps & {
  openOnly: boolean;
  workflow?: TicketWorkflow;
  onMove: (id: string, status: TicketStatus, stageKey?: string) => void;
}) {
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const { t } = useLingui();
  const columns =
    workflow?.stages ??
    TICKET_STATUSES.map((category) => ({
      key: category,
      name: statuses[category],
      category,
    }));
  const columnOf = (ticket: Ticket) => (workflow ? ticket.stageKey : ticket.status);
  function allowed(ticket: Ticket, category: TicketStatus) {
    const type = workflows?.find(({ id }) => id === ticket.workflowId);
    return !type || type.stages.some((stage) => stage.category === category);
  }

  const draggedRef = { current: null as Ticket | undefined };
  const drag = useColumnDrag<string, string>({
    dragType: TICKET_DRAG_TYPE,
    disabled: changing,
    getItemColumn: (id) => {
      const ticket = tickets.find((item) => item.id === id);
      draggedRef.current = ticket;
      return ticket ? columnOf(ticket) : undefined;
    },
    onMove: (id, columnId) => {
      const ticket = tickets.find((item) => item.id === id);
      const column = columns.find(({ key }) => key === columnId);
      if (!ticket || !column || !allowed(ticket, column.category)) return;
      onMove(id, column.category, workflow ? columnId : undefined);
    },
  });

  return (
    <div data-testid="board-columns" className="flex min-h-full gap-3">
      {columns
        .filter(({ category }) => !openOnly || !isTicketCompletedStatus(category))
        .map(({ key, name, category }) => {
          return (
            <section
              key={key}
              aria-labelledby={`board-column-${key}`}
              className={`min-w-40 flex-1 space-y-2 rounded-lg ${drag.isDropTarget(key) ? "bg-muted ring-1 ring-border" : ""}`}
              {...drag.columnProps(key)}
            >
              <SectionHeading
                as="h2"
                variant="label"
                id={`board-column-${key}`}
                className="flex px-1 py-1"
              >
                <TicketBadge tone={statusTones[category]}>{name}</TicketBadge>
              </SectionHeading>
              {tickets
                .filter((ticket) => columnOf(ticket) === key)
                .map((ticket) => (
                  <div key={ticket.id} className="relative">
                    <button
                      type="button"
                      data-testid={`board-card-${ticket.id}`}
                      className="flex w-full flex-col items-start gap-1 rounded-lg border bg-background p-3 text-left text-body hover:bg-muted enabled:cursor-grab focus-visible:outline-2 focus-visible:outline-ring"
                      {...drag.cardProps(ticket.id)}
                      onClick={() => onOpen(ticket.id)}
                    >
                      <span className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 pr-6">
                        <span className="text-label text-muted-foreground">{ticket.ref}</span>
                        {ticket.priority !== "normal" ? (
                          <TicketBadge tone={priorityTones[ticket.priority]}>
                            {priorities[ticket.priority]}
                          </TicketBadge>
                        ) : null}
                      </span>
                      <span className="w-full wrap-break-word font-medium">{ticket.title}</span>
                      {ticket.assigneeBotId ? (
                        <span className="text-label text-muted-foreground">
                          {bots.find((bot) => bot.id === ticket.assigneeBotId)?.name}
                        </span>
                      ) : ticket.assigneeGroupId ? (
                        <span className="text-label text-muted-foreground">
                          {groups?.find((group) => group.id === ticket.assigneeGroupId)?.name ??
                            t`Crew`}
                        </span>
                      ) : null}
                    </button>
                    <div className="absolute top-1 right-1">
                      <TicketActions
                        ticket={ticket}
                        changing={changing}
                        onArchive={onArchive}
                        moves={
                          workflow
                            ? columns.filter(({ key }) => key !== ticket.stageKey)
                            : undefined
                        }
                        onMove={(key, status) => onMove(ticket.id, status, key)}
                      />
                    </div>
                  </div>
                ))}
            </section>
          );
        })}
    </div>
  );
}

function formatBoardField(
  field: TicketField,
  value: TicketFieldValue,
  labels: {
    yes: string;
    no: string;
    members: ReadonlyMap<string, string>;
  },
): string {
  if (value == null || value === "") return "—";
  const optionName = (key: string) => field.options?.find((option) => option.key === key)?.name;
  if (field.kind === "member") return labels.members.get(String(value)) ?? "—";
  if (field.kind === "boolean") return value ? labels.yes : labels.no;
  if (field.kind === "select") return optionName(String(value)) ?? "—";
  if (Array.isArray(value)) return value.flatMap((key) => optionName(key) ?? []).join(", ") || "—";
  return String(value);
}

export function TicketTable({
  tickets,
  bots,
  groups,
  onOpen,
  changing,
  onArchive,
  workflows,
  columns = [...BOARD_TABLE_COLUMNS],
  activeWorkflow,
  members,
}: TicketViewProps & {
  columns?: BoardTableColumn[];
  activeWorkflow?: TicketWorkflow;
  members: ReadonlyMap<string, string>;
}) {
  const { t } = useLingui();
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const columnInfo = columns.flatMap<{ key: BoardTableColumn; name: string; field?: TicketField }>(
    (key) => {
      if (key === "status") return [{ key, name: t`Status` }];
      if (key === "owner") return [{ key, name: t`Owner` }];
      if (key === "priority") return [{ key, name: t`Priority` }];
      const field = activeWorkflow?.fields.find((field) => field.key === key.slice(6));
      return field ? [{ key, name: field.name, field }] : [];
    },
  );
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table className="min-w-2xl">
        <TableHeader className="bg-muted/60">
          <TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="min-w-48 px-4 text-label text-muted-foreground">
              <Trans>Ticket</Trans>
            </TableHead>
            {columnInfo.map(({ key, name }) => (
              <TableHead
                key={key}
                scope="col"
                className="min-w-24 px-4 text-label text-muted-foreground"
              >
                {name}
              </TableHead>
            ))}
            <TableHead scope="col" className="w-px">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tickets.map((ticket) => {
            const type = workflows?.find(({ id }) => id === ticket.workflowId);
            const stage = type?.stages.find(({ key }) => key === ticket.stageKey);
            return (
              <TableRow key={ticket.id} className="focus-within:bg-muted/50">
                <TableCell className="max-w-md px-4 py-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start px-0 hover:bg-transparent"
                    onClick={() => onOpen(ticket.id)}
                  >
                    <span className="shrink-0 text-label font-normal text-muted-foreground">
                      {ticket.ref}
                    </span>
                    <span className="truncate">{ticket.title}</span>
                  </Button>
                </TableCell>
                {columnInfo.map(({ key, field }) => (
                  <TableCell key={key} className="max-w-60 truncate px-4 py-1.5">
                    {key === "status" ? (
                      <TicketBadge tone={statusTones[ticket.status]}>
                        {stage?.name ?? statuses[ticket.status]}
                      </TicketBadge>
                    ) : key === "owner" ? (
                      (bots.find((bot) => bot.id === ticket.assigneeBotId)?.name ??
                        groups?.find((group) => group.id === ticket.assigneeGroupId)?.name ??
                        "—")
                    ) : key === "priority" ? (
                      <TicketBadge tone={priorityTones[ticket.priority]}>
                        {priorities[ticket.priority]}
                      </TicketBadge>
                    ) : field ? (
                      formatBoardField(field, ticket.fieldValues?.[field.key] ?? null, {
                        yes: t`Yes`,
                        no: t`No`,
                        members,
                      })
                    ) : null}
                  </TableCell>
                ))}
                <TableCell className="px-4 py-1.5">
                  <TicketActions ticket={ticket} changing={changing} onArchive={onArchive} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
