import { useLingui } from "@lingui/react/macro";
import type {
  Bot,
  Connection,
  ConnectionCatalogItem,
  Group,
  Routine,
  SpaceMembers,
} from "@rakazo/contracts";
import {
  buildComposerMentionOptions,
  connectedAppMarks,
  createRoutineMentionBatcher,
  mentionConnectorsFrom,
} from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SpaceQueries } from "../../../lib/query/query";
import { queryClient } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";

function routineListData(results: Array<{ data?: Routine[] }>) {
  return results.map((result) => result.data);
}

function connectedAppMarksOf(
  data: { catalog: ConnectionCatalogItem[] | null; connections: Connection[] | null } | undefined,
) {
  return data?.catalog && data.connections ? connectedAppMarks(data.catalog, data.connections) : [];
}

function mentionMembersOf(data: SpaceMembers | undefined) {
  return (data?.members ?? []).map((member) => ({
    id: member.userId,
    name: member.name,
    email: member.email,
  }));
}

/** What the composer can @mention, and the connected apps the sidebar footer shows. */
export function useComposerMentions({
  rpc,
  queries,
  bots,
  groups,
  inGroup,
  groupId,
  integrationsOpen,
  initialBotsLoaded,
  spaceId,
  currentUserId,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  queries: SpaceQueries;
  bots: Bot[];
  groups: Group[];
  inGroup: boolean;
  groupId: string | undefined;
  integrationsOpen: boolean;
  initialBotsLoaded: boolean;
  spaceId?: string;
  currentUserId?: string;
}) {
  const { i18n } = useLingui();
  const loadRoutineMentions = useMemo(
    () =>
      createRoutineMentionBatcher(
        (botIds, signal) => rpc.routines.listForMentions({ botIds }, { signal }),
        (botId, signal) => rpc.routines.list({ botId }, { signal }),
      ),
    [rpc],
  );
  const routineLists = useQueries({
    queries: bots.map((bot) => ({
      ...queries.routines.list.queryOptions({ input: { botId: bot.id } }),
      queryFn: ({ signal }: { signal: AbortSignal }) => loadRoutineMentions(bot.id, signal),
    })),
    combine: routineListData,
  });
  const mentionRoutines = useMemo(
    () =>
      bots.flatMap((bot, index) =>
        (routineLists[index] ?? []).map((routine) => ({ ...routine, botName: bot.name })),
      ),
    [bots, routineLists],
  );
  const composerConnections = useQuery({
    queryKey: [...queries.connections.catalog.queryKey({ input: {} }), "with-connections"],
    // The catalog call reconciles connection rows, so list them after it.
    queryFn: async () => {
      const catalog = await rpc.connections.catalog({}).catch(() => null);
      const connections = await rpc.connections.list().catch(() => null);
      return { catalog, connections };
    },
    enabled: initialBotsLoaded,
  });
  // Apps can change in the integrations overlay; leaving it refreshes what the composer offers.
  const wasIntegrationsOpen = useRef(integrationsOpen);
  useEffect(() => {
    if (wasIntegrationsOpen.current && !integrationsOpen) {
      void queryClient.invalidateQueries({ queryKey: queries.connections.key() });
    }
    wasIntegrationsOpen.current = integrationsOpen;
  }, [integrationsOpen, queries]);
  // A changed roster refreshes connection data too.
  const mentionBotsKey = useMemo(
    () => bots.map((bot) => `${bot.id}:${bot.name}`).join(","),
    [bots],
  );
  const connectionsRoster = useRef<string | null>(null);
  useEffect(() => {
    if (!initialBotsLoaded) return;
    const previous = connectionsRoster.current;
    connectionsRoster.current = mentionBotsKey;
    if (previous !== null && previous !== mentionBotsKey) void composerConnections.refetch();
  }, [initialBotsLoaded, mentionBotsKey]);
  const [footerLogos, setFooterLogos] = useState(() =>
    connectedAppMarksOf(composerConnections.data),
  );
  useEffect(() => {
    if (composerConnections.data?.catalog && composerConnections.data.connections) {
      setFooterLogos(connectedAppMarksOf(composerConnections.data));
    }
  }, [composerConnections.data]);
  const mentionConnectors = useMemo(() => {
    const { catalog, connections } = composerConnections.data ?? {};
    return bots.length === 0 ? [] : mentionConnectorsFrom(connections ?? [], catalog ?? []);
  }, [bots.length, composerConnections.data]);
  const groupMembers = groups.find((group) => group.id === groupId)?.members;
  // In a crew chat only that crew's agents can be named; the space's other agents stay out.
  const mentionBots = useMemo(() => {
    if (!inGroup || !groupId) return bots;
    const memberIds = new Set(
      groups.find((group) => group.id === groupId)?.members.map((member) => member.botId) ?? [],
    );
    return bots.filter((bot) => memberIds.has(bot.id));
  }, [bots, groupId, groups, inGroup]);
  const spaceMembersQuery = useQuery({
    queryKey: ["composer-space-members", spaceId] as const,
    queryFn: async () =>
      spaceId ? rpc.spaces.members.list({ spaceId }) : { spaceName: "", members: [], canManage: false },
    enabled: Boolean(spaceId),
  });
  const mentionMembers = useMemo(
    () => mentionMembersOf(spaceMembersQuery.data),
    [spaceMembersQuery.data],
  );
  const composerMentionTargets = useMemo(
    () =>
      buildComposerMentionOptions({
        query: "",
        includeEveryone: inGroup,
        currentGroupId: groupId,
        groupMemberNames: groupMembers?.map((member) => member.name),
        groupMemberBotIds: groupMembers?.map((member) => member.botId),
        bots: mentionBots.map((bot) => ({
          id: bot.id,
          name: bot.name,
          color: bot.color,
          avatarSet: bot.avatarSet,
        })),
        groups: inGroup
          ? []
          : groups.map((group) => ({ id: group.id, name: group.name })),
        routines: inGroup
          ? []
          : mentionRoutines.map((routine) => ({
              id: routine.id,
              name: routine.name,
              crons: routine.crons,
              botId: routine.botId,
              botName: routine.botName,
            })),
        connectors: inGroup ? [] : mentionConnectors,
        // In a crew chat the people offered are the space's people; a crew holds only agents.
        members: inGroup
          ? []
          : mentionMembers.filter((member) => member.id !== currentUserId),
        cronLabels: cronLabels(i18n.locale),
      }),
    [
      mentionBots,
      groupId,
      groupMembers,
      groups,
      inGroup,
      i18n.locale,
      mentionConnectors,
      mentionMembers,
      currentUserId,
      mentionRoutines,
    ],
  );
  return { composerMentionTargets, footerLogos, setFooterLogos };
}
