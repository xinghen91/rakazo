export const marketplacePath = "/app/board/marketplace";
const settings = "/app/board/settings";
export const resourceTypes = ["agents", "skills", "mcp"] as const;
export type ResourceType = (typeof resourceTypes)[number];

export function resourceType(value: string | null): ResourceType {
  return resourceTypes.find((type) => type === value) ?? "agents";
}

const origins = [
  "/app",
  "/app/board",
  "/app/board/skills",
  "/app/inbox",
  "/app/documents",
  ...["mine", "agents", "people", "sprints", "triage", "views", "projects", "automations"].map(
    (section) => `/app/board/${section}`,
  ),
  `${settings}/general`,
  ...resourceTypes.map((type) => `${settings}/${type}`),
];

// Rebuild the destination from known routes. Never forward arbitrary paths, hashes or nested returns.
export function marketOrigin(value: string | null, spaceId?: string) {
  const path = origins.find((origin) => origin === value) ?? "/app";
  return spaceId && path.startsWith(settings) && path !== `${settings}/general`
    ? `${path}?${new URLSearchParams({ spaceId })}`
    : path;
}

export function marketFilters(params: URLSearchParams, spaceId: string) {
  const type = resourceType(params.get("type"));
  const result = new URLSearchParams({ type, spaceId });
  const from = params.get("from");
  if (from && origins.includes(from)) result.set("from", from);
  const query = params.get("q")?.slice(0, 100);
  if (query) result.set("q", query);
  for (const key of type === "skills" ? ["source", "category"] : ["source"]) {
    const value = params.get(key);
    if (value && value.length <= 120) result.set(key, value);
  }
  const status = params.get("status");
  if (status === "installed" || status === "available") result.set("status", status);
  if (params.get("sort") === "name") result.set("sort", "name");
  return result;
}

// Settings can use this for an explicit return action, including after a page reload.
export function marketplaceReturn(value: string | null, spaceId: string) {
  if (!value?.startsWith(`${marketplacePath}?`) || value.includes("#")) return null;
  const params = new URLSearchParams(value.slice(marketplacePath.length + 1));
  if (
    !spaceId ||
    params.get("spaceId") !== spaceId ||
    [...params.keys()].some((key) => params.getAll(key).length !== 1)
  )
    return null;
  const clean = marketFilters(params, spaceId);
  const agent = params.get("agentId");

  if (agent) clean.set("agentId", agent);
  return `${marketplacePath}?${clean}`;
}

export function managementLink(
  filters: URLSearchParams,
  selection?: {
    server?: string;
    template?: string;
    skill?: string;
    install?: string;
    bot?: string;
    preset?: string;
  },
) {
  const type = resourceType(filters.get("type"));
  const spaceId = filters.get("spaceId")!;
  const params = new URLSearchParams({
    spaceId,
    market: type,
    returnTo: `${marketplacePath}?${filters}`,
  });
  const agent = filters.get("agentId");
  if (agent) params.set("agentId", agent);
  if (selection) for (const [key, id] of Object.entries(selection)) if (id) params.set(key, id);
  return `${settings}/${type}?${params}`;
}

export function marketplaceEntry(
  type: ResourceType,
  from: string,
  spaceId?: string,
  agentId?: string,
) {
  const params = new URLSearchParams({ type, from: marketOrigin(from) });
  if (spaceId) params.set("spaceId", spaceId);
  if (agentId && spaceId) params.set("agentId", agentId);
  return `${marketplacePath}?${params}`;
}

export type MarketVisit = {
  back: string;
  agentId?: string;
  template?: string;
  bot?: string;
  skill?: string;
  install?: string;
  pack?: string;
  directory?: string;
  server?: string;
  preset?: string;
  publicMcp?: string;
  query: string;
};

// Navigation state is an untrusted lookup hint, never a plugin source or an installation request.
export function marketVisit(
  type: string | undefined,
  spaceId: string | undefined,
  search: string,
  state: unknown,
): MarketVisit | undefined {
  if (!spaceId || !type || resourceType(type) !== type) return;
  const params = new URLSearchParams(search);
  const profile =
    state && typeof state === "object" && "marketProfile" in state ? state.marketProfile : null;
  if (
    type === "agents" &&
    params.size === 1 &&
    params.get("spaceId") === spaceId &&
    profile &&
    typeof profile === "object" &&
    "spaceId" in profile &&
    profile.spaceId === spaceId &&
    "back" in profile &&
    typeof profile.back === "string" &&
    "bot" in profile &&
    typeof profile.bot === "string" &&
    profile.bot
  ) {
    const back = marketplaceReturn(profile.back, spaceId);
    if (!back || new URLSearchParams(back.split("?")[1]).get("agentId") !== profile.bot) return;
    return { bot: profile.bot, back, query: "" };
  }
  if (
    params.get("market") !== type ||
    params.get("spaceId") !== spaceId ||
    [...params.keys()].some((key) => params.getAll(key).length !== 1)
  )
    return;
  const back = marketplaceReturn(params.get("returnTo"), spaceId);
  if (!back) return;
  const filters = new URLSearchParams(back.split("?")[1]);
  if (filters.get("type") !== type || filters.get("agentId") !== params.get("agentId")) return;
  const visit: MarketVisit = {
    back,
    query: filters.get("q") ?? "",
    agentId: filters.get("agentId") ?? undefined,
  };
  if (type === "agents") {
    visit.template = params.get("template") ?? undefined;
    visit.bot = params.get("bot") ?? undefined;
    if (visit.bot && visit.template) return;
  }
  if (type === "skills") {
    visit.skill = params.get("skill") ?? undefined;
    visit.install = params.get("install") ?? undefined;
    const hint =
      state && typeof state === "object" && "marketSelection" in state
        ? state.marketSelection
        : null;
    if (hint && typeof hint === "object" && "spaceId" in hint && hint.spaceId === spaceId) {
      if ("pack" in hint && typeof hint.pack === "string") visit.pack = hint.pack;
      if ("directory" in hint && typeof hint.directory === "string")
        visit.directory = hint.directory;
    }
    if ([visit.skill, visit.install, visit.pack, visit.directory].filter(Boolean).length > 1)
      return;
  }
  if (type === "mcp") {
    visit.server = params.get("server") ?? undefined;
    visit.preset = params.get("preset") ?? undefined;
    visit.install = params.get("install") ?? undefined;
    const hint =
      state && typeof state === "object" && "marketSelection" in state
        ? state.marketSelection
        : null;
    if (hint && typeof hint === "object" && "spaceId" in hint && hint.spaceId === spaceId) {
      if ("publicMcp" in hint && typeof hint.publicMcp === "string")
        visit.publicMcp = hint.publicMcp;
    }
    if ([visit.server, visit.install, visit.preset, visit.publicMcp].filter(Boolean).length > 1)
      return;
  }
  return visit;
}
