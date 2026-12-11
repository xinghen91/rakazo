import type { JobPublisher } from "@rakazo/adapter-kit";
import type { LabFeature } from "@rakazo/contracts";
import type { BoardEvents, PrismaClient } from "@rakazo/db";
import { wakeTicketAssignee, wakeTicketCrewLeader } from "./ticket-wake.js";

export type TicketChange = {
  spaceId: string;
  boardId: string;
  ticketId: string;
  assigneeBotId: string | null;
  assigneeGroupId?: string | null;
  wakeAssignee: boolean;
};
export type TicketChangeNotifier = (change: TicketChange) => Promise<void>;

export function createTicketChangeNotifier(deps: {
  boardEvents: BoardEvents;
  prisma: PrismaClient;
  jobs: JobPublisher;
  deploymentLabs?: readonly LabFeature[];
}): TicketChangeNotifier {
  return async (change) => {
    await deps.boardEvents.notify(change.spaceId);
    if (change.wakeAssignee && change.assigneeBotId) {
      await wakeTicketAssignee(deps, {
        spaceId: change.spaceId,
        ticketId: change.ticketId,
        botId: change.assigneeBotId,
      });
    }
    if (change.wakeAssignee && change.assigneeGroupId) {
      await wakeTicketCrewLeader(deps, {
        spaceId: change.spaceId,
        ticketId: change.ticketId,
        groupId: change.assigneeGroupId,
      });
    }
  };
}
