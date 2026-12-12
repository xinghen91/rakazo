export type CrewOrchestrationMode = "parallel" | "sequential" | "router";

export interface CrewMemberProfile {
  botId: string;
  name: string;
  roleTags: readonly string[];
}

export function selectCrewExecutionOrder(
  mode: CrewOrchestrationMode,
  members: readonly CrewMemberProfile[],
  prompt: string,
): CrewMemberProfile[][] {
  if (members.length === 0) return [];
  if (mode === "parallel") {
    return [[...members]];
  }
  if (mode === "sequential") {
    return members.map((member) => [member]);
  }
  const lower = prompt.toLowerCase();
  const matched = members.filter((member) =>
    member.roleTags.some((tag) => lower.includes(tag.toLowerCase())),
  );
  return [matched.length > 0 ? matched : [members[0]]];
}
