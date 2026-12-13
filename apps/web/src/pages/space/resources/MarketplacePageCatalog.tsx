import { useLingui } from "@lingui/react/macro";
import type { CapabilityInstall, PluginPart } from "@rakazo/contracts";
import { mcpServerConnection, memberLimits } from "@rakazo/contracts";
import {
  catalogMcpServers,
  installedPluginParts,
  installedPluginSkills,
  pluginCategory,
  pluginSkillCount,
  publicMcpCatalogQuery,
  skillDirectoryQuery,
  skillPacks,
} from "@rakazo/core";
import { mcpServerStatusLabel, pluginCategoryLabel } from "@rakazo/i18n/plugin-catalog";
import { useQuery } from "@tanstack/react-query";
import { useBotTemplateCopy } from "../../../components/bot-templates/bot-template-copy";
import { useSpaceQueries } from "../../../lib/query/query";
import type { managementLink, ResourceType } from "./MarketplacePageLinks";

export type DuplicateTemplateInfo = {
  templateId: string;
  templateVersion: number;
  existingBotId: string;
  defaultName: string;
  description: string;
  instructions: string;
  skillCount: number;
  routineCount: number;
  appCount: number;
};

export type UpgradeCheckTarget = {
  installId: string;
  source: string;
  currentVersion: string | null;
  currentDigest: string | null;
  currentSkills: string[];
  currentHasConnector: boolean;
  parts: PluginPart[];
};

type MarketRow = {
  key: string;
  name: string;
  description?: string;
  source: string;
  category?: string;
  version?: string;
  versionKind?: "template" | "installed" | "revision";
  lockStatus?: string;
  permissionNotice?: string;
  installed: boolean | undefined;
  state?: string;
  selection?: Parameters<typeof managementLink>[1];
  duplicateTemplate?: DuplicateTemplateInfo;
  upgradeTarget?: UpgradeCheckTarget;
  // Directory IDs can contain full URLs. Keep them out of shareable links.
  hint?: { pack: string } | { directory: string } | { publicMcp: string };
  external?: boolean;
  keywords?: string[];
};
type Issue = { label: string; retry: () => unknown };

