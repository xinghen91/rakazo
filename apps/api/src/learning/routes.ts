import {
  compileLearningAssets,
  learningPolicies,
  loadCompilationBatch,
  previewLearningCompilation,
} from "@rakazo/adapters/learning";
import { ClientError } from "@rakazo/core";
import type { RouterContext } from "../routes/context.js";
import { learningAssetActions } from "./asset-actions.js";
import { learningAssetCatalog } from "./asset-catalog.js";
import { createAssetQueries } from "./asset-queries.js";
import { learningAutomation } from "./automation.js";
import { learningReferences } from "./references.js";

export function learningRoutes({ deps, authed }: RouterContext) {
  const previewKey = deps.env?.learningPreviewKey;
  const service = learningPolicies(deps.prisma, previewKey);
  const procedures = authed.learning;
  const actions = learningAssetActions(deps.prisma);
  const queries = createAssetQueries(deps.prisma);
  const catalog = learningAssetCatalog(deps.prisma);
  const automation = learningAutomation(deps);
  const refs = learningReferences(deps.prisma, previewKey);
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
    assets: {
      candidates: authed.assets.candidates.handler(({ context, input }) =>
        queries.candidates(context.actor, input),
      ),
      compare: authed.assets.compare.handler(({ context, input }) =>
        queries.compare(context.actor, input),
      ),
      evidence: authed.assets.evidence.handler(({ context, input }) =>
        queries.evidence(context.actor, input),
      ),
      submit: authed.assets.submit.handler(({ context, input }) =>
        actions.submit(context.actor, input),
      ),
      review: authed.assets.review.handler(({ context, input }) =>
        actions.review(context.actor, input),
      ),
      publish: authed.assets.publish.handler(({ context, input }) =>
        actions.publish(context.actor, input),
      ),
      withdraw: authed.assets.withdraw.handler(({ context, input }) =>
        actions.withdraw(context.actor, input),
      ),
      catalog: authed.assets.catalog.handler(({ context, input }) => catalog(context.actor, input)),
      previewReference: authed.assets.previewReference.handler(({ context, input }) =>
        refs.previewReference(context.actor, input),
      ),
      reference: authed.assets.reference.handler(({ context, input }) =>
        refs.reference(context.actor, input),
      ),
      references: authed.assets.references.handler(({ context, input }) =>
        refs.references(context.actor, input),
      ),
      unbind: authed.assets.unbind.handler(({ context, input }) =>
        refs.unbind(context.actor, input),
      ),
    },
    learning: {
      get: procedures.get.handler(({ context }) => service.get(context.actor)),
      automation: procedures.automation.handler(({ context, input }) =>
        automation.read(context.actor, input),
      ),
      configureAutomation: procedures.configureAutomation.handler(({ context, input }) =>
        automation.configure(context.actor, input),
      ),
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
