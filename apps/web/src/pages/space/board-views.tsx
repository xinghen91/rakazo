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
import { Bot as BotIcon, Ellipsis, Plus, Users } from "lucide-react";
import type { ReactNode } from "react";
import { useTicketPriorityLabels } from "./tickets/ticket-priority";
import { useTicketStatusLabels } from "./tickets/ticket-status";

const TICKET_DRAG_TYPE = "application/x-rakazo-ticket";

const badgeColors = {
  muted: {
    surface: "bg-muted/60",
    dot: "bg-muted-foreground/55",
    text: "text-muted-foreground",
  },
  success: { surface: "bg-success/10", dot: "bg-success", text: "text-foreground" },
  warning: { surface: "bg-warning/10", dot: "bg-warning", text: "text-foreground" },
  destructive: { surface: "bg-destructive/10", dot: "bg-destructive", text: "text-foreground" },
};

const statusTones: Partial<Record<TicketStatus, keyof typeof badgeColors>> = {
  blocked: "warning",
  done: "success",
};

const statusDotColor: Record<TicketStatus, string> = {
  todo: "bg-primary",
  doing: "bg-info",
  review: "bg-info",
  blocked: "bg-warning",
  done: "bg-success",
  closed: "bg-muted-foreground",
};

const groupDotPalette = [
  "bg-primary",
  "bg-info",
  "bg-success",
  "bg-warning",
  "bg-destructive",
  "bg-primary/70",
  "bg-info/70",
];

const priorityTones: Partial<Record<TicketPriority, keyof typeof badgeColors>> = {
  lowest: "muted",
  high: "warning",
  urgent: "destructive",
};

