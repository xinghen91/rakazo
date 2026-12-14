import { Trans, useLingui } from "@lingui/react/macro";
import type { BotTemplateListing, ListedBot, Space } from "@rakazo/contracts";
import {
  BUSINESS_PLANNING_PRESETS,
  DEFAULT_NEW_BOT_AVATAR_SET,
  FIRST_BOT_SPAWN_KEY,
  memberLimits,
  RunStatus,
} from "@rakazo/contracts";
import { accountDisplay, followStream, refreshQueriesAfterSignal } from "@rakazo/core";
import { runStatusLabel } from "@rakazo/i18n/activity";
import {
  Badge,
  BotAvatar,
  Button,
  buttonVariants,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyTitle,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Compass,
  History,
  LayoutTemplate,
  LockKeyhole,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Search,
  Settings2,
  Store,
  TicketPlus,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useBotTemplateCopy } from "../../../components/bot-templates/bot-template-copy";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { IconTooltip } from "../../../components/IconTooltip";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { selectSpace } from "../../../lib/query/rpc";
import { spaceChanged } from "../../../lib/query/space-changes";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useWorkspaceApps } from "../../../lib/use-lab";
import { CreateBotDialog } from "../../shell/bots/create-bot-dialog";
import { AgentSettingsDrawer } from "../AgentCrewSettingsDrawers";
import { AgentProfile } from "./AgentManagementPageProfile";
import { AgentTemplateMarket } from "./AgentManagementPageTemplates";
import type { MarketVisit } from "./MarketplacePageLinks";
import { marketplaceEntry } from "./MarketplacePageLinks";

type View = "all" | "planners" | "shared" | "private" | "archived";
type Action = "profile" | "history" | "assign" | "settings" | "archive" | "restore";
type TemplateOrigin = { name: string; version: number; instructions: string };

export function AgentManagementPage({ visit }: { visit?: MarketVisit }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const userId = useQueryUserId();
  const bound = useBoundSpaceId();
  const client = useQueryClient();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const [chosen, setChosen] = useState<string>();
  if (navigation.error)
    return (
      <Notice tone="error">
        {errorText(navigation.error)}{" "}
        <Button variant="text" onClick={() => void navigation.refetch()}>
          <Trans>Retry</Trans>
        </Button>
      </Notice>
    );
  if (!navigation.data) return <Spinner aria-label={t`Loading spaces`} />;
  const { spaces, current } = navigation.data;
  const space = spaces.find((entry) => entry.id === (bound ?? chosen ?? current.id));
  if (!space)
    return (
      <Notice tone="warning">
        <Trans>This space is no longer available.</Trans>
      </Notice>
    );
  return (
    <SpaceRpcProvider key={`${userId}:${space.id}`} spaceId={space.id}>
      <AgentRoster
        visit={visit}
        space={space}
        spaces={bound ? [space] : spaces}
        onSwitch={(id) => {
          if (!spaces.some((entry) => entry.id === id) || !selectSpace(id)) {
            toast.error(t`Could not switch spaces`);
            return;
          }
          setChosen(id);
          void client.invalidateQueries({ queryKey: queries.spaces.list.key() });
        }}
      />
    </SpaceRpcProvider>
  );
}

