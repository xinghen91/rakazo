import type { Group } from "@rakazo/contracts";

export type TicketCrew = Pick<
  Group,
  "id" | "spaceId" | "name" | "archivedAt" | "leaderBotId" | "leaderConfirmed"
> & {
  members?: Pick<Group["members"][number], "botId" | "name">[];
};

/** Keep old servers usable, but never infer a new captain from the order on screen. */
export function ticketCrewOption(group: TicketCrew) {
  const leader = group.members?.find((member) => member.botId === group.leaderBotId);
  const disabled = !!group.archivedAt || (group.leaderBotId !== undefined && !leader);
  return {
    value: group.id,
    label: disabled
      ? `${group.name}（队长已失效）`
      : leader
        ? `${group.name}（队长 ${leader.name}${group.leaderConfirmed ? "" : "，待确认"}）`
        : group.name,
    disabled,
  };
}