function TicketBadge({ tone, children }: { tone?: keyof typeof badgeColors; children: ReactNode }) {
  const colors = tone ? badgeColors[tone] : undefined;
  return (
    <Badge variant="secondary" className={colors ? `${colors.surface} ${colors.text}` : undefined}>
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
  groupByField,
  onCreate,
}: TicketViewProps & {
  openOnly: boolean;
  workflow?: TicketWorkflow;
  groupByField?: TicketField;
  onMove: (id: string, status: TicketStatus, stageKey?: string) => void;
  onCreate?: () => void;
}) {
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const { t } = useLingui();
  const isFieldGrouped = Boolean(groupByField && groupByField.options?.length);
  const UNASSIGNED_GROUP_KEY = "__unassigned__";

  const columns =
    workflow?.stages ??
    TICKET_STATUSES.map((category) => ({
      key: category,
      name: statuses[category],
      category,
    }));

  const visibleTickets = openOnly
    ? tickets.filter((ticket) => !isTicketCompletedStatus(ticket.status))
    : tickets;

  const fieldColumns = isFieldGrouped
    ? (() => {
        const opts = (groupByField?.options ?? []).map((opt, index) => ({
          key: opt.key,
          name: opt.name,
          dotClass: groupDotPalette[index % groupDotPalette.length] ?? "bg-primary",
        }));
        const validKeys = new Set(opts.map((opt) => opt.key));
        const hasUnassigned = visibleTickets.some((ticket) => {
          const val = ticket.fieldValues?.[groupByField!.key];
          return typeof val !== "string" || !validKeys.has(val);
        });
        if (hasUnassigned) {
          opts.push({
            key: UNASSIGNED_GROUP_KEY,
            name: t`未归类`,
            dotClass: "bg-muted-foreground",
          });
        }
        return opts;
      })()
    : [];

  const columnOf = (ticket: Ticket) => {
    if (isFieldGrouped && groupByField) {
      const val = ticket.fieldValues?.[groupByField.key];
      if (typeof val === "string" && fieldColumns.some((col) => col.key === val)) {
        return val;
      }
      return UNASSIGNED_GROUP_KEY;
    }
    return (workflow ? ticket.stageKey : ticket.status) ?? "";
  };
  function allowed(ticket: Ticket, category: TicketStatus) {
    const type = workflows?.find(({ id }) => id === ticket.workflowId);
    return !type || type.stages.some((stage) => stage.category === category);
  }

  const drag = useColumnDrag<string, string>({
    dragType: TICKET_DRAG_TYPE,
    disabled: changing || isFieldGrouped,
    getItemColumn: (id) => {
      const ticket = tickets.find((item) => item.id === id);
      return ticket ? columnOf(ticket) : undefined;
    },
    onMove: (id, columnId) => {
      if (isFieldGrouped) return;
      const ticket = tickets.find((item) => item.id === id);
      const column = columns.find(({ key }) => key === columnId);
      if (!ticket || !column || !allowed(ticket, column.category)) return;
      onMove(id, column.category, workflow ? columnId : undefined);
    },
  });

  const renderColumns = isFieldGrouped
    ? fieldColumns.map((col) => ({
        key: col.key,
        name: col.name,
        dotClass: col.dotClass,
        columnTickets: visibleTickets.filter((ticket) => columnOf(ticket) === col.key),
      }))
    : columns
        .filter(({ category }) => !openOnly || !isTicketCompletedStatus(category))
        .map(({ key, name, category }) => ({
          key,
          name,
          dotClass: statusDotColor[category],
          columnTickets: tickets.filter((ticket) => columnOf(ticket) === key),
        }));

  return (
    <div data-testid="board-columns" className="flex min-h-full items-start gap-3 pb-2">
      {renderColumns.map(({ key, name, dotClass, columnTickets }) => {
          return (
            <section
              key={key}
              aria-labelledby={`board-column-${key}`}
              className="rk-kanban-column"
              data-drop={!isFieldGrouped && drag.isDropTarget(key) ? true : undefined}
              {...(isFieldGrouped ? {} : drag.columnProps(key))}
            >
              <div className="flex items-start gap-2 px-1 py-0.5">
                <span
                  aria-hidden
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${dotClass}`}
                />
                <SectionHeading
                  as="h2"
                  variant="label"
                  id={`board-column-${key}`}
                  className="min-w-0 flex-1 leading-snug text-body-sm font-semibold text-foreground"
                >
                  {name}
                </SectionHeading>
                <span className="shrink-0 rounded-full bg-background/80 px-1.5 py-0.5 text-caption font-medium text-muted-foreground">
                  {columnTickets.length}
                </span>
                {onCreate ? (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    aria-label={t`在 ${name} 新建任务`}
                    onClick={onCreate}
                  >
                    <Plus className="size-3.5" />
                  </Button>
                ) : null}
              </div>
              <div className="flex flex-col gap-2">
                {columnTickets.map((ticket) => {
                  const assignedBot = ticket.assigneeBotId
                    ? bots.find((bot) => bot.id === ticket.assigneeBotId)
                    : undefined;
                  const assignedGroup = ticket.assigneeGroupId
                    ? groups?.find((group) => group.id === ticket.assigneeGroupId)
                    : undefined;
                  const ticketWorkflow = workflows?.find(({ id }) => id === ticket.workflowId);
                  const ticketStage = ticketWorkflow?.stages.find(
                    ({ key: stageKey }) => stageKey === ticket.stageKey,
                  );
                  return (
                    <div key={ticket.id} className="relative">
                      <button
                        type="button"
                        data-testid={`board-card-${ticket.id}`}
                        data-priority={ticket.priority}
                        className={`rk-kanban-card text-body focus-visible:outline-2 focus-visible:outline-ring ${isFieldGrouped ? "cursor-pointer" : "enabled:cursor-grab"}`}
                        {...(isFieldGrouped ? {} : drag.cardProps(ticket.id))}
                        onClick={() => onOpen(ticket.id)}
                      >
                        <span className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 pr-6">
                          <span className="font-mono text-caption text-muted-foreground">
                            {ticket.ref}
                          </span>
                          {ticket.priority !== "normal" ? (
                            <TicketBadge tone={priorityTones[ticket.priority]}>
                              {priorities[ticket.priority]}
                            </TicketBadge>
                          ) : null}
                        </span>
                        <span className="line-clamp-2 w-full wrap-break-word text-body-sm font-medium leading-snug">
                          {ticket.title}
                        </span>
                        {isFieldGrouped || assignedBot || assignedGroup || ticket.triagePending ? (
                          <span className="mt-0.5 flex w-full flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                            {isFieldGrouped ? (
                              <TicketBadge tone={statusTones[ticket.status]}>
                                {ticketStage?.name ?? statuses[ticket.status]}
                              </TicketBadge>
                            ) : null}
                            {assignedBot ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5">
                                <BotIcon className="size-3 text-primary" />
                                <span className="max-w-32 truncate">{assignedBot.name}</span>
                              </span>
                            ) : assignedGroup ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5">
                                <Users className="size-3 text-primary" />
                                <span className="max-w-32 truncate">
                                  {assignedGroup.name ?? t`Crew`}
                                </span>
                              </span>
                            ) : null}
                            {ticket.triagePending ? (
                              <span className="rounded-full bg-warning/15 px-2 py-0.5 text-warning">
                                <Trans>待分拣</Trans>
                              </span>
                            ) : null}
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
                  );
                })}
              </div>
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
