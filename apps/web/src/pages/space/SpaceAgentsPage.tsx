import { Trans, useLingui } from "@lingui/react/macro";
import type { ListedBot, SpaceBot, SpaceGroup } from "@rakazo/contracts";
import { Badge, Button, buttonVariants, Input, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, ChevronLeft, MessageSquare, Pin, Plus, Search, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";

type AgentsTab = "all" | "agents" | "crews" | "mine";

interface DirectoryEntry {
  kind: "agent" | "crew";
  id: string;
  spaceId: string;
  spaceName: string;
  name: string;
  subtitle: string;
  description: string;
  modelLabel: string;
  skillsCount: number;
  toolsCount: number;
  memberCount: number;
  pinned: boolean;
  ownerId: string | null;
  chatPath: string;
  status: string;
}

function modelText(bot: ListedBot | undefined): string {
  if (!bot?.modelId) return "";
  return bot.modelProvider ? `${bot.modelProvider} / ${bot.modelId}` : bot.modelId;
}

export function SpaceAgentsDirectory({ embedded = false }: { embedded?: boolean }) {
  const { t } = useLingui();
  const rail = useAppRail();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<AgentsTab>("all");
  const [search, setSearch] = useState("");

  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const skillsQuery = useQuery(queries.agentSkills.list.queryOptions());
  const mcpQuery = useQuery(queries.mcp.servers.list.queryOptions());
  const meQuery = useQuery(queries.me.queryOptions());

  const pinMutation = useMutation({
    mutationFn: async (entry: DirectoryEntry) => {
      if (entry.kind === "agent") {
        await rpc.bots.update({ botId: entry.id, pinned: !entry.pinned });
      } else {
        await rpc.groups.update({ groupId: entry.id, pinned: !entry.pinned });
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queries.bots.list.key() }),
        queryClient.invalidateQueries({ queryKey: queries.groups.list.key() }),
        queryClient.invalidateQueries({ queryKey: queries.spaces.list.key() }),
      ]);
    },
  });

  const spaces = spacesQuery.data?.spaces ?? [];
  const currentSpaceName = spacesQuery.data?.current?.name ?? t`Current space`;
  const detailedBots = useMemo(
    () => new Map((botsQuery.data ?? []).map((bot) => [bot.id, bot])),
    [botsQuery.data],
  );
  const detailedGroups = useMemo(
    () => new Map((groupsQuery.data ?? []).map((group) => [group.id, group])),
    [groupsQuery.data],
  );
  const skillsCount = skillsQuery.data?.length ?? 0;
  const toolsCount = (mcpQuery.data ?? []).filter((server) => server.enabled).length;
  const currentUserId = meQuery.data?.userId ?? null;

  const entries = useMemo<DirectoryEntry[]>(() => {
    const list: DirectoryEntry[] = [];
    const seenAgents = new Set<string>();
    const seenCrews = new Set<string>();

    const pushBot = (bot: SpaceBot | ListedBot, spaceName: string) => {
      if (seenAgents.has(bot.id)) return;
      seenAgents.add(bot.id);
      const detail = detailedBots.get(bot.id);
      list.push({
        kind: "agent",
        id: bot.id,
        spaceId: bot.spaceId,
        spaceName,
        name: bot.name,
        subtitle: detail?.title ?? bot.title ?? "",
        description: detail?.description ?? "",
        modelLabel: modelText(detail),
        skillsCount,
        toolsCount,
        memberCount: 0,
        pinned: detail?.pinned ?? bot.pinned ?? false,
        ownerId: detail?.ownerId ?? null,
        chatPath: `/app/${bot.id}`,
        status: detail?.status ?? bot.status ?? "idle",
      });
    };

    const pushCrew = (group: SpaceGroup, spaceName: string) => {
      if (seenCrews.has(group.id)) return;
      seenCrews.add(group.id);
      const detail = detailedGroups.get(group.id);
      const members = detail?.members ?? group.members ?? [];
      list.push({
        kind: "crew",
        id: group.id,
        spaceId: group.spaceId,
        spaceName,
        name: group.name,
        subtitle: members.map((member) => member.name).join(" · "),
        description: detail?.description ?? "",
        modelLabel: "",
        skillsCount: 0,
        toolsCount: 0,
        memberCount: members.length,
        pinned: detail?.pinned ?? group.pinned ?? false,
        ownerId: currentUserId,
        chatPath: `/app/g/${group.id}`,
        status: "idle",
      });
    };

    for (const space of spaces) {
      for (const bot of space.bots ?? []) pushBot(bot, space.name);
      for (const group of space.groups ?? []) pushCrew(group, space.name);
    }
    for (const bot of botsQuery.data ?? []) pushBot(bot, currentSpaceName);
    for (const group of groupsQuery.data ?? []) pushCrew(group, currentSpaceName);
    return list;
  }, [
    spaces,
    detailedBots,
    detailedGroups,
    botsQuery.data,
    groupsQuery.data,
    currentSpaceName,
    skillsCount,
    toolsCount,
    currentUserId,
  ]);

  const needle = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      entries.filter((entry) => {
        if (tab === "agents" && entry.kind !== "agent") return false;
        if (tab === "crews" && entry.kind !== "crew") return false;
        if (tab === "mine" && currentUserId && entry.ownerId !== currentUserId) return false;
        if (!needle) return true;
        return (
          entry.name.toLowerCase().includes(needle) ||
          entry.subtitle.toLowerCase().includes(needle) ||
          entry.description.toLowerCase().includes(needle) ||
          entry.modelLabel.toLowerCase().includes(needle) ||
          entry.spaceName.toLowerCase().includes(needle)
        );
      }),
    [entries, tab, currentUserId, needle],
  );

  const pinnedEntries = useMemo(() => filtered.filter((entry) => entry.pinned), [filtered]);
  const groupedBySpace = useMemo(() => {
    const map = new Map<string, { spaceName: string; items: DirectoryEntry[] }>();
    for (const entry of filtered) {
      const existing = map.get(entry.spaceId);
      if (existing) existing.items.push(entry);
      else map.set(entry.spaceId, { spaceName: entry.spaceName, items: [entry] });
    }
    return [...map.entries()].map(([spaceId, group]) => ({ spaceId, ...group }));
  }, [filtered]);

  const counts = useMemo(
    () => ({
      all: entries.length,
      agents: entries.filter((entry) => entry.kind === "agent").length,
      crews: entries.filter((entry) => entry.kind === "crew").length,
      mine: currentUserId
        ? entries.filter((entry) => entry.ownerId === currentUserId).length
        : entries.length,
    }),
    [entries, currentUserId],
  );

  const loadError = spacesQuery.error ?? botsQuery.error ?? groupsQuery.error;
  const isLoading = spacesQuery.isPending && botsQuery.isPending;

  const body = (
    <div className="space-y-5" data-testid="space-agents-directory">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border bg-muted/40 p-1">
          {(
            [
              ["all", t`All`, counts.all],
              ["agents", t`Agents`, counts.agents],
              ["crews", t`Crews`, counts.crews],
              ["mine", t`Mine`, counts.mine],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              data-active={tab === key || undefined}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-body-sm transition-colors ${
                tab === key
                  ? "bg-background font-medium text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>{label}</span>
              <span className="tabular-nums text-caption text-muted-foreground">{count}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t`Search agents and crews`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t`Search by name, model or space`}
              className="pl-9"
            />
          </div>
          <Link to="/app" className={buttonVariants({ variant: "secondary" })}>
            <Plus className="size-4" />
            <Trans>New agent</Trans>
          </Link>
        </div>
      </div>

      {loadError ? <Notice tone="error">{errorText(loadError)}</Notice> : null}
      {pinMutation.error ? <Notice tone="error">{errorText(pinMutation.error)}</Notice> : null}
      {isLoading ? (
        <div className="flex items-center gap-2 py-8 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading</Trans>
        </div>
      ) : null}

      {!isLoading && pinnedEntries.length > 0 ? (
        <section className="space-y-2" aria-label={t`Pinned`}>
          <h3 className="flex items-center gap-1.5 text-caption font-medium uppercase tracking-wide text-muted-foreground">
            <Pin className="size-3.5" />
            <Trans>Pinned</Trans>
            <span className="tabular-nums">({pinnedEntries.length})</span>
          </h3>
          <AgentEntryList
            items={pinnedEntries}
            onTogglePin={(entry) => pinMutation.mutate(entry)}
            pinning={pinMutation.isPending}
          />
        </section>
      ) : null}

      {!isLoading && groupedBySpace.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-body-sm text-muted-foreground">
          <Trans>No matching agents or crews</Trans>
        </p>
      ) : null}

      {!isLoading
        ? groupedBySpace.map((group) => (
            <section key={group.spaceId} className="space-y-2">
              <h3 className="flex items-center gap-2 text-caption font-medium uppercase tracking-wide text-muted-foreground">
                <span>{group.spaceName}</span>
                <span className="tabular-nums">({group.items.length})</span>
              </h3>
              <AgentEntryList
                items={group.items}
                onTogglePin={(entry) => pinMutation.mutate(entry)}
                pinning={pinMutation.isPending}
              />
            </section>
          ))
        : null}
    </div>
  );

  if (embedded) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <header>
          <SectionHeading as="h2" variant="heading">
            <Trans>Agents</Trans>
          </SectionHeading>
          <p className="mt-1 text-body-sm text-muted-foreground">
            <Trans>Manage agents and crews, view configured models and jump into chats.</Trans>
          </p>
        </header>
        {body}
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <Link
          to="/app/board"
          aria-label={t`Back to board`}
          className="app-no-drag inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft />
        </Link>
        <SectionHeading as="h1" className="mr-auto flex items-center gap-2">
          <Bot className="size-5" />
          <Trans>Agents</Trans>
        </SectionHeading>
        <Link
          to="/app/board/people"
          className={buttonVariants({ variant: "secondary", className: "app-no-drag" })}
        >
          <Users className="size-4" />
          <Trans>People</Trans>
        </Link>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">{body}</main>
    </div>
  );
}

