// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { ExternalSyncSettingsPanel } from "./ExternalSyncSettingsPanel";

type CallRecord = { space: string | null; path: string; input: unknown };

const calls: CallRecord[] = [];
let handlers: Record<string, (input: unknown) => unknown>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;

const initialGitLabChannel = {
  channelId: "gitlab-issues-primary",
  spaceId: "space-alpha",
  provider: "gitlab_issues" as const,
  name: "Core GitLab Issues",
  enabled: true,
  disabledAt: null as string | null,
  config: {
    baseUrl: "https://gitlab.example.com",
    projectId: "ops/platform",
    statusMapping: {
      toExternal: { todo: "opened", in_progress: "opened", done: "closed" } as Record<
        string,
        string
      >,
      toInternal: { opened: "todo", closed: "done" },
    },
    labelMapping: { sev1: "priority::high" } as Record<string, string>,
  },
  hasAccessToken: true,
  hasWebhookSecret: true,
  createdAt: "2026-12-13T08:00:00.000Z",
  updatedAt: "2026-12-13T08:00:00.000Z",
};

const initialWeComChannel = {
  channelId: "wecom-primary",
  spaceId: "space-alpha",
  provider: "wecom" as const,
  name: "Ops WeCom Bot",
  enabled: true,
  disabledAt: null as string | null,
  config: {
    mode: "webhook" as const,
    webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=REDACTED",
    authorizedNoticesEnabled: true,
    inboundRouting: {
      defaultTriageQueue: "ops-triage",
      autoCreateTriageOnUnmatched: true,
    },
  },
  hasCorpSecret: false,
  hasWebhookKey: true,
  hasCallbackToken: true,
  createdAt: "2026-12-13T08:00:00.000Z",
  updatedAt: "2026-12-13T08:00:00.000Z",
};

const initialConflictReceipt = {
  receiptId: "rcpt-conflict-1",
  spaceId: "space-alpha",
  channelId: "gitlab-issues-primary",
  provider: "gitlab_issues" as const,
  direction: "outbound" as const,
  operation: "gitlab_outbound_sync" as const,
  status: "conflict" as const,
  deliveryId: "deliv-conflict-1",
  dedupeKey: "gitlab:outbound:gitlab-issues-primary:gl-1:deliv-conflict-1",
  ticketId: "ticket-ops-100",
  externalId: "gl-1",
  externalUrl: "https://gitlab.example.com/ops/platform/-/issues/1",
  externalMessageId: null,
  retryable: false,
  conflict: {
    reason: "remote_modified" as const,
    ticketId: "ticket-ops-100",
    externalId: "gl-1",
    localVersion: 2,
    localUpdatedAt: "2026-12-13T08:10:00.000Z",
    remoteVersion: 3,
    remoteUpdatedAt: "2026-12-13T08:12:00.000Z",
    lastSyncedAt: "2026-12-13T08:05:00.000Z",
  },
  errorCode: "SYNC_CONFLICT",
  errorMessage: "Remote GitLab issue changed since last sync.",
  summary: "Detected concurrent modification on GitLab issue gl-1.",
  createdAt: "2026-12-13T08:15:00.000Z",
};

function failure(code: string, status: number, message = "Operation failed") {
  return Response.json({ json: { defined: false, code, status, message } }, { status });
}

function setNativeValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;

  let channels: Array<typeof initialGitLabChannel | typeof initialWeComChannel> = [
    structuredClone(initialGitLabChannel),
    structuredClone(initialWeComChannel),
  ];
  let receipts: Array<Record<string, unknown>> = [structuredClone(initialConflictReceipt)];

  handlers = {
    "externalSync/listChannels": () => structuredClone(channels),
    "externalSync/listReceipts": () => structuredClone(receipts),
    "externalSync/upsertChannel": (input) => {
      const payload = input as Record<string, unknown>;
      if (payload.provider === "gitlab_issues") {
        const config = payload.config as Record<string, unknown>;
        const creds = (payload.credentials as Record<string, string> | undefined) ?? {};
        const updated = {
          ...initialGitLabChannel,
          channelId: String(payload.channelId),
          name: String(payload.name),
          enabled: payload.enabled === undefined ? true : Boolean(payload.enabled),
          disabledAt: payload.enabled === false ? "2026-12-13T09:00:00.000Z" : null,
          config: {
            baseUrl: String(config.baseUrl),
            projectId: String(config.projectId),
            statusMapping: {
              toExternal: {
                ...initialGitLabChannel.config.statusMapping.toExternal,
                ...((config.statusMapping as Record<string, unknown>)?.toExternal as Record<
                  string,
                  string
                >),
              },
              toInternal: {
                ...initialGitLabChannel.config.statusMapping.toInternal,
                ...((config.statusMapping as Record<string, unknown>)?.toInternal as Record<
                  string,
                  string
                >),
              },
            },
            labelMapping: (config.labelMapping as Record<string, string>) ?? {},
          },
          hasAccessToken: initialGitLabChannel.hasAccessToken || Boolean(creds.accessToken),
          hasWebhookSecret: initialGitLabChannel.hasWebhookSecret || Boolean(creds.webhookSecret),
          updatedAt: "2026-12-13T09:00:00.000Z",
        };
        channels = [updated, ...channels.filter((c) => c.provider !== "gitlab_issues")];
        return structuredClone(updated);
      }
      return structuredClone(initialWeComChannel);
    },
    "externalSync/disableChannel": (input) => {
      const { channelId } = input as { channelId: string };
      channels = channels.map((channel) =>
        channel.channelId === channelId
          ? { ...channel, enabled: false, disabledAt: "2026-12-13T09:05:00.000Z" }
          : channel,
      );
      const found = channels.find((c) => c.channelId === channelId)!;
      return structuredClone(found);
    },
    "externalSync/syncGitLabIssue": (input) => {
      const payload = input as { channelId: string; deliveryId: string };
      const gl = channels.find((c) => c.channelId === payload.channelId);
      const isDisabled = !gl?.enabled;
      const receipt = {
        receiptId: `rcpt-gl-${receipts.length + 1}`,
        spaceId: "space-alpha",
        channelId: payload.channelId,
        provider: "gitlab_issues",
        direction: "outbound",
        operation: "gitlab_outbound_sync",
        status: isDisabled ? "channel_disabled" : "succeeded",
        deliveryId: payload.deliveryId,
        dedupeKey: `gitlab:outbound:${payload.channelId}:gl-100:${payload.deliveryId}`,
        ticketId: "ticket-ops-100",
        externalId: "gl-100",
        externalUrl: "https://gitlab.example.com/ops/platform/-/issues/100",
        externalMessageId: null,
        retryable: false,
        conflict: null,
        errorCode: isDisabled ? "CHANNEL_DISABLED" : null,
        errorMessage: isDisabled ? "Channel is disabled; outbound sync rejected." : null,
        summary: isDisabled
          ? "Blocked outbound GitLab sync because channel is disabled."
          : "Created GitLab issue gl-100.",
        createdAt: "2026-12-13T09:10:00.000Z",
      };
      receipts = [receipt, ...receipts];
      return {
        status: receipt.status,
        deduplicated: false,
        receipt,
        link: isDisabled
          ? null
          : {
              channelId: payload.channelId,
              spaceId: "space-alpha",
              ticketId: "ticket-ops-100",
              externalId: "gl-100",
              externalIid: 100,
              externalUrl: "https://gitlab.example.com/ops/platform/-/issues/100",
              localVersion: 1,
              remoteVersion: 1,
              lastLocalUpdatedAt: "2026-12-13T09:10:00.000Z",
              lastRemoteUpdatedAt: "2026-12-13T09:10:00.000Z",
              lastSyncedAt: "2026-12-13T09:10:00.000Z",
            },
        conflict: null,
      };
    },
    "externalSync/sendWeComNotice": (input) => {
      const payload = input as { channelId: string; deliveryId: string; linkUrl?: string };
      const receipt = {
        receiptId: `rcpt-wc-notice-${receipts.length + 1}`,
        spaceId: "space-alpha",
        channelId: payload.channelId,
        provider: "wecom",
        direction: "outbound",
        operation: "wecom_notice",
        status: "succeeded",
        deliveryId: payload.deliveryId,
        dedupeKey: `wecom:outbound:${payload.channelId}:${payload.deliveryId}`,
        ticketId: "ticket-ops-100",
        externalId: "insp-demo-1",
        externalUrl: payload.linkUrl ?? null,
        externalMessageId: "wc-msg-2026",
        retryable: false,
        conflict: null,
        errorCode: null,
        errorMessage: null,
        summary: "Sent WeCom authorized notice (wc-msg-2026).",
        createdAt: "2026-12-13T09:15:00.000Z",
      };
      receipts = [receipt, ...receipts];
      return {
        status: "succeeded",
        deduplicated: false,
        receipt,
        externalMessageId: "wc-msg-2026",
      };
    },
    "externalSync/ingestInboundEvent": (input) => {
      const payload = input as {
        provider: "gitlab_issues" | "wecom";
        channelId: string;
        deliveryId: string;
      };
      if (payload.provider === "wecom") {
        const receipt = {
          receiptId: `rcpt-wc-in-${receipts.length + 1}`,
          spaceId: "space-alpha",
          channelId: payload.channelId,
          provider: "wecom",
          direction: "inbound",
          operation: "wecom_inbound_ingest",
          status: "succeeded",
          deliveryId: payload.deliveryId,
          dedupeKey: `wecom:inbound:${payload.channelId}:wx-1:${payload.deliveryId}`,
          ticketId: "ticket-ops-100",
          externalId: "OPS-100",
          externalUrl: null,
          externalMessageId: "wx-1",
          retryable: false,
          conflict: null,
          errorCode: null,
          errorMessage: null,
          summary: "Linked WeCom message wx-1 to ticket OPS-100.",
          createdAt: "2026-12-13T09:16:00.000Z",
        };
        receipts = [receipt, ...receipts];
        return {
          provider: "wecom",
          status: "succeeded",
          deduplicated: false,
          receipt,
          resolution: {
            kind: "linked_ticket",
            ticketId: "ticket-ops-100",
            ticketRef: "OPS-100",
          },
        };
      }
      const receipt = {
        receiptId: `rcpt-gl-in-${receipts.length + 1}`,
        spaceId: "space-alpha",
        channelId: payload.channelId,
        provider: "gitlab_issues",
        direction: "inbound",
        operation: "gitlab_inbound_sync",
        status: "succeeded",
        deliveryId: payload.deliveryId,
        dedupeKey: `gitlab:inbound:${payload.channelId}:gl-100:${payload.deliveryId}`,
        ticketId: "ticket-ops-100",
        externalId: "gl-100",
        externalUrl: "https://gitlab.example.com/ops/platform/-/issues/100",
        externalMessageId: null,
        retryable: false,
        conflict: null,
        errorCode: null,
        errorMessage: null,
        summary: "Applied inbound GitLab issue gl-100 (update_ticket).",
        createdAt: "2026-12-13T09:11:00.000Z",
      };
      receipts = [receipt, ...receipts];
      return {
        provider: "gitlab_issues",
        status: "succeeded",
        deduplicated: false,
        receipt,
        link: null,
        patch: {
          action: "update_ticket",
          ticketId: "ticket-ops-100",
          title: "Updated",
          description: "Synced",
          status: "done",
          labels: ["sev1"],
        },
        conflict: null,
      };
    },
  };

  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    const input = body ? JSON.parse(body).json : undefined;
    calls.push({ path, space, input });
    const handler = handlers[path];
    if (!handler) throw new Error(`Unexpected RPC path: ${path}`);
    const data = await handler(input);
    return data instanceof Response ? data : Response.json({ json: data });
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function renderPanel(props?: { spaceId?: string; canManage?: boolean }) {
  await act(async () =>
    root.render(
      <ExternalSyncSettingsPanel
        spaceId={props?.spaceId ?? "space-alpha"}
        canManage={props?.canManage}
      />,
    ),
  );
  await settle();
}

