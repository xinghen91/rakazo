export type GitLabSyncDirection = "bidirectional" | "pull_only" | "push_only";

export interface GitLabRemoteIssue {
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed";
  labels: string[];
  web_url: string;
  updated_at: string;
}

export interface LocalSyncTicket {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: "low" | "normal" | "high" | "urgent";
  updatedAt: string;
  gitlabIssueIid?: number | null;
}

export interface GitLabSyncConnectionConfig {
  baseUrl: string;
  projectPath: string;
  accessToken: string;
  direction: GitLabSyncDirection;
}

export interface GitLabSyncActionPlan {
  toPullCreate: GitLabRemoteIssue[];
  toPullUpdate: Array<{ ticketId: string; issue: GitLabRemoteIssue }>;
  toPushCreate: LocalSyncTicket[];
  toPushUpdate: Array<{ ticket: LocalSyncTicket; gitlabIssueIid: number }>;
  skipped: number;
}

export function normalizeGitLabBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function encodeGitLabProjectPath(projectPath: string): string {
  return encodeURIComponent(projectPath.trim().replace(/^\/+|\/+$/g, ""));
}

export function mapGitLabIssueToTicketPatch(issue: GitLabRemoteIssue): {
  title: string;
  description: string;
  status: "todo" | "doing" | "review" | "blocked" | "done";
  priority: "low" | "normal" | "high" | "urgent";
  externalIssueUrl: string;
} {
  const lowered = new Set(issue.labels.map((label) => label.toLowerCase()));
  let status: "todo" | "doing" | "review" | "blocked" | "done" =
    issue.state === "closed" ? "done" : "todo";
  if (issue.state === "opened") {
    if (lowered.has("status::doing") || lowered.has("doing") || lowered.has("in-progress")) {
      status = "doing";
    } else if (lowered.has("status::review") || lowered.has("review")) {
      status = "review";
    } else if (lowered.has("status::blocked") || lowered.has("blocked")) {
      status = "blocked";
    }
  }

  let priority: "low" | "normal" | "high" | "urgent" = "normal";
  if (lowered.has("p0") || lowered.has("urgent") || lowered.has("priority::urgent")) {
    priority = "urgent";
  } else if (lowered.has("p1") || lowered.has("high") || lowered.has("priority::high")) {
    priority = "high";
  } else if (lowered.has("p3") || lowered.has("low") || lowered.has("priority::low")) {
    priority = "low";
  }

  return {
    title: issue.title.trim() || `GitLab #${issue.iid}`,
    description: issue.description ?? "",
    status,
    priority,
    externalIssueUrl: issue.web_url,
  };
}

export function mapTicketToGitLabPayload(ticket: LocalSyncTicket): {
  title: string;
  description: string;
  state_event: "close" | "reopen";
  labels: string;
} {
  const closed = ticket.status === "done" || ticket.status === "closed";
  const labels = [`status::${ticket.status}`, `priority::${ticket.priority}`];
  return {
    title: ticket.title,
    description: ticket.description ?? "",
    state_event: closed ? "close" : "reopen",
    labels: labels.join(","),
  };
}

