import { learningPolicies } from "@rakazo/adapters/learning";
import { ClientError } from "@rakazo/core";
import type { RouterContext } from "../routes/context.js";
import { compileLearningAssets } from "./asset-store.js";
import { loadCompilationBatch } from "./compilation-batch.js";
import { previewLearningCompilation } from "./preview-compilation.js";

export function learningRoutes({ deps, authed }: RouterContext) {
  const service = learningPolicies(deps.prisma, deps.env.learningPreviewKey);
  const procedures = authed.learning;
  async function selection(
    actor: Parameters<typeof service.get>[0],
    input: {
      kind: "conversation" | "document" | "memory";
      expectedRevision: number;
      cursor?: string;
    },
  ) {
    const policy = await service.get(actor);
    const { kind, expectedRevision: revision, cursor } = input;
    if (!policy?.enabled || policy.revision !== revision || !policy.connectionId)
      throw new ClientError("CONFLICT", "Review the current learning authorization.");
    const partition = { kind, revision, connectionId: policy.connectionId };
    const { linkIds, nextCursor } = await loadCompilationBatch(deps.prisma, partition, {
      cursor,
      limit: 20,
    });
    return { partition, linkIds, receipt: { kind, revision, nextCursor } };
  }
  return {
    learning: {
      get: procedures.get.handler(({ context }) => service.get(context.actor)),
      progress: procedures.progress.handler(({ context }) => service.progress(context.actor)),
      extract: procedures.extract.handler(async ({ context, input, signal }) => {
        const { partition, linkIds, receipt } = await selection(context.actor, input);
        if (!linkIds.length)
          return {
            ...receipt,
            status: "empty" as const,
            created: 0,
            restricted: 0,
            supplemented: 0,
            unchanged: 0,
          };
        if (!deps.learningModel)
          throw new ClientError("SERVICE_UNAVAILABLE", "Learning model unavailable.");
        const result = await compileLearningAssets(
          { prisma: deps.prisma, execute: deps.learningModel },
          partition,
          linkIds,
          input.audience,
          signal,
        );
        return { ...result, ...receipt };
      }),
      compile: procedures.compile.handler(async ({ context, input, signal }) => {
        const { partition, linkIds, receipt } = await selection(context.actor, input);
        if (!linkIds.length)
          return {
            ...receipt,
            status: "empty" as const,
            candidates: [],
            decisions: [],
            issues: [],
          };
        if (!deps.learningModel)
          throw new ClientError("SERVICE_UNAVAILABLE", "Learning model unavailable.");
        const result = await previewLearningCompilation(
          { prisma: deps.prisma, execute: deps.learningModel },
          partition,
          linkIds,
          signal,
        );
        return { ...result, ...receipt };
      }),
      preview: procedures.preview.handler(({ context, input }) =>
        service.preview(context.actor, input),
      ),
      enable: procedures.enable.handler(async ({ context, input }) => {
        const { policy, organizationId } = await service.enable(context.actor, input);
        await deps.events?.publishOrganizationChange?.(organizationId);
        return policy;
      }),
      pause: procedures.pause.handler(async ({ context, input }) => {
        const { policy, organizationId } = await service.pause(
          context.actor,
          input.expectedRevision,
        );
        await deps.events?.publishOrganizationChange?.(organizationId);
        return policy;
      }),
    },
  };
}
