import { validateCoordinationPlan } from "@rakazo/core";
import type { RouterContext } from "../routes/context.js";
import { coordinationDrafts } from "./drafts.js";

export function coordinationRoutes({ deps, boardEnabled }: RouterContext) {
  const drafts = coordinationDrafts(deps.prisma, deps.coordinationPlanner);
  const procedures = boardEnabled.coordination;
  return {
    coordination: {
      propose: procedures.propose.handler(({ context, input, signal }) =>
        drafts.propose(context.actor, input, signal),
      ),
      get: procedures.get.handler(({ context, input }) => drafts.get(context.actor, input.id)),
      list: procedures.list.handler(({ context }) => drafts.list(context.actor)),
      validate: procedures.validate.handler(({ input }) => validateCoordinationPlan(input.plan)),
    },
  };
}
