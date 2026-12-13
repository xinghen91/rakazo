import type { NotificationMatrix } from "@rakazo/contracts";
import { NOTIFICATION_CHANNELS, NOTIFICATION_EVENTS } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  buildNotificationTargetPath,
  evaluateNotificationRouting,
  linkMailThreadToTasks,
  normalizeMailLabels,
  shouldAutoOpenThread,
  validateMailDraftBeforeSend,
} from "./channel-diagnostics.js";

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

describe("evaluateNotificationRouting", () => {
  it("blocks delivery with USER_SWITCH_OFF across all 8 channels when user disables every toggle", () => {
    const plan = evaluateNotificationRouting({
      event: "mentioned",
      spaceId: "space-alpha",
      subject: { type: "ticket", id: "tk-42" },
      userSettings: {
        notificationChannels: matrixWithAll(false),
        autoOpenSessionOnAssign: false,
      },
    });

    expect(plan.channels).toHaveLength(8);
    expect(plan.hasDeliverableChannel).toBe(false);
    expect(plan.hasUserEnabledChannel).toBe(false);
    expect(plan.deliverableChannels).toEqual([]);
    expect(plan.channels.every((entry) => entry.reasonCode === "USER_SWITCH_OFF")).toBe(true);
    expect(plan.headline).toContain("所有 8 个通道开关均已关闭");
    expect(plan.targetPath).toBe("/app/board?detail=tk-42");
    expect(plan.autoOpenThread).toBe(false);
    expect(plan.traces).toHaveLength(8);
    expect(plan.traces[0]).toMatchObject({
      traceId: "ntf-space-alpha-mentioned-tk-42-desktop",
      channel: "desktop",
      reasonCode: "USER_SWITCH_OFF",
      retryable: false,
      targetPath: "/app/board?detail=tk-42",
      autoOpenThread: false,
    });
  });

  it("reports explicit reasons when email, web push, desktop, mobile, and third-party channels are not ready", () => {
    const matrix = matrixWithAll(false);
    matrix.email!.assigned = true;
    matrix.browser!.assigned = true;
    matrix.desktop!.assigned = true;
    matrix.mobile!.assigned = true;
    matrix.feishu!.assigned = true;
    matrix.slack!.assigned = true;

    const plan = evaluateNotificationRouting({
      event: "assigned",
      spaceId: "space-ops",
      subject: { type: "ticket", id: "tk-99" },
      userSettings: {
        notificationChannels: matrix,
        autoOpenSessionOnAssign: true,
      },
      readiness: {
        email: {
          smtpEnabled: true,
          credentialsConfigured: true,
          recipientEmail: "ops@example.com",
          recipientVerified: false,
        },
        browser: { webPushConfigured: true, permission: "denied", subscriptionActive: false },
        desktop: { desktopAppConnected: false, osPermissionGranted: true },
        mobile: { pairedDevices: 0, pushTokenActive: false },
        feishu: { credentialsConfigured: false, enabled: true, bindingVerified: false },
        slack: {
          credentialsConfigured: true,
          enabled: true,
          bindingVerified: true,
          lastError: "HTTP 503",
        },
      },
    });

    const byChannel = Object.fromEntries(plan.channels.map((entry) => [entry.channel, entry]));

    expect(plan.hasDeliverableChannel).toBe(false);
    expect(plan.autoOpenThread).toBe(true);
    expect(byChannel.email).toMatchObject({
      reasonCode: "EMAIL_RECIPIENT_UNVERIFIED",
      retryable: false,
    });
    expect(byChannel.email!.reasonText).toContain("ops@example.com");
    expect(byChannel.browser).toMatchObject({
      reasonCode: "WEB_PUSH_PERMISSION_DENIED",
      retryable: false,
    });
    expect(byChannel.desktop).toMatchObject({
      reasonCode: "DESKTOP_OFFLINE",
      retryable: true,
    });
    expect(byChannel.mobile).toMatchObject({
      reasonCode: "MOBILE_DEVICE_UNPAIRED",
      retryable: false,
    });
    expect(byChannel.feishu).toMatchObject({
      reasonCode: "THIRD_PARTY_CREDENTIALS_MISSING",
      retryable: false,
    });
    expect(byChannel.slack).toMatchObject({
      reasonCode: "PROVIDER_ERROR",
      retryable: true,
    });
    expect(byChannel.slack!.reasonText).toContain("HTTP 503");
    expect(plan.traces).toHaveLength(6);
    expect(plan.headline).toContain("当前无有效通知通道");
    expect(plan.headline).toContain("尚未完成验证");
  });

  it("distinguishes email service disabled vs missing credentials vs missing recipient", () => {
    const matrix = matrixWithAll(false);
    matrix.email!.automation_failed = true;

    const disabledPlan = evaluateNotificationRouting({
      event: "automation_failed",
      spaceId: "space-1",
      subject: { type: "automation", id: "run-7" },
      userSettings: { notificationChannels: matrix },
      readiness: { email: { smtpEnabled: false, inboundEnabled: false } },
    });
    expect(disabledPlan.channels.find((c) => c.channel === "email")?.reasonCode).toBe(
      "EMAIL_SERVICE_DISABLED",
    );
    expect(disabledPlan.targetPath).toBe("/app/board/settings/coordination?run=run-7");

    const noCredsPlan = evaluateNotificationRouting({
      event: "automation_failed",
      spaceId: "space-1",
      subject: { type: "automation", id: "run-7" },
      userSettings: { notificationChannels: matrix },
      readiness: { email: { smtpEnabled: true, credentialsConfigured: false } },
    });
    expect(noCredsPlan.channels.find((c) => c.channel === "email")?.reasonCode).toBe(
      "EMAIL_CREDENTIALS_MISSING",
    );

    const noRecipientPlan = evaluateNotificationRouting({
      event: "automation_failed",
      spaceId: "space-1",
      subject: { type: "automation", id: "run-7" },
      userSettings: { notificationChannels: matrix },
      readiness: {
        email: { smtpEnabled: true, credentialsConfigured: true, recipientEmail: "" },
      },
    });
    expect(noRecipientPlan.channels.find((c) => c.channel === "email")?.reasonCode).toBe(
      "EMAIL_RECIPIENT_MISSING",
    );
  });

  it("enforces org-level channel switches and blocked events while keeping inbox deliverable", () => {
    const matrix = matrixWithAll(false);
    matrix.inbox!.agent_blocked = true;
    matrix.email!.agent_blocked = true;
    matrix.dingtalk!.agent_blocked = true;

    const plan = evaluateNotificationRouting({
      event: "inspection_alert",
      spaceId: "space-mfg",
      subject: { type: "inspection", id: "finding-101" },
      userSettings: { notificationChannels: matrix },
      orgPolicy: {
        enabledChannels: { dingtalk: false },
        blockedEvents: ["inspection_alert"],
      },
      readiness: {
        inbox: { enabled: true },
        email: {
          smtpEnabled: true,
          credentialsConfigured: true,
          recipientEmail: "lead@example.com",
          recipientVerified: true,
        },
      },
    });

    expect(plan.deliverableChannels).toEqual(["inbox"]);
    expect(plan.hasDeliverableChannel).toBe(true);
    expect(plan.targetPath).toBe("/app/inspections?finding=finding-101");
    expect(plan.channels.find((c) => c.channel === "email")?.reasonCode).toBe("ORG_EVENT_BLOCKED");
    expect(plan.channels.find((c) => c.channel === "dingtalk")?.reasonCode).toBe(
      "ORG_EVENT_BLOCKED",
    );
    expect(plan.traces.map((trace) => trace.channel)).toEqual(["dingtalk", "email"]);
  });

  it("computes stable target paths and auto-open flags for mail threads, approvals, and commands", () => {
    expect(
      buildNotificationTargetPath({
        type: "mail_thread",
        id: "thr-1",
        mailboxId: "mb-bot-1",
      }),
    ).toBe("/app/mail?mailboxId=mb-bot-1&threadId=thr-1");

    expect(
      buildNotificationTargetPath({
        type: "approval",
        id: "apr-8",
        mailboxId: "mb-bot-1",
        threadId: "thr-1",
      }),
    ).toBe("/app/mail?mailboxId=mb-bot-1&threadId=thr-1&approval=apr-8");

    expect(shouldAutoOpenThread("mail_approval", { autoOpenSessionOnAssign: true }, false)).toBe(
      true,
    );
    expect(shouldAutoOpenThread("mail_approval", { autoOpenSessionOnAssign: false }, false)).toBe(
      false,
    );
    expect(shouldAutoOpenThread("commented", { autoOpenSessionOnCommand: true }, true)).toBe(true);
    expect(shouldAutoOpenThread("commented", { autoOpenSessionOnCommand: false }, true)).toBe(
      false,
    );
  });
});

