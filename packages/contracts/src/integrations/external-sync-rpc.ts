import { oc } from "@orpc/contract";
import { z } from "zod";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";

const safeNonEmptyString = (max = 200) =>
  z.string().trim().min(1).max(max).refine(hasNoNulByte, NO_NUL_MESSAGE);

const safeOptionalText = (max = 4000) => z.string().max(max).refine(hasNoNulByte, NO_NUL_MESSAGE);

const httpUrlString = safeNonEmptyString(2048).refine((value) => {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}, "Must be an http(s) URL without embedded userinfo");

export const ExternalChannelProviderSchema = z.enum(["gitlab_issues", "wecom"]);
export type ExternalChannelProviderContract = z.infer<typeof ExternalChannelProviderSchema>;

export const ExternalSyncDirectionSchema = z.enum(["outbound", "inbound"]);

export const ExternalSyncReceiptStatusSchema = z.enum([
  "succeeded",
  "deduplicated",
  "conflict",
  "failed_retryable",
  "failed_permanent",
  "channel_disabled",
]);

export const GitLabIssueStateSchema = z.enum(["opened", "closed"]);

export const GitLabStatusMappingSchema = z.strictObject({
  toExternal: z.record(safeNonEmptyString(64), GitLabIssueStateSchema),
  toInternal: z.strictObject({
    opened: safeNonEmptyString(64),
    closed: safeNonEmptyString(64),
  }),
});

export const GitLabChannelConfigSchema = z.strictObject({
  baseUrl: httpUrlString,
  projectId: safeNonEmptyString(200),
  statusMapping: GitLabStatusMappingSchema,
  labelMapping: z.record(safeNonEmptyString(64), safeNonEmptyString(64)),
});

export const WeComInboundRoutingSchema = z.strictObject({
  ticketRefPattern: safeNonEmptyString(160).optional(),
  defaultTriageQueue: safeNonEmptyString(64).optional(),
  autoCreateTriageOnUnmatched: z.boolean(),
});

export const WeComChannelConfigSchema = z.strictObject({
  mode: z.enum(["webhook", "app"]),
  corpId: safeNonEmptyString(120).optional(),
  agentId: safeNonEmptyString(64).optional(),
  webhookUrl: httpUrlString.optional(),
  authorizedNoticesEnabled: z.boolean(),
  inboundRouting: WeComInboundRoutingSchema,
});

/**
 * Strict output schema guaranteeing plaintext tokens/secrets can never be emitted by channel reads.
 */
export const PublicExternalChannelSchema = z.discriminatedUnion("provider", [
  z.strictObject({
    channelId: Id,
    spaceId: Id,
    provider: z.literal("gitlab_issues"),
    name: safeNonEmptyString(120),
    enabled: z.boolean(),
    disabledAt: IsoDate.nullable(),
    config: GitLabChannelConfigSchema,
    hasAccessToken: z.boolean(),
    hasWebhookSecret: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate,
  }),
  z.strictObject({
    channelId: Id,
    spaceId: Id,
    provider: z.literal("wecom"),
    name: safeNonEmptyString(120),
    enabled: z.boolean(),
    disabledAt: IsoDate.nullable(),
    config: WeComChannelConfigSchema,
    hasCorpSecret: z.boolean(),
    hasWebhookKey: z.boolean(),
    hasCallbackToken: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate,
  }),
]);
export type PublicExternalChannelContract = z.infer<typeof PublicExternalChannelSchema>;

export const ListExternalChannelsInput = z.strictObject({
  provider: ExternalChannelProviderSchema.optional(),
});

