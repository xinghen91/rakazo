import { Trans, useLingui } from "@lingui/react/macro";
import type { ListedBot, Space } from "@rakazo/contracts";
import { DEFAULT_NEW_BOT_AVATAR_SET, memberLimits, RunStatus } from "@rakazo/contracts";
import { accountDisplay, followStream, refreshQueriesAfterSignal } from "@rakazo/core";
import { runStatusLabel } from "@rakazo/i18n/activity";
import {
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
  History,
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

type View = "all" | "shared" | "private" | "archived";
type Action = "profile" | "history" | "assign" | "settings" | "archive" | "restore";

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
  const board = useWorkspaceApps().some((app) => app.id === "board");
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<"new" | "market" | { action: Action; id: string } | null>(
    visit?.bot ? { action: "profile", id: visit.bot } : visit ? "market" : null,
  );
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

  const owners = new Map(
    members.data?.members.map((member) => [member.userId, accountDisplay(member, t`Member`).label]),
  );
  const bots = (active.data ?? []).filter((bot) => bot.spaceId === space.id && !bot.archivedAt);
  const past = (archived.data ?? []).filter((bot) => bot.spaceId === space.id && bot.archivedAt);
  const selected = modal && typeof modal === "object" ? modal : null;
  const target = selected && [...bots, ...past].find((bot) => bot.id === selected.id);
  const modelLabel = (bot: ListedBot) => {
    if (!policy.isSuccess) return t`Unverified`;
    const provider = limits.model?.provider ?? bot.modelProvider ?? me.data?.defaultProvider;
    const id = limits.model?.modelId ?? bot.modelId ?? me.data?.defaultModel;
    const label = models.data?.find(
      (model) => model.provider === provider && model.id === id,
    )?.label;
    return label || (id || !me.isSuccess || !models.isSuccess ? t`Unverified` : t`Space default`);
  };
  const details = (bot: ListedBot) => {
    const status = RunStatus.safeParse(bot.status);
    return {
      bot,
      model: modelLabel(bot),
      modelSource: !policy.isSuccess
        ? t`Policy unavailable`
        : limits.model
          ? t`Locked by space`
          : bot.modelId
            ? t`Agent override`
            : t`Space default`,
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
    .filter((bot) => view === "all" || view === "archived" || view === bot.conversationMode)
    .map(details)
    .filter(
      ({ bot, owner, model }) =>
        !query ||
        [bot.name, bot.title, bot.description, owner, model].some((text) =>
          text?.toLocaleLowerCase().includes(query),
        ),
    );
  const source = view === "archived" ? archived : active;
  const failures = [members, policy, models, me].filter((query) => query.isError);
  const close = () => setModal(null);
  function show(bot: ListedBot, action: Action) {
    setModal({ id: bot.id, action });
  }
  function configure(bot: ListedBot) {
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
                  <TableCell>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2.5 rounded-lg text-start focus-visible:ring-3 focus-visible:ring-ring/50"
                      aria-label={t`Profile of ${bot.name}`}
                      onClick={() => show(bot, "profile")}
                    >
                      <BotAvatar
                        identity={bot.id}
                        color={bot.color}
                        avatarSet={bot.avatarSet}
                        size={32}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{bot.name}</span>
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
                      {computer}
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
                            <IconTooltip label={t`Assign to ${bot.name}`}>
                              <Button
                                className="hidden @lg:inline-flex"
                                variant="ghost"
                                size="icon"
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
      {visit?.bot && selected?.id === visit.bot && active.isSuccess && !target ? (
        <Notice tone="warning">
          <Trans>此 Agent 已不可用，请返回市场重新选择。</Trans>
        </Notice>
      ) : null}
      {modal === "market" && canCreate ? (
        <AgentTemplateMarket
          verifyingPolicy={policy.isFetching}
          visit={visit}
          spaceName={space.name}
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
          onClose={close}
          onEdit={() => show(target, "settings")}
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
              ? t`Your recurring automations paused by archiving will resume. One-time automations stay off.`
              : t`This agent leaves the active list. Its history is kept.`
          }
          variant={target.archivedAt ? "default" : "destructive"}
          confirmLabel={target.archivedAt ? t`Restore` : t`Archive`}
          onCancel={close}
          busy={change.pending}
          onConfirm={() => change.run({ id: target.id, restore: Boolean(target.archivedAt) })}
        />
      ) : null}
    </section>
  );
}
