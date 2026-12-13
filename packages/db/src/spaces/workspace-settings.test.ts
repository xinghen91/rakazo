import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { resolveEffectiveGitWorkspaceConfig, userWorkspaceSettings } from "./workspace-settings.js";

type GitSettingsRow = {
  id: string;
  ownerType: "organization" | "space" | "bot";
  ownerId: string;
  committerName: string;
  committerEmail: string;
  useMachineGitConfig: boolean;
  coAuthoredByTrailer: boolean;
};

type GitRepositoryRow = {
  id: string;
  ownerType: "organization" | "space" | "bot";
  ownerId: string;
  name: string;
  url: string;
  description: string;
  defaultBranch: string;
  position: number;
};

function createMockGitDb(seed: {
  spaces?: Array<{ id: string; organizationId: string }>;
  settings?: GitSettingsRow[];
  repositories?: GitRepositoryRow[];
}) {
  const spaces = seed.spaces ?? [];
  const settings = seed.settings ?? [];
  const repositories = seed.repositories ?? [];

  return {
    space: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const found = spaces.find((row) => row.id === where.id);
        return found ? { organizationId: found.organizationId } : null;
      }),
    },
    gitSettings: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { ownerType_ownerId: { ownerType: string; ownerId: string } };
        }) => {
          const { ownerType, ownerId } = where.ownerType_ownerId;
          return (
            settings.find((row) => row.ownerType === ownerType && row.ownerId === ownerId) ?? null
          );
        },
      ),
    },
    gitRepository: {
      findMany: vi.fn(async ({ where }: { where: { ownerType: string; ownerId: string } }) =>
        repositories
          .filter((row) => row.ownerType === where.ownerType && row.ownerId === where.ownerId)
          .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)),
      ),
    },
  } as unknown as Pick<PrismaClient, "gitSettings" | "gitRepository" | "space">;
}

