import { useLingui } from "@lingui/react/macro";
import { mcpServerConnection, memberLimits } from "@rakazo/contracts";
import {
  catalogMcpServers,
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

type MarketRow = {
  key: string;
  name: string;
  description?: string;
  source: string;
  category?: string;
  version?: string;
  installed: boolean | undefined;
  state?: string;
  selection?: Parameters<typeof managementLink>[1];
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
  if (agents) {
    track(templates, t`无法读取 Agent 模板`);
    track(policy, t`无法核实创建权限`);
    for (const item of templates.data ?? []) {
      const { name, summary } = copy(item);
      rows.push({
        key: `template:${item.id}`,
        name,
        description: summary,
        keywords: item.skills.map((skill) => skill.name),
        version: String(item.version),
        source: item.community ? t`社区模板` : t`内置模板`,
        installed: templates.isSuccess ? Boolean(item.botId) : undefined,
        selection: item.botId ? { bot: item.botId } : { template: item.id },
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
        selection: match ? { install: match.id } : undefined,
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
        selection: { install: item.id },
      });
    }
    for (const item of local.data ?? []) {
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
    const endpoints = new Set<string>();
    for (const server of servers.data ?? []) {
      if (server.endpoint) endpoints.add(server.endpoint);
      rows.push({
        key: `server:${server.id}`,
        name: server.name,
        source: server.organization ? t`组织共享` : server.installId ? t`插件连接` : t`空间连接`,
        installed: servers.isSuccess ? true : undefined,
        state: servers.isSuccess ? mcpServerStatusLabel(mcpServerConnection(server)) : undefined,
        selection: { server: server.id },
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
