import { Trans, useLingui } from "@lingui/react/macro";
import type { CreateGroupInput, ListedBot, SpaceBot, SpaceGroup } from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import {
  Badge,
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  SectionHeading,
  Spinner,
} from "@rakazo/ui-web";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Cpu, MessageSquare, Plus, Search, Settings2, User, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useQueryUserId, useSpaceQueries } from "../../lib/query/query";
import { rpcForSpace, SPACE_SELECTED_EVENT, selectedSpaceId } from "../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../lib/query/space-rpc";
import { errorText } from "../../lib/query/user-error";
import { useEventListener } from "../../lib/use-event-listener";
import { useAppRail } from "../shell/app-rail";
import { AgentSettingsDrawer, CrewSettingsDrawer } from "./AgentCrewSettingsDrawers";

import { CreateGroupForm } from "./GroupPanel";

type PeopleCategory = "agents" | "crews" | "people" | "computers";

interface AgentDirectoryRow {
  id: string;
  spaceId: string;
  spaceName: string;
  name: string;
  title: string;
  description: string;
  status: string;
  pinned: boolean;
  modelLabel: string;
  ownerId: string | null;
  computerMode: string;
  skillsCount: number;
  toolsCount: number;
}

type CrewRoster = Pick<SpaceGroup, "members" | "leaderBotId" | "leaderConfirmed">;

interface CrewDirectoryRow extends CrewRoster {
  id: string;
  spaceId: string;
  spaceName: string;
  name: string;
  description: string;
  pinned: boolean;
  sharedTaskDirectory: boolean;
}

function CrewMembers({ members, leaderBotId, leaderConfirmed }: CrewRoster) {
  const { t } = useLingui();
  const leader = members.find((member) => member.botId === leaderBotId);
  return (
    <p className="wrap-anywhere text-caption text-muted-foreground">
      {leaderBotId === undefined ? (
        <span>{t({ id: "暂无队长信息", message: "暂无队长信息" })}</span>
      ) : !leader ? (
        <span className="text-warning">
          {t({ id: "队长已失效，请重新指定", message: "队长已失效，请重新指定" })}
        </span>
      ) : null}
      {members.map((member, index) => (
        <span key={member.botId}>
          {index > 0 || !leader ? "、" : null}
          {member.name}
          {member === leader ? (
            <span className={leaderConfirmed ? "font-medium text-foreground" : "text-warning"}>
              {leaderConfirmed
                ? t({ id: "（队长）", message: "（队长）" })
                : t({ id: "（队长待确认）", message: "（队长待确认）" })}
            </span>
          ) : null}
        </span>
      ))}
    </p>
  );
}

