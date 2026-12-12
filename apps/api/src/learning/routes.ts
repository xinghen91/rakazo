import { learningPolicies } from "@rakazo/adapters/learning";
import type { RouterContext } from "../routes/context.js";

export function learningRoutes({ deps, authed }: RouterContext) {
  const service = learningPolicies(deps.prisma, deps.env.learningPreviewKey);
  const procedures = authed.learning;
  return {
    learning: {
      get: procedures.get.handler(({ context }) => service.get(context.actor)),
      progress: procedures.progress.handler(({ context }) => service.progress(context.actor)),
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
