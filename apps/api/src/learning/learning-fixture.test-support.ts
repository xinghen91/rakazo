import { randomUUID } from "node:crypto";
import type { Partition } from "@rakazo/adapters/learning";
import { learningPolicies } from "@rakazo/adapters/learning";
import type { LearningSelection } from "@rakazo/contracts";
import type { PrismaClient, ProvisionedMessagingIdentity } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll } from "vitest";
export function learningFixture(databaseUrl: string) {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let policies: ReturnType<typeof learningPolicies>;
  const fixtures: ProvisionedMessagingIdentity[] = [];

  beforeAll(() => {
    db = createDb(databaseUrl, { encryptContent: false });
    prisma = db.prisma;
    system = asSystem(prisma);
    policies = learningPolicies(prisma, randomUUID());
  });
  afterEach(async () => {
    for (const { spaceId, userId } of fixtures.splice(0)) {
      await system.messagingIdentity.deleteMany({ where: { userId } });
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
    }
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await db.pool.end();
  });

  async function provision() {
    const actor = await runAsSystem("learning ledger fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `ledger-${randomUUID()}` }),
    );
    fixtures.push(actor);
    const { spaceId, userId, threadId } = actor;
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
    const connection = await system.organizationModelConnection.create({
      data: {
        organizationId,
        label: "Ledger fixture",
        provider: "fixture",
        modelId: "synthetic",
        secretId: randomUUID(),
        ciphertext: "unused",
      },
    });
    const selection: LearningSelection = {
      conversations: true,
      documents: false,
      memories: false,
      retentionDays: 30,
      purpose: "learning",
      connectionId: connection.id,
      startsAt: "2020-01-01T00:00:00.000Z",
    };
    async function enable(): Promise<Partition> {
      const { revision, previewKey } = await policies.preview(actor, selection);
      const { policy } = await policies.enable(actor, {
        ...selection,
        expectedRevision: revision,
        previewKey,
      });
      return { kind: "conversation", revision: policy.revision, connectionId: connection.id };
    }
    function send(text: string, replyToMessageId?: string) {
      return createThreadMessage(prisma, {
        threadId,
        authorUserId: userId,
        role: "user",
        blocks: [{ kind: "text", text }],
        replyToMessageId,
      });
    }
    return { actor, enable, send };
  }

  return {
    provision,
    get prisma() {
      return prisma;
    },
    get system() {
      return system;
    },
    get policies() {
      return policies;
    },
  };
}
