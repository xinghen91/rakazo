import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import { createSafeRemoteFetch } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import type { Actor, N8nConnection, N8nRun, N8nTrigger, N8nWorkflow } from "@rakazo/contracts";
import { n8nRpc } from "@rakazo/contracts";
import { currentDbContext, GUEST_ROLE, IsolationError, isOwnerRole, organizationRole } from "@rakazo/db";
import { randomUUID } from "node:crypto";
import type { RouterContext } from "../routes/context.js";

type N8nAuthed =
  RouterContext["authed"]["learning"]["get"] extends ProcedureImplementer<
    infer TInitialContext,
    infer TCurrentContext,
    infer _TInput,
    infer _TOutput,
    infer _TErrorMap,
    infer _TMeta
  >
    ? ImplementerInternalWithMiddlewares<typeof n8nRpc, TInitialContext, TCurrentContext>
    : never;

type N8nRoutesOptions = {
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
};

const OPERATION = "n8n-automation";
const TIMEOUTS = { headersTimeout: 15_000, bodyTimeout: 60_000 };
const MAX_BODY = 512_000;

type ConnectionRow = {
  id: string;
  spaceId: string;
  record: unknown;
  ciphertext: string | null;
  loginCiphertext: string | null;
  updatedAt: Date;
};

type StoredConnection = {
  baseUrl: string;
  status: "unknown" | "ok" | "error";
  message: string | null;
  checkedAt: string | null;
  loginEmail: string | null;
  loginStatus: "unknown" | "ok" | "error";
  loginMessage: string | null;
};

type StoredLogin = { email: string; password: string };

/** One-time editor sign-in tokens, kept in memory: they live seconds and one API serves the proxy. */
const editorTokens = new Map<string, { spaceId: string; cookie: string; expiresAt: number }>();
const EDITOR_TOKEN_TTL_MS = 60_000;

/**
 * `GET /api/n8n-editor/session?token=…` for the web server's `/n8n` proxy: exchanges a one-time
 * token for n8n's session cookie. The token is the credential, so this route needs no session;
 * it is a GET with a short query so the RPC body limit for anonymous callers does not apply.
 */
export function mountN8nEditorSession(app: { get: (path: string, handler: (c: any) => unknown) => unknown }) {
  app.get("/api/n8n-editor/session", (c) => {
    const token = new URL(c.req.url).searchParams.get("token") ?? "";
    const entry = editorTokens.get(token);
    editorTokens.delete(token);
    if (!entry || entry.expiresAt < Date.now() || token.length < 16) {
      return c.json({ error: "登录令牌已失效" }, 401);
    }
    return c.json({ cookie: entry.cookie, spaceId: entry.spaceId });
  });
}

function emptyConnection(baseUrl = ""): StoredConnection {
  return {
    baseUrl,
    status: "unknown",
    message: null,
    checkedAt: null,
    loginEmail: null,
    loginStatus: "unknown",
    loginMessage: null,
  };
}

function parseRecord<T>(value: unknown, fallback: T): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
  return value as T;
}

