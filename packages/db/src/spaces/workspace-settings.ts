import type {
  AddGitRepositoryInput,
  GitRepository,
  GitSettingsView,
  LabelGroup,
  NotificationMatrix,
  OrgProfileSettings,
  SaveGitSettingsInput,
  SaveLabelGroupInput,
  SaveOrgProfileSettings,
  SaveTaskLabelInput,
  TaskLabel,
  TaskLabelsResponse,
  UserWorkspaceSettings,
} from "@rakazo/contracts";
import { DEFAULT_USER_WORKSPACE_SETTINGS, OrgLanguageSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { managedOrganizationId } from "./organization-items.js";
import { OrganizationAdminRequiredError } from "./organization-members.js";

type Scope = { spaceId: string; userId: string };

type SettingsDb = Pick<
  PrismaClient,
  | "organization"
  | "labelGroup"
  | "taskLabel"
  | "gitSettings"
  | "gitRepository"
  | "userWorkspaceSettings"
  | "space"
  | "member"
>;

/**
 * The organization id this member may manage, if they are an owner or admin. A plain
 * member reads the settings but may not change them.
 */
async function manageableOrganizationId(
  db: Pick<PrismaClient, "space" | "member">,
  scope: Scope,
): Promise<string | null> {
  return managedOrganizationId(db, scope);
}

async function readOrganizationId(db: Pick<PrismaClient, "space">, scope: Scope) {
  const space = await db.space.findUnique({
    where: { id: scope.spaceId },
    select: { organizationId: true },
  });
  if (!space) throw new ClientError("NOT_FOUND", "Space not found.");
  return space.organizationId;
}

async function requireManage(db: SettingsDb, scope: Scope): Promise<string> {
  const organizationId = await manageableOrganizationId(db, scope);
  if (!organizationId) throw new OrganizationAdminRequiredError();
  return organizationId;
}

/** The organization's profile, language and priority configuration. */
export async function orgProfileSettings(
  db: SettingsDb,
  scope: Scope,
): Promise<OrgProfileSettings> {
  const [organizationId, canManage] = await Promise.all([
    readOrganizationId(db, scope),
    manageableOrganizationId(db, scope),
  ]);
  const organization = await db.organization.findUnique({
    where: { id: organizationId },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      defaultLanguage: true,
      priorityLevels: true,
    },
  });
  if (!organization) throw new ClientError("NOT_FOUND", "Organization not found.");
  return {
    ...organization,
    defaultLanguage: OrgLanguageSchema.parse(organization.defaultLanguage),
    priorityLevels: organization.priorityLevels === 5 ? 5 : 4,
    canManage: Boolean(canManage),
  };
}

export async function saveOrgProfileSettings(
  db: SettingsDb,
  scope: Scope,
  settings: SaveOrgProfileSettings,
): Promise<OrgProfileSettings> {
  const organizationId = await requireManage(db, scope);
  const taken = await db.organization.findFirst({
    where: { slug: settings.slug, NOT: { id: organizationId } },
    select: { id: true },
  });
  if (taken) throw new ClientError("CONFLICT", "That organization URL is already in use.");
  const organization = await db.organization.update({
    where: { id: organizationId },
    data: settings,
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      defaultLanguage: true,
      priorityLevels: true,
    },
  });
  return {
    ...organization,
    defaultLanguage: OrgLanguageSchema.parse(organization.defaultLanguage),
    priorityLevels: organization.priorityLevels === 5 ? 5 : 4,
    canManage: true,
  };
}

