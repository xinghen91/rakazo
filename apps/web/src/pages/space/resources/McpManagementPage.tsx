import { Trans, useLingui } from "@lingui/react/macro";
import type { BotMcpServer, ListedBot, McpServer } from "@rakazo/contracts";
import { mcpServerConnection } from "@rakazo/contracts";
import { followStream, mcpServerTakesAccounts, refreshQueriesAfterSignal } from "@rakazo/core";
import {
  Button,
  Empty,
  EmptyDescription,
  FormActions,
  Input,
  SectionHeading,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Plus, RefreshCw, Store, Trash2, Unplug } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { McpServerHealthLine } from "../../../components/integrations/McpServerHealthLine";
import {
  AvailabilityControl,
  reachesOtherSpaces,
} from "../../../components/integrations/space-availability";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsListRow,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { connectMcpOauth } from "../../../lib/integrations/mcp-connect";
import { desktopBridge } from "../../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { mcpServerConfig, mcpServerDraftFor } from "../../integrations/McpServerForm";
import {
  McpPermissions,
  McpUsers,
  serverAccess,
  useMcpChanges,
  useToolGrant,
} from "./McpManagementPageAccess";
import type { McpEditorTarget } from "./McpManagementPageEditor";
import { McpEditor } from "./McpManagementPageEditor";
import { McpMarket } from "./McpManagementPageMarket";
import { legacyMcpInstalls, McpRelink } from "./McpManagementRelink";

