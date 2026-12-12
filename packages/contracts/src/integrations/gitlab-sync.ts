import * as z from "zod";
import { Id } from "../ids.js";

export const GITLAB_SYNC_DIRECTIONS = ["bidirectional", "pull_only", "push_only"] as const;
export const GitLabSyncDirectionSchema = z.enum(GITLAB_SYNC_DIRECTIONS);
export type GitLabSyncDirection = z.infer<typeof GitLabSyncDirectionSchema>;

export const GitLabSyncConnectionSchema = z.object({
  id: Id,
  spaceId: Id,
  name: z.string(),
  baseUrl: z.string(),
  projectPath: z.string(),
  direction: GitLabSyncDirectionSchema,
  enabled: z.boolean(),
  syncComments: z.boolean(),
  syncLabels: z.boolean(),
  hasAccessToken: z.boolean(),
  webhookUrl: z.string().nullable().optional(),
  lastSyncedAt: z.string().nullable(),
  lastSyncSummary: z.string().nullable(),
  updatedAt: z.string(),
});
export type GitLabSyncConnection = z.infer<typeof GitLabSyncConnectionSchema>;

export const SaveGitLabSyncConnectionInputSchema = z.object({
  id: Id.optional(),
  name: z.string().trim().min(1).max(80).default("GitLab 项目同步"),
  baseUrl: z.string().trim().url().max(300).default("https://gitlab.com"),
  projectPath: z.string().trim().min(1).max(200),
  accessToken: z.string().trim().min(1).max(400).optional(),
  webhookSecret: z.string().trim().max(200).optional(),
  direction: GitLabSyncDirectionSchema.default("bidirectional"),
  enabled: z.boolean().default(true),
  syncComments: z.boolean().default(true),
  syncLabels: z.boolean().default(true),
});
export type SaveGitLabSyncConnectionInput = z.infer<typeof SaveGitLabSyncConnectionInputSchema>;

export const GitLabIssueLinkSchema = z.object({
  id: Id,
  connectionId: Id,
  ticketId: Id,
  gitlabIssueIid: z.number().int().positive(),
  gitlabIssueUrl: z.string(),
  gitlabState: z.enum(["opened", "closed"]),
  lastSyncedAt: z.string(),
});
export type GitLabIssueLink = z.infer<typeof GitLabIssueLinkSchema>;

export const GitLabSyncRunResultSchema = z.object({
  ok: z.boolean(),
  connectionId: Id,
  pulledCount: z.number().int().nonnegative(),
  pushedCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  message: z.string(),
  syncedAt: z.string(),
});
export type GitLabSyncRunResult = z.infer<typeof GitLabSyncRunResultSchema>;
