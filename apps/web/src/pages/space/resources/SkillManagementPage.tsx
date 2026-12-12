import { Trans, useLingui } from "@lingui/react/macro";
import type { AgentSkillCatalogEntry, AgentSkillSource, Space } from "@rakazo/contracts";
import { followStream, refreshQueriesAfterSignal } from "@rakazo/core";
import {
  Button,
  buttonVariants,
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
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw, Search, Store } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { IconTooltip } from "../../../components/IconTooltip";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSpaceQueries } from "../../../lib/query/query";
import { selectSpace } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import type { MarketVisit } from "./MarketplacePageLinks";
import { marketplaceEntry } from "./MarketplacePageLinks";
import type { SkillAssignment } from "./SkillManagementPageAssignment";
import { hasSkillAssignment, SkillAssignmentDialog } from "./SkillManagementPageAssignment";
import { SkillDocumentDialog } from "./SkillManagementPageDocument";
import { SkillMarketDialog } from "./SkillManagementPageMarket";

type Scope = "organization" | "allSpaces" | "here" | "several" | "unknown";
type Panel =
  | { view: "new" }
  | { view: "market"; visit?: MarketVisit; installId?: string }
  | { view: "document" | "assignment"; skillId: string };

function scopeOf(skill: AgentSkillCatalogEntry): Scope {
  if (skill.organization) return "organization";
  if (skill.source === "builtin" || skill.availability?.allSpaces) return "allSpaces";
  if (!skill.availability) return "unknown";
  return skill.availability.spaceIds.length === 1 ? "here" : "several";
}