export function useMarketCatalog(
  type: ResourceType,
  query: string,
  requested: string | null,
  restoreExternal: boolean,
) {
  const { t } = useLingui();
  const copy = useBotTemplateCopy();
  const queries = useSpaceQueries();
  const agents = type === "agents";
  const skills = type === "skills";
  const mcp = type === "mcp";
  const directory = skillDirectoryQuery(query, requested ?? "");
  const remote = publicMcpCatalogQuery(query, requested);
  const options = {
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  } as const;
  const templates = useQuery({
    ...queries.bots.templates.queryOptions(),
    ...options,
    enabled: agents,
  });
  const policy = useQuery({
    ...queries.spacePolicy.get.queryOptions(),
    ...options,
    enabled: agents,
  });
  const catalog = useQuery({
    ...queries.marketplace.catalog.queryOptions({ input: { query: "" } }),
    ...options,
    enabled: skills,
  });
  const local = useQuery({
    ...queries.agentSkills.list.queryOptions(),
    ...options,
    enabled: skills,
  });
  const installed = useQuery({
    ...queries.capabilities.list.queryOptions(),
    ...options,
    enabled: skills || mcp,
  });
  const presets = useQuery({
    ...queries.capabilities.sourcePresets.queryOptions(),
    ...options,
    enabled: mcp,
  });
  const servers = useQuery({
    ...queries.mcp.servers.list.queryOptions(),
    ...options,
    enabled: mcp,
  });
  // External searches are deliberate, never replayed by focus, reconnect or a shared URL.
  const manual = { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;
  const external = useQuery({
    ...queries.marketplace.skillDirectorySearch.queryOptions({ input: { query: directory.term } }),
    ...manual,
    enabled: skills && directory.requested,
  });
  const search = useQuery({
    ...queries.capabilities.catalogSearch.queryOptions({ input: remote.input }),
    ...manual,
    enabled: mcp && remote.requested,
  });
  const rows: MarketRow[] = [];
  const issues: Issue[] = [];
  let loading = false;
  function track(
    read: { isFetching: boolean; isError: boolean; refetch: () => unknown },
    label: string,
    partial = false,
  ) {
    if (read.isFetching) loading = true;
    if (read.isError || partial) issues.push({ label, retry: read.refetch });
  }
  function installLockStatus(item: Pick<CapabilityInstall, "digest" | "version">) {
    if (item.digest) return t`已锁版（摘要校验）`;
    if (item.version) return t`已锁版（固定版本）`;
    return t`已安装（未锁版）`;
  }
  function pluginUpgradeTarget(
    item: CapabilityInstall | undefined,
    source: string,
  ): UpgradeCheckTarget | undefined {
    if (item?.kind !== "plugin" || item.manageable === false) return undefined;
    const parts = installedPluginParts(item.config);
    return {
      installId: item.id,
      source,
      currentVersion: item.version,
      currentDigest: item.digest,
      currentSkills: (installedPluginSkills(item.config) ?? []).map((skill) => skill.name),
      currentHasConnector: parts.includes("connector"),
      parts,
    };
  }
  if (agents) {
    track(templates, t`无法读取 Agent 模板`);
    track(policy, t`无法核实创建权限`);
    for (const item of templates.data ?? []) {
      const { name, summary } = copy(item);
      const appsCount = item.apps.length;
      rows.push({
        key: `template:${item.id}`,
        name,
        description: summary,
        keywords: item.skills.map((skill) => skill.name),
        version: String(item.version),
        versionKind: "template",
        source: item.community ? t`社区模板` : t`内置模板`,
        lockStatus: item.botId ? t`已锁版（已有实例不自动覆盖）` : t`创建后固定当前模板版本`,
        permissionNotice: appsCount
          ? t`权限提示：创建后需在配置页核对 ${appsCount} 项应用授权`
          : item.community
            ? t`权限提示：社区模板请先核对指令与可用权限`
            : undefined,
        installed: templates.isSuccess ? Boolean(item.botId) : undefined,
        selection: item.botId ? { bot: item.botId } : { template: item.id },
        duplicateTemplate: item.botId
          ? {
              templateId: item.id,
              templateVersion: item.version,
              existingBotId: item.botId,
              defaultName: name,
              description: item.description,
              instructions: item.instructions,
              skillCount: item.skills.length,
              routineCount: item.routines.length,
              appCount: appsCount,
            }
          : undefined,
      });
    }
  }
  if (skills) {
    const unavailable = catalog.data?.unavailableRegistries ?? [];
    track(
      catalog,
      unavailable.length ? t`部分目录不可用（${unavailable.join("、")}）` : t`无法读取技能包目录`,
      !!unavailable.length,
    );

    track(local, t`无法读取空间技能`);
    track(installed, t`无法核对已安装的技能包`);
    const installedById = new Map((installed.data ?? []).map((item) => [item.id, item]));
    const packs = (installed.data ?? []).filter((item) => pluginSkillCount(item) !== 0);
    const known = new Map(packs.map((item) => [item.source.toLowerCase(), item]));
    const shown = new Set<string>();
    const entries = catalog.data?.entries ?? [];
    const candidates = query.trim()
      ? entries.filter((entry) => !entry.hasConnector)
      : skillPacks(entries);
    for (const pack of candidates) {
      const key = pack.installedSource.toLowerCase();
      const match = known.get(key);
      shown.add(key);
      const category = pluginCategory(pack);
      rows.push({
        key: JSON.stringify(["pack", key, pack.source]),
        name: pack.displayName || pack.name,
        description: pack.description,
        source: pack.registry,
        keywords: [pack.name, ...pack.keywords],
        category: category ? pluginCategoryLabel(category) : (pack.category ?? undefined),
        installed: installed.isSuccess ? Boolean(match) : undefined,
        version: match?.version ?? undefined,
        versionKind: match?.version ? "installed" : undefined,
        lockStatus: match ? installLockStatus(match) : undefined,
        permissionNotice:
          match?.organization && match.manageable === false
            ? t`权限提示：组织共享技能包，仅管理员可变更权限或升级`
            : undefined,
        selection: match ? { install: match.id } : undefined,
        upgradeTarget: pluginUpgradeTarget(match, pack.source),
        hint: match ? undefined : { pack: pack.id },
      });
    }
    for (const item of packs) {
      if (shown.has(item.source.toLowerCase())) continue;
      rows.push({
        key: `install:${item.id}`,
        name: item.name,
        source: item.organization ? t`组织技能包` : t`空间技能包`,
        installed: installed.isSuccess ? true : undefined,
        version: item.version ?? undefined,
        versionKind: item.version ? "installed" : undefined,
        lockStatus: installLockStatus(item),
        permissionNotice:
          item.organization && item.manageable === false
            ? t`权限提示：组织共享技能包，仅管理员可变更权限或升级`
            : undefined,
        selection: { install: item.id },
        upgradeTarget: pluginUpgradeTarget(item, item.source),
      });
    }
    for (const item of local.data ?? []) {
      const linkedInstall = item.installId ? installedById.get(item.installId) : undefined;
      rows.push({
        key: `skill:${item.id}`,
        name: item.name,
        description: item.description,
        source: item.organization
          ? t`组织共享`
          : item.source === "builtin"
            ? t`内置技能`
            : item.source === "plugin"
              ? t`技能包内技能`
              : t`自建技能`,
        installed: local.isSuccess ? true : undefined,
        version: linkedInstall?.version ?? undefined,
        versionKind: linkedInstall?.version ? "installed" : undefined,
        lockStatus: linkedInstall
          ? installLockStatus(linkedInstall)
          : item.source === "builtin"
            ? t`内置固定版本`
            : item.readOnly
              ? t`只读锁定`
              : undefined,
        permissionNotice: item.organization
          ? t`权限提示：组织共享技能，请在配置页核对 Agent 授权`
          : undefined,
        selection: { skill: item.id },
      });
    }
    if (directory.requested || (restoreExternal && external.isSuccess)) {
      track(external, t`外部技能目录查询失败`);
      if (external.isSuccess)
        for (const entry of external.data.results) {
          const key = entry.source.toLowerCase();
          if (shown.has(key) || known.has(key)) continue;
          shown.add(key);
          rows.push({
            key: `directory:${entry.id}`,
            name: entry.name,
            description: entry.repository,
            source: t`外部技能目录`,
            hint: { directory: entry.id },
            permissionNotice: t`权限提示：外部来源未经审核，安装前须在配置页确认权限`,
            installed: installed.isSuccess ? false : undefined,
            external: true,
          });
        }
    }
  }
  if (mcp) {
    track(presets, t`无法读取 MCP 预设`);
    track(servers, t`无法核实空间连接`);
    track(installed, t`无法核对已有 MCP 安装`);
    const installedById = new Map((installed.data ?? []).map((item) => [item.id, item]));
    const endpoints = new Set<string>();
    for (const server of servers.data ?? []) {
      if (server.endpoint) endpoints.add(server.endpoint);
      const linkedInstall = server.installId ? installedById.get(server.installId) : undefined;
      const connection = mcpServerConnection(server);
      const needsReauth =
        server.oauthStatus === "reconnect" ||
        connection === "needs_sign_in" ||
        connection === "needs_client";
      rows.push({
        key: `server:${server.id}`,
        name: server.name,
        source: server.organization ? t`组织共享` : server.installId ? t`插件连接` : t`空间连接`,
        installed: servers.isSuccess ? true : undefined,
        version: linkedInstall?.version ?? (server.revision ? `r${server.revision}` : undefined),
        versionKind: linkedInstall?.version
          ? "installed"
          : server.revision
            ? "revision"
            : undefined,
        lockStatus: linkedInstall
          ? installLockStatus(linkedInstall)
          : server.revision
            ? t`已锁版（配置修订）`
            : undefined,
        permissionNotice: needsReauth
          ? t`权限变更或授权失效：需在 MCP 配置页重新审核并授权`
          : server.organization && server.manageable === false
            ? t`权限提示：组织共享连接，仅管理员可变更权限或版本`
            : undefined,
        state: servers.isSuccess ? mcpServerStatusLabel(connection) : undefined,
        selection: { server: server.id },
        upgradeTarget: linkedInstall
          ? pluginUpgradeTarget(linkedInstall, linkedInstall.source)
          : undefined,
      });
    }
    for (const item of installed.data ?? []) {
      if (item.kind !== "mcp" || endpoints.has(item.source)) continue;
      endpoints.add(item.source);
      rows.push({
        key: `install:${item.id}`,
        name: item.name,
        source: t`已有 MCP 安装`,
        selection: { install: item.id },
        version: item.version ?? undefined,
        versionKind: item.version ? "installed" : undefined,
        lockStatus: installLockStatus(item),
        permissionNotice:
          item.organization && item.manageable === false
            ? t`权限提示：组织共享连接，仅管理员可变更权限或版本`
            : undefined,
        installed: installed.isSuccess ? true : undefined,
      });
    }
    const available = servers.isSuccess && installed.isSuccess ? false : undefined;
    for (const preset of presets.data ?? []) {
      const endpoint = preset.url ?? preset.defaultUrl;
      if (endpoint && endpoints.has(endpoint)) continue;
      if (endpoint) endpoints.add(endpoint);
      rows.push({
        key: `preset:${preset.id}`,
        name: preset.name,
        description: preset.description,
        source: t`内置预设`,
        installed: available,
        selection: { preset: preset.id },
      });
    }
    if (remote.requested || (restoreExternal && search.isSuccess)) {
      track(search, t`公共 MCP 目录暂不可用`, search.data?.enabled === false);
      if (search.isSuccess && search.data.enabled)
        for (const entry of catalogMcpServers(search.data.results)) {
          if (endpoints.has(entry.source)) continue;
          rows.push({
            key: entry.source,
            name: entry.name,
            source: t`公共 MCP 目录`,
            hint: { publicMcp: entry.name },
            description: new URL(entry.source).hostname,
            permissionNotice: t`权限提示：外部来源未经审核，安装前须在配置页确认权限`,
            installed: available,
            external: true,
          });
        }
    }
  }
  const canCreate = !agents || (policy.isSuccess && !memberLimits(policy.data).botsLocked);
  const canSearch = skills ? directory.eligible : mcp && remote.eligible;
  const remoteQuery = skills ? external : search;
  return {
    rows: [...new Map(rows.map((row) => [row.key, row])).values()],
    issues,
    skipped: skills ? catalog.data?.skippedEntries : undefined,
    loading,
    canCreate,
    canSearch,
    searching: remoteQuery.isFetching,
    repeat: remoteQuery.refetch,
  };
}
