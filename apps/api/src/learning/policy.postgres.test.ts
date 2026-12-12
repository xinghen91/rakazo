import { randomUUID } from "node:crypto";
import type { LearningSelection } from "@rakazo/contracts";
import type { PrismaClient, ProvisionedMessagingIdentity } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  IsolationError,
  OrganizationAdminRequiredError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { MarkdownMemoryStore } from "@rakazo/memory";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDocumentItem, createDocumentLibrary } from "../content/document-library.js";
import { authorizeLearningEvents, learningPolicies } from "./policy.js";
import { captureLearningSources } from "./sources.js";

const databaseUrl = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !databaseUrl)(
  "learning policy (PostgreSQL)",
  () => {
    let db: ReturnType<typeof createDb>;
    let system: PrismaClient;
    let service: ReturnType<typeof learningPolicies>;
    let actor: ProvisionedMessagingIdentity;
    let input: LearningSelection;
    const fixtures: ProvisionedMessagingIdentity[] = [];
    async function provision() {
      const identity = await runAsSystem("learning scope fixture", () =>
        provisionMessagingIdentity(db.prisma, {
          provider: "test",
          address: `policy-${randomUUID()}`,
        }),
      );
      fixtures.push(identity);
      return identity;
    }
    async function connection(scope: ProvisionedMessagingIdentity) {
      const { organizationId } = await system.space.findUniqueOrThrow({
        where: { id: scope.spaceId },
      });
      return system.organizationModelConnection.create({
        data: {
          organizationId,
          label: "test model",
          modelId: "synthetic",
          provider: "fixture",
          secretId: randomUUID(),
          ciphertext: "unused",
        },
      });
    }
    beforeAll(() => {
      db = createDb(databaseUrl!);
      system = asSystem(db.prisma);
      service = learningPolicies(db.prisma, randomUUID());
    });
    beforeEach(async () => {
      actor = await provision();
      input = {
        conversations: true,
        documents: true,
        memories: false,
        retentionDays: 30,
        purpose: "learning",
        connectionId: (await connection(actor)).id,
        startsAt: "2020-01-01T00:00:00.000Z",
      };
    });
    afterEach(async () => {
      for (const { spaceId, userId } of fixtures.splice(0)) {
        await system.messagingIdentity.deleteMany({ where: { userId } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    });
    afterAll(async () => {
      await db.prisma.$disconnect();
      await db.pool.end();
    });
    async function request() {
      const { previewKey, revision } = await service.preview(actor, input);
      return { ...input, expectedRevision: revision, previewKey };
    }
    function message(text: string) {
      return createThreadMessage(db.prisma, {
        threadId: actor.threadId,
        authorUserId: actor.userId,
        role: "user",
        blocks: [{ kind: "text", text }],
      });
    }

    it("allows a preview without content and revokes both in-flight and replayed sources when paused", async () => {
      await runAsTenant(actor, async () => {
        expect(await service.get(actor)).toBeNull();
        const old = await message("Expired instruction");
        await system.message.update({
          where: { id: old.id },
          data: { createdAt: new Date("2020-01-01T00:00:00.000Z") },
        });
        const item = await message("Recheck the material balance");
        const refs = [old, item].map(({ id }) => ({
          kind: "conversation" as const,
          messageId: id,
        }));
        const documents = [];
        for (const scope of ["shared", "private"] as const) {
          const library = await createDocumentLibrary(db.prisma, actor, {
            name: "Rules",
            scope,
            access: "managers",
          });
          const doc = await createDocumentItem(db.prisma, actor, {
            libraryId: library.id,
            name: "Supply",
            content: { kind: "markdown", text: scope },
          });
          documents.push({
            kind: "document" as const,
            itemId: doc.id,
            updatedAt: new Date(doc.updatedAt),
          });
        }
        const allow = authorizeLearningEvents({ revision: 1, connectionId: input.connectionId }, [
          ...refs,
          ...documents,
          ...refs,
        ]);
        const capture = () => captureLearningSources(db.prisma, allow);
        await expect(capture()).rejects.toThrow(IsolationError);
        const preview = await service.preview(actor, input);
        expect(preview).toMatchObject({ conversations: 1, documents: 1, memories: 0, revision: 0 });
        expect(JSON.stringify(preview)).not.toContain("material balance");
        expect(await service.preview(actor, { ...input, startsAt: null })).toMatchObject({
          conversations: 0,
          documents: 0,
        });
        await service.enable(actor, await request());
        const batch = await capture();
        expect(batch.input.sources.map((source) => source.text)).toEqual([
          "Recheck the material balance",
          "shared",
        ]);
        const paused = await service.pause(actor, 1);
        expect(paused.policy).toMatchObject({ revision: 2, enabled: false });
        await expect(batch.recheck()).rejects.toThrow(IsolationError);
        await expect(capture()).rejects.toThrow(IsolationError);
        await service.enable(actor, await request());
        await expect(capture()).rejects.toThrow(IsolationError);
      });
    });

    it("previews only original current memory versions and excludes unselected conversations", async () => {
      await runAsTenant(actor, async () => {
        const store = new MarkdownMemoryStore(db.prisma);
        const context = {
          spaceId: actor.spaceId,
          userId: actor.userId,
          operationId: "test",
          traceId: "test",
          signal: new AbortController().signal,
        };
        const note = { scope: "user" as const, path: "shared.md", content: "First version" };
        const previous = await store.commit(note, context);
        const current = await store.commit({ ...note, content: "Current version" }, context);
        await store.commit(
          { ...note, path: "generated.md", sourceThreadId: actor.threadId },
          context,
        );
        const line = await message("Not selected");
        input = { ...input, memories: true, conversations: false, documents: false };
        expect(await service.preview(actor, input)).toMatchObject({
          conversations: 0,
          documents: 0,
          memories: 1,
        });
        await service.enable(actor, await request());
        const allow = authorizeLearningEvents({ revision: 1, connectionId: input.connectionId }, [
          { kind: "conversation", messageId: line.id },
          { kind: "memory", documentId: previous.id, revision: previous.revision },
          { kind: "memory", documentId: current.id, revision: current.revision },
        ]);
        const batch = await captureLearningSources(db.prisma, allow);
        expect(batch.input.sources.map((source) => source.text)).toEqual(["Current version"]);
      });
    });

    it("rejects stale and changed previews, serializes competing writes and disables a removed recipient", async () => {
      await runAsTenant(actor, async () => {
        const save = await request();
        await expect(service.enable(actor, { ...save, memories: true })).rejects.toMatchObject({
          code: "CONFLICT",
        });
        const writes = await Promise.allSettled([
          service.enable(actor, save),
          service.enable(actor, save),
        ]);
        expect(writes.filter((row) => row.status === "fulfilled")).toHaveLength(1);
        expect(writes.find((row) => row.status === "rejected")?.reason).toMatchObject({
          code: "CONFLICT",
        });
        expect(await service.get(actor)).toMatchObject({ enabled: true, revision: 1 });
        await system.organizationModelConnection.delete({ where: { id: input.connectionId } });
        expect(await service.get(actor)).toMatchObject({
          enabled: false,
          revision: 2,
          connectionId: null,
        });
        await expect(service.pause(actor, 1)).rejects.toMatchObject({ code: "CONFLICT" });
      });
    });

    it("denies foreign model recipients, cross-space reads and former administrators", async () => {
      const other = await provision();
      const foreign = await connection(other);
      await runAsTenant(actor, async () => {
        await expect(
          service.preview(actor, { ...input, connectionId: foreign.id }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        await service.enable(actor, await request());
        await expect(service.get(other)).rejects.toThrow(IsolationError);
      });
      await runAsTenant(other, async () => {
        expect(await db.prisma.learningPolicy.findMany()).toEqual([]);
        await expect(service.pause(actor, 1)).rejects.toThrow(IsolationError);
      });
      await system.member.updateMany({ where: { userId: actor.userId }, data: { role: "member" } });
      await runAsTenant(actor, async () => {
        expect(await db.prisma.learningPolicy.findMany()).toEqual([]);
        await expect(service.get(actor)).rejects.toThrow(OrganizationAdminRequiredError);
        await expect(service.pause(actor, 1)).rejects.toThrow(OrganizationAdminRequiredError);
      });
    });
  },
);
