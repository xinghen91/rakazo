import { validateCoordinationPlan } from "@rakazo/core";
import type { RouterContext } from "../routes/context.js";
import { coordinationDelivery } from "./delivery.js";
import { coordinationDrafts } from "./drafts.js";
import { applyFactAmendment } from "./fact-amendment.js";
import { applyCoordinationCommand } from "./launch.js";
import { applyRework, stopTimedOutNode } from "./rework-command.js";
import { planningTicket } from "./ticket-source.js";

export function coordinationRoutes({ deps, boardEnabled }: RouterContext) {
  const drafts = coordinationDrafts(deps.prisma, deps.artifacts, deps.coordinationPlanner);
  const procedures = boardEnabled.coordination;
  return {
    coordination: {
      delivery: procedures.delivery.handler(({ context, input }) =>
        coordinationDelivery(deps, context.actor, input),
      ),
      confirmDelivery: procedures.confirmDelivery.handler(({ context, input }) =>
        coordinationDelivery(deps, context.actor, input),
      ),
      reopenDelivery: procedures.reopenDelivery.handler(({ context, input }) =>
        coordinationDelivery(deps, context.actor, input),
      ),
      amendFacts: procedures.amendFacts.handler(async ({ context, input }) => {
        const amendment = await applyFactAmendment(deps, context.actor, input);
        return { ...(await drafts.get(context.actor, input.id)), amendment };
      }),
      rework: procedures.rework.handler(async ({ context, input }) => {
        await applyRework(deps, context.actor, input);
        return drafts.get(context.actor, input.id);
      }),
      stopTimedOut: procedures.stopTimedOut.handler(async ({ context, input }) => {
        await stopTimedOutNode(deps, context.actor, input);
        return drafts.get(context.actor, input.id);
      }),
      review: procedures.review.handler(async ({ context, input }) => {
        await applyCoordinationCommand(deps, context.actor, input);
        return drafts.get(context.actor, input.id);
      }),
      start: procedures.start.handler(async ({ context, input }) => {
        await applyCoordinationCommand(deps, context.actor, input);
        return drafts.get(context.actor, input.id);
      }),
      control: procedures.control.handler(async ({ context, input }) => {
        await applyCoordinationCommand(deps, context.actor, input);
        return drafts.get(context.actor, input.id);
      }),
      propose: procedures.propose.handler(({ context, input, signal }) =>
        drafts.propose(context.actor, input, signal),
      ),
      get: procedures.get.handler(({ context, input }) => drafts.get(context.actor, input.id)),
      ticket: procedures.ticket.handler(({ context, input }) =>
        planningTicket(deps.prisma, context.actor, input.id),
      ),
      list: procedures.list.handler(({ context }) => drafts.list(context.actor)),
      validate: procedures.validate.handler(({ input }) => validateCoordinationPlan(input.plan)),
    },
  };
}