function AgentRoster({
  visit,
  space,
  spaces,
  onSwitch,
}: {
  visit?: MarketVisit;
  space: Space;
  spaces: Space[];
  onSwitch: (id: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const templateCopy = useBotTemplateCopy();
  const board = useWorkspaceApps().some((app) => app.id === "board");
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<"new" | "market" | { action: Action; id: string } | null>(
    visit?.bot ? { action: "profile", id: visit.bot } : visit ? "market" : null,
  );
  const [templateOrigins, setTemplateOrigins] = useState<Record<string, TemplateOrigin>>({});
  const active = useQuery({ ...queries.bots.list.queryOptions(), refetchOnWindowFocus: "always" });
  const archived = useQuery({
    ...queries.bots.listArchived.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const members = useQuery(
    queries.spaces.members.list.queryOptions({ input: { spaceId: space.id } }),
  );
  const me = useQuery(queries.me.queryOptions());
  const policy = useQuery({ ...queries.spacePolicy.get.queryOptions(), refetchOnMount: "always" });
  const models = useQuery(queries.models.list.queryOptions());
  const limits = memberLimits(policy.data);
  const canCreate = policy.isSuccess && !limits.botsLocked;
  const [offline, setOffline] = useState(false);

  useEffect(
    () =>
      followStream(
        (signal) => queries.notifications.subscribe.call(undefined, { signal }),
        (frame) => {
          setOffline(false);
          if (frame.type === "roster" || frame.type === "runs") {
            void refreshQueriesAfterSignal(client, { queryKey: queries.bots.list.key() });
          }
          if (frame.type === "roster") {
            for (const queryKey of [
              queries.bots.listArchived.key(),
              queries.spaces.members.list.key(),
              queries.spacePolicy.get.key(),
            ]) {
              void refreshQueriesAfterSignal(client, { queryKey });
            }
          }
          if (
            frame.type === "capabilities" ||
            frame.type === "board" ||
            frame.type === "runs" ||
            frame.type === "routines" ||
            frame.type === "botTemplates" ||
            frame.type === "preferences" ||
            frame.type === "deploymentModel"
          ) {
            void spaceChanged(frame.type, client);
          }
        },
        () => setOffline(true),
      ),
    [client, queries],
  );

  const change = useSave({
    save: ({ id, restore }: { id: string; restore: boolean }, rpc) =>
      restore ? rpc.bots.restore({ botId: id }) : rpc.bots.archive({ botId: id }),
    stale: [
      queries.bots.list.key(),
      queries.bots.listArchived.key(),
      queries.spaces.list.key(),
      queries.bots.get.key(),
      queries.bots.templates.key(),
      queries.routines.list.key(),
    ],
    onSaved: (_, input) => {
      setModal(null);
      setView(input.restore ? "all" : "archived");
      toast.success(input.restore ? t`Agent restored` : t`Agent archived`);
    },
    failed: t`Could not update the agent`,
  });

  const toggleTaskAssignment = useSave({
    save: ({ id, paused }: { id: string; paused: boolean }, rpc) =>
      rpc.bots.update({ botId: id, taskAssignmentPaused: paused }),
    stale: [queries.bots.list.key(), queries.bots.get.key()],
    onSaved: (_, input) => {
      toast.success(input.paused ? t`Task assignment paused` : t`Task assignment resumed`);
    },
    failed: t`Could not update task assignment`,
  });

  const provisionBusinessPlanners = useSave({
    save: async (presets: readonly (typeof BUSINESS_PLANNING_PRESETS)[number][], rpc) => {
      for (const preset of presets) {
        await rpc.bots.create({
          name: preset.defaultName,
          description: preset.description,
          instructions: preset.instructions,
          color: preset.color,
          spawnKey: preset.spawnKey,
          conversationMode: "shared",
          fleetManagement: true,
          planningRole: {
            businessKey: preset.businessKey,
            businessLabel: preset.businessLabel,
            roleLabel: preset.roleLabel,
          },
        });
      }
      return presets.length;
    },
    stale: [queries.bots.list.key(), queries.spaces.list.key()],
    onSaved: (count) => {
      toast.success(t`已补齐 ${count} 个业务规划设计智能体`);
    },
    failed: t`补齐业务规划设计智能体失败`,
  });

  const owners = new Map(
    members.data?.members.map((member) => [member.userId, accountDisplay(member, t`Member`).label]),
  );
  const bots = (active.data ?? []).filter((bot) => bot.spaceId === space.id && !bot.archivedAt);
  const past = (archived.data ?? []).filter((bot) => bot.spaceId === space.id && bot.archivedAt);
  const plannerBots = bots.filter((bot) => Boolean(bot.planningRole));
  const missingPlanningPresets = BUSINESS_PLANNING_PRESETS.filter(
    (preset) =>
      !bots.some(
        (bot) =>
          bot.planningRole?.businessKey === preset.businessKey || bot.spawnKey === preset.spawnKey,
      ),
  );
  const selected = modal && typeof modal === "object" ? modal : null;
  const target = selected && [...bots, ...past].find((bot) => bot.id === selected.id);
  const cachedTemplates = client.getQueryData<BotTemplateListing[]>(
    queries.bots.templates.queryKey(),
  );
  const resolveModel = (bot?: Pick<ListedBot, "modelProvider" | "modelId">) => {
    if (!policy.isSuccess) {
      return { model: t`Unverified`, modelSource: t`Policy unavailable` };
    }
    const botModel =
      bot?.modelProvider && bot.modelId ? { provider: bot.modelProvider, id: bot.modelId } : null;
    const defaultModel =
      me.data?.defaultProvider && me.data?.defaultModel
        ? { provider: me.data.defaultProvider, id: me.data.defaultModel }
        : null;
    const activeModel = limits.model
      ? { provider: limits.model.provider, id: limits.model.modelId }
      : (botModel ?? defaultModel);
    const modelSource = limits.model
      ? t`Locked by space`
      : botModel
        ? t`Agent override`
        : t`Space default`;
    if (!activeModel) {
      return {
        model: !me.isSuccess || !models.isSuccess ? t`Unverified` : t`Space default`,
        modelSource,
      };
    }
    const matched = models.data?.find(
      (entry) => entry.provider === activeModel.provider && entry.id === activeModel.id,
    );
    if (matched) {
      return { model: matched.label || matched.id, modelSource };
    }
    return {
      model: me.isSuccess && models.isSuccess ? t`${activeModel.id} (Unverified)` : t`Unverified`,
      modelSource,
    };
  };
  const spaceModel = resolveModel();
  const formatRunModel = (provider?: string | null, modelId?: string | null) => {
    if (!modelId) return null;
    const matched = models.data?.find(
      (entry) => (!provider || entry.provider === provider) && entry.id === modelId,
    );
    return matched?.label || modelId;
  };
  const instructionSourceOf = (bot: ListedBot) => {
    const cached = cachedTemplates?.find((item) => item.botId === bot.id);
    const origin =
      templateOrigins[bot.id] ??
      (cached
        ? {
            name: templateCopy(cached).name,
            version: cached.version,
            instructions: cached.instructions,
          }
        : undefined);
    const currentInstructions = bot.instructions?.trim() ?? "";
    if (origin) {
      if (!currentInstructions)
        return t`Cleared (from template: ${origin.name} v${origin.version})`;
      return currentInstructions === origin.instructions.trim()
        ? t`Template: ${origin.name} (v${origin.version})`
        : t`Customized from template: ${origin.name} (v${origin.version})`;
    }
    if (bot.templateOrigin?.kind === "template") {
      const label = bot.templateOrigin.label || bot.templateOrigin.templateId || t`Template`;
      const version = bot.templateOrigin.version;
      if (!currentInstructions) {
        return version
          ? t`Cleared (from template: ${label} v${version})`
          : t`Cleared (from template: ${label})`;
      }
      if (bot.templateOrigin.customized) {
        return version
          ? t`Customized from template: ${label} (v${version})`
          : t`Customized from template: ${label}`;
      }
      return version ? t`Template: ${label} (v${version})` : t`Template: ${label}`;
    }
    if (bot.templateOrigin?.kind === "preset") {
      if (!currentInstructions) return t`Default system prompt`;
      if (bot.templateOrigin.templateId === FIRST_BOT_SPAWN_KEY)
        return t`Default onboarding instructions`;
      return bot.templateOrigin.label
        ? t`Preset: ${bot.templateOrigin.label}`
        : t`Default onboarding instructions`;
    }
    if (currentInstructions) {
      if (bot.spawnKey === FIRST_BOT_SPAWN_KEY) return t`Default onboarding instructions`;
      if (bot.parentBotId) return t`Custom instructions (child agent)`;
      return t`Custom agent instructions`;
    }
    return t`Default system prompt`;
  };
  const details = (bot: ListedBot) => {
    const status = RunStatus.safeParse(bot.status);
    const { model, modelSource } = resolveModel(bot);
    return {
      bot,
      model,
      modelSource,
      instructionSource: instructionSourceOf(bot),
      owner: owners.get(bot.ownerId ?? "") ?? t`Unknown`,
      computer: bot.computerMode === "dedicated" ? t`Dedicated computer` : t`Team computer`,
      visibility: bot.conversationMode === "private" ? t`Private` : t`Shared`,
      status: bot.archivedAt
        ? t`Archived`
        : bot.status === "idle"
          ? t`Idle`
          : status.success
            ? runStatusLabel(status.data)
            : t`Unknown`,
      editable: bot.conversationMode === "shared" || bot.canChangeConversationMode === true,
    };
  };
  const query = search.trim().toLocaleLowerCase();
  const entries = (view === "archived" ? past : bots)
    .filter((bot) => {
      if (view === "all" || view === "archived") return true;
      if (view === "planners") return Boolean(bot.planningRole);
      return view === bot.conversationMode;
    })
    .map(details)
    .filter(
      ({ bot, owner, model, modelSource, visibility }) =>
        !query ||
        [
          bot.name,
          bot.title,
          bot.description,
          bot.planningRole?.businessLabel,
          bot.planningRole?.businessKey,
          bot.planningRole?.roleLabel,
          owner,
          model,
          modelSource,
          visibility,
        ].some((text) => text?.toLocaleLowerCase().includes(query)),
    )
    .sort(
      (left, right) =>
        Number(Boolean(right.bot.planningRole)) - Number(Boolean(left.bot.planningRole)),
    );
  const source = view === "archived" ? archived : active;
  const failures = [members, policy, models, me].filter((query) => query.isError);
  const close = () => {
    change.reset();
    setModal(null);
  };
  function show(bot: ListedBot, action: Action) {
    change.reset();
    setModal({ id: bot.id, action });
  }
  function configure(bot: ListedBot, template?: BotTemplateListing) {
    if (template) {
      const label = templateCopy(template).name;
      setTemplateOrigins((current) => ({
        ...current,
        [bot.id]: { name: label, version: template.version, instructions: template.instructions },
      }));
    }
    if (bot.spaceId !== space.id) {
      close();
      toast.error(t`The agent belongs to another space.`);
      return;
    }
    setView("all");
    setSearch("");
    show(bot, details(bot).editable ? "settings" : "profile");
  }

  return (
    <section
      className="app-no-drag @container mx-auto flex w-full max-w-5xl flex-col gap-5"
      data-testid="agent-management"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <SectionHeading as="h2" variant="heading">
            <Trans>Agents</Trans>
          </SectionHeading>
          {spaces.length > 1 ? (
            <OptionSelect
              aria-label={t`Space`}
              value={space.id}
              options={spaces.map(({ id, name }) => ({ value: id, label: name }))}
              onValueChange={onSwitch}
              className="max-w-52"
            />
          ) : (
            <span className="truncate text-body-sm text-muted-foreground">{space.name}</span>
          )}
        </div>
        {canCreate ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setModal("market")}>
              <LayoutTemplate data-icon="inline-start" />
              <Trans>Use template</Trans>
            </Button>
            <Link
              className={buttonVariants({ variant: "secondary" })}
              to={marketplaceEntry("agents", "/app/board/settings/agents", space.id)}
            >
              <Store data-icon="inline-start" />
              <Trans>从市场安装</Trans>
            </Link>
            <Button onClick={() => setModal("new")}>
              <Plus data-icon="inline-start" />
              <Trans>New agent</Trans>
            </Button>
          </div>
        ) : null}
      </header>
      {limits.botsLocked ? (
        <Notice tone="warning">
          <Trans>Only space owners can create agents here.</Trans>
        </Notice>
      ) : null}
      {offline ? (
        <Notice tone="warning">
          <Trans>Live updates unavailable. Reopen this page to refresh.</Trans>
        </Notice>
      ) : null}
      {failures.length ? (
        <Notice tone="error">
          {errorText(failures[0]?.error)}{" "}
          <Button
            variant="text"
            onClick={() => {
              for (const failure of failures) void failure.refetch();
            }}
          >
            <Trans>Retry</Trans>
          </Button>
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={view} onValueChange={(value) => setView(value as View)}>
          <TabsList aria-label={t`Agent visibility`}>
            {(
              [
                ["all", t`Active`],
                ["planners", t`规划设计 (${plannerBots.length})`],
                ["shared", t`Shared`],
                ["private", t`Private`],
                ["archived", t`Archived`],
              ] as const
            ).map(([key, label]) => (
              <TabsTrigger key={key} value={key}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative min-w-0 flex-1 basis-52 @2xl:max-w-72">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t`Search agents`}
            placeholder={t`Name, role, owner or model`}
            className="ps-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>
      {view !== "archived" &&
      (plannerBots.length > 0 || (canCreate && missingPlanningPresets.length > 0)) ? (
        <div
          className="flex flex-col gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3.5"
          data-testid="business-planners-summary"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-body-sm font-medium">
              <Compass className="size-4 text-primary" />
              <span>
                <Trans>各业务规划设计智能体</Trans>
              </span>
              <Badge variant="secondary">{plannerBots.length}</Badge>
            </div>
            {canCreate && missingPlanningPresets.length > 0 ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={provisionBusinessPlanners.pending}
                onClick={() => provisionBusinessPlanners.run(missingPlanningPresets)}
              >
                <Plus data-icon="inline-start" />
                <Trans>补齐默认业务规划智能体 ({missingPlanningPresets.length})</Trans>
              </Button>
            ) : null}
          </div>
          {plannerBots.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {plannerBots.map((bot) => (
                <button
                  key={bot.id}
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-background px-2.5 py-1 text-label transition hover:border-primary/50"
                  onClick={() => show(bot, details(bot).editable ? "settings" : "profile")}
                >
                  <BotAvatar
                    identity={bot.id}
                    color={bot.color}
                    avatarSet={bot.avatarSet}
                    size={18}
                  />
                  <span className="font-medium text-foreground">{bot.name}</span>
                  <Badge variant="secondary" className="bg-primary/10 text-primary">
                    {bot.planningRole?.businessLabel}
                  </Badge>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-label text-muted-foreground">
              <Trans>
                当前空间尚未标记各业务的规划设计智能体。点击右上角补齐，或在任意 Agent
                设置中勾选“业务规划设计智能体”标记。
              </Trans>
            </p>
          )}
        </div>
      ) : null}
      {source.isPending ? (
        <Spinner aria-label={t`Loading agents`} />
      ) : source.error ? (
        <Notice tone="error">
          {errorText(source.error)}{" "}
          <Button variant="text" onClick={() => void source.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </Notice>
      ) : !entries.length ? (
        <Empty>
          <EmptyTitle>
            {query
              ? t`No matching agents`
              : view === "archived"
                ? t`No archived agents`
                : t`No agents here yet`}
          </EmptyTitle>
        </Empty>
      ) : (
        <Table aria-label={t`Agents in ${space.name}`} className="table-fixed text-body-sm">
          <TableHeader>
            <TableRow className="text-label hover:bg-transparent">
              <TableHead>
                <Trans>Agent</Trans>
              </TableHead>
              <TableHead className="hidden w-1/4 @2xl:table-cell">
                <Trans>Model and computer</Trans>
              </TableHead>
              <TableHead className="hidden w-1/6 @3xl:table-cell">
                <Trans>Owner</Trans>
              </TableHead>
              <TableHead className="hidden w-28 @lg:table-cell">
                <Trans>Status</Trans>
              </TableHead>
              <TableHead className="w-28 text-end @lg:w-36">
                <Trans>Actions</Trans>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map(
              ({ bot, visibility, status, owner, model, modelSource, computer, editable }) => (
                <TableRow key={bot.id}>
                  <TableCell className="min-w-0 overflow-hidden">
                    <button
                      type="button"
                      className="flex w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-lg text-start focus-visible:ring-3 focus-visible:ring-ring/50"
                      aria-label={t`Profile of ${bot.name}`}
                      onClick={() => show(bot, "profile")}
                    >
                      <BotAvatar
                        identity={bot.id}
                        color={bot.color}
                        avatarSet={bot.avatarSet}
                        size={32}
                      />
                      <span className="min-w-0 flex-1 overflow-hidden">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="max-w-full truncate font-medium">{bot.name}</span>
                          {bot.planningRole ? (
                            <Badge
                              variant="secondary"
                              data-testid="agent-planning-badge"
                              title={`${bot.planningRole.roleLabel} / ${bot.planningRole.businessLabel}`}
                              className="max-w-full min-w-0 gap-1 overflow-hidden border border-primary/30 bg-primary/10 text-primary"
                            >
                              <Compass className="size-3 shrink-0" />
                              <span className="min-w-0 truncate">
                                {bot.planningRole.roleLabel} / {bot.planningRole.businessLabel}
                              </span>
                            </Badge>
                          ) : null}
                        </span>
                        <span className="block truncate text-label text-muted-foreground">
                          {bot.title || bot.description || visibility}
                          <span className="ms-2 @lg:hidden">{status}</span>
                        </span>
                      </span>
                    </button>
                  </TableCell>
                  <TableCell className="hidden @2xl:table-cell">
                    <div className="flex items-center gap-1" title={modelSource}>
                      {limits.model ? (
                        <LockKeyhole className="size-3 shrink-0" aria-label={modelSource} />
                      ) : null}
                      <span className="truncate">{model}</span>
                    </div>
                    <span className="block truncate text-label text-muted-foreground">
                      {model === modelSource ? computer : `${modelSource} (${computer})`}
                    </span>
                  </TableCell>
                  <TableCell className="hidden truncate @3xl:table-cell">{owner}</TableCell>
                  <TableCell className="hidden @lg:table-cell">
                    <span className="block truncate">{status}</span>
                    <span className="text-label text-muted-foreground">{visibility}</span>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end">
                      {bot.archivedAt ? (
                        editable ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => show(bot, "restore")}
                          >
                            <ArchiveRestore data-icon="inline-start" />
                            <Trans>Restore</Trans>
                          </Button>
                        ) : null
                      ) : (
                        <>
                          <IconTooltip label={t`Chat with ${bot.name}`}>
                            <Link
                              className={buttonVariants({ variant: "ghost", size: "icon" })}
                              to={`/app/${encodeURIComponent(bot.id)}`}
                              aria-label={t`Chat with ${bot.name}`}
                            >
                              <MessageSquare />
                            </Link>
                          </IconTooltip>
                          {board ? (
                            <IconTooltip
                              label={
                                bot.taskAssignmentPaused
                                  ? t`Task assignment paused for ${bot.name}`
                                  : t`Assign to ${bot.name}`
                              }
                            >
                              <Button
                                className="hidden @lg:inline-flex"
                                variant="ghost"
                                size="icon"
                                disabled={Boolean(bot.taskAssignmentPaused)}
                                aria-label={t`Assign to ${bot.name}`}
                                onClick={() => show(bot, "assign")}
                              >
                                <TicketPlus />
                              </Button>
                            </IconTooltip>
                          ) : null}
                          {editable ? (
                            <IconTooltip label={t`Configure ${bot.name}`}>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={t`Configure ${bot.name}`}
                                onClick={() => show(bot, "settings")}
                              >
                                <Settings2 />
                              </Button>
                            </IconTooltip>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label={t`More actions for ${bot.name}`}
                                />
                              }
                            >
                              <MoreHorizontal />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => show(bot, "history")}>
                                <History />
                                <Trans>Run history</Trans>
                              </DropdownMenuItem>
                              {board ? (
                                <DropdownMenuItem
                                  className="@lg:hidden"
                                  disabled={Boolean(bot.taskAssignmentPaused)}
                                  onClick={() => show(bot, "assign")}
                                >
                                  <TicketPlus />
                                  <Trans>Assign task</Trans>
                                </DropdownMenuItem>
                              ) : null}
                              {editable ? (
                                <DropdownMenuItem onClick={() => show(bot, "archive")}>
                                  <Archive />
                                  <Trans>Archive</Trans>
                                </DropdownMenuItem>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      )}
      {visit?.bot &&
      selected?.id === visit.bot &&
      active.isSuccess &&
      archived.isSuccess &&
      !target ? (
        <Notice tone="warning">
          <Trans>此 Agent 已不可用，请返回市场重新选择。</Trans>
        </Notice>
      ) : null}
      {modal === "market" && canCreate ? (
        <AgentTemplateMarket
          verifyingPolicy={policy.isFetching}
          visit={visit}
          spaceName={space.name}
          effectiveModel={spaceModel.model}
          modelSource={spaceModel.modelSource}
          onClose={close}
          onOpen={configure}
        />
      ) : null}
      {modal === "new" && canCreate ? (
        <CreateBotDialog
          avatarSet={me.data?.botAvatarSet ?? DEFAULT_NEW_BOT_AVATAR_SET}
          bots={bots}
          spaces={[space]}
          currentSpaceId={space.id}
          onCancel={close}
          onCreate={async (input, rpc) => {
            const bot = await rpc.bots.create({ ...input, notifyOnFinish: true });
            configure(bot);
            await Promise.allSettled(
              [queries.bots.list.key(), queries.spaces.list.key()].map((queryKey) =>
                client.invalidateQueries({ queryKey }),
              ),
            );
          }}
        />
      ) : null}
      {selected?.action === "settings" &&
      (!target || details(target).editable) &&
      !target?.archivedAt ? (
        <AgentSettingsDrawer
          botId={selected.id}
          onClose={() => {
            close();
            void client.invalidateQueries({ queryKey: queries.bots.listArchived.key() });
          }}
        />
      ) : null}
      {target &&
      selected &&
      (selected.action === "profile" ||
        selected.action === "history" ||
        selected.action === "assign") ? (
        <AgentProfile
          {...details(target)}
          spaceName={space.name}
          view={selected.action}
          board={board}
          formatRunModel={formatRunModel}
          togglingTaskAssignment={toggleTaskAssignment.pending}
          onToggleTaskAssignment={
            !target.archivedAt && details(target).editable
              ? () => {
                  if (!toggleTaskAssignment.pending) {
                    toggleTaskAssignment.run({
                      id: target.id,
                      paused: !target.taskAssignmentPaused,
                    });
                  }
                }
              : undefined
          }
          onClose={close}
          onEdit={() => show(target, "settings")}
          onRestore={target.archivedAt ? () => show(target, "restore") : undefined}
        />
      ) : null}
      {target &&
      details(target).editable &&
      (selected?.action === "restore" || selected?.action === "archive") &&
      Boolean(target.archivedAt) === (selected.action === "restore") ? (
        <ConfirmDialog
          title={target.archivedAt ? t`Restore ${target.name}?` : t`Archive ${target.name}?`}
          description={
            target.archivedAt
              ? t`This agent returns to the active list without creating duplicate tasks. Your recurring automations paused by archiving will resume. One-time automations stay off.`
              : t`This agent leaves the active list and can no longer be assigned tasks. Active runs stop and automations pause, while history is kept.`
          }
          variant={target.archivedAt ? "default" : "destructive"}
          confirmLabel={target.archivedAt ? t`Restore` : t`Archive`}
          error={change.error ? errorText(change.error, t`Could not update the agent`) : undefined}
          onCancel={close}
          busy={change.pending}
          onConfirm={() => {
            if (!change.pending) change.run({ id: target.id, restore: Boolean(target.archivedAt) });
          }}
        />
      ) : null}
    </section>
  );
}