export function SkillManagementPage({ visit }: { visit?: MarketVisit }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const userId = useQueryUserId();
  const bound = useBoundSpaceId();
  const client = useQueryClient();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const [chosen, setChosen] = useState<string>();
  if (navigation.error) {
    return (
      <Notice tone="error">
        {errorText(navigation.error, t`无法加载空间`)}
        <Button variant="text" onClick={() => void navigation.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  }
  if (!navigation.data) return <Spinner aria-label={t`正在加载空间`} />;
  const { spaces, current } = navigation.data;
  const space = spaces.find(({ id }) => id === (bound ?? chosen ?? current.id));
  if (!space)
    return (
      <Notice tone="warning">
        <Trans>当前空间已不可用。</Trans>
        <Button variant="text" onClick={() => void navigation.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  return (
    <SpaceRpcProvider key={`${userId}:${space.id}`} spaceId={space.id}>
      <SkillTable
        visit={visit}
        space={space}
        spaces={bound ? [space] : spaces}
        onSwitch={(next) => {
          if (!spaces.some(({ id }) => id === next) || !selectSpace(next)) {
            toast.error(t`无法切换空间`);
            return;
          }
          setChosen(next);
          void client.invalidateQueries({ queryKey: queries.spaces.list.key() });
        }}
      />
    </SpaceRpcProvider>
  );
}

function SkillTable({
  visit,
  space,
  spaces,
  onSwitch,
}: {
  visit?: MarketVisit;
  space: Space;
  spaces: Space[];
  onSwitch: (spaceId: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();

  const [panel, setPanel] = useState<Panel | null>(
    visit?.skill
      ? { view: "document", skillId: visit.skill }
      : visit
        ? { view: "market", installId: visit.install, visit }
        : null,
  );
  const [suggestedAgent, setSuggestedAgent] = useState(visit?.agentId);
  const [source, setSource] = useState<AgentSkillSource | "all">("all");
  const [scope, setScope] = useState<Scope | "all">("all");
  const [agentId, setAgentId] = useState("");
  const [search, setSearch] = useState("");
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const catchUp = { refetchOnWindowFocus: "always", refetchOnReconnect: "always" } as const;
  const catalog = useQuery({ ...queries.agentSkills.list.queryOptions(), ...catchUp });
  const installs = useQuery({ ...queries.capabilities.list.queryOptions(), ...catchUp });
  const plugins = (installs.data ?? []).filter((install) => install.kind === "plugin");
  const byInstall = new Map(plugins.map((install) => [install.id, install]));
  const entries = catalog.data ?? [];
  const assignable = entries.filter(hasSkillAssignment);
  const assignments = useQueries({
    queries: assignable.map(({ id }) => ({
      ...queries.agentSkills.assignment.queryOptions({ input: { skillId: id } }),
      ...catchUp,
      retry: false,
    })),
  });
  const bySkill = new Map<string, SkillAssignment>();
  const agents = new Map<string, string>();
  for (const [index, query] of assignments.entries()) {
    if (!query.isSuccess || query.data.skillId !== assignable[index]?.id) continue;
    bySkill.set(query.data.skillId, query.data);
    for (const agent of query.data.agents) agents.set(agent.id, agent.name);
  }
  const refresh = useCallback(() => {
    for (const queryKey of [
      queries.agentSkills.key(),
      queries.capabilities.list.key(),
      queries.availability.items.key(),
    ]) {
      void refreshQueriesAfterSignal(client, { queryKey });
    }
  }, [client, queries]);
  useEffect(() => {
    let reconnecting = false;
    return followStream(
      async (signal) => {
        const catchUp = reconnecting;
        reconnecting = true;
        const stream = await queries.notifications.subscribe.call(undefined, { signal });
        if (!signal.aborted) {
          setOffline(false);
          if (catchUp) refresh();
        }
        return stream;
      },
      (frame) => {
        if (frame.type === "capabilities" || frame.type === "roster") refresh();
      },
      () => setOffline(true),
    );
  }, [queries, refresh, attempt]);

  const sourceLabels = { user: t`自建`, builtin: t`内置`, plugin: t`技能包` };
  const scopes = {
    organization: t`组织共享`,
    allSpaces: t`全部空间`,
    here: t`仅此空间`,
    several: t`多个空间`,
    unknown: t`未提供范围`,
  };
  const needle = search.trim().toLocaleLowerCase();
  const filtered = entries.filter((skill) => {
    if (source !== "all" && skill.source !== source) return false;
    if (scope !== "all" && scope !== scopeOf(skill)) return false;
    const assignment = bySkill.get(skill.id);
    if (agentId && !(assignment?.mode === "selected" && assignment.botIds.includes(agentId)))
      return false;
    const pack = skill.installId ? byInstall.get(skill.installId) : undefined;
    return (
      !needle ||
      [skill.name, skill.description, pack?.name, pack?.version].some((value) =>
        value?.toLocaleLowerCase().includes(needle),
      )
    );
  });
  const target =
    panel && "skillId" in panel ? entries.find(({ id }) => id === panel.skillId) : undefined;
  const close = () => {
    setSuggestedAgent(undefined);
    setPanel(null);
  };
  const showSkill = (skillId: string) => setPanel({ view: "document", skillId });
  const showAssignment = (skillId: string) => setPanel({ view: "assignment", skillId });
  const showMarket = (installId?: string) => setPanel({ view: "market", installId });
  const failedAssignments = assignments.some(
    (query, index) =>
      query.isError || (query.isSuccess && query.data.skillId !== assignable[index]?.id),
  );
  const pendingAssignments = assignments.some(({ isPending }) => isPending);
  const refreshing =
    catalog.isFetching || installs.isFetching || assignments.some(({ isFetching }) => isFetching);
  function assignmentLabel(skill: AgentSkillCatalogEntry) {
    if (!hasSkillAssignment(skill)) return t`内置技能`;
    const value = bySkill.get(skill.id);
    if (!value) return t`未核实`;
    if (value.mode === "inherit") return t`继承空间权限`;
    if (value.mode === "disabled") return t`已停用`;
    if (!value.botIds.length) return t`无人获权`;
    const selected = value.agents.filter(({ id }) => value.botIds.includes(id));
    return selected.length === value.botIds.length
      ? selected.map(({ name }) => name).join("、")
      : t`仅指定的 Agent`;
  }
  return (
    <section
      className="app-no-drag @container mx-auto flex w-full max-w-5xl flex-col gap-5"
      data-testid="skill-management"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <SectionHeading as="h2" variant="heading">
            <Trans>技能配置</Trans>
          </SectionHeading>
          {spaces.length > 1 ? (
            <OptionSelect
              aria-label={t`目标空间`}
              value={space.id}
              options={spaces.map(({ id, name }) => ({ value: id, label: name }))}
              onValueChange={onSwitch}
              className="max-w-52"
            />
          ) : (
            <span className="truncate text-body-sm text-muted-foreground">{space.name}</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <IconTooltip label={t`刷新技能和授权`}>
            <Button
              variant="ghost"
              size="icon"
              disabled={refreshing}
              aria-label={t`刷新技能和授权`}
              onClick={refresh}
            >
              {refreshing ? <Spinner /> : <RefreshCw />}
            </Button>
          </IconTooltip>
          <Link
            to={marketplaceEntry("skills", "/app/board/settings/skills", space.id)}
            className={buttonVariants({ variant: "secondary" })}
          >
            <Store data-icon="inline-start" />
            <Trans>从市场安装</Trans>
          </Link>
          <Button variant="secondary" onClick={() => showMarket()}>
            <Trans>管理技能包</Trans>
          </Button>
          <Button onClick={() => setPanel({ view: "new" })}>
            <Plus data-icon="inline-start" />
            <Trans>新建技能</Trans>
          </Button>
        </div>
      </header>
      {offline ? (
        <Notice tone="warning">
          <Trans>实时更新已中断。</Trans>
          <Button
            variant="text"
            onClick={() => {
              setAttempt((value) => value + 1);
              refresh();
            }}
          >
            <Trans>重新连接</Trans>
          </Button>
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={source} onValueChange={(value) => setSource(value as typeof source)}>
          <TabsList aria-label={t`技能来源`}>
            <TabsTrigger value="all">
              <Trans>全部</Trans>
            </TabsTrigger>
            {Object.entries(sourceLabels).map(([key, label]) => (
              <TabsTrigger key={key} value={key}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative min-w-0 flex-1 basis-48 @2xl:max-w-72">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t`搜索技能`}
            placeholder={t`名称、说明、技能包或版本`}
            className="ps-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          <OptionSelect
            aria-label={t`作用域`}
            value={scope}
            onValueChange={setScope}
            options={[
              { value: "all", label: t`全部范围` },
              ...[...new Set(entries.map(scopeOf))].map((value) => ({
                value,
                label: scopes[value],
              })),
            ]}
            className="w-auto max-w-44"
          />
          {agents.size || agentId ? (
            <OptionSelect
              aria-label={t`按指定的 Agent 筛选`}
              value={agentId}
              onValueChange={setAgentId}
              options={[
                { value: "", label: t`不限指定对象` },
                ...Array.from(agents, ([value, label]) => ({ value, label })),
                ...(agentId && !agents.has(agentId)
                  ? [{ value: agentId, label: t`已不可见` }]
                  : []),
              ]}
              className="w-auto max-w-44"
            />
          ) : null}
        </div>
      </div>
      {installs.error ? (
        <Notice tone="error">
          {errorText(installs.error, t`无法读取已安装的技能包`)}{" "}
          <Button variant="text" onClick={() => void installs.refetch()}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : null}
      {failedAssignments ? (
        <Notice tone="warning">
          <Trans>部分授权未能核实，筛选结果可能不完整。</Trans>{" "}
          <Button
            variant="text"
            onClick={() =>
              void client.invalidateQueries({ queryKey: queries.agentSkills.assignment.key() })
            }
          >
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : null}
      {catalog.isPending || (agentId && pendingAssignments) ? (
        <Spinner aria-label={t`正在加载技能`} />
      ) : catalog.error ? (
        <Notice tone="error">
          {errorText(catalog.error, t`无法加载技能`)}{" "}
          <Button variant="text" onClick={() => void catalog.refetch()}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : !filtered.length ? (
        <Empty>
          <EmptyTitle>{entries.length ? t`没有符合条件的技能` : t`此空间暂无技能`}</EmptyTitle>
          {entries.length ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSearch("");
                setSource("all");
                setScope("all");
                setAgentId("");
              }}
            >
              <Trans>清除筛选</Trans>
            </Button>
          ) : null}
        </Empty>
      ) : (
        <Table aria-label={t`${space.name} 的普通技能`} className="table-fixed text-body-sm">
          <TableHeader>
            <TableRow className="text-label hover:bg-transparent">
              <TableHead>
                <Trans>技能</Trans>
              </TableHead>
              <TableHead className="hidden w-1/5 @2xl:table-cell">
                <Trans>来源与版本</Trans>
              </TableHead>
              <TableHead className="hidden w-28 @3xl:table-cell">
                <Trans>作用域</Trans>
              </TableHead>
              <TableHead className="hidden w-36 @lg:table-cell">
                <Trans>Agent 授权</Trans>
              </TableHead>
              <TableHead className="w-20 text-end">
                <Trans>操作</Trans>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((skill) => {
              const pack = skill.installId ? byInstall.get(skill.installId) : undefined;
              const access = assignmentLabel(skill);
              return (
                <TableRow key={skill.id}>
                  <TableCell>
                    <Button
                      variant="text"
                      className="block max-w-full truncate text-start font-medium"
                      onClick={() => showSkill(skill.id)}
                    >
                      {skill.name}
                    </Button>
                    <span
                      className="block truncate text-label text-muted-foreground"
                      title={skill.description}
                    >
                      {skill.description}
                    </span>
                    <span className="block truncate text-label text-muted-foreground @lg:hidden">
                      {sourceLabels[skill.source]}
                      <span className="ms-2">{access}</span>
                    </span>
                  </TableCell>
                  <TableCell className="hidden @2xl:table-cell">
                    <span className="block truncate">
                      {pack?.name ?? sourceLabels[skill.source]}
                    </span>
                    {pack?.version ? (
                      <span className="block truncate text-label text-muted-foreground">
                        {pack.version}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden @3xl:table-cell">{scopes[scopeOf(skill)]}</TableCell>
                  <TableCell className="hidden truncate @lg:table-cell" title={access}>
                    {access}
                  </TableCell>
                  <TableCell className="text-end">
                    {hasSkillAssignment(skill) ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={t`管理 ${skill.name} 的 Agent 授权`}
                        onClick={() => showAssignment(skill.id)}
                      >
                        <Trans>授权</Trans>
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => showSkill(skill.id)}>
                        <Trans>查看</Trans>
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {panel?.view === "document" && !target && catalog.isSuccess ? (
        <Notice tone="warning">
          <Trans>此技能已不可用，请重新选择。</Trans>
        </Notice>
      ) : null}
      {panel?.view === "assignment" && target ? (
        <SkillAssignmentDialog
          suggestedAgent={suggestedAgent}
          key={target.id}
          skill={target}
          spaceName={space.name}
          onClose={close}
        />
      ) : null}
      {panel?.view === "new" || (panel?.view === "document" && target) ? (
        <SkillDocumentDialog
          key={target?.id ?? "create"}
          entry={target}
          entries={entries}
          install={byInstall.get(target?.installId ?? "")}
          onClose={close}
          onSaved={showSkill}
          onAssignment={showAssignment}
          onPack={showMarket}
        />
      ) : null}
      {panel?.view === "market" ? (
        <SkillMarketDialog
          visit={panel.visit}
          space={space}
          installs={plugins}
          installId={panel.installId}
          onClose={close}
          onOpen={showSkill}
        />
      ) : null}
    </section>
  );
}