function toConnection(row: ConnectionRow): N8nConnection {
  const record = parseRecord<StoredConnection>(row.record, emptyConnection());
  return {
    id: row.id,
    baseUrl: record.baseUrl,
    hasApiKey: Boolean(row.ciphertext),
    loginEmail: record.loginEmail ?? null,
    loginStatus: record.loginStatus ?? "unknown",
    loginMessage: record.loginMessage ?? null,
    status: record.status,
    message: record.message ?? null,
    checkedAt: record.checkedAt ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toWorkflow(row: {
  id: string;
  workflowId: string;
  name: string;
  description: string;
  trigger: string;
  botId: string | null;
  enabled: boolean;
  webhookPath: string | null;
  lastRunAt: Date | null;
  lastStatus: string | null;
  lastMessage: string | null;
}): N8nWorkflow {
  return {
    id: row.id,
    workflowId: row.workflowId,
    name: row.name,
    description: row.description,
    trigger: row.trigger as N8nTrigger,
    botId: row.botId,
    enabled: row.enabled,
    webhookPath: row.webhookPath,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastStatus: row.lastStatus,
    lastMessage: row.lastMessage,
  };
}

function toRun(row: {
  id: string;
  workflowId: string;
  workflowRowId: string | null;
  runId: string | null;
  status: string;
  message: string | null;
  createdAt: Date;
  workflow: { name: string } | null;
}): N8nRun {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowRowId: row.workflowRowId,
    workflowName: row.workflow?.name ?? null,
    runId: row.runId,
    status: row.status === "succeeded" || row.status === "failed" ? row.status : "running",
    message: row.message,
    createdAt: row.createdAt.toISOString(),
  };
}

async function readText(response: Response): Promise<string> {
  const text = await response.text();
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text;
}

function errorText(status: number, body: string): string {
  const detail = body.replace(/\s+/g, " ").trim().slice(0, 300);
  const hint =
    status === 401
      ? "API Key 无效或缺少权限"
      : status === 403
        ? "API Key 无权访问该 workflow"
          : status === 404
            ? "地址不存在，请确认 baseUrl 与 workflow ID"
            : status === 422
              ? "workflow 未激活或入参不合法"
              : undefined;
  return hint ? `${hint}（HTTP ${status}${detail ? `：${detail}` : ""}）` : `n8n 返回 HTTP ${status}${detail ? `：${detail}` : ""}`;
}

function normalizeBaseUrl(raw: string): string {
  const url = new URL(raw);
  url.pathname = url.pathname.replace(/\/+$/, "");
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

export function n8nRoutes({ deps, authed }: RouterContext, options: N8nRoutesOptions = {}) {
  const procedures = (authed as RouterContext["authed"] & N8nAuthed).n8n;
  const now = options.now ?? (() => new Date());
  const baseFetch = options.fetch ?? globalThis.fetch;

  async function requireSpaceManager(
    actor: Pick<Actor, "spaceId" | "userId">,
  ): Promise<{ spaceId: string; isOwner: boolean }> {
    const current = currentDbContext();
    if (
      !actor.spaceId ||
      !actor.userId ||
      current?.kind !== "tenant" ||
      current.spaceId !== actor.spaceId ||
      current.userId !== actor.userId
    ) {
      throw new IsolationError();
    }
    const membership = await deps.prisma.spaceMember.findFirst({
      where: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        space: { pausedAt: null, deletingAt: null },
        member: { user: { deactivatedAt: null } },
      },
      select: { role: true, member: { select: { role: true } } },
    });
    if (!membership) {
      throw new ClientError("FORBIDDEN", "需要空间成员身份。", "SPACE_MEMBERSHIP_REQUIRED");
    }
    if (membership.member.role === GUEST_ROLE) {
      throw new ClientError("FORBIDDEN", "访客无法访问 n8n 集成。", "N8N_FORBIDDEN");
    }
    const isOwner = isOwnerRole(membership.role);
    if (!isOwner && organizationRole(membership.member.role) === "member") {
      throw new ClientError(
        "FORBIDDEN",
        "仅空间负责人或组织管理员可以配置 n8n 流程自动化。",
        "N8N_MANAGER_REQUIRED",
      );
    }
    return { spaceId: actor.spaceId, isOwner };
  }

  async function loadConnection(spaceId: string): Promise<ConnectionRow | null> {
    const row = await deps.prisma.n8nConnection.findUnique({ where: { spaceId } });
    return (row as unknown as ConnectionRow | null) ?? null;
  }

  async function loadApiKey(row: ConnectionRow, spaceId: string, userId: string): Promise<string> {
    if (!row.ciphertext) {
      throw new ClientError("BAD_REQUEST", "尚未配置 n8n API Key。", "N8N_API_KEY_MISSING");
    }
    return deps.secrets.load(row.ciphertext, { recordId: `n8n-connection:${spaceId}` });
  }

  async function writeConnection(
    spaceId: string,
    actor: Pick<Actor, "spaceId" | "userId">,
    patch: Partial<StoredConnection> & { baseUrl: string },
    ciphertexts?: { apiKey?: string | null; login?: string | null },
  ): Promise<N8nConnection> {
    const existing = await loadConnection(spaceId);
    const record = parseRecord<StoredConnection>(existing?.record, emptyConnection());
    const apiKeyCipher = ciphertexts?.apiKey !== undefined ? ciphertexts.apiKey : existing?.ciphertext ?? null;
    const loginCipher = ciphertexts?.login !== undefined ? ciphertexts.login : existing?.loginCiphertext ?? null;
    const next: StoredConnection = {
      baseUrl: patch.baseUrl,
      status: patch.status ?? record.status ?? "unknown",
      message: patch.message !== undefined ? patch.message : record.message,
      checkedAt: patch.checkedAt !== undefined ? patch.checkedAt : record.checkedAt,
      loginEmail: patch.loginEmail !== undefined ? patch.loginEmail : record.loginEmail,
      loginStatus: patch.loginStatus ?? record.loginStatus ?? "unknown",
      loginMessage: patch.loginMessage !== undefined ? patch.loginMessage : record.loginMessage,
    };
    const row = await deps.prisma.n8nConnection.upsert({
      where: { spaceId },
      create: {
        spaceId,
        record: next,
        ...(apiKeyCipher ? { ciphertext: apiKeyCipher } : {}),
        ...(loginCipher ? { loginCiphertext: loginCipher } : {}),
      },
      update: { record: next, ciphertext: apiKeyCipher, loginCiphertext: loginCipher },
    });
    return toConnection(row as unknown as ConnectionRow);
  }

  function createClient(baseUrl: string, apiKey: string) {
    const safeFetch = createSafeRemoteFetch(
      baseFetch,
      undefined,
      { allowPrivateEndpoint: deps.env.mcpAllowPrivateEndpoint === true, allowSafeRedirects: true },
      undefined,
      TIMEOUTS,
    );
    const root = normalizeBaseUrl(baseUrl);
    const send = (authenticated: boolean) => async (path: string, init?: RequestInit) => {
      const response = await safeFetch(`${root}${path}`, {
        ...init,
        headers: {
          accept: "application/json",
          ...(authenticated ? { "X-N8N-API-KEY": apiKey } : {}),
          ...(init?.body ? { "content-type": "application/json" } : {}),
          ...(init?.headers ?? {}),
        },
      });
      return response;
    };
    return {
      request: send(true),
      /** Reaches n8n's editor REST API without the public API key header. */
      editorRequest: send(false),
      close: () => safeFetch.close().catch(() => undefined),
    };
  }

  async function withClient<T>(
    spaceId: string,
    actor: Pick<Actor, "spaceId" | "userId">,
    run: (client: ReturnType<typeof createClient>, baseUrl: string) => Promise<T>,
  ): Promise<T> {
    const row = await loadConnection(spaceId);
    if (!row) {
      throw new ClientError("BAD_REQUEST", "请先配置 n8n 连接。", "N8N_CONNECTION_MISSING");
    }
    const record = parseRecord<StoredConnection>(row.record, emptyConnection());
    const apiKey = await loadApiKey(row, spaceId, actor.userId);
    const client = createClient(record.baseUrl, apiKey);
    try {
      return await run(client, record.baseUrl);
    } finally {
      client.close();
    }
  }

  /** Signs in to the n8n editor with the stored account and returns the `n8n-auth` cookie value. */
  async function signInEditor(
    client: ReturnType<typeof createClient>,
    login: StoredLogin,
  ): Promise<{ cookie: string | null; message: string | null }> {
    try {
      const response = await client.editorRequest("/rest/login", {
        method: "POST",
        body: JSON.stringify({ emailOrLdapLoginId: login.email, password: login.password }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string; code?: string };
        const mfa = body.code === "mfa_required";
        return {
          cookie: null,
          message: mfa
            ? "该账号开启了 MFA，无法自动登录编辑器"
            : `登录失败（HTTP ${response.status}${body.message ? `：${body.message}` : ""}）`,
        };
      }
      const setCookie = response.headers.get("set-cookie") ?? "";
      const match = setCookie.match(/n8n-auth=([^;]+)/);
      return match?.[1]
        ? { cookie: `n8n-auth=${match[1]}; Path=/n8n; HttpOnly; SameSite=Lax`, message: null }
        : { cookie: null, message: "n8n 未返回登录 cookie" };
    } catch (error) {
      return { cookie: null, message: `无法连接 n8n：${error instanceof Error ? error.message : String(error)}` };
    }
  }

  async function loadLogin(row: ConnectionRow, spaceId: string): Promise<StoredLogin | null> {
    if (!row.loginCiphertext) return null;
    try {
      const plaintext = await deps.secrets.load(row.loginCiphertext, { recordId: `n8n-login:${spaceId}` });
      return parseRecord<StoredLogin>(JSON.parse(plaintext) as unknown, { email: "", password: "" });
    } catch {
      // An unreadable login record (e.g. written by an older build) is the same as no login.
      return null;
    }
  }

  async function probe(client: ReturnType<typeof createClient>): Promise<{
    status: "ok" | "error";
    message: string | null;
  }> {
    try {
      const response = await client.request("/api/v1/workflows?limit=1");
      if (!response.ok) {
        return { status: "error", message: errorText(response.status, await readText(response)) };
      }
      return { status: "ok", message: null };
    } catch (error) {
      return {
        status: "error",
        message: `无法连接 n8n：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async function listRemote(
    client: ReturnType<typeof createClient>,
  ): Promise<{ id: string; name: string; active: boolean }[]> {
    const workflows: { id: string; name: string; active: boolean }[] = [];
    let cursor: string | undefined;
    // n8n paginates with a cursor; a bounded loop keeps a broken instance from hanging the call.
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({ limit: "250" });
      if (cursor) query.set("cursor", cursor);
      const response = await client.request(`/api/v1/workflows?${query.toString()}`);
      if (!response.ok) {
        throw new ClientError(
          "BAD_REQUEST",
          errorText(response.status, await readText(response)),
          "N8N_REQUEST_FAILED",
        );
      }
      const body = (await response.json()) as {
        data?: { id?: unknown; name?: unknown; active?: unknown }[];
        nextCursor?: string | null;
      };
      for (const item of body.data ?? []) {
        if (typeof item.id === "string" && typeof item.name === "string") {
          workflows.push({ id: item.id, name: item.name, active: item.active === true });
        }
      }
      cursor = body.nextCursor ?? undefined;
      if (!cursor) break;
    }
    return workflows.sort((left, right) => left.name.localeCompare(right.name));
  }

  async function recordRun(
    spaceId: string,
    workflow: N8nWorkflow,
    outcome: { runId: string | null; status: "succeeded" | "failed"; message: string | null },
    payload: Record<string, unknown> | undefined,
    response: unknown,
  ): Promise<N8nRun> {
    const timestamp = now();
    const [run, updated] = await Promise.all([
      deps.prisma.n8nRun.create({
        data: {
          spaceId,
          workflowId: workflow.workflowId,
          workflowRowId: workflow.id,
          runId: outcome.runId,
          status: outcome.status,
          message: outcome.message,
          payload: (payload ?? undefined) as never,
          response: (response === undefined ? undefined : { value: response }) as never,
          createdAt: timestamp,
        },
        include: { workflow: { select: { name: true } } },
      }),
      deps.prisma.n8nWorkflow.update({
        where: { id: workflow.id },
        data: {
          lastRunAt: timestamp,
          lastStatus: outcome.status,
          lastMessage: outcome.message,
        },
      }),
    ]);
    return toRun(run as unknown as Parameters<typeof toRun>[0]);
  }

  return {
    n8n: {
      get: procedures.get.handler(async ({ context }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const row = await loadConnection(spaceId);
        return row ? toConnection(row) : null;
      }),

      saveConnection: procedures.saveConnection.handler(async ({ context, input }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const baseUrl = normalizeBaseUrl(input.baseUrl);
        const existing = await loadConnection(spaceId);
        let ciphertext = existing?.ciphertext ?? null;
        if (input.apiKey && input.apiKey.trim()) {
          const stored = await deps.secrets.put(input.apiKey.trim(), {
            operationId: OPERATION,
            traceId: OPERATION,
            spaceId,
            userId: context.actor.userId ?? "",
            signal: new AbortController().signal,
          }, { recordId: `n8n-connection:${spaceId}`, ephemeral: true });
          ciphertext = stored.ciphertext;
        }
        if (ciphertext) {
          await writeConnection(spaceId, context.actor, {
            baseUrl,
            status: "unknown",
            message: null,
            checkedAt: null,
          }, { apiKey: ciphertext });
        } else {
          await writeConnection(
            spaceId,
            context.actor,
            { baseUrl, status: "unknown", message: null, checkedAt: null },
            { apiKey: null },
          );
        }
        const row = await loadConnection(spaceId);
        return row ? toConnection(row) : (await writeConnection(spaceId, context.actor, { baseUrl }));
      }),

      testConnection: procedures.testConnection.handler(async ({ context }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const row = await loadConnection(spaceId);
        if (!row) {
          throw new ClientError("BAD_REQUEST", "请先配置 n8n 连接。", "N8N_CONNECTION_MISSING");
        }
        const record = parseRecord<StoredConnection>(row.record, emptyConnection());
        const apiKey = await loadApiKey(row, spaceId, context.actor.userId ?? "");
        const client = createClient(record.baseUrl, apiKey);
        let result: { status: "ok" | "error"; message: string | null };
        try {
          result = await probe(client);
        } finally {
          client.close();
        }
        return writeConnection(spaceId, context.actor, {
          baseUrl: record.baseUrl,
          status: result.status,
          message: result.message,
          checkedAt: now().toISOString(),
        });
      }),

      removeConnection: procedures.removeConnection.handler(async ({ context }) => {
        const { spaceId, isOwner } = await requireSpaceManager(context.actor);
        if (!isOwner) {
          throw new ClientError("FORBIDDEN", "仅空间负责人可以移除 n8n 连接。", "N8N_OWNER_REQUIRED");
        }
        await deps.prisma.n8nConnection.deleteMany({ where: { spaceId } });
        return { ok: true as const };
      }),

      listRemoteWorkflows: procedures.listRemoteWorkflows.handler(async ({ context }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        return withClient(spaceId, context.actor, (client) => listRemote(client));
      }),

      listWorkflows: procedures.listWorkflows.handler(async ({ context }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const rows = await deps.prisma.n8nWorkflow.findMany({
          where: { spaceId },
          orderBy: [{ enabled: "desc" }, { name: "asc" }],
        });
        return rows.map(toWorkflow);
      }),

      saveWorkflow: procedures.saveWorkflow.handler(async ({ context, input }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        if (input.botId) {
          const bot = await deps.prisma.bot.findFirst({
            where: { id: input.botId, spaceId, deletedAt: null },
            select: { id: true },
          });
          if (!bot) {
            throw new ClientError("BAD_REQUEST", "绑定的智能体不存在。", "N8N_BOT_NOT_FOUND");
          }
        }
        const webhookPath = input.webhookPath?.trim() ? input.webhookPath.trim() : null;
        const data = {
          name: input.name.trim(),
          description: input.description.trim(),
          trigger: input.trigger,
          botId: input.botId ?? null,
          enabled: input.enabled,
          webhookPath,
        };
        const row = input.id
          ? await deps.prisma.n8nWorkflow.update({ where: { id: input.id, spaceId }, data })
          : await deps.prisma.n8nWorkflow.upsert({
              where: { spaceId_workflowId: { spaceId, workflowId: input.workflowId } },
              create: { spaceId, workflowId: input.workflowId, ...data },
              update: data,
            });
        return toWorkflow(row);
      }),

      removeWorkflow: procedures.removeWorkflow.handler(async ({ context, input }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        await deps.prisma.n8nWorkflow.deleteMany({ where: { id: input.id, spaceId } });
        return { ok: true as const };
      }),

      trigger: procedures.trigger.handler(async ({ context, input }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const row = await deps.prisma.n8nWorkflow.findFirst({ where: { id: input.workflowId, spaceId } });
        if (!row) {
          throw new ClientError("NOT_FOUND", "流程不存在。", "N8N_WORKFLOW_NOT_FOUND");
        }
        const workflow = toWorkflow(row);
        if (!workflow.enabled) {
          throw new ClientError("BAD_REQUEST", "该流程已停用。", "N8N_WORKFLOW_DISABLED");
        }
        const payload = {
          source: "rakazo",
          spaceId,
          workflowRowId: workflow.id,
          triggeredBy: context.actor.userId ?? null,
          triggeredAt: now().toISOString(),
          ...(input.payload ?? {}),
        };
        return withClient(spaceId, context.actor, async (client, baseUrl) => {
          const useWebhook = workflow.trigger === "webhook" && workflow.webhookPath;
          let response: Response;
          try {
            response = useWebhook
              ? await client.request(`${workflow.webhookPath!.startsWith("/") ? "" : "/"}${workflow.webhookPath}`, {
                  method: "POST",
                  body: JSON.stringify(payload),
                })
              : await client.request(`/api/v1/workflows/${encodeURIComponent(workflow.workflowId)}/run`, {
                  method: "POST",
                  body: JSON.stringify({
                    ...(input.payload ?? {}),
                    source: "rakazo",
                    spaceId,
                    workflowRowId: workflow.id,
                    triggeredAt: payload.triggeredAt,
                  }),
                });
          } catch (error) {
            const message = `无法连接 n8n：${error instanceof Error ? error.message : String(error)}`;
            return recordRun(spaceId, workflow, { runId: null, status: "failed", message }, payload, null);
          }
          const text = await readText(response);
          let parsed: unknown = text;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = text;
          }
          if (!response.ok) {
            return recordRun(
              spaceId,
              workflow,
              { runId: null, status: "failed", message: errorText(response.status, text) },
              payload,
              parsed,
            );
          }
          const body = parseRecord<{ id?: unknown; runId?: unknown }>(parsed, {});
          const remoteRunId =
            typeof body.id === "string" ? body.id : typeof body.runId === "string" ? body.runId : null;
          return recordRun(
            spaceId,
            workflow,
            { runId: remoteRunId, status: "succeeded", message: null },
            payload,
            parsed,
          );
        });
      }),

      saveLogin: procedures.saveLogin.handler(async ({ context, input }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const row = await loadConnection(spaceId);
        if (!row) {
          throw new ClientError("BAD_REQUEST", "请先保存 n8n 连接地址与 API Key。", "N8N_CONNECTION_MISSING");
        }
        const prior = (await loadLogin(row, spaceId)) ?? { email: input.email, password: "" };
        const login: StoredLogin = { email: input.email, password: input.password?.trim() || prior.password };
        if (!login.password) {
          throw new ClientError("BAD_REQUEST", "请输入 n8n 登录密码。", "N8N_PASSWORD_REQUIRED");
        }
        const record = parseRecord<StoredConnection>(row.record, emptyConnection());
        const apiKey = await loadApiKey(row, spaceId, context.actor.userId ?? "");
        const client = createClient(record.baseUrl, apiKey);
        let result: { cookie: string | null; message: string | null };
        try {
          result = await signInEditor(client, login);
        } finally {
          client.close();
        }
        const stored = await deps.secrets.put(JSON.stringify(login), {
          operationId: OPERATION,
          traceId: OPERATION,
          spaceId,
          userId: context.actor.userId ?? "",
          signal: new AbortController().signal,
        }, { recordId: `n8n-login:${spaceId}`, ephemeral: true });
        return writeConnection(
          spaceId,
          context.actor,
          {
            baseUrl: record.baseUrl,
            loginEmail: login.email,
            loginStatus: result.cookie ? "ok" : "error",
            loginMessage: result.message,
          },
          { login: stored.ciphertext },
        );
      }),

      createEditorToken: procedures.createEditorToken.handler(async ({ context }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const row = await loadConnection(spaceId);
        if (!row) throw new ClientError("BAD_REQUEST", "请先配置 n8n 连接。", "N8N_CONNECTION_MISSING");
        const login = await loadLogin(row, spaceId);
        if (!login) throw new ClientError("BAD_REQUEST", "请先保存 n8n 编辑器登录账号。", "N8N_LOGIN_MISSING");
        const record = parseRecord<StoredConnection>(row.record, emptyConnection());
        const apiKey = await loadApiKey(row, spaceId, context.actor.userId ?? "");
        const client = createClient(record.baseUrl, apiKey);
        let signed: { cookie: string | null; message: string | null };
        try {
          signed = await signInEditor(client, login);
        } finally {
          client.close();
        }
        if (!signed.cookie) {
          throw new ClientError("BAD_REQUEST", signed.message ?? "n8n 登录失败", "N8N_LOGIN_FAILED");
        }
        const token = randomUUID();
        editorTokens.set(token, { spaceId, cookie: signed.cookie, expiresAt: Date.now() + EDITOR_TOKEN_TTL_MS });
        return { token, expiresAt: new Date(Date.now() + EDITOR_TOKEN_TTL_MS).toISOString() };
      }),

      listRuns: procedures.listRuns.handler(async ({ context, input }) => {
        const { spaceId } = await requireSpaceManager(context.actor);
        const rows = await deps.prisma.n8nRun.findMany({
          where: { spaceId, ...(input?.workflowId ? { workflowRowId: input.workflowId } : {}) },
          orderBy: { createdAt: "desc" },
          take: input?.limit ?? 50,
          include: { workflow: { select: { name: true } } },
        });
        return rows.map((row) => toRun(row as unknown as Parameters<typeof toRun>[0]));
      }),
    },
  };
}
