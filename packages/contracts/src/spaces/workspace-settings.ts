import * as z from "zod";
import { Id } from "../ids.js";

export const ORG_LANGUAGES = ["zh-CN", "en"] as const;
export const OrgLanguageSchema = z.enum(ORG_LANGUAGES);
export type OrgLanguage = z.infer<typeof OrgLanguageSchema>;

export const ORG_PRIORITY_LEVELS = [4, 5] as const;
export const OrgPriorityLevelsSchema = z.union([z.literal(4), z.literal(5)]);
export type OrgPriorityLevels = z.infer<typeof OrgPriorityLevelsSchema>;

export const OrgProfileSettingsSchema = z.object({
  id: Id,
  name: z.string().trim().min(1).max(80),
  slug: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500),
  defaultLanguage: OrgLanguageSchema,
  priorityLevels: OrgPriorityLevelsSchema,
  canManage: z.boolean(),
});
export type OrgProfileSettings = z.infer<typeof OrgProfileSettingsSchema>;

export const SaveOrgProfileSettingsSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, underscores or hyphens."),
  description: z.string().trim().max(500),
  defaultLanguage: OrgLanguageSchema,
  priorityLevels: OrgPriorityLevelsSchema,
});
export type SaveOrgProfileSettings = z.infer<typeof SaveOrgProfileSettingsSchema>;

export const LabelGroupSchema = z.object({
  id: Id,
  name: z.string(),
  position: z.number().int(),
});
export type LabelGroup = z.infer<typeof LabelGroupSchema>;

export const TaskLabelSchema = z.object({
  id: Id,
  spaceId: Id.nullable(),
  groupId: Id.nullable(),
  name: z.string(),
  color: z.string(),
  description: z.string(),
  position: z.number().int(),
});
export type TaskLabel = z.infer<typeof TaskLabelSchema>;

export const TaskLabelsResponseSchema = z.object({
  canManage: z.boolean(),
  groups: z.array(LabelGroupSchema),
  labels: z.array(TaskLabelSchema),
});
export type TaskLabelsResponse = z.infer<typeof TaskLabelsResponseSchema>;

export const SaveTaskLabelInputSchema = z.object({
  id: Id.optional(),
  spaceId: Id.nullable().optional(),
  groupId: Id.nullable().optional(),
  name: z.string().trim().min(1).max(60),
  color: z
    .string()
    .trim()
    .regex(/^(#[0-9a-fA-F]{6}|rgb\(\d{1,3}[ ,]+\d{1,3}[ ,]+\d{1,3}\))$/),
  description: z.string().trim().max(240).default(""),
});
export type SaveTaskLabelInput = z.infer<typeof SaveTaskLabelInputSchema>;

export const SaveLabelGroupInputSchema = z.object({
  id: Id.optional(),
  name: z.string().trim().min(1).max(60),
});
export type SaveLabelGroupInput = z.infer<typeof SaveLabelGroupInputSchema>;

export const GIT_OWNER_TYPES = ["organization", "space", "bot"] as const;
export const GitOwnerTypeSchema = z.enum(GIT_OWNER_TYPES);
export type GitOwnerType = z.infer<typeof GitOwnerTypeSchema>;

export const GitRepositorySchema = z.object({
  id: Id,
  ownerType: GitOwnerTypeSchema,
  ownerId: z.string(),
  name: z.string(),
  url: z.string(),
  description: z.string(),
  defaultBranch: z.string(),
  position: z.number().int(),
});
export type GitRepository = z.infer<typeof GitRepositorySchema>;

export const GitSettingsViewSchema = z.object({
  ownerType: GitOwnerTypeSchema,
  ownerId: z.string(),
  committerName: z.string(),
  committerEmail: z.string(),
  useMachineGitConfig: z.boolean(),
  coAuthoredByTrailer: z.boolean(),
  repositories: z.array(GitRepositorySchema),
  canManage: z.boolean(),
});
export type GitSettingsView = z.infer<typeof GitSettingsViewSchema>;

export const SaveGitSettingsInputSchema = z.object({
  ownerType: GitOwnerTypeSchema.default("organization"),
  ownerId: z.string().optional(),
  committerName: z.string().trim().max(120),
  committerEmail: z.string().trim().max(160),
  useMachineGitConfig: z.boolean(),
  coAuthoredByTrailer: z.boolean(),
});
export type SaveGitSettingsInput = z.infer<typeof SaveGitSettingsInputSchema>;

export const AddGitRepositoryInputSchema = z.object({
  ownerType: GitOwnerTypeSchema.default("organization"),
  ownerId: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  url: z.string().trim().min(1).max(500),
  description: z.string().trim().max(300).default(""),
  defaultBranch: z.string().trim().min(1).max(80).default("main"),
});
export type AddGitRepositoryInput = z.infer<typeof AddGitRepositoryInputSchema>;

export const WORKSPACE_THEMES = ["system", "light", "dark", "magic-blue", "classic-dark"] as const;
export const WorkspaceThemeSchema = z.enum(WORKSPACE_THEMES);
export type WorkspaceTheme = z.infer<typeof WorkspaceThemeSchema>;

export const WORKSPACE_DENSITIES = ["compact", "default", "comfortable"] as const;
export const WorkspaceDensitySchema = z.enum(WORKSPACE_DENSITIES);
export type WorkspaceDensity = z.infer<typeof WorkspaceDensitySchema>;

export const NOTIFICATION_CHANNELS = [
  "desktop",
  "mobile",
  "browser",
  "feishu",
  "wecom",
  "dingtalk",
  "wechat",
  "qq",
  "slack",
  "inbox",
  "email",
] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_EVENTS = [
  "assigned",
  "mentioned",
  "commented",
  "status_changed",
  "agent_blocked",
  "automation_failed",
] as const;
export type NotificationEventKey = (typeof NOTIFICATION_EVENTS)[number];

export const NotificationMatrixSchema = z.record(z.string(), z.record(z.string(), z.boolean()));
export type NotificationMatrix = z.infer<typeof NotificationMatrixSchema>;

export const UserWorkspaceSettingsSchema = z.object({
  theme: WorkspaceThemeSchema,
  language: OrgLanguageSchema,
  density: WorkspaceDensitySchema,
  autoOpenSessionOnAssign: z.boolean(),
  autoOpenSessionOnCommand: z.boolean(),
  notificationChannels: NotificationMatrixSchema,
});
export type UserWorkspaceSettings = z.infer<typeof UserWorkspaceSettingsSchema>;

export function defaultNotificationMatrix(): NotificationMatrix {
  const matrix: NotificationMatrix = {};
  for (const channel of NOTIFICATION_CHANNELS) {
    const enabledByDefault = channel === "desktop" || channel === "browser" || channel === "inbox";
    matrix[channel] = {};
    for (const eventKey of NOTIFICATION_EVENTS) {
      matrix[channel][eventKey] = enabledByDefault;
    }
  }
  return matrix;
}

export const DEFAULT_USER_WORKSPACE_SETTINGS: UserWorkspaceSettings = {
  theme: "system",
  language: "zh-CN",
  density: "default",
  autoOpenSessionOnAssign: true,
  autoOpenSessionOnCommand: true,
  notificationChannels: defaultNotificationMatrix(),
};
