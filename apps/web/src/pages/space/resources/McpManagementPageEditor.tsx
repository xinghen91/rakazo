import { useLingui } from "@lingui/react/macro";
import type { BotMcpServer, ListedBot, McpServer } from "@rakazo/contracts";
import { MCP_OAUTH_CLIENT_REQUIRED } from "@rakazo/contracts";
import {
  connectionSharingOrganization,
  mcpServerAccountInput,
  organizationOfSpace,
  sameMcpServerAccess,
} from "@rakazo/core";
import { toast } from "@rakazo/ui-web";
import { useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave } from "../../../lib/query/query";
import { useOrganizations } from "../../../lib/spaces/organizations";
import { McpServerAccountForm } from "../../integrations/McpServerAccountForm";
import type { McpServerDraft } from "../../integrations/McpServerForm";
import {
  emptyMcpServerDraft,
  McpServerForm,
  mcpServerConfig,
  mcpServerDraftFor,
} from "../../integrations/McpServerForm";
import { accessUnchanged, serverAccess, useMcpChanges } from "./McpManagementPageAccess";
import type { McpOffer } from "./McpManagementPageMarket";

export type McpEditorTarget =
  | { kind: "create"; offer?: McpOffer }
  | { kind: "edit" | "account"; server: McpServer };

export function McpEditor({
  target,
  spaceId,
  spaceName,
  bots,
  assignments,
  stdioEnabled,
  onSaved,
  onBack,
}: {
  target: McpEditorTarget;
  spaceId: string;
  spaceName: string;
  bots: ListedBot[];
  assignments: BotMcpServer[];
  stdioEnabled: boolean;
  onSaved: (id: string) => void;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const { stale, refresh } = useMcpChanges();
  const { organizations } = useOrganizations();
  const organizationName = connectionSharingOrganization(
    organizationOfSpace(organizations, spaceId),
  );
  const oauthClientIdInput = useRef<HTMLInputElement>(null);
  const editing = target.kind === "edit" ? target.server : null;
  const account = target.kind === "account" ? target.server : null;
  const offer = target.kind === "create" ? target.offer : undefined;
  const [access] = useState(() =>
    editing ? serverAccess(editing, assignments) : { allBots: false, botIds: [] },
  );
  const [draft, setDraft] = useState<McpServerDraft>(() => {
    if (editing)
      return mcpServerDraftFor(editing, access, editing.health.code === MCP_OAUTH_CLIENT_REQUIRED);
    const initial = emptyMcpServerDraft(account?.transport ?? "streamable_http");
    return {
      ...initial,
      access,
      name: offer?.name ?? "",
      endpoint: offer?.endpoint ?? "",
      headerName: account?.headerKeys[0] ?? offer?.headerName ?? initial.headerName,
      advancedOpen: offer?.auth === "header" || offer?.auth === "bearer",
    };
  });
  const save = useSave({
    save: async (_, rpc) => {
      const servers = rpc.mcp.servers;
      if (account) {
        const row = await servers.addAccount(mcpServerAccountInput(account.id, draft, account));
        return { id: row.id };
      }
      const config = mcpServerConfig(draft, editing);
      if (
        !config.name ||
        (config.transport === "stdio"
          ? !config.command.trim() || !stdioEnabled || offer
          : !config.endpoint)
      ) {
        throw new Error(t`请检查服务名称和连接方式。`);
      }
      if (
        config.transport === "stdio" &&
        draft.oauthClientId.trim() &&
        !draft.oauthAuthorizationServer.trim()
      ) {
        throw new Error(t`请填写 OAuth 授权服务器。`);
      }
      if (editing) {
        const update = {
          id: editing.id,
          expectedRevision: editing.revision,
          config: {
            ...config,
            slug: editing.slug,
            description: editing.description,
            enabled: editing.enabled,
          },
        };
        if (sameMcpServerAccess(draft.access, access)) {
          await servers.update(update);
        } else {
          if (!(await accessUnchanged(rpc, editing, access)))
            throw new Error(t`分配已变化，请重新打开配置。`);
          await servers.save({ ...update, access: draft.access });
        }
        return { id: editing.id };
      }
      const disabled = { ...config, enabled: false };
      if (draft.organization && organizationName) {
        const created = await servers.createForOrganization(disabled);
        return { id: created.id };
      }
      const created = await servers.createForBots({
        config: disabled,
        botIds: draft.access.allBots ? [] : draft.access.botIds,
      });
      try {
        await rpc.availability.set({
          kind: "mcpServer",
          id: created.id,
          allSpaces: false,
          spaceIds: [spaceId],
        });
        if (draft.access.allBots)
          await servers.agents({ id: created.id, allBots: true, botIds: [] });
      } catch {
        return { id: created.id, incomplete: true };
      }
      return { id: created.id };
    },
    stale,
    failed: t`无法保存 MCP 连接`,
    onFailed: refresh,
    onSaved: (result) => {
      if (result.incomplete) toast.error(t`连接已保存并停用，请核对可用空间和 Agent 授权。`);
      onSaved(result.id);
    },
  });
  const actions = { draft, setDraft, saving: save.pending, onBack, onSave: () => save.run() };
  if (account) return <McpServerAccountForm server={account} {...actions} />;
  return (
    <div className="space-y-4">
      {!editing ? (
        <p className="text-body-sm text-muted-foreground">
          {draft.organization ? organizationName : spaceName}
          <span className="ms-2">{t`新连接默认停用`}</span>
        </p>
      ) : null}
      {offer?.auth === "oauth" ? (
        <Notice tone="warning">{t`保存后在连接详情中完成 OAuth 授权。`}</Notice>
      ) : null}
      <McpServerForm
        {...actions}
        editing={editing}
        canGoBack
        stdioEnabled={stdioEnabled && !offer}
        bots={bots}
        assignmentsReady={!save.pending}
        organizationName={organizationName}
        oauthClientIdInput={oauthClientIdInput}
      />
    </div>
  );
}
