import { Trans, useLingui } from "@lingui/react/macro";
import type { Space } from "@rakazo/contracts";
import {
  Button,
  buttonVariants,
  Empty,
  EmptyTitle,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import "../workspace-shell.css";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSpaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { LearningCatalog } from "./LearningCatalog";
import { LearningReferences } from "./LearningReferences";
import { useMarketCatalog } from "./MarketplacePageCatalog";
import {
  managementLink,
  marketFilters,
  marketOrigin,
  marketplacePath,
  resourceType,
  resourceTypes,
} from "./MarketplacePageLinks";

export function MarketplacePage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const userId = useQueryUserId();
  const bound = useBoundSpaceId();
  const [params, setParams] = useSearchParams();
  const navigation = useQuery({
    ...queries.spaces.list.queryOptions(),
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const requested = params.get("spaceId");
  const type = resourceType(params.get("type"));
  if (navigation.isPending) return <Spinner aria-label={t`正在读取空间`} />;
  if (navigation.isError)
    return (
      <Notice tone="error">
        <Trans>无法核实可访问的空间。</Trans>{" "}
        <Button variant="text" onClick={() => void navigation.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  const { spaces, current } = navigation.data;
  const id = bound ?? requested ?? current.id;
  const space = spaces.find((row) => row.id === id);
  function choose(next: string) {
    if (!spaces.some((row) => row.id === next) || (bound && bound !== next)) return;
    const clean = marketFilters(params, next);
    clean.delete("source");
    clean.delete("category");
    setParams(clean, { replace: true });
  }
  if (
    !space ||
    params.getAll("spaceId").length > 1 ||
    (bound && requested !== null && requested !== bound)
  ) {
    return (
      <Notice tone="warning">
        <Trans>目标空间不可用，请重新选择。</Trans>
        {spaces.some((row) => row.id === (bound ?? current.id)) ? (
          <Button variant="text" onClick={() => choose(bound ?? current.id)}>
            <Trans>使用当前空间</Trans>
          </Button>
        ) : (
          <Link to="/app">
            <Trans>返回工作空间</Trans>
          </Link>
        )}
      </Notice>
    );
  }
  // Bind an implicit target to this history entry before opening a scoped directory.
  if (requested === null) {
    const pinned = new URLSearchParams(params);
    pinned.set("spaceId", space.id);
    return <Navigate replace to={{ search: pinned.toString() }} />;
  }
  return (
    <SpaceRpcProvider key={JSON.stringify([userId, space.id, type])} spaceId={space.id}>
      <Catalog space={space} spaces={bound ? [space] : spaces} onSwitch={choose} />
    </SpaceRpcProvider>
  );
}

// Keep only the last in-app position. No messages, search terms or directory URLs are persisted.
let position:
  | {
      user: string | null;
      space: string;
      filters: string;
      external: boolean;
      row: string;
      top: number;
    }
  | undefined;

function Catalog({
  space,
  spaces,
  onSwitch,
}: {
  space: Space;
  spaces: Space[];
  onSwitch: (id: string) => void;
}) {
  const { t, i18n } = useLingui();
  const [params, setParams] = useSearchParams();
  const user = useQueryUserId();
  const queries = useSpaceQueries();
  const filters = marketFilters(params, space.id);
  const type = resourceType(filters.get("type"));
  const query = filters.get("q") ?? "";
  const agentId = params.get("agentId");
  const ambiguousAgent = params.getAll("agentId").length > 1;
  const bots = useQuery({
    ...queries.bots.list.queryOptions(),
    enabled: !!agentId && !ambiguousAgent,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const agent =
    params.getAll("agentId").length === 1 &&
    bots.isSuccess &&
    bots.data.find((bot) => bot.id === agentId && bot.spaceId === space.id && !bot.archivedAt);
  if (agent) filters.set("agentId", agent.id);
  const context = filters.toString();
  const [restoreExternal, setRestoreExternal] = useState(() => {
    const initial = marketFilters(params, space.id);
    if (agentId) initial.set("agentId", agentId);
    return Boolean(
      position?.external &&
        position.user === user &&
        position.space === space.id &&
        position.filters === initial.toString(),
    );
  });
  const [requested, setRequested] = useState<string | null>(null);
  const [published, setPublished] = useState(false);
  const [nextSpace, setNextSpace] = useState<string | null>(null);
  const { rows, issues, skipped, loading, canCreate, canSearch, searching, repeat } =
    useMarketCatalog(type, query, requested, restoreExternal);
  const list = useRef<HTMLElement>(null);
  const names = { agents: t`Agent`, skills: t`Skill`, mcp: t`MCP` };
  const source = filters.get("source") ?? "";
  const category = filters.get("category") ?? "";
  const status = filters.get("status") ?? "";
  const sort = filters.get("sort") ?? "";
  const needle = query.trim().toLocaleLowerCase();
  function change(key: string, value: string) {
    if (!agent && key !== "agentId") {
      for (const value of params.getAll("agentId")) filters.append("agentId", value);
    }
    if (value) filters.set(key, value);
    else filters.delete(key);
    if (key === "q") {
      setRequested(null);
      setRestoreExternal(false);
    }
    if (key === "type") {
      filters.delete("source");
      filters.delete("category");
    }
    if (list.current) list.current.scrollTop = 0;
    setParams(filters, { replace: true, preventScrollReset: true });
  }
  function choices(items: string[], current: string, label: string) {
    return [
      { value: "", label },
      ...[...new Set([...items, current].filter(Boolean))]
        .sort()
        .map((value) => ({ value, label: value })),
    ];
  }
  const visible = rows.filter((row) => {
    if (source && row.source !== source) return false;
    if (category && row.category !== category) return false;
    if (status && row.installed !== (status === "installed")) return false;
    return (
      !needle ||
      row.external ||
      [row.name, row.description, row.source, row.category, ...(row.keywords ?? [])].some((text) =>
        text?.toLocaleLowerCase().includes(needle),
      )
    );
  });
  if (sort === "name")
    visible.sort((a, b) => a.name.localeCompare(b.name, i18n.locale || undefined));
  const count = visible.length;
  const restricted = ambiguousAgent || (!!agentId && (!agent || bots.isFetching));

  const restoreIndex = visible.findIndex((row) => row.key === position?.row);
  useEffect(() => {
    if (
      restricted ||
      nextSpace ||
      loading ||
      !list.current ||
      !position ||
      position.filters !== context ||
      position.user !== user ||
      position.space !== space.id
    )
      return;
    const target =
      list.current.querySelectorAll("li")[restoreIndex]?.querySelector("a") ??
      list.current.querySelector("input");
    if (!target) return;
    target.focus({ preventScroll: true });
    list.current.scrollTop = position.top;
    position = undefined;
  }, [loading, restoreIndex, context, user, space.id, restricted, nextSpace]);
  const origin = marketOrigin(filters.get("from"), space.id);
  const pendingSpace = spaces.find((item) => item.id === nextSpace);

  return (
    <section
      className="app-no-drag flex h-full min-h-0 min-w-0 flex-col bg-card"
      data-testid="marketplace"
    >
      <header className="rk-page-header app-drag">
        <Link
          className={buttonVariants({ variant: "ghost", size: "icon", className: "app-no-drag" })}
          to={origin}
          state={
            agent && filters.get("from") === "/app/board/settings/agents"
              ? {
                  marketProfile: {
                    spaceId: space.id,
                    bot: agent.id,
                    back: `${marketplacePath}?${context}`,
                  },
                }
              : undefined
          }
          aria-label={t`返回来源页面`}
        >
          <ArrowLeft className="rtl:rotate-180" />
        </Link>
        <SectionHeading as="h1" variant="heading" className="min-w-0 flex-1">
          <Trans>统一市场</Trans>
        </SectionHeading>
        <Button
          type="button"
          className="app-no-drag"
          size="sm"
          variant="secondary"
          aria-expanded={published}
          onClick={() => setPublished(!published)}
        >
          {published ? t`收起公共资产` : t`公共资产`}
        </Button>
        {spaces.length > 1 ? (
          <OptionSelect
            aria-label={t`目标空间`}
            className="app-no-drag max-w-44"
            value={space.id}
            options={spaces.map((row) => ({ value: row.id, label: row.name }))}
            onValueChange={(id) => setNextSpace(id === space.id ? null : id)}
          />
        ) : (
          <span className="truncate text-body-sm text-muted-foreground">{space.name}</span>
        )}
      </header>
      <main ref={list} className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
        <div className="mx-auto max-w-4xl space-y-4">
          {pendingSpace ? (
            <Notice tone="warning">
              {t`切换到 ${pendingSpace.name} 并清除当前 Agent 选择？`}
              <Button variant="text" onClick={() => setNextSpace(null)}>
                <Trans>取消</Trans>
              </Button>
              <Button variant="secondary" onClick={() => onSwitch(pendingSpace.id)}>
                <Trans>确认切换</Trans>
              </Button>
            </Notice>
          ) : null}
          {published && !pendingSpace ? (
            <>
              <LearningCatalog />
              <LearningReferences />
            </>
          ) : null}
          {agent ? (
            <p className="text-body-sm text-muted-foreground">{t`目标 Agent 为 ${agent.name}`}</p>
          ) : restricted ? (
            bots.isPending && !ambiguousAgent ? (
              <Spinner />
            ) : (
              <Notice tone="warning">
                <Trans>无法核实目标 Agent。</Trans>
                {bots.isError ? (
                  <Button variant="text" onClick={() => void bots.refetch()}>
                    <Trans>重试</Trans>
                  </Button>
                ) : null}
                <Button variant="text" onClick={() => change("agentId", "")}>
                  <Trans>清除选择</Trans>
                </Button>
              </Notice>
            )
          ) : null}
          <Tabs value={type} onValueChange={(value) => change("type", value)}>
            <TabsList aria-label={t`资源类型`}>
              {resourceTypes.map((key) => (
                <TabsTrigger key={key} value={key}>
                  {names[key]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap gap-2">
            <Input
              type="search"
              aria-label={t`搜索市场`}
              placeholder={t`搜索名称、描述或来源`}
              className="min-w-32 flex-1"
              value={query}
              maxLength={100}
              onChange={(event) => change("q", event.target.value)}
            />
            {type !== "agents" ? (
              <Button
                variant="secondary"
                disabled={!canSearch || searching}
                onClick={() => {
                  if (requested === query.trim()) void repeat();
                  else setRequested(query.trim());
                }}
              >
                <Search data-icon="inline-start" />
                {type === "skills" ? t`搜索外部技能目录` : t`搜索公共 MCP 目录`}
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <OptionSelect
              size="sm"
              aria-label={t`来源`}
              value={source}
              options={choices(
                rows.map((row) => row.source),
                source,
                t`全部来源`,
              )}
              onValueChange={(value) => change("source", value)}
            />
            {type === "skills" && (category || rows.some((row) => row.category)) ? (
              <OptionSelect
                size="sm"
                aria-label={t`分类`}
                value={category}
                options={choices(
                  rows.map((row) => row.category ?? ""),
                  category,
                  t`全部分类`,
                )}
                onValueChange={(value) => change("category", value)}
              />
            ) : null}
            <OptionSelect
              size="sm"
              aria-label={t`安装状态`}
              value={status}
              options={[
                { value: "", label: t`全部状态` },
                { value: "installed", label: t`已安装` },
                { value: "available", label: t`未安装` },
              ]}
              onValueChange={(value) => change("status", value)}
            />
            <OptionSelect
              size="sm"
              aria-label={t`排序`}
              value={sort}
              options={[
                { value: "", label: t`目录顺序` },
                { value: "name", label: t`按名称排序` },
              ]}
              onValueChange={(value) => change("sort", value)}
            />
          </div>
          {skipped ? (
            <p className="text-body-sm text-muted-foreground">{t`目录跳过了 ${skipped} 个条目`}</p>
          ) : null}
          {issues.map((issue) => (
            <Notice tone="warning" key={issue.label}>
              {issue.label}{" "}
              <Button variant="text" onClick={() => void issue.retry()}>
                <Trans>重试</Trans>
              </Button>
            </Notice>
          ))}
          {!canCreate && !loading && !issues.length ? (
            <Notice tone="warning">
              <Trans>请联系空间所有者创建 Agent。</Trans>
            </Notice>
          ) : null}
          {loading ? <Spinner aria-label={t`正在读取目录`} /> : null}
          {visible.some((row) => row.external) ? (
            <Notice tone="warning">
              <Trans>外部结果未经审核，请在配置页核对来源和权限。</Trans>
            </Notice>
          ) : null}
          {count ? (
            <ul className="divide-y divide-border">
              {visible.map((row) => {
                const action = row.installed
                  ? t`管理`
                  : type === "mcp"
                    ? t`进入 MCP 市场`
                    : type === "skills"
                      ? t`核对技能包`
                      : t`预览模板`;
                const disabled = restricted || !!pendingSpace || (!canCreate && !row.installed);
                return (
                  <li key={row.key} className="flex flex-wrap items-center gap-3 py-4">
                    <div className="min-w-0 flex-1 basis-48 space-y-1">
                      <p className="wrap-anywhere text-body font-medium">{row.name}</p>
                      {row.description ? (
                        <p className="line-clamp-2 wrap-anywhere text-body-sm text-muted-foreground">
                          {row.description}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-x-3 text-label text-muted-foreground">
                        <span>{row.source}</span>
                        {row.category ? <span>{row.category}</span> : null}
                        {row.version ? (
                          <span>
                            {type === "agents"
                              ? t`模板版本 ${row.version}`
                              : t`已装版本 ${row.version}`}
                          </span>
                        ) : null}
                        <span>
                          {row.installed === undefined
                            ? t`安装状态待核实`
                            : row.installed
                              ? t`已安装`
                              : t`未安装`}
                        </span>
                        {row.state ? <span>{row.state}</span> : null}
                      </div>
                    </div>
                    {!disabled ? (
                      <Link
                        className={buttonVariants({ size: "sm", variant: "secondary" })}
                        to={managementLink(filters, row.selection)}
                        state={
                          row.hint
                            ? { marketSelection: { spaceId: space.id, ...row.hint } }
                            : undefined
                        }
                        aria-label={t`${action}，${row.name}`}
                        onClick={() => {
                          position = {
                            user,
                            space: space.id,
                            filters: context,
                            external: Boolean(row.external),
                            row: row.key,
                            top: list.current?.scrollTop ?? 0,
                          };
                        }}
                      >
                        {action}
                        <ArrowRight data-icon="inline-end" className="rtl:rotate-180" />
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : !loading && !issues.length ? (
            <Empty>
              <EmptyTitle>
                <Trans>没有匹配的资源</Trans>
              </EmptyTitle>
            </Empty>
          ) : null}
        </div>
      </main>
    </section>
  );
}