function CreateCrew({
  space,
  bots,
  onCreated,
}: {
  space: { id: string; name: string };
  bots: ListedBot[];
  onCreated: () => void;
}) {
  const { t } = useLingui();
  const title = t({ id: "新建小队", message: "新建小队" });
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const queries = useSpaceQueries();
  const bound = useBoundSpaceId();
  const selection = selectedSpaceId();
  const creation = useMutation({
    mutationFn: (input: CreateGroupInput) => rpcForSpace(space.id).groups.create(input),
    onSuccess: async () => {
      await Promise.allSettled(
        [queries.groups.list.key(), queries.spaces.list.key()].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
    retry: false,
  });
  const pending = creation.isPending;
  const close = () => {
    if (!pending) setOpen(false);
  };
  async function create(input: CreateGroupInput) {
    if (bound === undefined && selectedSpaceId() !== selection) {
      setOpen(false);
      return;
    }
    await creation.mutateAsync(input, {
      onSuccess: () => {
        setOpen(false);
        onCreated();
      },
    });
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus data-icon="inline-start" />
        {title}
      </Button>
      {open ? (
        <Dialog
          open
          onOpenChange={(next, details) => {
            if (pending) details.cancel();
            else if (!next) close();
          }}
        >
          <DialogContent
            size="md"
            showCloseButton={false}
            aria-describedby={undefined}
            className="h-[min(42rem,calc(100dvh-2rem))] max-w-md bg-background px-5 pb-5"
          >
            <DialogTitle className="shrink-0 truncate pt-4 text-body-sm font-medium">
              {title}（{space.name}）
            </DialogTitle>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <SpaceRpcProvider spaceId={space.id}>
                <CreateGroupForm bots={bots} onCancel={close} onCreate={create} />
              </SpaceRpcProvider>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

function modelDisplay(bot: ListedBot | undefined): string {
  if (!bot?.modelId) return "";
  return bot.modelProvider ? `${bot.modelProvider} / ${bot.modelId}` : bot.modelId;
}

export function PeopleDirectory({
  embedded = false,
  initialCategory = "agents",
}: {
  embedded?: boolean;
  initialCategory?: PeopleCategory;
}) {
  const { t } = useLingui();
  const rail = useAppRail();
  const queries = useSpaceQueries();
  const [category, setCategory] = useState<PeopleCategory>(initialCategory);
  const bound = useBoundSpaceId();
  const user = useQueryUserId();
  const [, setSelection] = useState(selectedSpaceId);
  const listener = category === "crews" && bound === undefined ? window : null;
  const refreshSpace = () => setSelection(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refreshSpace);
  useEventListener(listener, "storage", refreshSpace);
  const [spaceFilter, setSpaceFilter] = useState<string>("all");
  const [queryText, setQueryText] = useState("");
  const [editing, setEditing] = useState<{ kind: "agent" | "crew"; id: string } | null>(null);

  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const activeSpaceId = spacesQuery.data?.current?.id ?? "";
  const scope = bound === undefined ? selectedSpaceId() : bound;
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const orgsQuery = useQuery(queries.organizations.list.queryOptions());
  const skillsQuery = useQuery(queries.agentSkills.list.queryOptions());
  const mcpQuery = useQuery(queries.mcp.servers.list.queryOptions());
  const meQuery = useQuery(queries.me.queryOptions());
  const computerProviderQuery = useQuery({
    ...queries.computerProvider.get.queryOptions(),
    enabled: Boolean(meQuery.data?.isAdmin),
  });

  const activeOrgId = orgsQuery.data?.activeOrganizationId ?? "";
  const orgMembersQuery = useQuery({
    ...queries.organizations.members.list.queryOptions({
      input: activeOrgId ? { organizationId: activeOrgId } : skipToken,
    }),
    enabled: Boolean(activeOrgId),
  });

  const currentSpaceId = spacesQuery.data?.current?.id ?? "";
  const spaceMembersQuery = useQuery({
    ...queries.spaces.members.list.queryOptions({
      input: !activeOrgId && currentSpaceId ? { spaceId: currentSpaceId } : skipToken,
    }),
    enabled: !activeOrgId && Boolean(currentSpaceId),
  });

  const spaces = spacesQuery.data?.spaces ?? [];
  const detailedBots = useMemo(
    () => new Map((botsQuery.data ?? []).map((bot) => [bot.id, bot])),
    [botsQuery.data],
  );
  const detailedGroups = useMemo(
    () => new Map((groupsQuery.data ?? []).map((group) => [group.id, group])),
    [groupsQuery.data],
  );

  const skillsCount = skillsQuery.data?.length ?? 0;
  const mcpServers = mcpQuery.data ?? [];
  const currentUserId = meQuery.data?.userId ?? null;

  const agents = useMemo<AgentDirectoryRow[]>(() => {
    const rows: AgentDirectoryRow[] = [];
    const seen = new Set<string>();
    const addBot = (bot: SpaceBot | ListedBot, spaceName: string) => {
      if (seen.has(bot.id)) return;
      seen.add(bot.id);
      const detail = detailedBots.get(bot.id);
      const toolsCount = mcpServers.filter((server) => server.enabled).length;
      rows.push({
        id: bot.id,
        spaceId: bot.spaceId,
        spaceName,
        name: bot.name,
        title: detail?.title ?? bot.title ?? "",
        description: detail?.description ?? "",
        status: detail?.status ?? bot.status ?? "idle",
        pinned: detail?.pinned ?? bot.pinned ?? false,
        modelLabel: modelDisplay(detail),
        ownerId: detail?.ownerId ?? null,
        computerMode: detail?.computerMode ?? "team",
        skillsCount,
        toolsCount,
      });
    };
    for (const space of spaces) {
      for (const bot of space.bots ?? []) {
        addBot(bot, space.name);
      }
    }
    const currentSpaceName = spacesQuery.data?.current?.name ?? t`Current space`;
    for (const bot of botsQuery.data ?? []) {
      addBot(bot, currentSpaceName);
    }
    return rows;
  }, [
    spaces,
    detailedBots,
    botsQuery.data,
    spacesQuery.data?.current?.name,
    mcpServers,
    skillsCount,
    t,
  ]);

  const crews = useMemo<CrewDirectoryRow[]>(() => {
    const rows: CrewDirectoryRow[] = [];
    const seen = new Set<string>();
    const addGroup = (group: SpaceGroup, spaceName: string) => {
      if (seen.has(group.id)) return;
      seen.add(group.id);
      const candidate = detailedGroups.get(group.id);
      const detail = candidate?.spaceId === group.spaceId ? candidate : undefined;
      // Keep the leader and membership from one snapshot. A null leader revokes the old choice.
      const roster = detail ?? group;
      rows.push({
        id: group.id,
        spaceId: group.spaceId,
        spaceName,
        name: group.name,
        description: detail?.description ?? "",
        pinned: detail?.pinned ?? group.pinned ?? false,
        sharedTaskDirectory: detail?.sharedTaskDirectory ?? true,
        members: roster.members,
        leaderBotId: roster.leaderBotId,
        leaderConfirmed: roster.leaderConfirmed,
      });
    };
    for (const space of spaces) {
      for (const group of space.groups ?? []) {
        addGroup(group, space.name);
      }
    }
    const currentSpaceName = spacesQuery.data?.current?.name ?? t`Current space`;
    for (const group of groupsQuery.data ?? []) {
      addGroup(group, currentSpaceName);
    }
    return rows;
  }, [spaces, detailedGroups, groupsQuery.data, spacesQuery.data?.current?.name, t]);

  const people = useMemo(() => {
    if (orgMembersQuery.data?.members) {
      return orgMembersQuery.data.members.map((member) => ({
        userId: member.userId,
        name: accountDisplay(member, t`Member`).label,
        email: member.email ?? "",
        role: member.role,
      }));
    }
    return (spaceMembersQuery.data?.members ?? []).map((member) => ({
      userId: member.userId,
      name: accountDisplay(member, t`Member`).label,
      email: member.email ?? "",
      role: member.role,
    }));
  }, [orgMembersQuery.data?.members, spaceMembersQuery.data?.members, t]);

  const computers = useMemo(() => {
    const rows: {
      id: string;
      name: string;
      mode: string;
      spaceName: string;
      status: string;
      modelLabel: string;
    }[] = [];
    for (const agent of agents) {
      if (agent.computerMode === "none") continue;
      rows.push({
        id: agent.id,
        name: agent.name,
        mode: agent.computerMode,
        spaceName: agent.spaceName,
        status: agent.status,
        modelLabel: agent.modelLabel,
      });
    }
    return rows;
  }, [agents]);

  const needle = queryText.trim().toLowerCase();

  const filteredAgents = useMemo(
    () =>
      agents.filter((row) => {
        if (spaceFilter === "mine" && currentUserId && row.ownerId !== currentUserId) return false;
        if (spaceFilter !== "all" && spaceFilter !== "mine" && row.spaceId !== spaceFilter) {
          return false;
        }
        if (!needle) return true;
        return (
          row.name.toLowerCase().includes(needle) ||
          row.title.toLowerCase().includes(needle) ||
          row.description.toLowerCase().includes(needle) ||
          row.modelLabel.toLowerCase().includes(needle) ||
          row.spaceName.toLowerCase().includes(needle)
        );
      }),
    [agents, spaceFilter, currentUserId, needle],
  );

  const filteredCrews = useMemo(
    () =>
      crews.filter((row) => {
        if (spaceFilter !== "all" && spaceFilter !== "mine" && row.spaceId !== spaceFilter) {
          return false;
        }
        if (!needle) return true;
        return (
          row.name.toLowerCase().includes(needle) ||
          row.description.toLowerCase().includes(needle) ||
          row.spaceName.toLowerCase().includes(needle) ||
          row.members.some((member) => member.name.toLowerCase().includes(needle))
        );
      }),
    [crews, spaceFilter, needle],
  );

  const filteredPeople = useMemo(
    () =>
      people.filter((person) => {
        if (!needle) return true;
        return (
          person.name.toLowerCase().includes(needle) ||
          person.email.toLowerCase().includes(needle) ||
          person.role.toLowerCase().includes(needle)
        );
      }),
    [people, needle],
  );

  const filteredComputers = useMemo(
    () =>
      computers.filter((item) => {
        if (!needle) return true;
        return (
          item.name.toLowerCase().includes(needle) ||
          item.spaceName.toLowerCase().includes(needle) ||
          item.mode.toLowerCase().includes(needle)
        );
      }),
    [computers, needle],
  );

  const loadError = spacesQuery.error ?? botsQuery.error ?? groupsQuery.error;
  const isLoading = spacesQuery.isPending && botsQuery.isPending;

  const content = (
    <div className="flex min-h-0 flex-1 flex-col gap-6 lg:flex-row" data-testid="people-directory">
      <aside className="w-full shrink-0 space-y-5 lg:w-60" aria-label={t`Directory categories`}>
        <div className="space-y-1">
          <p className="px-2 text-caption font-medium uppercase tracking-wide text-muted-foreground">
            <Trans>Directory</Trans>
          </p>
          <CategoryButton
            active={category === "agents"}
            icon={Bot}
            label={t`Agents`}
            count={agents.length}
            onClick={() => {
              setCategory("agents");
              setSpaceFilter("all");
            }}
          />
          {category === "agents" && spaces.length > 0 ? (
            <div className="ml-6 space-y-0.5 border-l pl-2">
              <SubFilterButton
                active={spaceFilter === "all"}
                label={t`All spaces`}
                count={agents.length}
                onClick={() => setSpaceFilter("all")}
              />
              {currentUserId ? (
                <SubFilterButton
                  active={spaceFilter === "mine"}
                  label={t`Mine`}
                  count={agents.filter((row) => row.ownerId === currentUserId).length}
                  onClick={() => setSpaceFilter("mine")}
                />
              ) : null}
              {spaces.map((space) => (
                <SubFilterButton
                  key={space.id}
                  active={spaceFilter === space.id}
                  label={space.name}
                  count={agents.filter((row) => row.spaceId === space.id).length}
                  onClick={() => setSpaceFilter(space.id)}
                />
              ))}
            </div>
          ) : null}

          <CategoryButton
            active={category === "crews"}
            icon={Users}
            label={t`Crews`}
            count={crews.length}
            onClick={() => {
              setCategory("crews");
              setSpaceFilter("all");
            }}
          />
          {category === "crews" && spaces.length > 0 ? (
            <div className="ml-6 space-y-0.5 border-l pl-2">
              <SubFilterButton
                active={spaceFilter === "all"}
                label={t`All spaces`}
                count={crews.length}
                onClick={() => setSpaceFilter("all")}
              />
              {spaces.map((space) => (
                <SubFilterButton
                  key={space.id}
                  active={spaceFilter === space.id}
                  label={space.name}
                  count={crews.filter((row) => row.spaceId === space.id).length}
                  onClick={() => setSpaceFilter(space.id)}
                />
              ))}
            </div>
          ) : null}

          <CategoryButton
            active={category === "people"}
            icon={User}
            label={t`People`}
            count={people.length}
            onClick={() => {
              setCategory("people");
              setSpaceFilter("all");
            }}
          />
          <CategoryButton
            active={category === "computers"}
            icon={Cpu}
            label={t`Computers`}
            count={computers.length}
            onClick={() => {
              setCategory("computers");
              setSpaceFilter("all");
            }}
          />
        </div>
      </aside>

      <div className="min-w-0 flex-1 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t`Search directory`}
              value={queryText}
              onChange={(event) => setQueryText(event.target.value)}
              placeholder={t`Search agents, crews, people or computers`}
              className="pl-9"
            />
          </div>
          {category === "crews" &&
          spacesQuery.isSuccess &&
          botsQuery.isSuccess &&
          (!scope || scope === activeSpaceId) &&
          (spaceFilter === "all" || spaceFilter === activeSpaceId) ? (
            <CreateCrew
              key={JSON.stringify([user, scope, activeSpaceId])}
              space={spacesQuery.data.current}
              bots={botsQuery.data}
              onCreated={() => setQueryText("")}
            />
          ) : null}
          {category === "agents" ? (
            <Link to="/app" className={buttonVariants({ variant: "secondary" })}>
              <Plus className="size-4" />
              <Trans>New agent</Trans>
            </Link>
          ) : null}
          {category === "people" ? (
            <Link
              to="/app/board/settings/spaces"
              className={buttonVariants({ variant: "secondary" })}
            >
              <Trans>Manage spaces</Trans>
            </Link>
          ) : null}
        </div>

        {loadError ? <Notice tone="error">{errorText(loadError)}</Notice> : null}
        {isLoading ? (
          <div className="flex items-center gap-2 py-8 text-body-sm text-muted-foreground">
            <Spinner />
            <Trans>Loading</Trans>
          </div>
        ) : null}

        {!isLoading && category === "agents" ? (
          <section className="space-y-2" aria-label={t`Agents`}>
            {filteredAgents.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
                <Trans>No matching agents</Trans>
              </p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {filteredAgents.map((agent) => (
                  <li
                    key={agent.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{agent.name}</span>
                        {agent.title ? (
                          <span className="text-caption text-muted-foreground">{agent.title}</span>
                        ) : null}
                        <Badge variant="outline">{agent.spaceName}</Badge>
                        {agent.pinned ? (
                          <Badge variant="secondary">
                            <Trans>Pinned</Trans>
                          </Badge>
                        ) : null}
                      </div>
                      {agent.description ? (
                        <p className="truncate text-caption text-muted-foreground">
                          {agent.description}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
                        <span>{agent.modelLabel || t`Workspace default model`}</span>
                        <span>{t`${agent.skillsCount} skills`}</span>
                        <span>{t`${agent.toolsCount} tools`}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {!activeSpaceId || agent.spaceId === activeSpaceId ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditing({ kind: "agent", id: agent.id })}
                        >
                          <Settings2 className="size-3.5" />
                          <Trans>设置</Trans>
                        </Button>
                      ) : null}
                      <Link
                        to="/app/board?detail=new"
                        className={buttonVariants({ variant: "ghost", size: "sm" })}
                      >
                        <Trans>Assign task</Trans>
                      </Link>
                      <Link
                        to={`/app/${agent.id}`}
                        className={buttonVariants({ variant: "secondary", size: "sm" })}
                      >
                        <MessageSquare className="size-3.5" />
                        <Trans>Chat</Trans>
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {!isLoading && category === "crews" ? (
          <section className="space-y-2" aria-label={t`Crews`}>
            {filteredCrews.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
                <Trans>No matching crews</Trans>
              </p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {filteredCrews.map((crew) => (
                  <li
                    key={crew.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{crew.name}</span>
                        <Badge variant="outline">{crew.spaceName}</Badge>
                        <Badge variant="secondary">{t`${crew.members.length} members`}</Badge>
                        {crew.sharedTaskDirectory ? (
                          <span className="text-caption text-muted-foreground">
                            <Trans>Shared task directory</Trans>
                          </span>
                        ) : null}
                      </div>
                      {crew.description ? (
                        <p className="truncate text-caption text-muted-foreground">
                          {crew.description}
                        </p>
                      ) : null}
                      <CrewMembers {...crew} />
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {!activeSpaceId || crew.spaceId === activeSpaceId ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditing({ kind: "crew", id: crew.id })}
                        >
                          <Settings2 className="size-3.5" />
                          <Trans>设置</Trans>
                        </Button>
                      ) : null}
                      <Link
                        to={`/app/g/${crew.id}`}
                        className={buttonVariants({ variant: "secondary", size: "sm" })}
                      >
                        <MessageSquare className="size-3.5" />
                        <Trans>Chat</Trans>
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {!isLoading && category === "people" ? (
          <section className="space-y-3" aria-label={t`People`}>
            {orgMembersQuery.data?.invitations?.length ? (
              <p className="text-caption text-muted-foreground">
                {t`${orgMembersQuery.data.invitations.length} pending invitations`}
              </p>
            ) : null}
            {filteredPeople.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
                <Trans>No matching people</Trans>
              </p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {filteredPeople.map((person) => (
                  <li
                    key={person.userId}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-foreground">{person.name}</p>
                      {person.email ? (
                        <p className="text-caption text-muted-foreground">{person.email}</p>
                      ) : null}
                    </div>
                    <Badge variant="secondary">
                      {person.role === "owner" ? (
                        <Trans>Owner</Trans>
                      ) : person.role === "admin" ? (
                        <Trans>Admin</Trans>
                      ) : (
                        <Trans>Member</Trans>
                      )}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {!isLoading && category === "computers" ? (
          <section className="space-y-3" aria-label={t`Computers`}>
            {computerProviderQuery.data ? (
              <div className="rounded-lg border bg-muted/30 px-4 py-3 text-body-sm">
                <span className="font-medium text-foreground">
                  <Trans>Compute runtime</Trans>
                </span>
                <span className="ml-2 text-muted-foreground">
                  {computerProviderQuery.data.provider ?? t`Local host`}
                </span>
              </div>
            ) : null}
            {filteredComputers.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
                <Trans>No active computers</Trans>
              </p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {filteredComputers.map((computer) => (
                  <li
                    key={computer.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{computer.name}</span>
                        <Badge variant="outline">{computer.spaceName}</Badge>
                        <Badge variant="secondary">
                          {computer.mode === "dedicated" ? (
                            <Trans>Dedicated computer</Trans>
                          ) : (
                            <Trans>Team computer</Trans>
                          )}
                        </Badge>
                      </div>
                      <p className="text-caption text-muted-foreground">
                        {computer.modelLabel || t`Workspace default model`}
                      </p>
                    </div>
                    <Badge variant="outline">{computer.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
      </div>
      {editing?.kind === "agent" ? (
        <AgentSettingsDrawer botId={editing.id} onClose={() => setEditing(null)} />
      ) : null}
      {editing?.kind === "crew" ? (
        <CrewSettingsDrawer groupId={editing.id} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );

  if (embedded) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <header>
          <SectionHeading as="h2" variant="heading">
            <Trans>People and resources</Trans>
          </SectionHeading>
          <p className="mt-1 text-body-sm text-muted-foreground">
            <Trans>Browse agents, crews, teammates and computers across your workspace.</Trans>
          </p>
        </header>
        {content}
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header app-drag">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <div className="flex items-center gap-2">
          <Users className="size-4 text-primary" />
          <h1 className="text-body font-semibold">
            <Trans>成员与资源</Trans>
          </h1>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">{content}</main>
    </div>
  );
}

export function PeopleDirectoryPage() {
  return <PeopleDirectory />;
}

function CategoryButton({
  active,
  icon: Icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  icon: typeof Bot;
  label: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-active={active || undefined}
      className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-body-sm transition-colors ${
        active ? "bg-primary/10 font-medium text-primary" : "text-foreground hover:bg-muted"
      }`}
    >
      <span className="flex items-center gap-2">
        <Icon className="size-4" />
        <span>{label}</span>
      </span>
      <span className="tabular-nums text-caption text-muted-foreground">{count}</span>
    </button>
  );
}

function SubFilterButton({
  active,
  label,
  count,
  onClick,
}: {
  active: boolean;
  label: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-caption transition-colors ${
        active
          ? "bg-muted font-medium text-foreground"
          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      }`}
    >
      <span className="truncate">{label}</span>
      <span className="tabular-nums">{count}</span>
    </button>
  );
}