describe("mail thread helpers", () => {
  it("blocks unapproved and rejected outbound mail drafts and reports unavailable SMTP channel", () => {
    const pending = validateMailDraftBeforeSend({
      to: ["client@partner.com"],
      text: "请查收本次排产方案。",
      requiresApproval: true,
      approvalStatus: "pending_approval",
      labels: [" 客户沟通 ", "客户沟通", "排产"],
      emailReadiness: { smtpEnabled: false, credentialsConfigured: false },
    });

    expect(pending.allowed).toBe(false);
    expect(pending.issues.map((issue) => issue.code)).toEqual([
      "DRAFT_APPROVAL_REQUIRED",
      "EMAIL_CHANNEL_UNAVAILABLE",
    ]);
    expect(pending.normalizedLabels).toEqual(["客户沟通", "排产"]);

    const rejected = validateMailDraftBeforeSend({
      to: ["client@partner.com"],
      text: "补充报价说明",
      requiresApproval: true,
      approvalStatus: "rejected",
      emailReadiness: { smtpEnabled: true, credentialsConfigured: true },
    });
    expect(rejected.allowed).toBe(false);
    expect(rejected.issues.map((issue) => issue.code)).toEqual(["DRAFT_APPROVAL_REJECTED"]);

    const approved = validateMailDraftBeforeSend({
      to: ["client@partner.com"],
      cc: ["pm@company.com"],
      text: "审批通过后正式外发。",
      requiresApproval: true,
      approvalStatus: "approved",
      labels: ["VIP", "vip", "交付"],
      emailReadiness: { smtpEnabled: true, credentialsConfigured: true },
    });
    expect(approved.allowed).toBe(true);
    expect(approved.issues).toEqual([]);
    expect(approved.normalizedLabels).toEqual(["VIP", "交付"]);
  });

  it("links tasks to a mail thread idempotently without duplicates", () => {
    const first = linkMailThreadToTasks({
      threadId: "thr-10",
      existingTicketIds: ["tk-1", "tk-2"],
      addTicketIds: ["tk-2", " tk-3 ", "tk-3", ""],
    });

    expect(first).toEqual({
      threadId: "thr-10",
      linkedTicketIds: ["tk-1", "tk-2", "tk-3"],
      addedTicketIds: ["tk-3"],
      skippedDuplicateIds: ["tk-2", "tk-3"],
      changed: true,
    });

    const second = linkMailThreadToTasks({
      threadId: "thr-10",
      existingTicketIds: first.linkedTicketIds,
      addTicketIds: ["tk-1", "tk-3"],
    });
    expect(second.changed).toBe(false);
    expect(second.addedTicketIds).toEqual([]);
    expect(second.skippedDuplicateIds).toEqual(["tk-1", "tk-3"]);
  });

  it("normalizes mail labels, removes case-insensitive duplicates, and rejects invalid labels", () => {
    const tooLong = "x".repeat(65);
    const result = normalizeMailLabels([
      "  Urgent   Followup  ",
      "urgent followup",
      "   ",
      tooLong,
      "回款跟进",
    ]);

    expect(result.labels).toEqual(["Urgent Followup", "回款跟进"]);
    expect(result.removedDuplicates).toEqual(["urgent followup"]);
    expect(result.rejected).toHaveLength(2);
  });
});