export const UpsertExternalChannelInput = z.discriminatedUnion("provider", [
  z.strictObject({
    channelId: Id,
    provider: z.literal("gitlab_issues"),
    name: safeNonEmptyString(120),
    enabled: z.boolean().optional(),
    config: z.strictObject({
      baseUrl: httpUrlString,
      projectId: safeNonEmptyString(200),
      statusMapping: z
        .strictObject({
          toExternal: z.record(safeNonEmptyString(64), GitLabIssueStateSchema).optional(),
          toInternal: z
            .strictObject({
              opened: safeNonEmptyString(64),
              closed: safeNonEmptyString(64),
            })
            .optional(),
        })
        .optional(),
      labelMapping: z.record(safeNonEmptyString(64), safeNonEmptyString(64)).optional(),
    }),
    credentials: z
      .strictObject({
        accessToken: safeNonEmptyString(512).optional(),
        webhookSecret: safeNonEmptyString(512).optional(),
      })
      .optional(),
  }),
  z.strictObject({
    channelId: Id,
    provider: z.literal("wecom"),
    name: safeNonEmptyString(120),
    enabled: z.boolean().optional(),
    config: z.strictObject({
      mode: z.enum(["webhook", "app"]),
      corpId: safeNonEmptyString(120).optional(),
      agentId: safeNonEmptyString(64).optional(),
      webhookUrl: httpUrlString.optional(),
      authorizedNoticesEnabled: z.boolean().optional(),
      inboundRouting: z
        .strictObject({
          ticketRefPattern: safeNonEmptyString(160).optional(),
          defaultTriageQueue: safeNonEmptyString(64).optional(),
          autoCreateTriageOnUnmatched: z.boolean().optional(),
        })
        .optional(),
    }),
    credentials: z
      .strictObject({
        corpSecret: safeNonEmptyString(512).optional(),
        webhookKey: safeNonEmptyString(512).optional(),
        callbackToken: safeNonEmptyString(512).optional(),
      })
      .optional(),
  }),
]);
export type UpsertExternalChannelInputType = z.infer<typeof UpsertExternalChannelInput>;

export const DisableExternalChannelInput = z.strictObject({
  channelId: Id,
});

export const ExternalSyncConflictDetailSchema = z.strictObject({
  reason: z.enum(["remote_modified", "concurrent_modification"]),
  ticketId: Id,
  externalId: safeNonEmptyString(200),
  localVersion: z.number().int().nonnegative(),
  localUpdatedAt: IsoDate,
  remoteVersion: z.number().int().nonnegative(),
  remoteUpdatedAt: IsoDate,
  lastSyncedAt: IsoDate,
});

export const ExternalSyncReceiptSchema = z.strictObject({
  receiptId: safeNonEmptyString(200),
  spaceId: Id,
  channelId: Id,
  provider: ExternalChannelProviderSchema,
  direction: ExternalSyncDirectionSchema,
  operation: z.enum([
    "gitlab_outbound_sync",
    "gitlab_inbound_sync",
    "wecom_notice",
    "wecom_inbound_ingest",
  ]),
  status: ExternalSyncReceiptStatusSchema,
  deliveryId: safeNonEmptyString(200),
  dedupeKey: safeNonEmptyString(400),
  ticketId: Id.nullable(),
  externalId: safeNonEmptyString(200).nullable(),
  externalUrl: httpUrlString.nullable(),
  externalMessageId: safeNonEmptyString(200).nullable(),
  retryable: z.boolean(),
  conflict: ExternalSyncConflictDetailSchema.nullable(),
  errorCode: safeNonEmptyString(120).nullable(),
  errorMessage: safeOptionalText(1000).nullable(),
  summary: safeNonEmptyString(500),
  createdAt: IsoDate,
});
export type ExternalSyncReceiptContract = z.infer<typeof ExternalSyncReceiptSchema>;

export const GitLabIssueLinkSchema = z.strictObject({
  channelId: Id,
  spaceId: Id,
  ticketId: Id,
  externalId: safeNonEmptyString(200),
  externalIid: z.number().int().positive(),
  externalUrl: httpUrlString,
  localVersion: z.number().int().nonnegative(),
  remoteVersion: z.number().int().nonnegative(),
  lastLocalUpdatedAt: IsoDate,
  lastRemoteUpdatedAt: IsoDate,
  lastSyncedAt: IsoDate,
});

export const SyncGitLabIssueInput = z.strictObject({
  channelId: Id,
  deliveryId: safeNonEmptyString(160),
  ticket: z.strictObject({
    ticketId: Id,
    title: safeNonEmptyString(256),
    description: safeOptionalText(20_000),
    status: safeNonEmptyString(64),
    labels: z.array(safeNonEmptyString(64)).max(50),
    version: z.number().int().nonnegative(),
    updatedAt: IsoDate,
  }),
  externalId: safeNonEmptyString(200).optional(),
  expectedRemoteVersion: z.number().int().nonnegative().optional(),
  expectedRemoteUpdatedAt: IsoDate.optional(),
});

export const SyncGitLabIssueOutputSchema = z.strictObject({
  status: ExternalSyncReceiptStatusSchema,
  deduplicated: z.boolean(),
  receipt: ExternalSyncReceiptSchema,
  link: GitLabIssueLinkSchema.nullable(),
  conflict: ExternalSyncConflictDetailSchema.nullable(),
});