export function McpManagementPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const bound = useBoundSpaceId();
  const me = useQuery(queries.me.queryOptions());
  const spaceId = bound ?? me.data?.spaceId;
  if (me.isPending) return <Spinner aria-label={t`正在读取空间`} />;
  if (!me.data || me.isError || !spaceId || spaceId !== me.data.spaceId) {
    return (
      <Notice tone="error">
        <Trans>无法确认当前空间。</Trans>
        <Button variant="text" onClick={() => void me.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  }
  return (
    <SpaceRpcProvider spaceId={spaceId} key={`${me.data.userId}:${spaceId}`}>
      <McpDirectory spaceId={spaceId} stdioEnabled={me.data.mcpStdioEnabled === true} />
    </SpaceRpcProvider>
  );
}

function useServerLabels() {
  const { t, i18n } = useLingui();
  const states = {
    disabled: t`已停用`,
    needs_client: t`待配置 OAuth`,
    needs_sign_in: t`需重新授权`,
    not_working: t`检测失败`,
    connected: t`已连接`,
    not_connected: t`待连接`,
  };
  return {
    state: (server: McpServer) => states[mcpServerConnection(server)],
    protocol: (server: McpServer) =>
      server.transport === "streamable_http" ? "Streamable HTTP" : server.transport.toUpperCase(),
    source: (server: McpServer) =>
      server.organization
        ? t`组织共享`
        : server.installId
          ? t`插件`
          : server.endpoint
            ? new URL(server.endpoint).hostname
            : t`本机`,
    auth: (server: McpServer) =>
      server.oauthStatus === "connected"
        ? t`OAuth 已授权`
        : server.oauthStatus === "reconnect"
          ? t`需重新授权`
          : server.hasSecret
            ? t`已保存凭据`
            : t`未保存凭据`,
    checked: (server: McpServer) =>
      server.health.checkedAt
        ? new Date(server.health.checkedAt).toLocaleString(i18n.locale || "zh-CN", {
            dateStyle: "short",
            timeStyle: "short",
          })
        : t`尚未检测`,
  };
}

function McpDirectory({ spaceId, stdioEnabled }: { spaceId: string; stdioEnabled: boolean }) {
  const { t } = useLingui();
  const labels = useServerLabels();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const catchUp = { refetchOnWindowFocus: "always", refetchOnReconnect: "always" } as const;
  const serversQuery = useQuery({ ...queries.mcp.servers.list.queryOptions(), ...catchUp });
  const botsQuery = useQuery({ ...queries.bots.list.queryOptions(), ...catchUp });
  const assignmentsQuery = useQuery({ ...queries.mcp.assignments.all.queryOptions(), ...catchUp });
  const spaces = useQuery(queries.spaces.list.queryOptions());
  const [params, setParams] = useSearchParams();
  const selected = params.get("server");
  const market = params.get("market") === "mcp";
  const [term, setTerm] = useState("");
  const [editor, setEditor] = useState<McpEditorTarget | null>(null);
  const installs = useQuery({
    ...queries.capabilities.list.queryOptions(),
    ...catchUp,
    enabled: !selected && !market && !editor,
  });
  const spaceName = spaces.data?.spaces.find((space) => space.id === spaceId)?.name ?? t`当前空间`;
  const servers = serversQuery.data ?? [];
  const bots = (botsQuery.data ?? []).filter((bot) => !bot.archivedAt && bot.spaceId === spaceId);
  const assignments = assignmentsQuery.data ?? [];
  const ready = [botsQuery, assignmentsQuery, serversQuery].every(
    (query) => query.isSuccess && !query.isFetching,
  );
  useEffect(
    () =>
      followStream(
        (signal) => queries.notifications.subscribe.call(undefined, { signal }),
        (frame) => {
          if (frame.type === "roster")
            void refreshQueriesAfterSignal(client, { queryKey: queries.bots.list.key() });
          if (frame.type === "capabilities" || frame.type === "roster") {
            if (frame.type === "capabilities")
              void refreshQueriesAfterSignal(client, { queryKey: queries.capabilities.list.key() });
            void refreshQueriesAfterSignal(client, { queryKey: queries.mcp.servers.list.key() });
            void refreshQueriesAfterSignal(client, { queryKey: queries.mcp.assignments.key() });
          }
        },
      ),
    [client, queries],
  );
  const server = servers.find((item) => item.id === selected);
  const failed = [serversQuery, botsQuery, assignmentsQuery].some((query) => query.isError);
  function navigate(id?: string, showMarket = market) {
    const next = new URLSearchParams(params);
    if (id) next.set("server", id);
    else next.delete("server");
    if (showMarket) next.set("market", "mcp");
    else next.delete("market");
    setEditor(null);
    setParams(next);
  }
  function reload() {
    if (!selected && !market && !editor) void installs.refetch();
    void serversQuery.refetch();
    void botsQuery.refetch();
    void assignmentsQuery.refetch();
  }
  function accountName(item: McpServer) {
    const parent = servers.find((entry) => entry.id === item.accountOfId);
    return parent ? `${parent.name} (${item.name})` : item.name;
  }
  function assignedNames(item: McpServer) {
    if (!assignmentsQuery.isSuccess || !botsQuery.isSuccess) return t`授权待核对`;
    const access = serverAccess(item, assignments);
    if (access.allBots) return t`全部 Agent`;
    return (
      bots
        .filter((bot) => access.botIds.includes(bot.id))
        .map((bot) => bot.name)
        .join("、") || t`未分配`
    );
  }
  const matches = servers.filter((item) =>
    [accountName(item), labels.source(item), assignedNames(item)].some((value) =>
      value.toLowerCase().includes(term.trim().toLowerCase()),
    ),
  );
  const legacy = legacyMcpInstalls(installs.data ?? [], servers, spaceId, term);
  const editing =
    editor &&
    (editor.kind === "create" ||
      (editor.server.id === selected && server?.manageable !== false && server));
  return (
    <div className={`app-no-drag mx-auto w-full space-y-5 ${SETTINGS_CONTENT_WIDTH}`}>
      {failed ? (
        <Notice tone="error">
          <Trans>部分连接或授权未能加载，请刷新后再修改。</Trans>
          <Button variant="text" onClick={reload}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : null}
      {editing && editor && !failed ? (
        <McpEditor
          target={editor}
          bots={bots}
          assignments={assignments}
          spaceName={spaceName}
          spaceId={spaceId}
          stdioEnabled={stdioEnabled}
          onBack={() => setEditor(null)}
          onSaved={(id) => navigate(id)}
        />
      ) : (
        <header className="flex flex-wrap items-center gap-2">
          {selected || market ? (
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`返回`}
              onClick={() => navigate(undefined, !!selected && market)}
            >
              <ArrowLeft className="rtl:rotate-180" />
            </Button>
          ) : null}
          <div className="min-w-0 flex-1 basis-32">
            <SectionHeading variant="heading" className="truncate">
              {server ? accountName(server) : market ? t`MCP 市场` : t`MCP 配置`}
            </SectionHeading>
            <p className="truncate text-body-sm text-muted-foreground">{spaceName}</p>
          </div>
          {!market && !selected ? (
            <>
              <Button variant="secondary" onClick={() => navigate(undefined, true)}>
                <Store />
                <Trans>从市场安装</Trans>
              </Button>
              <Button disabled={!ready} onClick={() => setEditor({ kind: "create" })}>
                <Plus />
                <Trans>添加连接</Trans>
              </Button>
            </>
          ) : null}
        </header>
      )}
      {market && serversQuery.isSuccess ? (
        <div hidden={!!selected || !!editing}>
          <McpMarket
            ready={ready}
            servers={servers}
            onOpen={(row) => navigate(row.id)}
            onChoose={(offer) => setEditor({ kind: "create", offer })}
          />
        </div>
      ) : null}
      {serversQuery.isPending ? <Spinner aria-label={t`正在读取 MCP 连接`} /> : null}
      {!editing && selected && server ? (
        <McpDetails
          key={server.id}
          server={server}
          bots={bots}
          assignments={assignments}
          ready={ready}
          spaceId={spaceId}
          stdioEnabled={stdioEnabled}
          spaceCount={spaces.data?.spaces.length ?? 0}
          onEdit={setEditor}
          onRemoved={() => navigate()}
        />
      ) : !editing && selected && serversQuery.isSuccess ? (
        <Notice tone="warning">
          <Trans>当前空间中找不到此连接，请返回列表。</Trans>
        </Notice>
      ) : null}
      {!editing && !selected && !market && serversQuery.data ? (
        <>
          <div className="flex items-center gap-2">
            <Input
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              aria-label={t`搜索 MCP 连接`}
              placeholder={t`搜索服务、账号或 Agent`}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`刷新连接`}
              onClick={reload}
              disabled={serversQuery.isFetching}
            >
              <RefreshCw />
            </Button>
          </div>
          {matches.length ? (
            <SettingsGroup>
              {matches.map((item) => (
                <SettingsListRow
                  key={item.id}
                  onClick={() => navigate(item.id)}
                  label={
                    <span className="block space-y-1 py-1">
                      <span className="block truncate font-medium">{accountName(item)}</span>
                      <span className="block truncate text-body-sm text-muted-foreground">
                        {labels.source(item)}
                        <span className="ms-3">{labels.protocol(item)}</span>
                        <span className="ms-3">{labels.auth(item)}</span>
                      </span>
                      <span className="block truncate text-label text-muted-foreground">
                        {labels.checked(item)}
                        <span className="ms-3">
                          {item.health.toolCount === null
                            ? t`工具数未知`
                            : t`${item.health.toolCount} 个工具`}
                        </span>
                        <span className="ms-3">{assignedNames(item)}</span>
                      </span>
                    </span>
                  }
                >
                  <span className="shrink-0 text-body-sm text-muted-foreground">
                    {labels.state(item)}
                  </span>
                </SettingsListRow>
              ))}
            </SettingsGroup>
          ) : !legacy.length && installs.isSuccess ? (
            <Empty>
              <EmptyDescription>
                {term ? t`没有匹配的连接` : t`当前空间还没有 MCP 连接`}
              </EmptyDescription>
            </Empty>
          ) : null}
          {installs.isError ? (
            <Notice tone="error">
              <Trans>无法读取旧安装记录。</Trans>
              <Button variant="text" onClick={() => void installs.refetch()}>
                <Trans>重试</Trans>
              </Button>
            </Notice>
          ) : legacy.length ? (
            <McpRelink
              installs={legacy}
              bots={bots}
              spaceId={spaceId}
              spaceName={spaceName}
              ready={ready && installs.isSuccess && !installs.isFetching}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

type ServerAction = "enable" | "disable" | "test" | "oauth" | "disconnect" | "remove";

function McpDetails({
  server,
  bots,
  assignments,
  ready,
  spaceId,
  stdioEnabled,
  spaceCount,
  onEdit,
  onRemoved,
}: {
  server: McpServer;
  bots: ListedBot[];
  assignments: BotMcpServer[];
  ready: boolean;
  spaceId: string;
  stdioEnabled: boolean;
  spaceCount: number;
  onEdit: (target: McpEditorTarget) => void;
  onRemoved: () => void;
}) {
  const { t } = useLingui();
  const labels = useServerLabels();
  const { stale, refresh } = useMcpChanges();
  const [confirm, setConfirm] = useState<"disconnect" | "remove" | null>(null);
  const manageable = server.manageable !== false;
  const supported = server.transport !== "stdio" || stdioEnabled;
  const { id } = server;
  const action = useSave({
    save: async (intent: ServerAction, rpc) => {
      if (!manageable) throw new Error(t`没有管理权限`);
      switch (intent) {
        case "enable":
        case "disable": {
          const draft = mcpServerDraftFor(server, serverAccess(server, assignments), false);
          const config = mcpServerConfig(draft, server);
          await rpc.mcp.servers.update({
            id,
            expectedRevision: server.revision,
            config: {
              ...config,
              slug: server.slug,
              description: server.description,
              enabled: intent === "enable",
            },
          });
          return;
        }
        case "test": {
          const result = await rpc.mcp.servers.test({ id });
          if (
            result.revision === server.revision &&
            result.health.checkedAt !== server.health.checkedAt
          )
            return result.health.status;
          return "outdated";
        }
        case "oauth":
          return connectMcpOauth(id, spaceId);
        case "disconnect":
          await desktopBridge()?.mcpBrowser?.clear(id);
          await rpc.mcp.oauth.disconnect({ serverId: id });
          return;
        case "remove":
          await rpc.mcp.servers.remove({ id });
          await desktopBridge()
            ?.mcpBrowser?.clear(id)
            .catch(() => toast.error(t`连接已移除，请手动清除浏览器登录状态。`));
          return;
      }
    },
    stale,
    failed: t`无法完成连接操作`,
    onFailed: refresh,
    onSaved: (status, intent) => {
      setConfirm(null);
      if (intent === "remove") onRemoved();
      if (status === "unknown") toast.info(t`检测尚未完成，请核对授权状态。`);
      if (status === "outdated") toast.info(t`未取得新的检测结果，请重新测试。`);
      if (status === "ok") toast.success(t`连接检测通过`);
      if (status === "error") toast.error(t`连接检测失败，请查看诊断。`);
      if (status === "authorization_not_requested") toast.info(t`此服务未要求浏览器授权。`);
      if (status === "cancelled") toast.info(t`授权已取消，可稍后继续。`);
    },
  });
  const grant = useToolGrant(server);
  const busy = action.pending || !ready;
  const canCheck = manageable && supported && !busy && server.health.status !== "installing";
  const canList =
    manageable &&
    supported &&
    server.enabled &&
    server.health.status === "ok" &&
    mcpServerConnection(server) === "connected";
  const access = { server, bots, assignments, ready: !busy };
  const testButton =
    manageable && supported ? (
      <Button variant="secondary" disabled={!canCheck} onClick={() => action.run("test")}>
        <Trans>测试连接</Trans>
      </Button>
    ) : null;
  return (
    <Tabs defaultValue="connection" className="min-w-0 gap-5">
      <TabsList className="max-w-full flex-wrap">
        <TabsTrigger value="connection">
          <Trans>连接</Trans>
        </TabsTrigger>
        <TabsTrigger value="users">
          <Trans>使用者</Trans>
        </TabsTrigger>
        {manageable ? (
          <TabsTrigger value="tools">
            <Trans>工具权限</Trans>
          </TabsTrigger>
        ) : null}
        <TabsTrigger value="health">
          <Trans>诊断</Trans>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="connection" className="space-y-4">
        {!supported ? (
          <Notice tone="warning">
            <Trans>此部署或当前身份不支持本机 STDIO 服务。</Trans>
          </Notice>
        ) : null}
        <SettingsGroup>
          {manageable && supported ? (
            <SettingsSwitchRow
              label={t`启用连接`}
              description={labels.state(server)}
              checked={server.enabled}
              disabled={busy}
              onCheckedChange={(enabled) => action.run(enabled ? "enable" : "disable")}
            />
          ) : (
            <SettingsRow label={t`连接状态`} description={labels.state(server)} />
          )}
          <SettingsRow
            label={labels.source(server)}
            description={labels.protocol(server)}
            control={testButton}
          >
            {manageable && !server.installId && !server.organization && !server.accountOfId ? (
              <AvailabilityControl
                kind="mcpServer"
                id={id}
                availability={server.availability}
                onChanged={refresh}
              />
            ) : null}
          </SettingsRow>
          <SettingsRow
            label={t`身份认证`}
            description={labels.auth(server)}
            control={
              manageable && supported && (server.transport !== "stdio" || server.oauthClientId) ? (
                server.oauthStatus === "connected" ? (
                  <Button
                    variant="destructive-secondary"
                    disabled={busy}
                    onClick={() => setConfirm("disconnect")}
                  >
                    <Unplug />
                    <Trans>断开授权</Trans>
                  </Button>
                ) : (
                  <Button variant="secondary" disabled={busy} onClick={() => action.run("oauth")}>
                    {server.oauthStatus === "reconnect" ? t`重新授权` : t`OAuth 授权`}
                  </Button>
                )
              ) : null
            }
          />
        </SettingsGroup>
        {manageable ? (
          <FormActions
            destructive={
              <Button
                variant="destructive-secondary"
                disabled={busy}
                onClick={() => setConfirm("remove")}
              >
                <Trash2 />
                <Trans>移除连接</Trans>
              </Button>
            }
          >
            {mcpServerTakesAccounts(server, spaceId) ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => onEdit({ kind: "account", server })}
              >
                <Trans>添加账号</Trans>
              </Button>
            ) : null}
            {supported ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => onEdit({ kind: "edit", server })}
              >
                <Trans>编辑</Trans>
              </Button>
            ) : null}
          </FormActions>
        ) : null}
        {confirm ? (
          <ConfirmDialog
            busy={action.pending}
            onCancel={() => setConfirm(null)}
            onConfirm={() => action.run(confirm)}
            title={
              confirm === "disconnect" ? t`断开 ${server.name} 的授权？` : t`移除 ${server.name}？`
            }
            description={
              server.organization || reachesOtherSpaces(server.availability, spaceCount)
                ? t`此次操作会影响所有正在使用该连接的空间。`
                : t`已绑定的 Agent 将无法继续使用此连接。`
            }
            confirmDisabled={!ready || !manageable}
            confirmLabel={confirm === "disconnect" ? t`断开授权` : t`移除`}
          />
        ) : null}
      </TabsContent>
      <TabsContent value="users">
        <McpUsers {...access} />
      </TabsContent>
      {manageable ? (
        <TabsContent value="tools">
          {canList ? (
            <McpPermissions {...access} grant={grant} />
          ) : (
            <Notice tone="warning">
              <Trans>请先启用连接、完成认证并通过连接检测。</Trans>
            </Notice>
          )}
        </TabsContent>
      ) : null}
      <TabsContent value="health">
        <SettingsGroup>
          <SettingsRow
            label={t`最近检测`}
            description={labels.checked(server)}
            control={testButton}
          >
            <McpServerHealthLine
              health={server.health}
              checking={action.pending && action.input === "test"}
            />
          </SettingsRow>
          {server.health.status === "ok" && server.health.toolCount !== null ? (
            <SettingsRow label={t`发现的工具`} control={server.health.toolCount.toString()} />
          ) : null}
        </SettingsGroup>
      </TabsContent>
    </Tabs>
  );
}