function findButton(label: string) {
  return [...host.querySelectorAll("button")].find((node) => node.textContent?.includes(label));
}

async function click(node: HTMLElement | undefined | null) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}

describe("ExternalSyncSettingsPanel", () => {
  it("loads channels and receipts on mount and renders status, credential flags, and conflict details", async () => {
    await renderPanel({ spaceId: "space-alpha" });

    expect(calls.map((c) => [c.path, c.space])).toEqual([
      ["externalSync/listChannels", "space-alpha"],
      ["externalSync/listReceipts", "space-alpha"],
    ]);

    const glCard = host.querySelector('[data-testid="gitlab-channel-card"]');
    const wcCard = host.querySelector('[data-testid="wecom-channel-card"]');
    expect(glCard?.textContent).toContain("Core GitLab Issues");
    expect(glCard?.textContent).toContain("已启用");
    expect(glCard?.textContent).toContain("Access Token 已配置");
    expect(glCard?.textContent).toContain("Webhook Secret 已配置");

    expect(wcCard?.textContent).toContain("Ops WeCom Bot");
    expect(wcCard?.textContent).toContain("Webhook Key 已配置");
    expect(wcCard?.textContent).toContain("回调 Token 已配置");
    expect(wcCard?.textContent).toContain("授权通知已开启");

    // Conflict receipt details and error code visible in receipt table.
    expect(host.textContent).toContain("SYNC_CONFLICT");
    expect(host.textContent).toContain("remote_modified");
    expect(host.textContent).toContain("v2 / v3");
  });

  it("saves GitLab configuration with rotated token and clears secret input without echoing plaintext", async () => {
    await renderPanel({ spaceId: "space-alpha" });

    const projectInput = host.querySelector<HTMLInputElement>('input[placeholder="ops/platform"]');
    const tokenInput = host.querySelector<HTMLInputElement>('input[type="password"]');
    expect(projectInput).toBeTruthy();
    expect(tokenInput).toBeTruthy();

    await act(async () => {
      setNativeValue(projectInput!, "ops/next-gen");
      setNativeValue(tokenInput!, "glpat-brand-new-secret-999");
    });

    await click(findButton("保存 GitLab 配置"));

    const upsertCall = calls.find((c) => c.path === "externalSync/upsertChannel");
    expect(upsertCall?.space).toBe("space-alpha");
    expect(upsertCall?.input).toMatchObject({
      channelId: "gitlab-issues-primary",
      provider: "gitlab_issues",
      config: expect.objectContaining({
        baseUrl: "https://gitlab.example.com",
        projectId: "ops/next-gen",
      }),
      credentials: {
        accessToken: "glpat-brand-new-secret-999",
      },
    });

    // Secret input must be cleared and plaintext must never appear in rendered text.
    expect(tokenInput!.value).toBe("");
    expect(host.textContent).toContain("ops/next-gen");
    expect(host.textContent).not.toContain("glpat-brand-new-secret-999");
  });

  it("sends WeCom authorized notice and simulates inbound linking while refreshing receipts", async () => {
    await renderPanel({ spaceId: "space-alpha" });

    await click(findButton("发送企业微信授权通知"));

    const noticeCall = calls.find((c) => c.path === "externalSync/sendWeComNotice");
    expect(noticeCall?.space).toBe("space-alpha");
    expect(noticeCall?.input).toMatchObject({
      channelId: "wecom-primary",
      relatedTicketId: "ticket-ops-100",
      relatedInspectionId: "insp-demo-1",
    });
    expect(host.textContent).toContain("wc-msg-2026");
    expect(host.textContent).toContain("Sent WeCom authorized notice (wc-msg-2026).");

    await click(findButton("模拟入站回调关联"));

    const inboundCall = calls.find((c) => c.path === "externalSync/ingestInboundEvent");
    expect(inboundCall?.input).toMatchObject({
      provider: "wecom",
      channelId: "wecom-primary",
    });
    expect(host.textContent).toContain("入站消息已关联至工单 OPS-100");
    expect(host.textContent).toContain("Linked WeCom message wx-1 to ticket OPS-100.");
  });

  it("disables a channel and displays blocked notices and channel_disabled receipt on subsequent drill", async () => {
    await renderPanel({ spaceId: "space-alpha" });

    await click(findButton("停用 GitLab 通道"));

    const disableCall = calls.find((c) => c.path === "externalSync/disableChannel");
    expect(disableCall?.input).toEqual({ channelId: "gitlab-issues-primary" });

    const glCard = host.querySelector('[data-testid="gitlab-channel-card"]');
    expect(glCard?.textContent).toContain("已停用");
    expect(glCard?.textContent).toContain("通道已停用，出站与入站工单同步已阻断。");
    expect(host.textContent).toContain("channel_disabled");

    // Triggering GitLab sync after disable records channel_disabled receipt and shows blocked notice.
    await click(findButton("触发 GitLab 双向同步演练"));
    expect(host.textContent).toContain("CHANNEL_DISABLED");
    expect(host.textContent).toContain("GitLab 通道已停用，同步已被阻断");
  });

  it("degrades to read-only mode for non-managers and shows warning when access is forbidden", async () => {
    // 1. Explicit read-only mode (regular member).
    await renderPanel({ spaceId: "space-alpha", canManage: false });
    expect(host.textContent).toContain("当前账号处于只读权限");
    expect(findButton("保存 GitLab 配置")?.hasAttribute("disabled")).toBe(true);
    expect(findButton("发送企业微信授权通知")?.hasAttribute("disabled")).toBe(true);
    // Still able to read channels and receipts.
    expect(host.textContent).toContain("Core GitLab Issues");
    expect(host.textContent).toContain("SYNC_CONFLICT");

    // 2. Runtime 403 EXTERNAL_SYNC_MANAGER_REQUIRED degrades panel to read-only.
    handlers["externalSync/sendWeComNotice"] = () =>
      failure(
        "EXTERNAL_SYNC_MANAGER_REQUIRED",
        403,
        "Only space owners or organization admins can manage external sync channels.",
      );
    await renderPanel({ spaceId: "space-alpha" });
    await click(findButton("发送企业微信授权通知"));
    expect(host.textContent).toContain("当前角色权限不足");
    expect(findButton("保存 GitLab 配置")?.hasAttribute("disabled")).toBe(true);

    // 3. Initial load 403 EXTERNAL_SYNC_FORBIDDEN shows access denied notice.
    handlers["externalSync/listChannels"] = () =>
      failure(
        "EXTERNAL_SYNC_FORBIDDEN",
        403,
        "Guests cannot access external integration channels.",
      );
    await renderPanel({ spaceId: "space-beta" });
    expect(host.textContent).toContain("当前账号缺少当前空间的访问权限");
  });
});