describe("resolveEffectiveGitWorkspaceConfig", () => {
  it("lets space settings and repositories override organization config while merging unique org repos", async () => {
    const db = createMockGitDb({
      settings: [
        {
          id: "gs-org",
          ownerType: "organization",
          ownerId: "org-1",
          committerName: "Org Bot",
          committerEmail: "org-bot@example.com",
          useMachineGitConfig: true,
          coAuthoredByTrailer: true,
        },
        {
          id: "gs-space",
          ownerType: "space",
          ownerId: "space-a",
          committerName: "Space A Bot",
          committerEmail: "space-a@example.com",
          useMachineGitConfig: false,
          coAuthoredByTrailer: false,
        },
      ],
      repositories: [
        {
          id: "repo-org-1",
          ownerType: "organization",
          ownerId: "org-1",
          name: "rakazo",
          url: "https://github.com/acme/rakazo.git",
          description: "Org default",
          defaultBranch: "main",
          position: 0,
        },
        {
          id: "repo-org-2",
          ownerType: "organization",
          ownerId: "org-1",
          name: "shared-docs",
          url: "https://github.com/acme/shared-docs.git",
          description: "Shared documentation",
          defaultBranch: "main",
          position: 1,
        },
        {
          id: "repo-space-1",
          ownerType: "space",
          ownerId: "space-a",
          name: "rakazo-space",
          url: "https://github.com/acme/rakazo/",
          description: "Space override branch",
          defaultBranch: "release/v2",
          position: 0,
        },
      ],
    });

    const effective = await resolveEffectiveGitWorkspaceConfig(db, {
      organizationId: "org-1",
      spaceId: "space-a",
    });

    expect(effective).not.toBeNull();
    expect(effective?.settingsSource).toBe("space");
    expect(effective?.committerName).toBe("Space A Bot");
    expect(effective?.committerEmail).toBe("space-a@example.com");
    expect(effective?.useMachineGitConfig).toBe(false);
    expect(effective?.coAuthoredByTrailer).toBe(false);
    expect(effective?.defaultRepository?.id).toBe("repo-space-1");
    expect(effective?.defaultRepository?.defaultBranch).toBe("release/v2");
    expect(effective?.repositories.map((repo) => repo.id)).toEqual(["repo-space-1", "repo-org-2"]);
  });

  it("falls back to organization config when the space has no git settings or repositories", async () => {
    const db = createMockGitDb({
      spaces: [{ id: "space-b", organizationId: "org-1" }],
      settings: [
        {
          id: "gs-org",
          ownerType: "organization",
          ownerId: "org-1",
          committerName: "Org Bot",
          committerEmail: "org-bot@example.com",
          useMachineGitConfig: true,
          coAuthoredByTrailer: true,
        },
      ],
      repositories: [
        {
          id: "repo-org-1",
          ownerType: "organization",
          ownerId: "org-1",
          name: "rakazo",
          url: "https://github.com/acme/rakazo.git",
          description: "Monorepo",
          defaultBranch: "main",
          position: 0,
        },
      ],
    });

    const effective = await resolveEffectiveGitWorkspaceConfig(db, {
      spaceId: "space-b",
    });

    expect(effective).not.toBeNull();
    expect(effective?.organizationId).toBe("org-1");
    expect(effective?.settingsSource).toBe("organization");
    expect(effective?.committerName).toBe("Org Bot");
    expect(effective?.committerEmail).toBe("org-bot@example.com");
    expect(effective?.defaultRepository?.name).toBe("rakazo");
    expect(effective?.repositories).toHaveLength(1);
  });

  it("inherits organization committer identity when space settings only override flags", async () => {
    const db = createMockGitDb({
      settings: [
        {
          id: "gs-org",
          ownerType: "organization",
          ownerId: "org-1",
          committerName: "Org Bot",
          committerEmail: "org-bot@example.com",
          useMachineGitConfig: true,
          coAuthoredByTrailer: true,
        },
        {
          id: "gs-space",
          ownerType: "space",
          ownerId: "space-a",
          committerName: "",
          committerEmail: "",
          useMachineGitConfig: true,
          coAuthoredByTrailer: false,
        },
      ],
    });

    const effective = await resolveEffectiveGitWorkspaceConfig(db, {
      organizationId: "org-1",
      spaceId: "space-a",
    });

    expect(effective?.settingsSource).toBe("space");
    expect(effective?.committerName).toBe("Org Bot");
    expect(effective?.committerEmail).toBe("org-bot@example.com");
    expect(effective?.coAuthoredByTrailer).toBe(false);
  });

  it("isolates settings and repositories across spaces and organizations", async () => {
    const db = createMockGitDb({
      settings: [
        {
          id: "gs-org-1",
          ownerType: "organization",
          ownerId: "org-1",
          committerName: "Org 1 Bot",
          committerEmail: "org1@example.com",
          useMachineGitConfig: true,
          coAuthoredByTrailer: true,
        },
        {
          id: "gs-space-a",
          ownerType: "space",
          ownerId: "space-a",
          committerName: "Space A Secret Bot",
          committerEmail: "space-a@example.com",
          useMachineGitConfig: false,
          coAuthoredByTrailer: false,
        },
      ],
      repositories: [
        {
          id: "repo-space-a",
          ownerType: "space",
          ownerId: "space-a",
          name: "space-a-private",
          url: "https://github.com/acme/space-a-private.git",
          description: "Private to space A",
          defaultBranch: "main",
          position: 0,
        },
      ],
    });

    const spaceB = await resolveEffectiveGitWorkspaceConfig(db, {
      organizationId: "org-1",
      spaceId: "space-b",
    });
    expect(spaceB?.committerName).toBe("Org 1 Bot");
    expect(spaceB?.repositories).toEqual([]);

    const otherOrgSpace = await resolveEffectiveGitWorkspaceConfig(db, {
      organizationId: "org-2",
      spaceId: "space-c",
    });
    expect(otherOrgSpace).toBeNull();
  });

  it("returns null when neither settings nor repositories are configured", async () => {
    const db = createMockGitDb({});
    expect(
      await resolveEffectiveGitWorkspaceConfig(db, {
        organizationId: "org-empty",
        spaceId: "space-empty",
      }),
    ).toBeNull();
  });

  it("strips credentials and tokens from repository URLs while keeping SSH remotes usable", async () => {
    const db = createMockGitDb({
      repositories: [
        {
          id: "repo-https-token",
          ownerType: "space",
          ownerId: "space-a",
          name: "token-repo",
          url: "https://x-access-token:ghs_secret_123@github.com/acme/app.git?access_token=abc#token=xyz",
          description: "App",
          defaultBranch: "main",
          position: 0,
        },
        {
          id: "repo-scp-pass",
          ownerType: "space",
          ownerId: "space-a",
          name: "scp-pass-repo",
          url: "deploy:supersecret@github.com:acme/infra.git",
          description: "Infra",
          defaultBranch: "main",
          position: 1,
        },
        {
          id: "repo-ssh-ok",
          ownerType: "space",
          ownerId: "space-a",
          name: "ssh-repo",
          url: "git@github.com:acme/clean-ssh.git",
          description: "Clean SSH",
          defaultBranch: "develop",
          position: 2,
        },
        {
          id: "repo-ssh-proto-pass",
          ownerType: "space",
          ownerId: "space-a",
          name: "ssh-proto-pass",
          url: "ssh://git:secretpass@github.com/acme/ssh-proto.git",
          description: "SSH proto",
          defaultBranch: "main",
          position: 3,
        },
      ],
    });

    const effective = await resolveEffectiveGitWorkspaceConfig(db, {
      organizationId: "org-1",
      spaceId: "space-a",
    });

    expect(effective?.repositories.map((repo) => repo.url)).toEqual([
      "https://github.com/acme/app.git",
      "github.com:acme/infra.git",
      "git@github.com:acme/clean-ssh.git",
      "ssh://github.com/acme/ssh-proto.git",
    ]);
    const serialized = JSON.stringify(effective);
    expect(serialized).not.toContain("ghs_secret_123");
    expect(serialized).not.toContain("access_token");
    expect(serialized).not.toContain("supersecret");
    expect(serialized).not.toContain("secretpass");
  });
});

describe("userWorkspaceSettings defaultLanguage inheritance", () => {
  it("inherits organization defaultLanguage for members without saved personal preferences", async () => {
    const db = {
      userWorkspaceSettings: { findUnique: async () => null },
      space: { findUnique: async () => ({ organizationId: "org-1" }) },
      organization: { findUnique: async () => ({ defaultLanguage: "en" }) },
    } as unknown as Parameters<typeof userWorkspaceSettings>[0];

    const result = await userWorkspaceSettings(db, { spaceId: "space-1", userId: "user-1" });
    expect(result.language).toBe("en");
  });

  it("keeps explicit member language when personal preferences already exist", async () => {
    const db = {
      userWorkspaceSettings: {
        findUnique: async () => ({
          theme: "dark",
          language: "zh-CN",
          density: "compact",
          autoOpenSessionOnAssign: false,
          autoOpenSessionOnCommand: true,
          notificationChannels: {},
        }),
      },
      space: { findUnique: async () => ({ organizationId: "org-1" }) },
      organization: { findUnique: async () => ({ defaultLanguage: "en" }) },
    } as unknown as Parameters<typeof userWorkspaceSettings>[0];

    const result = await userWorkspaceSettings(db, { spaceId: "space-1", userId: "user-1" });
    expect(result.language).toBe("zh-CN");
    expect(result.theme).toBe("dark");
  });
});
