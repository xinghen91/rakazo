// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { NotificationMatrix } from "@rakazo/contracts";
import { NOTIFICATION_CHANNELS, NOTIFICATION_EVENTS } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InboxDiagnosticsBanner } from "./InboxDiagnosticsBanner";

function matrixWithAll(enabled: boolean): NotificationMatrix {
  const matrix: NotificationMatrix = {};
  for (const channel of NOTIFICATION_CHANNELS) {
    matrix[channel] = {};
    for (const eventKey of NOTIFICATION_EVENTS) {
      matrix[channel][eventKey] = enabled;
    }
  }
  return matrix;
}

let cleanup: (() => Promise<void>) | undefined;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

async function renderBanner(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => {
    root.render(<MemoryRouter>{node}</MemoryRouter>);
  });
  return host;
}

async function clickButton(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Missing button "${label}" in ${document.body.textContent}`);
  await act(async () => button.click());
}

it("shows real reason when all switches are disabled and renders quick links to notification and mail settings", async () => {
  await renderBanner(
    <InboxDiagnosticsBanner
      event="assigned"
      spaceId="space-a"
      subject={{ type: "ticket", id: "tk-100" }}
      userSettings={{
        notificationChannels: matrixWithAll(false),
        autoOpenSessionOnAssign: false,
      }}
    />,
  );

  expect(document.body.textContent).toContain("无可用通道");
  expect(document.body.textContent).toContain("可用 0 / 8");
  expect(document.body.textContent).toContain("所有 8 个通道开关均已关闭");

  const links = [...document.querySelectorAll<HTMLAnchorElement>("a")].map((link) => ({
    text: link.textContent?.trim(),
    href: link.getAttribute("href"),
  }));
  expect(links).toEqual(
    expect.arrayContaining([
      { text: "通知设置", href: "/app/board/settings/notifications" },
      { text: "邮件设置", href: "/app/mail" },
    ]),
  );
  expect(document.querySelector('[data-testid="inbox-diagnostics-details"]')).toBeNull();
});

it("expands per-channel diagnostics with explicit email and third-party failure reasons, target path, and traces", async () => {
  const matrix = matrixWithAll(false);
  matrix.inbox!.assigned = true;
  matrix.email!.assigned = true;
  matrix.feishu!.assigned = true;

  await renderBanner(
    <InboxDiagnosticsBanner
      event="mail_approval"
      spaceId="space-ops"
      subject={{ type: "approval", id: "apr-1", mailboxId: "mb-1", threadId: "thr-9" }}
      userSettings={{
        notificationChannels: matrix,
        autoOpenSessionOnAssign: true,
      }}
      readiness={{
        inbox: { enabled: true },
        email: { smtpEnabled: false, inboundEnabled: false },
        feishu: { credentialsConfigured: false },
      }}
    />,
  );

  expect(document.body.textContent).toContain("部分通道不可用");
  expect(document.body.textContent).toContain("可用 1 / 8");

  await clickButton("展开逐通道诊断");

  const details = document.querySelector('[data-testid="inbox-diagnostics-details"]');
  expect(details).toBeTruthy();
  expect(details?.textContent).toContain("EMAIL_SERVICE_DISABLED");
  expect(details?.textContent).toContain("发信服务（SMTP）与入站邮箱均未启用");
  expect(details?.textContent).toContain("THIRD_PARTY_CREDENTIALS_MISSING");
  expect(details?.textContent).toContain("飞书通道未配置机器人或应用凭据");
  expect(details?.textContent).toContain("/app/mail?mailboxId=mb-1&threadId=thr-9&approval=apr-1");
  expect(details?.textContent).toContain("触发行为：自动打开会话");
  expect(details?.textContent).toContain("ntf-space-ops-mail_approval-apr-1-email");

  await clickButton("收起通道诊断");
  expect(document.querySelector('[data-testid="inbox-diagnostics-details"]')).toBeNull();
});

it("invokes onNavigate callback for quick actions and per-channel fix actions", async () => {
  const navigated: string[] = [];
  const matrix = matrixWithAll(false);
  matrix.email!.mentioned = true;

  await renderBanner(
    <InboxDiagnosticsBanner
      event="mentioned"
      spaceId="space-1"
      subject={{ type: "ticket", id: "tk-7" }}
      defaultExpanded
      userSettings={{ notificationChannels: matrix }}
      readiness={{
        email: {
          smtpEnabled: true,
          credentialsConfigured: true,
          recipientEmail: "alice@example.com",
          recipientVerified: false,
        },
      }}
      onNavigate={(path) => navigated.push(path)}
    />,
  );

  expect(document.body.textContent).toContain("EMAIL_RECIPIENT_UNVERIFIED");
  expect(document.body.textContent).toContain("alice@example.com");

  await clickButton("通知设置");
  await clickButton("邮件设置");
  const emailRow = document.querySelector('[data-testid="channel-diagnostic-email"]');
  const fixBtn = emailRow?.querySelector<HTMLButtonElement>("button");
  expect(fixBtn).toBeTruthy();
  await act(async () => fixBtn!.click());

  expect(navigated).toEqual([
    "/app/board/settings/notifications",
    "/app/mail",
    "/app/board/settings/profile",
  ]);
});