export function computeTwoWaySyncPlan(params: {
  direction: GitLabSyncDirection;
  remoteIssues: readonly GitLabRemoteIssue[];
  localTickets: readonly LocalSyncTicket[];
  links: ReadonlyArray<{ ticketId: string; gitlabIssueIid: number }>;
}): GitLabSyncActionPlan {
  const { direction, remoteIssues, localTickets, links } = params;
  const allowPull = direction === "bidirectional" || direction === "pull_only";
  const allowPush = direction === "bidirectional" || direction === "push_only";

  const linkByIid = new Map(links.map((link) => [link.gitlabIssueIid, link]));
  const linkByTicket = new Map(links.map((link) => [link.ticketId, link]));
  const localById = new Map(localTickets.map((ticket) => [ticket.id, ticket]));
  const remoteByIid = new Map(remoteIssues.map((issue) => [issue.iid, issue]));

  const plan: GitLabSyncActionPlan = {
    toPullCreate: [],
    toPullUpdate: [],
    toPushCreate: [],
    toPushUpdate: [],
    skipped: 0,
  };

  for (const issue of remoteIssues) {
    const link = linkByIid.get(issue.iid);
    if (!link) {
      if (allowPull) plan.toPullCreate.push(issue);
      else plan.skipped += 1;
      continue;
    }
    const local = localById.get(link.ticketId);
    if (!local) {
      plan.skipped += 1;
      continue;
    }
    const remoteMs = Date.parse(issue.updated_at) || 0;
    const localMs = Date.parse(local.updatedAt) || 0;
    if (remoteMs > localMs + 1000) {
      if (allowPull) plan.toPullUpdate.push({ ticketId: local.id, issue });
      else plan.skipped += 1;
    } else if (localMs > remoteMs + 1000) {
      if (allowPush) plan.toPushUpdate.push({ ticket: local, gitlabIssueIid: issue.iid });
      else plan.skipped += 1;
    } else {
      plan.skipped += 1;
    }
  }

  for (const ticket of localTickets) {
    if (linkByTicket.has(ticket.id)) continue;
    if (ticket.gitlabIssueIid && remoteByIid.has(ticket.gitlabIssueIid)) continue;
    if (allowPush) plan.toPushCreate.push(ticket);
    else plan.skipped += 1;
  }

  return plan;
}

export async function testGitLabConnection(
  config: Pick<GitLabSyncConnectionConfig, "baseUrl" | "projectPath" | "accessToken">,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string; projectName: string | null }> {
  if (!config.accessToken.trim()) {
    return { ok: false, message: "请先配置 GitLab Personal/Project Access Token。", projectName: null };
  }
  const url = `${normalizeGitLabBaseUrl(config.baseUrl)}/api/v4/projects/${encodeGitLabProjectPath(config.projectPath)}`;
  try {
    const response = await fetchImpl(url, {
      headers: { "PRIVATE-TOKEN": config.accessToken.trim() },
    });
    if (!response.ok) {
      return {
        ok: false,
        message: `GitLab API 返回 HTTP ${response.status}`,
        projectName: null,
      };
    }
    const data = (await response.json()) as { name_with_namespace?: string; name?: string };
    const projectName = data.name_with_namespace ?? data.name ?? config.projectPath;
    return { ok: true, message: `已连接 GitLab 项目：${projectName}`, projectName };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "无法连接到 GitLab 服务器",
      projectName: null,
    };
  }
}

export async function fetchGitLabIssues(
  config: Pick<GitLabSyncConnectionConfig, "baseUrl" | "projectPath" | "accessToken">,
  limit = 30,
  fetchImpl: typeof fetch = fetch,
): Promise<GitLabRemoteIssue[]> {
  const url = `${normalizeGitLabBaseUrl(config.baseUrl)}/api/v4/projects/${encodeGitLabProjectPath(config.projectPath)}/issues?per_page=${Math.min(Math.max(limit, 1), 100)}&order_by=updated_at&sort=desc`;
  const response = await fetchImpl(url, {
    headers: { "PRIVATE-TOKEN": config.accessToken.trim() },
  });
  if (!response.ok) {
    throw new Error(`拉取 GitLab Issues 失败（HTTP ${response.status}）`);
  }
  const rows = (await response.json()) as GitLabRemoteIssue[];
  return Array.isArray(rows) ? rows : [];
}

export async function pushGitLabIssue(
  config: Pick<GitLabSyncConnectionConfig, "baseUrl" | "projectPath" | "accessToken">,
  ticket: LocalSyncTicket,
  existingIid?: number,
  fetchImpl: typeof fetch = fetch,
): Promise<GitLabRemoteIssue> {
  const base = `${normalizeGitLabBaseUrl(config.baseUrl)}/api/v4/projects/${encodeGitLabProjectPath(config.projectPath)}/issues`;
  const url = existingIid ? `${base}/${existingIid}` : base;
  const payload = mapTicketToGitLabPayload(ticket);
  const response = await fetchImpl(url, {
    method: existingIid ? "PUT" : "POST",
    headers: {
      "PRIVATE-TOKEN": config.accessToken.trim(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`推送 GitLab Issue 失败（HTTP ${response.status}）`);
  }
  return (await response.json()) as GitLabRemoteIssue;
}
