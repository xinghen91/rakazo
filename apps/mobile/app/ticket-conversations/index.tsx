import { useLingui } from "@lingui/react/macro";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { glassHeaderOptions } from "../../components/native/glass-title";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { EmptyState } from "../../components/ui/empty-state";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { errorText } from "../../lib/api/user-error";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

export default function TicketConversationsScreen() {
  const { t, i18n } = useLingui();
  const { ticketId = "", id } = useLocalSearchParams<{ ticketId?: string; id?: string }>();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  const conversations = useScreenQuery(rpcQuery("tickets/conversations", { ticketId }), {
    enabled: Boolean(ticketId) && !id,
  });
  const transcript = useScreenQuery(
    rpcQuery("tickets/conversationArchive", { ticketId, id: id ?? "" }),
    {
      enabled: Boolean(ticketId && id),
    },
  );
  const read = id ? transcript : conversations;
  if (!ticketId) return <EmptyState message={t`No linked conversations`} />;
  const formatter = new Intl.DateTimeFormat(i18n.locale || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Stack.Screen
        options={glassHeaderOptions(
          id ? (transcript.data?.title ?? t`Imported history`) : t`Ticket conversations`,
        )}
      />
      {read.isPending ? <LoadingIndicator /> : null}
      {read.error ? (
        <LoadFailure
          message={errorText(read.error, t`Try again.`)}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      {id && transcript.data
        ? transcript.data.messages.map(({ at, text, role, attachmentNames }, index) => (
            <View key={`${at}:${index}`} style={styles.message}>
              <Text style={styles.metadata}>{role === "assistant" ? t`Agent` : t`User`}</Text>
              <Text style={styles.metadata}>{formatter.format(new Date(at))}</Text>
              <Text selectable style={styles.text}>
                {text}
              </Text>
              {attachmentNames?.length ? (
                <View>
                  <Text style={styles.metadata}>{t`Attachments`}</Text>
                  {attachmentNames.map((name, index) => (
                    <Text key={`${index}-${name}`} style={styles.metadata}>
                      {name}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          ))
        : null}
      {!id && conversations.data ? (
        conversations.data.length ? (
          <SettingsGroup>
            {conversations.data.map((entry) => (
              <SettingsRow
                key={entry.id}
                title={entry.title}
                detail={entry.kind === "imported" ? t`Imported history` : undefined}
                chevron="right"
                onPress={() => {
                  if (entry.kind === "imported") {
                    router.push({
                      pathname: "/ticket-conversations",
                      params: { ticketId, id: entry.id },
                    });
                  } else if (entry.kind === "bot") {
                    router.push({
                      pathname: "/thread",
                      params: { botId: entry.botId, name: entry.title },
                    });
                  } else {
                    router.push({
                      pathname: "/group-thread",
                      params: { groupId: entry.groupId, name: entry.title },
                    });
                  }
                }}
              />
            ))}
          </SettingsGroup>
        ) : (
          <EmptyState message={t`No linked conversations`} />
        )
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { gap: 12, padding: 16 },
    message: {
      backgroundColor: native.groupedCell,
      borderRadius: 12,
      padding: 14,
      gap: 6,
    },
    metadata: { color: native.secondaryLabel, fontSize: 13 },
    text: { color: native.label, fontSize: 16 },
  });
}
