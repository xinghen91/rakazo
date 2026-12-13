import { Trans, useLingui } from "@lingui/react/macro";
import type { PluginPreview, Space } from "@rakazo/contracts";
import { BOT_NAME_MAX_LENGTH } from "@rakazo/contracts";
import {
  Button,
  buttonVariants,
  Checkbox,
  Empty,
  EmptyTitle,
  Field,
  FieldError,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import "../workspace-shell.css";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { LearningCatalog } from "./LearningCatalog";
import { LearningReferences } from "./LearningReferences";
import type { DuplicateTemplateInfo, UpgradeCheckTarget } from "./MarketplacePageCatalog";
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

type RowUpgradeState =
  | { status: "checking" }
  | { status: "up_to_date"; version: string }
  | {
      status: "available";
      preview: PluginPreview;
      nextVersion: string;
      expectedDigest: string | null;
      expectedVersion: string | null;
      permissionChanges: string[];
      approved: boolean;
      applying: boolean;
      applyError?: { message: string; conflict: boolean };
    }
  | {
      status: "upgraded";
      version: string;
      previousRevisionId: string;
      currentDigest: string;
      rollingBack: boolean;
      rollbackError?: { message: string; conflict: boolean };
    }
  | {
      status: "rolled_back";
      version: string;
      rolledBackFromDigest: string;
    }
  | { status: "check_error"; message: string; conflict: boolean };

type DuplicateIntent = {
  rowKey: string;
  info: DuplicateTemplateInfo;
  name: string;
  spawnKey: string;
};

function isVersionConflict(error: unknown) {
  const code = String(errorCode(error) ?? "");
  if (code === "PERMISSION_CHANGES_APPROVAL_REQUIRED") return false;
  if (code === "CONFLICT" || code === "PRECONDITION_FAILED") return true;
  const status =
    error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : Number.NaN;
  return status === 409 || status === 412;
}

function nextLifecycleRequestId(prefix: "upgrade" | "rollback", installId: string) {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : String(Date.now());
  return `${prefix}:${installId}:${suffix}`.slice(0, 128);
}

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
  const navigate = useNavigate();
  const user = useQueryUserId();
  const queries = useSpaceQueries();
  const spaceRpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const duplicateNameId = useId();
  const approvalIdPrefix = useId();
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
  const [upgrades, setUpgrades] = useState<Record<string, RowUpgradeState>>({});
  const [duplicateIntent, setDuplicateIntent] = useState<DuplicateIntent | null>(null);
  const inFlightUpgrade = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { rows, issues, skipped, loading, canCreate, canSearch, searching, repeat } =
    useMarketCatalog(type, query, requested, restoreExternal);
  const list = useRef<HTMLElement>(null);
  const names = { agents: t`Agent`, skills: t`Skill`, mcp: t`MCP` };
  function recordPosition(rowKey: string, external: boolean) {
    position = {
      user,
      space: space.id,
      filters: context,
      external,
      row: rowKey,
      top: list.current?.scrollTop ?? 0,
    };
  }
  const createCopy = useSave({
    save: async (
      input: {
        rowKey: string;
        name: string;
        description: string;
        instructions: string;
        spawnKey: string;
      },
      rpc,
    ) =>
      rpc.bots.create({
        name: input.name,
        description: input.description,
        instructions: input.instructions,
        spawnKey: input.spawnKey,
      }),
    stale: [queries.bots.list.key(), queries.bots.templates.key()],
    onSaved: (bot, input) => {
      recordPosition(input.rowKey, false);
      setDuplicateIntent(null);
      navigate(managementLink(filters, { bot: bot.id }));
    },
  });
  function permissionChangesFor(preview: PluginPreview, target: UpgradeCheckTarget) {
    const changes: string[] = [];
    const currentSkills = new Set(target.currentSkills.map((name) => name.toLowerCase()));
    const addedSkills = preview.skills
      .map((skill) => skill.name)
      .filter((name) => !currentSkills.has(name.toLowerCase()));
    if (addedSkills.length) changes.push(t`新增技能（${addedSkills.join("、")}）`);
    if (preview.mcpServers.length && !target.currentHasConnector) {
      changes.push(t`新增 MCP 连接（${preview.mcpServers.length} 项）`);
    }
    if (
      preview.mcpServers.some(
        (server) => server.oauthClientRequired || server.staticHeaderKeys.length > 0,
      )
    ) {
      changes.push(t`需核对 OAuth 或凭据请求头授权`);
    }
    if (preview.skipped.length) {
      changes.push(t`包含 ${preview.skipped.length} 项受限或跳过内容`);
    }
    return changes;
  }
  async function checkUpgrade(
    rowKey: string,
    target: UpgradeCheckTarget,
    refreshInstalled = false,
  ) {
    if (inFlightUpgrade.current.has(rowKey)) return;
    inFlightUpgrade.current.add(rowKey);
    setUpgrades((current) => ({ ...current, [rowKey]: { status: "checking" } }));
    try {
      let currentVersion = target.currentVersion;
      let currentDigest = target.currentDigest;
      if (refreshInstalled) {
        await queryClient.refetchQueries({
          queryKey: queries.capabilities.list.queryKey(),
          exact: true,
        });
        const latest = queryClient.getQueryData(queries.capabilities.list.queryKey());
        const refreshed = latest?.find((item) => item.id === target.installId);
        if (refreshed) {
          currentVersion = refreshed.version;
          currentDigest = refreshed.digest;
        }
      }
      const preview = await spaceRpc.capabilities.pluginPreview({ source: target.source });
      if (!mounted.current) return;
      const nextVersion = preview.version ?? preview.resolvedSha.slice(0, 7);
      const sameDigest = Boolean(currentDigest && preview.digest === currentDigest);
      const sameVersion =
        !currentDigest && Boolean(currentVersion && preview.version === currentVersion);
      if (sameDigest || sameVersion) {
        setUpgrades((current) => ({
          ...current,
          [rowKey]: { status: "up_to_date", version: currentVersion ?? nextVersion },
        }));
        return;
      }
      setUpgrades((current) => ({
        ...current,
        [rowKey]: {
          status: "available",
          preview,
          nextVersion,
          expectedDigest: currentDigest,
          expectedVersion: currentVersion,
          permissionChanges: permissionChangesFor(preview, target),
          approved: false,
          applying: false,
        },
      }));
    } catch (error) {
      if (!mounted.current) return;
      setUpgrades((current) => ({
        ...current,
        [rowKey]: {
          status: "check_error",
          message: errorText(error, t`无法检查更新`),
          conflict: isVersionConflict(error),
        },
      }));
    } finally {
      inFlightUpgrade.current.delete(rowKey);
    }
  }
  async function applyUpgrade(rowKey: string, target: UpgradeCheckTarget) {
    const currentState = upgrades[rowKey];
    if (
      currentState?.status !== "available" ||
      currentState.applying ||
      (currentState.permissionChanges.length > 0 && !currentState.approved) ||
      inFlightUpgrade.current.has(rowKey)
    ) {
      return;
    }
    const expectedDigest = currentState.expectedDigest ?? target.currentDigest;
    const expectedVersion = currentState.expectedVersion ?? target.currentVersion;
    if (!expectedDigest || !expectedVersion) {
      setUpgrades((current) => {
        const entry = current[rowKey];
        if (entry?.status !== "available") return current;
        return {
          ...current,
          [rowKey]: {
            ...entry,
            approved: false,
            applyError: {
              message: t`当前安装缺少版本或摘要信息`,
              conflict: true,
            },
          },
        };
      });
      return;
    }
    inFlightUpgrade.current.add(rowKey);
    setUpgrades((current) => {
      const entry = current[rowKey];
      if (entry?.status !== "available") return current;
      return { ...current, [rowKey]: { ...entry, applying: true, applyError: undefined } };
    });
    try {
      const upgraded = await spaceRpc.capabilities.upgrade({
        installId: target.installId,
        expectedDigest,
        expectedVersion,
        targetSource: currentState.preview.pinnedSource ?? target.source,
        targetDigest: currentState.preview.digest,
        approvedPermissionChanges: currentState.approved,
        ...(target.parts.length ? { parts: target.parts } : {}),
        requestId: nextLifecycleRequestId("upgrade", target.installId),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queries.capabilities.list.key() }),
        queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.key() }),
        queryClient.invalidateQueries({ queryKey: queries.mcp.servers.list.key() }),
      ]);
      if (!mounted.current) return;
      setUpgrades((current) => ({
        ...current,
        [rowKey]: {
          status: "upgraded",
          version: currentState.nextVersion,
          previousRevisionId: upgraded.previousRevisionId,
          currentDigest: upgraded.install.digest ?? currentState.preview.digest,
          rollingBack: false,
        },
      }));
    } catch (error) {
      if (!mounted.current) return;
      setUpgrades((current) => {
        const entry = current[rowKey];
        if (entry?.status !== "available") return current;
        return {
          ...current,
          [rowKey]: {
            ...entry,
            applying: false,
            approved: false,
            applyError: {
              message: errorText(error, t`未能应用新版本`),
              conflict: isVersionConflict(error),
            },
          },
        };
      });
    } finally {
      inFlightUpgrade.current.delete(rowKey);
    }
  }
  async function applyRollback(rowKey: string, target: UpgradeCheckTarget) {
    const currentState = upgrades[rowKey];
    if (
      currentState?.status !== "upgraded" ||
      currentState.rollingBack ||
      inFlightUpgrade.current.has(rowKey)
    ) {
      return;
    }
    inFlightUpgrade.current.add(rowKey);
    setUpgrades((current) => {
      const entry = current[rowKey];
      if (entry?.status !== "upgraded") return current;
      return { ...current, [rowKey]: { ...entry, rollingBack: true, rollbackError: undefined } };
    });
    try {
      const rolledBack = await spaceRpc.capabilities.rollback({
        installId: target.installId,
        targetRevisionId: currentState.previousRevisionId,
        expectedDigest: currentState.currentDigest,
        requestId: nextLifecycleRequestId("rollback", target.installId),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queries.capabilities.list.key() }),
        queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.key() }),
        queryClient.invalidateQueries({ queryKey: queries.mcp.servers.list.key() }),
      ]);
      if (!mounted.current) return;
      setUpgrades((current) => ({
        ...current,
        [rowKey]: {
          status: "rolled_back",
          version: rolledBack.install.version ?? target.currentVersion ?? t`上一稳定版本`,
          rolledBackFromDigest: rolledBack.rolledBackFromDigest,
        },
      }));
    } catch (error) {
      if (!mounted.current) return;
      setUpgrades((current) => {
        const entry = current[rowKey];
        if (entry?.status !== "upgraded") return current;
        return {
          ...current,
          [rowKey]: {
            ...entry,
            rollingBack: false,
            rollbackError: {
              message: errorText(error, t`未能回退到上一版本`),
              conflict: isVersionConflict(error),
            },
          },
        };
      });
    } finally {
      inFlightUpgrade.current.delete(rowKey);
    }
  }
  function openDuplicateDialog(rowKey: string, info: DuplicateTemplateInfo) {
    const suffix =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 12)
        : String(Date.now());
    createCopy.reset();
    setDuplicateIntent({
      rowKey,
      info,
      name: "",
      spawnKey: `template-copy:${info.templateId}:v${info.templateVersion}:${suffix}`,
    });
  }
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
  const duplicateTrimmedName = duplicateIntent?.name.trim() ?? "";
  const duplicateSameName = Boolean(
    duplicateIntent &&
      duplicateTrimmedName &&
      duplicateTrimmedName.toLocaleLowerCase() ===
        duplicateIntent.info.defaultName.trim().toLocaleLowerCase(),
  );
  const canCreateDuplicate = Boolean(
    duplicateIntent && duplicateTrimmedName && !duplicateSameName && !createCopy.pending,
  );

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
            <div className="space-y-4">
              <p className="text-body-sm text-muted-foreground">
                {t`当前空间「${space.name}」的公共资产（知识、经验、记忆），引用与订阅均保持在当前空间上下文。`}
              </p>
              <LearningCatalog />
              <LearningReferences />
            </div>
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
                const action = row.duplicateTemplate
                  ? t`打开已有实例`
                  : row.installed
                    ? t`管理`
                    : type === "mcp"
                      ? t`进入 MCP 市场`
                      : type === "skills"
                        ? t`核对技能包`
                        : t`预览模板`;
                const disabled = restricted || !!pendingSpace || (!canCreate && !row.installed);
                const upgrade = upgrades[row.key];
                const upgradeBusy =
                  upgrade?.status === "checking" ||
                  (upgrade?.status === "available" && upgrade.applying) ||
                  (upgrade?.status === "upgraded" && upgrade.rollingBack);
                const versionLabel = row.version
                  ? row.versionKind === "template"
                    ? t`模板版本 ${row.version}`
                    : row.versionKind === "revision"
                      ? t`配置修订 ${row.version}`
                      : t`已装版本 ${row.version}`
                  : undefined;
                const fallbackVersion = row.version ?? t`当前已装版本`;
                return (
                  <li key={row.key} className="space-y-3 py-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1 basis-48 space-y-1">
                        <p className="wrap-anywhere text-body font-medium">{row.name}</p>
                        {row.description ? (
                          <p className="line-clamp-2 wrap-anywhere text-body-sm text-muted-foreground">
                            {row.description}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-label text-muted-foreground">
                          <span>{row.source}</span>
                          {row.category ? <span>{row.category}</span> : null}
                          {versionLabel ? <span>{versionLabel}</span> : null}
                          {row.lockStatus ? <span>{row.lockStatus}</span> : null}
                          <span>
                            {row.installed === undefined
                              ? t`安装状态待核实`
                              : row.duplicateTemplate
                                ? t`已安装（已有实例）`
                                : row.installed
                                  ? t`已安装`
                                  : t`未安装`}
                          </span>
                          {row.state ? <span>{row.state}</span> : null}
                        </div>
                        {row.permissionNotice ? (
                          <p className="text-label text-warning">{row.permissionNotice}</p>
                        ) : null}
                      </div>
                      {!disabled ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {row.duplicateTemplate && canCreate ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={createCopy.pending}
                              onClick={() => openDuplicateDialog(row.key, row.duplicateTemplate!)}
                            >
                              <Trans>另建新实例</Trans>
                            </Button>
                          ) : null}
                          {row.upgradeTarget ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={upgradeBusy}
                              onClick={() => void checkUpgrade(row.key, row.upgradeTarget!)}
                            >
                              {upgrade?.status === "checking" ? t`检查中…` : t`检查更新`}
                            </Button>
                          ) : null}
                          <Link
                            className={buttonVariants({ size: "sm", variant: "secondary" })}
                            to={managementLink(filters, row.selection)}
                            state={
                              row.hint
                                ? { marketSelection: { spaceId: space.id, ...row.hint } }
                                : undefined
                            }
                            aria-label={t`${action}，${row.name}`}
                            onClick={() => recordPosition(row.key, Boolean(row.external))}
                          >
                            {action}
                            <ArrowRight data-icon="inline-end" className="rtl:rotate-180" />
                          </Link>
                        </div>
                      ) : null}
                    </div>
                    {row.upgradeTarget && upgrade ? (
                      <div className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
                        {upgrade.status === "checking" ? (
                          <div className="flex items-center gap-2 text-body-sm text-muted-foreground">
                            <Spinner />
                            <span>
                              <Trans>正在检查最新版本与权限变更…</Trans>
                            </span>
                          </div>
                        ) : upgrade.status === "check_error" ? (
                          <Notice tone="error">
                            {upgrade.conflict
                              ? t`检查更新时发生版本冲突（${upgrade.message}）。已保留旧版本正常运行（${fallbackVersion}）。`
                              : t`检查更新失败（${upgrade.message}）。已保留旧版本正常运行（${fallbackVersion}）。`}{" "}
                            <Button
                              type="button"
                              variant="text"
                              onClick={() => void checkUpgrade(row.key, row.upgradeTarget!, true)}
                            >
                              <Trans>重新检查</Trans>
                            </Button>
                          </Notice>
                        ) : upgrade.status === "up_to_date" ? (
                          <Notice tone="success">
                            {t`当前已是最新版本（${upgrade.version}），已锁版正常运行。`}{" "}
                            <Button
                              type="button"
                              variant="text"
                              onClick={() => void checkUpgrade(row.key, row.upgradeTarget!, true)}
                            >
                              <Trans>重新检查</Trans>
                            </Button>
                          </Notice>
                        ) : upgrade.status === "upgraded" ? (
                          <div className="space-y-2">
                            <Notice tone="success">
                              {t`已升级至版本 ${upgrade.version} 并更新锁版。`}{" "}
                              <Button
                                type="button"
                                variant="text"
                                disabled={upgrade.rollingBack}
                                onClick={() => void applyRollback(row.key, row.upgradeTarget!)}
                              >
                                {upgrade.rollingBack ? <Spinner /> : null}
                                <Trans>回退到上一版本</Trans>
                              </Button>
                            </Notice>
                            {upgrade.rollbackError ? (
                              <Notice tone="error">
                                {upgrade.rollbackError.conflict
                                  ? t`回退发生版本冲突（${upgrade.rollbackError.message}）。请重新检查当前版本后再试。`
                                  : t`回退失败（${upgrade.rollbackError.message}）。请重新检查或前往配置页处理。`}{" "}
                                <Button
                                  type="button"
                                  variant="text"
                                  disabled={upgrade.rollingBack}
                                  onClick={() =>
                                    void checkUpgrade(row.key, row.upgradeTarget!, true)
                                  }
                                >
                                  <Trans>重新检查</Trans>
                                </Button>
                              </Notice>
                            ) : null}
                          </div>
                        ) : upgrade.status === "rolled_back" ? (
                          <Notice tone="success">
                            {t`已回退到稳定版本，未恢复已撤销权限（${upgrade.version}）。`}{" "}
                            <Button
                              type="button"
                              variant="text"
                              onClick={() => void checkUpgrade(row.key, row.upgradeTarget!, true)}
                            >
                              <Trans>重新检查</Trans>
                            </Button>
                          </Notice>
                        ) : (
                          <div className="space-y-2.5">
                            <p className="text-body-sm">
                              {t`检测到新版本：${fallbackVersion} → ${upgrade.nextVersion}（升级验证通过后更新锁版）。`}
                            </p>
                            {upgrade.permissionChanges.length ? (
                              <>
                                <Notice tone="warning">
                                  {t`权限变更需重审：新版本涉及 ${upgrade.permissionChanges.join("、")}，须核对并确认后才能升级。`}
                                </Notice>
                                <Field orientation="horizontal">
                                  <Checkbox
                                    id={`${approvalIdPrefix}-${row.key}`}
                                    checked={upgrade.approved}
                                    disabled={upgrade.applying}
                                    onCheckedChange={(checked) =>
                                      setUpgrades((current) => {
                                        const entry = current[row.key];
                                        if (entry?.status !== "available") return current;
                                        return {
                                          ...current,
                                          [row.key]: { ...entry, approved: checked === true },
                                        };
                                      })
                                    }
                                  />
                                  <FieldLabel htmlFor={`${approvalIdPrefix}-${row.key}`}>
                                    <Trans>我已核对版本差异与权限变更</Trans>
                                  </FieldLabel>
                                </Field>
                              </>
                            ) : null}
                            {upgrade.applyError ? (
                              <Notice tone="error">
                                {upgrade.applyError.conflict
                                  ? t`升级发生版本冲突（${upgrade.applyError.message}）。已保留旧版本正常运行（${fallbackVersion}），请重新检查后再试。`
                                  : t`升级失败（${upgrade.applyError.message}）。已保留旧版本正常运行（${fallbackVersion}），请重新检查或前往配置页处理。`}
                              </Notice>
                            ) : null}
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                disabled={
                                  upgrade.applying ||
                                  (upgrade.permissionChanges.length > 0 && !upgrade.approved)
                                }
                                onClick={() => void applyUpgrade(row.key, row.upgradeTarget!)}
                              >
                                {upgrade.applying ? <Spinner /> : null}
                                <Trans>确认升级</Trans>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={upgrade.applying}
                                onClick={() => void checkUpgrade(row.key, row.upgradeTarget!, true)}
                              >
                                <Trans>重新检查</Trans>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={upgrade.applying}
                                onClick={() =>
                                  setUpgrades((current) => {
                                    const next = { ...current };
                                    delete next[row.key];
                                    return next;
                                  })
                                }
                              >
                                <Trans>收起</Trans>
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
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
      {duplicateIntent ? (
        <ConfirmDialog
          variant="default"
          title={t`当前空间已有此模板实例`}
          description={t`空间「${space.name}」已使用模板「${duplicateIntent.info.defaultName}」（版本 ${duplicateIntent.info.templateVersion}）创建过 Agent。如需继续配置请打开已有实例；如需保留原实例并另建新实例，请填写新名称确认，避免误重复创建。`}
          confirmLabel={t`确认另建新实例`}
          busy={createCopy.pending}
          confirmDisabled={!canCreateDuplicate}
          onCancel={() => {
            createCopy.reset();
            setDuplicateIntent(null);
          }}
          onConfirm={() => {
            if (!canCreateDuplicate || !duplicateIntent) return;
            createCopy.run({
              rowKey: duplicateIntent.rowKey,
              name: duplicateTrimmedName,
              description: duplicateIntent.info.description,
              instructions: duplicateIntent.info.instructions,
              spawnKey: duplicateIntent.spawnKey,
            });
          }}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-body-sm">
              <span>
                <Trans>优先复用已有实例，避免重复创建相同职责的 Agent。</Trans>
              </span>
              <Link
                className={buttonVariants({ size: "sm", variant: "secondary" })}
                to={managementLink(filters, { bot: duplicateIntent.info.existingBotId })}
                onClick={() => {
                  recordPosition(duplicateIntent.rowKey, false);
                  setDuplicateIntent(null);
                }}
              >
                <Trans>打开已有实例</Trans>
              </Link>
            </div>
            <Field>
              <FieldLabel htmlFor={duplicateNameId}>
                <Trans>新实例名称</Trans>
              </FieldLabel>
              <Input
                id={duplicateNameId}
                value={duplicateIntent.name}
                maxLength={BOT_NAME_MAX_LENGTH}
                placeholder={t`例如：${duplicateIntent.info.defaultName}（新实例）`}
                disabled={createCopy.pending}
                onChange={(event) => {
                  if (createCopy.error) createCopy.reset();
                  const nextName = event.target.value;
                  setDuplicateIntent((current) =>
                    current ? { ...current, name: nextName } : null,
                  );
                }}
              />
              {duplicateSameName ? (
                <FieldError>
                  <Trans>请使用与模板默认名称不同的实例名，避免与已有实例混淆。</Trans>
                </FieldError>
              ) : null}
            </Field>
            {duplicateIntent.info.skillCount ||
            duplicateIntent.info.routineCount ||
            duplicateIntent.info.appCount ? (
              <p className="text-body-sm text-muted-foreground">
                <Trans>
                  新实例将复制模板说明与指令；如需模板内置技能、定时任务或应用授权，请在创建后进入配置页逐项确认。
                </Trans>
              </p>
            ) : null}
            {createCopy.error ? (
              <Notice tone="error">
                {t`创建新实例失败（${errorText(createCopy.error, t`无法创建新实例`)}）。已保留已有实例正常运行。`}{" "}
                <Button
                  type="button"
                  variant="text"
                  disabled={createCopy.pending}
                  onClick={() => {
                    createCopy.reset();
                    void queryClient.invalidateQueries({ queryKey: queries.bots.templates.key() });
                  }}
                >
                  <Trans>重新检查</Trans>
                </Button>
              </Notice>
            ) : null}
          </div>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