export const SendWeComNoticeInput = z.strictObject({
  channelId: Id,
  deliveryId: safeNonEmptyString(160),
  title: safeNonEmptyString(200),
  body: safeNonEmptyString(4000),
  linkUrl: httpUrlString.optional(),
  relatedTicketId: Id.optional(),
  relatedInspectionId: Id.optional(),
  recipientUserIds: z.array(safeNonEmptyString(120)).max(100).optional(),
});

export const SendWeComNoticeOutputSchema = z.strictObject({
  status: ExternalSyncReceiptStatusSchema,
  deduplicated: z.boolean(),
  receipt: ExternalSyncReceiptSchema,
  externalMessageId: safeNonEmptyString(200).nullable(),
});

export const IngestInboundEventInput = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: z.literal("gitlab_issues"),
    channelId: Id,
    deliveryId: safeNonEmptyString(160),
    webhookToken: safeNonEmptyString(512).optional(),
    issue: z.strictObject({
      externalId: safeNonEmptyString(200),
      iid: z.number().int().positive(),
      webUrl: httpUrlString,
      title: safeNonEmptyString(256),
      description: safeOptionalText(20_000),
      state: GitLabIssueStateSchema,
      labels: z.array(safeNonEmptyString(64)).max(50),
      version: z.number().int().nonnegative(),
      updatedAt: IsoDate,
    }),
    localTicket: z
      .strictObject({
        ticketId: Id,
        version: z.number().int().nonnegative(),
        updatedAt: IsoDate,
      })
      .nullable()
      .optional(),
  }),
  z.strictObject({
    provider: z.literal("wecom"),
    channelId: Id,
    deliveryId: safeNonEmptyString(160),
    callbackToken: safeNonEmptyString(512).optional(),
    externalMessageId: safeNonEmptyString(200),
    senderExternalId: safeNonEmptyString(160),
    text: safeNonEmptyString(4000),
    explicitTicketRef: safeNonEmptyString(64).optional(),
    knownTickets: z
      .array(
        z.strictObject({
          ticketId: Id,
          ticketRef: safeNonEmptyString(64),
        }),
      )
      .max(200)
      .optional(),
  }),
]);

export const IngestInboundEventOutputSchema = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: z.literal("gitlab_issues"),
    status: ExternalSyncReceiptStatusSchema,
    deduplicated: z.boolean(),
    receipt: ExternalSyncReceiptSchema,
    link: GitLabIssueLinkSchema.nullable(),
    patch: z
      .strictObject({
        action: z.enum(["create_ticket", "update_ticket"]),
        ticketId: Id.nullable(),
        title: safeNonEmptyString(256),
        description: safeOptionalText(20_000),
        status: safeNonEmptyString(64),
        labels: z.array(safeNonEmptyString(64)),
      })
      .nullable(),
    conflict: ExternalSyncConflictDetailSchema.nullable(),
  }),
  z.strictObject({
    provider: z.literal("wecom"),
    status: ExternalSyncReceiptStatusSchema,
    deduplicated: z.boolean(),
    receipt: ExternalSyncReceiptSchema,
    resolution: z
      .discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("linked_ticket"),
          ticketId: Id,
          ticketRef: safeNonEmptyString(64),
        }),
        z.strictObject({
          kind: z.literal("created_triage_item"),
          triageItemId: safeNonEmptyString(200),
          queue: safeNonEmptyString(64),
          title: safeNonEmptyString(200),
        }),
        z.strictObject({
          kind: z.literal("unmatched"),
        }),
      ])
      .nullable(),
  }),
]);

export const ListExternalSyncReceiptsInput = z.strictObject({
  channelId: Id.optional(),
  provider: ExternalChannelProviderSchema.optional(),
  status: ExternalSyncReceiptStatusSchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const externalSyncRpc = {
  externalSync: {
    listChannels: oc
      .input(ListExternalChannelsInput.optional())
      .output(z.array(PublicExternalChannelSchema)),
    upsertChannel: oc.input(UpsertExternalChannelInput).output(PublicExternalChannelSchema),
    disableChannel: oc.input(DisableExternalChannelInput).output(PublicExternalChannelSchema),
    syncGitLabIssue: oc.input(SyncGitLabIssueInput).output(SyncGitLabIssueOutputSchema),
    sendWeComNotice: oc.input(SendWeComNoticeInput).output(SendWeComNoticeOutputSchema),
    ingestInboundEvent: oc.input(IngestInboundEventInput).output(IngestInboundEventOutputSchema),
    listReceipts: oc
      .input(ListExternalSyncReceiptsInput.optional())
      .output(z.array(ExternalSyncReceiptSchema)),
  },
};
