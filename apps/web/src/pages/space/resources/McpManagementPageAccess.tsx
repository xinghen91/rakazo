import { Trans, useLingui } from "@lingui/react/macro";
import type { BotMcpServer, ListedBot, McpServer } from "@rakazo/contracts";
import { mcpServerConnection } from "@rakazo/contracts";
import type { AppPermissionTool, McpServerAccess } from "@rakazo/core";
import { appToolLabel, ClientError, sameMcpServerAccess } from "@rakazo/core";
import {
  Button,
  Checkbox,
  Disclosure,
  Empty,
  EmptyDescription,
  Field,
  FieldLabel,
  FormActions,
  OptionSelect,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { AgentAccessControl } from "../../../components/integrations/agent-access";
import { Notice } from "../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorCode } from "../../../lib/query/user-error";
import { ToolPermissions } from "../../plugins/tool-permissions";

export function serverAccess(server: McpServer, assignments: BotMcpServer[]): McpServerAccess {
  return {
    allBots: server.allBots === true,
    botIds: assignments.filter((row) => row.serverId === server.id).map((row) => row.botId),
  };
}

export async function accessUnchanged(
  rpc: RpcClient,
  server: McpServer,
  original: McpServerAccess,
) {
  const [servers, assignments] = await Promise.all([
    rpc.mcp.servers.list(),
    rpc.mcp.assignments.all(),
  ]);
  const current = servers.find((row) => row.id === server.id);
  return (
    current &&
    current.manageable !== false &&
    !current.organization &&
    current.revision === server.revision &&
    sameMcpServerAccess(original, serverAccess(current, assignments))
  );
}

export function useMcpChanges() {
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const stale = [queries.mcp.servers.list.key(), queries.mcp.assignments.key()];
  const refresh = () =>
    Promise.all(stale.map((queryKey) => client.invalidateQueries({ queryKey })));
  return { stale, refresh };
}

type AccessProps = {
  server: McpServer;
  bots: ListedBot[];
  assignments: BotMcpServer[];
  ready: boolean;
};

export function McpUsers({ server, bots, assignments, ready }: AccessProps) {
  const { t } = useLingui();
  const { stale, refresh } = useMcpChanges();
  const access = serverAccess(server, assignments);
  const change = useSave({
    save: async (next: McpServerAccess, rpc) => {
      if (!ready || !(await accessUnchanged(rpc, server, access))) {
        throw new Error(t`分配已更改，请刷新后重新选择。`);
      }
      return rpc.mcp.servers.agents({ id: server.id, ...next });
    },
    stale,
    failed: t`无法更新 Agent 授权`,
    onFailed: refresh,
  });
  if (!ready)
    return (
      <Notice tone="warning">
        <Trans>授权待核对</Trans>
      </Notice>
    );
  const assigned = bots.filter((bot) => access.allBots || access.botIds.includes(bot.id));
  return (
    <SettingsGroup>
      <SettingsRow
        label={server.organization ? t`组织共享` : t`可用 Agent`}
        description={
          server.organization
            ? t`由组织统一管理`
            : access.allBots
              ? t`包括以后新增的 Agent`
              : undefined
        }
        control={
          server.manageable !== false && !server.organization ? (
            <AgentAccessControl
              bots={bots}
              access={access}
              withOneBot
              disabled={change.pending}
              onChange={change.run}
            />
          ) : undefined
        }
      />
      {assigned.map((bot) => {
        const entry = assignments.find((row) => row.botId === bot.id && row.serverId === server.id);
        return (
          <SettingsRow
            key={bot.id}
            label={bot.name}
            control={
              <span className="text-body-sm text-muted-foreground">
                {entry && !entry.allowAllTools
                  ? t`指定工具 ${entry.allowedTools.length} 项`
                  : t`全部工具`}
              </span>
            }
          />
        );
      })}
      {!assigned.length ? <SettingsRow label={t`尚未分配 Agent`} /> : null}
    </SettingsGroup>
  );
}

function sameAssignments(before: BotMcpServer[], after: BotMcpServer[]) {
  return (
    before.length === after.length &&
    before.every((previous) =>
      after.some(
        (row) =>
          row.id === previous.id &&
          row.botId === previous.botId &&
          row.createdAt === previous.createdAt &&
          row.updatedAt === previous.updatedAt &&
          row.serverId === previous.serverId &&
          row.allowAllTools === previous.allowAllTools &&
          JSON.stringify(row.allowedTools) === JSON.stringify(previous.allowedTools),
      ),
    )
  );
}

type ToolGrant = Parameters<RpcClient["mcp"]["assignments"]["replace"]>[0] & {
  expectedAssignments: BotMcpServer[];
};

// Keep an in-flight write and its conflict guard alive across roster refetches and tab changes.
export function useToolGrant(server: McpServer) {
  const { t } = useLingui();
  const { stale } = useMcpChanges();
  const client = useQueryClient();
  const save = useSave({
    save: async (input: ToolGrant, rpc) => {
      const { botId, expectedAssignments: before } = input;
      const original = before.find((row) => row.serverId === server.id);
      const [current, servers] = await Promise.all([
        rpc.mcp.assignments.list({ botId }),
        rpc.mcp.servers.list(),
      ]);
      const live = servers.find((row) => row.id === server.id);
      if (
        !live ||
        mcpServerConnection(live) !== "connected" ||
        live.health.status !== "ok" ||
        live.health.checkedAt !== server.health.checkedAt ||
        live.manageable === false ||
        live.organization ||
        live.revision !== server.revision ||
        live.allBots !== server.allBots ||
        (!live.allBots && !original) ||
        !sameAssignments(before, current)
      ) {
        throw new ClientError("CONFLICT", t`授权已变化，请重新核对。`);
      }
      // The fresh read can reject a stale edit, but must never replace the reviewed snapshot.
      return rpc.mcp.assignments.replace(input);
    },
    stale,
    onSaved: () => toast.success(t`已保存工具范围`),
  });
  const conflict = errorCode(save.error) === "CONFLICT";
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  async function reload() {
    if (refreshing || !conflict) return;
    setRefreshing(true);
    setFailed(false);
    try {
      await Promise.all(
        stale.map((queryKey) => client.invalidateQueries({ queryKey }, { throwOnError: true })),
      );
      save.reset();
    } catch {
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  }
  return { save, conflict, reload, refreshing, failed };
}

function AgentToolList({
  server,
  assignments,
  ready,
  bot,
  tools,
  grant,
}: Omit<AccessProps, "bots"> & {
  bot: ListedBot;
  tools: AppPermissionTool[];
  grant: ReturnType<typeof useToolGrant>;
}) {
  const [before] = useState(() => assignments.filter((row) => row.botId === bot.id));
  const original = before.find((row) => row.serverId === server.id);
  const [all, setAll] = useState(original?.allowAllTools ?? true);
  const [names, setNames] = useState(() => new Set(original?.allowedTools ?? []));
  const disabled = !ready || grant.save.pending || grant.conflict;
  function submit() {
    if (disabled) return;
    const other = before
      .filter((row) => row.serverId !== server.id)
      .map(({ serverId, allowAllTools, allowedTools }) => ({
        serverId,
        allowAllTools,
        allowedTools,
      }));
    grant.save.run({
      botId: bot.id,
      expectedAssignments: before,
      assignments: [
        ...other,
        {
          serverId: server.id,
          allowAllTools: all,
          allowedTools: all
            ? []
            : tools.filter((tool) => names.has(tool.name)).map((tool) => tool.name),
        },
      ],
    });
  }
  return (
    <div className="space-y-3">
      <Field orientation="horizontal">
        <FieldLabel>
          <Checkbox
            checked={all}
            disabled={disabled}
            onCheckedChange={(checked) => setAll(checked === true)}
          />
          <Trans>允许全部工具，包括新增工具</Trans>
        </FieldLabel>
      </Field>
      {!all
        ? tools.map((tool) => (
            <Field key={tool.name} orientation="horizontal">
              <FieldLabel className="min-w-0 wrap-anywhere">
                <Checkbox
                  checked={names.has(tool.name)}
                  disabled={disabled}
                  onCheckedChange={(checked) => {
                    const selected = new Set(names);
                    if (checked) selected.add(tool.name);
                    else selected.delete(tool.name);
                    setNames(selected);
                  }}
                />
                {appToolLabel(tool.name, server.slug)}
              </FieldLabel>
            </Field>
          ))
        : null}
      <FormActions>
        <Button size="sm" disabled={disabled} onClick={submit}>
          <Trans>保存工具范围</Trans>
        </Button>
      </FormActions>
    </div>
  );
}

export function McpPermissions(props: AccessProps & { grant: ReturnType<typeof useToolGrant> }) {
  const { server, bots, assignments, ready, grant } = props;
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [selected, setSelected] = useState<string | null>(null);
  const options = queries.mcp.servers.tools.queryOptions({ input: { id: server.id } });
  const tools = useQuery({
    ...options,
    queryKey: [...options.queryKey, server.revision, server.health.checkedAt],
    retry: false,
    staleTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const access = serverAccess(server, assignments);
  const assigned = bots.filter((bot) => access.allBots || access.botIds.includes(bot.id));
  const bot =
    assigned.find((item) => item.id === selected) ?? (selected === null ? assigned[0] : undefined);
  const toolList = tools.data;
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          variant="secondary"
          size="sm"
          disabled={tools.isFetching}
          onClick={() => void tools.refetch()}
        >
          <RefreshCw />
          <Trans>刷新工具</Trans>
        </Button>
      </div>
      {grant.conflict ? (
        <Notice tone="warning">
          <Trans>授权已变化，本次修改未保存。请刷新授权，重新核对 Agent 和工具范围后再保存。</Trans>
          {grant.failed ? <Trans>刷新失败，请重试。</Trans> : null}
          <Button
            variant="text"
            disabled={grant.refreshing}
            onClick={() => {
              // If access was revoked, never switch the edit to another Agent by default.
              setSelected(grant.save.input?.botId ?? null);
              void grant.reload();
            }}
          >
            <Trans>刷新授权</Trans>
          </Button>
        </Notice>
      ) : grant.save.error ? (
        <Notice tone="error">
          <Trans>无法保存工具范围，请重试。</Trans>
        </Notice>
      ) : null}
      {tools.isError ? (
        <Notice tone="error">
          <Trans>无法获取工具，请检查连接和授权后重试。</Trans>
        </Notice>
      ) : tools.isFetching || !toolList ? (
        <Spinner aria-label={t`正在读取工具`} />
      ) : !toolList.length ? (
        <Empty>
          <EmptyDescription>
            <Trans>没有可配置的工具</Trans>
          </EmptyDescription>
        </Empty>
      ) : (
        <>
          {!grant.conflict && !server.organization && assigned.length > 0 && ready ? (
            <Disclosure summary={t`按 Agent 限制工具`}>
              <div className="space-y-4 pt-3">
                <OptionSelect
                  aria-label={t`选择 Agent`}
                  value={bot?.id ?? null}
                  options={assigned.map((item) => ({ value: item.id, label: item.name }))}
                  disabled={grant.save.pending}
                  onValueChange={setSelected}
                />
                {bot ? (
                  <AgentToolList
                    key={JSON.stringify([
                      bot.id,
                      server.revision,
                      assignments.filter((row) => row.botId === bot.id),
                    ])}
                    {...props}
                    bot={bot}
                    tools={toolList}
                  />
                ) : null}
              </div>
            </Disclosure>
          ) : null}
          <SettingsGroup title={t`工具审批`}>
            <div className="px-4 py-2">
              <ToolPermissions tools={toolList} slug={server.slug} compact />
            </div>
          </SettingsGroup>
        </>
      )}
    </div>
  );
}