/** Every label and label group in the organization, as a settings page lists them. */
export async function taskLabelsView(db: SettingsDb, scope: Scope): Promise<TaskLabelsResponse> {
  const [organizationId, canManage] = await Promise.all([
    readOrganizationId(db, scope),
    manageableOrganizationId(db, scope),
  ]);
  const [groups, labels] = await Promise.all([
    db.labelGroup.findMany({
      where: { organizationId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
    }),
    db.taskLabel.findMany({
      where: { organizationId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
    }),
  ]);
  return {
    canManage: Boolean(canManage),
    groups: groups.map(({ id, name, position }) => ({ id, name, position })),
    labels: labels.map(({ id, spaceId, groupId, name, color, description, position }) => ({
      id,
      spaceId,
      groupId,
      name,
      color,
      description,
      position,
    })),
  };
}

export async function saveTaskLabel(
  db: SettingsDb,
  scope: Scope,
  input: SaveTaskLabelInput,
): Promise<TaskLabel> {
  const organizationId = await requireManage(db, scope);
  const { id: labelId, ...fields } = input;
  const row = labelId
    ? await db.taskLabel.update({ where: { id: labelId, organizationId }, data: fields })
    : await db.taskLabel.create({
        data: {
          ...fields,
          organizationId,
          position: await db.taskLabel.count({ where: { organizationId } }),
        },
      });
  return labelDto(row);
}

export async function removeTaskLabel(db: SettingsDb, scope: Scope, id: string): Promise<void> {
  const organizationId = await requireManage(db, scope);
  await db.taskLabel.deleteMany({ where: { id, organizationId } });
}

export async function saveLabelGroup(
  db: SettingsDb,
  scope: Scope,
  input: SaveLabelGroupInput,
): Promise<LabelGroup> {
  const organizationId = await requireManage(db, scope);
  const existing = input.id
    ? await db.labelGroup.findFirst({ where: { id: input.id, organizationId } })
    : null;
  const position = existing?.position ?? (await db.labelGroup.count({ where: { organizationId } }));
  const row = existing
    ? await db.labelGroup.update({ where: { id: existing.id }, data: { name: input.name } })
    : await db.labelGroup.create({ data: { organizationId, name: input.name, position } });
  return { id: row.id, name: row.name, position: row.position };
}

export async function removeLabelGroup(db: SettingsDb, scope: Scope, id: string): Promise<void> {
  const organizationId = await requireManage(db, scope);
  await db.labelGroup.deleteMany({ where: { id, organizationId } });
}

type GitOwnerScope = { ownerType: "organization" | "space" | "bot"; ownerId: string };

type GitWorkspaceSettingsDb = Pick<PrismaClient, "gitSettings" | "gitRepository"> &
  Partial<Pick<PrismaClient, "space">>;

export type EffectiveGitWorkspaceConfig = {
  organizationId: string | null;
  spaceId: string;
  botId: string | null;
  settingsSource: "bot" | "space" | "organization" | null;
  committerName: string;
  committerEmail: string;
  useMachineGitConfig: boolean;
  coAuthoredByTrailer: boolean;
  defaultRepository: GitRepository | null;
  repositories: GitRepository[];
};

/** The settings owner this member asked for, resolved and checked against their reach. */
async function gitOwnerScope(
  db: SettingsDb,
  scope: Scope,
  input?: {
    ownerType?: "organization" | "space" | "bot";
    ownerId?: string;
  },
): Promise<GitOwnerScope & { canManage: boolean }> {
  if (input?.ownerType === "bot") {
    if (!input.ownerId) throw new ClientError("BAD_REQUEST", "A bot id is required.");
    return { ownerType: "bot", ownerId: input.ownerId, canManage: false };
  }
  if (input?.ownerType === "space") {
    const ownerId = input.ownerId ?? scope.spaceId;
    const space = await db.space.findFirst({
      where: { id: ownerId, memberships: { some: { userId: scope.userId } } },
      select: { id: true },
    });
    if (!space) throw new ClientError("NOT_FOUND", "Space not found.");
    const owner = await db.space.findUnique({
      where: { id: ownerId },
      select: { memberships: { where: { userId: scope.userId }, select: { role: true } } },
    });
    const role = owner?.memberships[0]?.role ?? "";
    const canManage = role.split(",").some((value) => value.trim() === "owner");
    return { ownerType: "space", ownerId, canManage };
  }
  return {
    ownerType: "organization",
    ownerId: (await readOrganizationId(db, scope)) ?? "",
    canManage: Boolean(await manageableOrganizationId(db, scope)),
  };
}

async function gitSettingsViewFor(
  db: SettingsDb,
  owner: GitOwnerScope,
  canManage: boolean,
): Promise<GitSettingsView> {
  const [settings, repositories] = await Promise.all([
    db.gitSettings.findUnique({
      where: { ownerType_ownerId: { ownerType: owner.ownerType, ownerId: owner.ownerId } },
    }),
    db.gitRepository.findMany({
      where: { ownerType: owner.ownerType, ownerId: owner.ownerId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
    }),
  ]);
  return {
    ownerType: owner.ownerType,
    ownerId: owner.ownerId,
    committerName: settings?.committerName ?? "",
    committerEmail: settings?.committerEmail ?? "",
    useMachineGitConfig: settings?.useMachineGitConfig ?? true,
    coAuthoredByTrailer: settings?.coAuthoredByTrailer ?? true,
    repositories: repositories.map(repositoryDto),
    canManage,
  };
}

function repositoryDto(row: {
  id: string;
  ownerType: string;
  ownerId: string;
  name: string;
  url: string;
  description: string;
  defaultBranch: string;
  position: number;
}): GitRepository {
  return {
    id: row.id,
    ownerType: row.ownerType as GitRepository["ownerType"],
    ownerId: row.ownerId,
    name: row.name,
    url: row.url,
    description: row.description,
    defaultBranch: row.defaultBranch,
    position: row.position,
  };
}

const SENSITIVE_QUERY_KEY = /(token|secret|pass|pwd|auth|key|cred|sig|jwt|bearer)/i;
const SCHEME_WITH_AUTHORITY = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/** Strips embedded userinfo credentials and token query params from repository URLs. */
function sanitizeGitRepositoryUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (SCHEME_WITH_AUTHORITY.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const protocol = parsed.protocol.toLowerCase();
      if (protocol === "http:" || protocol === "https:") {
        parsed.username = "";
        parsed.password = "";
      } else if (parsed.password) {
        parsed.username = "";
        parsed.password = "";
      }
      for (const key of [...parsed.searchParams.keys()]) {
        if (SENSITIVE_QUERY_KEY.test(key)) {
          parsed.searchParams.delete(key);
        }
      }
      if (parsed.hash && (parsed.hash.includes("=") || SENSITIVE_QUERY_KEY.test(parsed.hash))) {
        parsed.hash = "";
      }
      return parsed.toString();
    } catch {
      // Fall through to non-URL scrubbing below.
    }
  }
  // SCP-like syntax such as user:secret@github.com:org/repo.git
  const withoutScpPassword = trimmed.replace(/^[^/\s:@]+:[^@\s]+@(.+)$/, "$1");
  const queryIndex = withoutScpPassword.indexOf("?");
  if (queryIndex === -1) return withoutScpPassword;
  const base = withoutScpPassword.slice(0, queryIndex);
  const query = withoutScpPassword.slice(queryIndex + 1);
  const keptParams = query
    .split("&")
    .filter((entry) => entry && !SENSITIVE_QUERY_KEY.test(entry.split("=")[0] ?? ""));
  return keptParams.length > 0 ? `${base}?${keptParams.join("&")}` : base;
}

function normalizeGitRepositoryKey(sanitizedUrl: string): string {
  return sanitizedUrl
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
}

/**
 * Resolves effective Git settings and repositories for runtime consumption within a space.
 * Precedence is bot > space > organization; repositories are merged and deduplicated in that
 * same order with credentials stripped from URLs. Returns null when nothing is configured.
 */
export async function resolveEffectiveGitWorkspaceConfig(
  db: GitWorkspaceSettingsDb,
  scope: {
    organizationId?: string | null;
    spaceId: string;
    botId?: string | null;
  },
): Promise<EffectiveGitWorkspaceConfig | null> {
  const spaceId = scope.spaceId.trim();
  if (!spaceId) return null;
  const botId = scope.botId?.trim() || null;

  let organizationId = scope.organizationId?.trim() || null;
  if (!organizationId && db.space?.findUnique) {
    const space = await db.space.findUnique({
      where: { id: spaceId },
      select: { organizationId: true },
    });
    if (!space) return null;
    organizationId = space.organizationId?.trim() || null;
  }

  const [botSettings, spaceSettings, orgSettings, botRepos, spaceRepos, orgRepos] =
    await Promise.all([
      botId
        ? db.gitSettings.findUnique({
            where: { ownerType_ownerId: { ownerType: "bot", ownerId: botId } },
          })
        : Promise.resolve(null),
      db.gitSettings.findUnique({
        where: { ownerType_ownerId: { ownerType: "space", ownerId: spaceId } },
      }),
      organizationId
        ? db.gitSettings.findUnique({
            where: { ownerType_ownerId: { ownerType: "organization", ownerId: organizationId } },
          })
        : Promise.resolve(null),
      botId
        ? db.gitRepository.findMany({
            where: { ownerType: "bot", ownerId: botId },
            orderBy: [{ position: "asc" }, { name: "asc" }],
          })
        : Promise.resolve([]),
      db.gitRepository.findMany({
        where: { ownerType: "space", ownerId: spaceId },
        orderBy: [{ position: "asc" }, { name: "asc" }],
      }),
      organizationId
        ? db.gitRepository.findMany({
            where: { ownerType: "organization", ownerId: organizationId },
            orderBy: [{ position: "asc" }, { name: "asc" }],
          })
        : Promise.resolve([]),
    ]);

  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const repositories: GitRepository[] = [];
  for (const row of [...botRepos, ...spaceRepos, ...orgRepos]) {
    if (seenIds.has(row.id)) continue;
    const sanitizedUrl = sanitizeGitRepositoryUrl(row.url);
    if (!sanitizedUrl) continue;
    const normalizedUrl = normalizeGitRepositoryKey(sanitizedUrl);
    if (seenUrls.has(normalizedUrl)) continue;
    seenIds.add(row.id);
    seenUrls.add(normalizedUrl);
    repositories.push({
      ...repositoryDto(row),
      name: row.name.trim(),
      url: sanitizedUrl,
      description: row.description.trim(),
      defaultBranch: row.defaultBranch.trim() || "main",
    });
  }

  const winningSettings = botSettings ?? spaceSettings ?? orgSettings;
  if (!winningSettings && repositories.length === 0) {
    return null;
  }

  const settingsSource: EffectiveGitWorkspaceConfig["settingsSource"] = botSettings
    ? "bot"
    : spaceSettings
      ? "space"
      : orgSettings
        ? "organization"
        : null;

  const committerName =
    botSettings?.committerName.trim() ||
    spaceSettings?.committerName.trim() ||
    orgSettings?.committerName.trim() ||
    "";
  const committerEmail =
    botSettings?.committerEmail.trim() ||
    spaceSettings?.committerEmail.trim() ||
    orgSettings?.committerEmail.trim() ||
    "";
  const useMachineGitConfig =
    botSettings?.useMachineGitConfig ??
    spaceSettings?.useMachineGitConfig ??
    orgSettings?.useMachineGitConfig ??
    true;
  const coAuthoredByTrailer =
    botSettings?.coAuthoredByTrailer ??
    spaceSettings?.coAuthoredByTrailer ??
    orgSettings?.coAuthoredByTrailer ??
    true;

  return {
    organizationId,
    spaceId,
    botId,
    settingsSource,
    committerName,
    committerEmail,
    useMachineGitConfig,
    coAuthoredByTrailer,
    defaultRepository: repositories[0] ?? null,
    repositories,
  };
}

export async function gitSettingsView(
  db: SettingsDb,
  scope: Scope,
  input?: { ownerType?: "organization" | "space" | "bot"; ownerId?: string },
): Promise<GitSettingsView> {
  const owner = await gitOwnerScope(db, scope, input);
  return gitSettingsViewFor(db, owner, owner.canManage);
}

export async function saveGitSettings(
  db: SettingsDb,
  scope: Scope,
  input: SaveGitSettingsInput,
): Promise<GitSettingsView> {
  const owner = await gitOwnerScope(db, scope, input);
  if (!owner.canManage) throw new ClientError("FORBIDDEN", "You cannot change these Git settings.");
  await db.gitSettings.upsert({
    where: { ownerType_ownerId: { ownerType: owner.ownerType, ownerId: owner.ownerId } },
    create: {
      ownerType: owner.ownerType,
      ownerId: owner.ownerId,
      committerName: input.committerName,
      committerEmail: input.committerEmail,
      useMachineGitConfig: input.useMachineGitConfig,
      coAuthoredByTrailer: input.coAuthoredByTrailer,
    },
    update: {
      committerName: input.committerName,
      committerEmail: input.committerEmail,
      useMachineGitConfig: input.useMachineGitConfig,
      coAuthoredByTrailer: input.coAuthoredByTrailer,
    },
  });
  return gitSettingsViewFor(db, owner, true);
}

export async function addGitRepository(
  db: SettingsDb,
  scope: Scope,
  input: AddGitRepositoryInput,
): Promise<GitRepository> {
  const owner = await gitOwnerScope(db, scope, input);
  if (!owner.canManage) throw new ClientError("FORBIDDEN", "You cannot change these Git settings.");
  const position = await db.gitRepository.count({
    where: { ownerType: owner.ownerType, ownerId: owner.ownerId },
  });
  const row = await db.gitRepository.create({
    data: {
      ownerType: owner.ownerType,
      ownerId: owner.ownerId,
      name: input.name,
      url: input.url,
      description: input.description,
      defaultBranch: input.defaultBranch,
      position,
    },
  });
  return repositoryDto(row);
}

export async function removeGitRepository(db: SettingsDb, scope: Scope, id: string): Promise<void> {
  await requireManage(db, scope);
  await db.gitRepository.deleteMany({ where: { id } });
}

/** The account's workspace preferences and notification choices, with defaults for a new account. */
export async function userWorkspaceSettings(
  db: SettingsDb,
  scope: Scope,
): Promise<UserWorkspaceSettings> {
  const row = await db.userWorkspaceSettings.findUnique({ where: { userId: scope.userId } });
  if (!row) {
    let language = DEFAULT_USER_WORKSPACE_SETTINGS.language;
    const space = db.space?.findUnique
      ? await db.space.findUnique({
          where: { id: scope.spaceId },
          select: { organizationId: true },
        })
      : null;
    if (space?.organizationId && db.organization?.findUnique) {
      const organization = await db.organization.findUnique({
        where: { id: space.organizationId },
        select: { defaultLanguage: true },
      });
      const parsed = OrgLanguageSchema.safeParse(organization?.defaultLanguage);
      if (parsed.success) language = parsed.data;
    }
    return { ...DEFAULT_USER_WORKSPACE_SETTINGS, language };
  }
  return {
    theme: row.theme as UserWorkspaceSettings["theme"],
    language: row.language as UserWorkspaceSettings["language"],
    density: row.density as UserWorkspaceSettings["density"],
    autoOpenSessionOnAssign: row.autoOpenSessionOnAssign,
    autoOpenSessionOnCommand: row.autoOpenSessionOnCommand,
    notificationChannels: readMatrix(row.notificationChannels),
  };
}

function readMatrix(value: unknown): NotificationMatrix {
  const stored = value && typeof value === "object" ? (value as NotificationMatrix) : {};
  const matrix = DEFAULT_USER_WORKSPACE_SETTINGS.notificationChannels;
  for (const channel of Object.keys(matrix) as Array<keyof NotificationMatrix>) {
    matrix[channel] = { ...matrix[channel], ...(stored[channel] ?? {}) };
  }
  return matrix;
}

export async function saveUserWorkspaceSettings(
  db: SettingsDb,
  scope: Scope,
  settings: UserWorkspaceSettings,
): Promise<UserWorkspaceSettings> {
  await db.userWorkspaceSettings.upsert({
    where: { userId: scope.userId },
    create: { userId: scope.userId, ...settings },
    update: settings,
  });
  return settings;
}

function labelDto(row: {
  id: string;
  spaceId: string | null;
  groupId: string | null;
  name: string;
  color: string;
  description: string;
  position: number;
}): TaskLabel {
  return {
    id: row.id,
    spaceId: row.spaceId,
    groupId: row.groupId,
    name: row.name,
    color: row.color,
    description: row.description,
    position: row.position,
  };
}