export function SpaceAgentsPage() {
  return <SpaceAgentsDirectory />;
}

function AgentEntryList({
  items,
  onTogglePin,
  pinning,
}: {
  items: DirectoryEntry[];
  onTogglePin: (entry: DirectoryEntry) => void;
  pinning: boolean;
}) {
  const { t } = useLingui();
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {items.map((entry) => (
        <li
          key={`${entry.kind}-${entry.id}`}
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {entry.kind === "agent" ? (
                <Bot className="size-4 text-primary" />
              ) : (
                <Users className="size-4 text-primary" />
              )}
              <span className="font-medium text-foreground">{entry.name}</span>
              <Badge variant="outline">
                {entry.kind === "agent" ? <Trans>Agent</Trans> : <Trans>Crew</Trans>}
              </Badge>
              {entry.kind === "crew" ? (
                <Badge variant="secondary">{t`${entry.memberCount} members`}</Badge>
              ) : null}
            </div>
            {entry.description || entry.subtitle ? (
              <p className="truncate text-caption text-muted-foreground">
                {entry.description || entry.subtitle}
              </p>
            ) : null}
            {entry.kind === "agent" ? (
              <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
                <span>{entry.modelLabel || t`Workspace default model`}</span>
                <span>{t`${entry.skillsCount} skills`}</span>
                <span>{t`${entry.toolsCount} tools`}</span>
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant={entry.pinned ? "secondary" : "ghost"}
              size="sm"
              disabled={pinning}
              aria-label={entry.pinned ? t`Unpin ${entry.name}` : t`Pin ${entry.name}`}
              onClick={() => onTogglePin(entry)}
            >
              <Pin className="size-3.5" />
            </Button>
            <Link
              to="/app/board?detail=new"
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              <Trans>Assign task</Trans>
            </Link>
            <Link
              to={entry.chatPath}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              <MessageSquare className="size-3.5" />
              <Trans>Chat</Trans>
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}
