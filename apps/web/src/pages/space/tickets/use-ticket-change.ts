import type {
  ListTicketsInput,
  Ticket,
  TicketListScope,
  UpdateTicketInput,
} from "@rakazo/contracts";
import { ticketInScope } from "@rakazo/contracts";
import { toast } from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorCode, errorText } from "../../../lib/query/user-error";

export type TicketChange = Pick<Ticket, "id"> &
  Partial<
    Pick<
      Ticket,
      | "priority"
      | "status"
      | "estimateHours"
      | "dueDate"
      | "labelIds"
      | "assigneeBotId"
      | "assigneeGroupId"
      | "assigneeUserId"
    >
  > & {
    stageKey?: string;
    expectedLeaderBotId?: string;
    archived?: boolean;
    triage?: UpdateTicketInput["triage"];
  };

export function useTicketChange(
  scope: TicketListScope,
  input: ListTicketsInput,
  onLeftScope?: (ticket: Ticket) => void,
) {
  const queries = useSpaceQueries();
  const userId = useQueryUserId();
  const client = useQueryClient();
  const list = queries.tickets.list.queryOptions({ input });
  return useSave({
    save: async (change: TicketChange, rpc) => {
      const before = client
        .getQueryData(list.queryKey)
        ?.tickets.find((ticket) => ticket.id === change.id);
      const saved = await rpc.tickets.update(change);
      // A change can take the open ticket out of the filtered list; its dialog keeps showing it.
      if (saved && onLeftScope && !ticketInScope(saved, scope)) onLeftScope(saved);
      // Publish the response only if the cached ticket still matches the one we edited.
      // A live read may have delivered a newer revision with the same timestamp.
      if (!before || !saved || input.triage || change.triage || input.field || input.columns)
        return;
      client.setQueryData(list.queryKey, (current) => {
        if (!current?.tickets.includes(before)) return undefined;
        return {
          tickets: current.tickets.flatMap((ticket) =>
            ticket === before
              ? ticketInScope(saved, scope) &&
                (!input.stageKey || saved.stageKey === input.stageKey) &&
                (input.assignee !== "unassigned" ||
                  (!saved.assigneeBotId && !saved.assigneeGroupId && !saved.assigneeUserId)) &&
                (input.assignee !== "me" || saved.assigneeUserId === userId)
                ? [saved]
                : []
              : [ticket],
          ),
        };
      });
    },
    stale: [queries.tickets.list.key(), queries.tickets.get.key()],
    onFailed: (error, change) => {
      if (change.assigneeGroupId && errorCode(error) === "CONFLICT") {
        void client.invalidateQueries({ queryKey: queries.groups.list.key() });
      }
      toast.error(errorText(error));
    },
  });
}
