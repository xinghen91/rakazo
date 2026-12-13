import { useLingui } from "@lingui/react/macro";
import type { MyTicketsInput, TicketListScope } from "@rakazo/contracts";
import { TICKET_LIST_SCOPES } from "@rakazo/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Alert, ScrollView, StyleSheet, Text } from "react-native";
import { HeaderFilterMenuFallback } from "../../components/native/header-filter-menu";
import { NativeActionButton } from "../../components/native/native-action-button";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
} from "../../components/settings/settings-group";
import { EmptyState } from "../../components/ui/empty-state";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { selectSpace } from "../../lib/api/api-server";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { ticketStatusLabel } from "../../lib/board/board";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

export default function MyTicketsScreen() {
  const { ticketId, spaceId, spaceName } = useLocalSearchParams<{
    ticketId?: string;
    spaceId?: string;
    spaceName?: string;
  }>();
  return ticketId && spaceId ? (
    <TicketInSpace ticketId={ticketId} spaceId={spaceId} spaceName={spaceName} />
  ) : (
    <MyTicketList />
  );
}

function MyTicketList() {
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const [scope, setScope] = useState<TicketListScope>("open");
  const [draft, setDraft] = useState("");
  const [q, setQuery] = useState("");
  const labels = { board: t`All tickets`, open: t`Open tickets`, archived: t`Archived` };
  const data = useInfiniteQuery(
    {
      queryKey: rpcQuery("tickets/mine", { scope, q }).queryKey,
      queryFn: (context) =>
        rpcQuery("tickets/mine", {
          scope,
          q,
          ...(context.pageParam ? { cursor: context.pageParam } : {}),
        }).queryFn(context as never),
      initialPageParam: null as NonNullable<MyTicketsInput["cursor"]> | null,
      getNextPageParam: (page) => page.nextCursor,
    },
    queryClient,
  );
  const { refetch } = data;
  useFocusEffect(
    useCallback(() => {
      void refetch({ cancelRefetch: false });
    }, [refetch]),
  );
  useSpaceChanges("board", refetch, useIsFocused());
  useScreenHeader({
    title: t`My tickets across spaces`,
    actions: [
      {
        kind: "menu",
        label: t`Filter tickets`,
        symbol: "line.3.horizontal.decrease.circle",
        items: TICKET_LIST_SCOPES.map((value) => ({
          id: value,
          label: labels[value],
          selected: scope === value,
        })),
        onSelect: (id) => {
          const value = TICKET_LIST_SCOPES.find((candidate) => candidate === id);
          if (value) setScope(value);
        },
        Fallback: HeaderFilterMenuFallback,
      },
    ],
  });
  const rows = data.data?.pages.flatMap((page) => page.tickets) ?? [];
  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <SettingsGroup>
        <SettingsInputRow
          accessibilityLabel={t`Search tickets`}
          placeholder={t`Search tickets`}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={() => setQuery(draft.trim())}
          returnKeyType="search"
          maxLength={200}
        />
      </SettingsGroup>
      {data.isPending ? <LoadingIndicator /> : null}
      {data.error ? (
        <LoadFailure
          message={errorText(data.error, t`Try again.`)}
          onRetry={() => void refetch()}
        />
      ) : null}
      {!data.isPending && !data.error && !rows.length ? (
        <EmptyState message={t`No matching tickets`} />
      ) : null}
      {rows.length ? (
        <SettingsGroup>
          {rows.map(({ ticket, spaceName }) => (
            <SettingsRow
              key={ticket.id}
              title={ticket.title}
              detail={`${ticket.ref}\n${spaceName}`}
              value={ticketStatusLabel(ticket.status)}
              chevron="right"
              onPress={() =>
                router.push({
                  pathname: "/my-tickets",
                  params: { ticketId: ticket.id, spaceId: ticket.spaceId, spaceName },
                })
              }
            />
          ))}
        </SettingsGroup>
      ) : null}
      {data.hasNextPage ? (
        <NativeActionButton
          label={t`Load more`}
          prominence="secondary"
          busy={data.isFetchingNextPage}
          onPress={() => void data.fetchNextPage()}
        />
      ) : null}
    </ScrollView>
  );
}

function TicketInSpace({
  ticketId,
  spaceId,
  spaceName,
}: {
  ticketId: string;
  spaceId: string;
  spaceName?: string;
}) {
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const read = useScreenQuery(rpcQuery("tickets/get", { id: ticketId }, spaceId));
  const ticket = read.data;
  useScreenHeader({ title: ticket?.ref ?? t`Ticket` });
  async function openBoard() {
    if (await selectSpace(spaceId)) router.replace("/board");
    else Alert.alert(t`Could not switch spaces`, t`Try again.`);
  }
  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      {read.isPending ? <LoadingIndicator /> : null}
      {read.error ? (
        <LoadFailure
          message={errorText(read.error, t`Try again.`)}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      {ticket ? (
        <>
          <SettingsGroup label={spaceName}>
            <SettingsRow title={ticket.title} detail={ticketStatusLabel(ticket.status)} />
          </SettingsGroup>
          {ticket.description ? (
            <Text selectable style={styles.description}>
              {ticket.description}
            </Text>
          ) : null}
          <NativeActionButton
            label={t`Open space board`}
            prominence="secondary"
            onPress={() => void openBoard()}
          />
        </>
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { padding: 16, gap: 12 },
    description: { color: native.label, fontSize: 16 },
  });
}
