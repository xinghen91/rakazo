import { Trans, useLingui } from "@lingui/react/macro";
import type {
  CapabilityInstall,
  ListedBot,
  McpServer,
  RpcInput,
  RpcOutput,
} from "@rakazo/contracts";
import { McpRelinkConfirmation, McpRelinkSelection } from "@rakazo/contracts";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorCode } from "../../../lib/query/user-error";
import { useMcpChanges } from "./McpManagementPageAccess";

type Preview = RpcOutput<"capabilities/previewMcpRelink">;
type Selection = RpcInput<"capabilities/previewMcpRelink">;
type Confirmation = RpcInput<"capabilities/confirmMcpRelink">;

export function legacyMcpInstalls(
  installs: CapabilityInstall[],
  servers: McpServer[],
  spaceId: string,
  term: string,
) {
  const mapped = new Set(servers.map((server) => server.installId));
  const search = term.trim().toLowerCase();
  return installs.filter((row) => {
    // Availability starts with the original space, even for account-wide installs.
    if (
      row.kind !== "mcp" ||
      row.organization ||
      row.manageable === false ||
      row.availability?.spaceIds[0] !== spaceId ||
      mapped.has(row.id) ||
      "mcpRelink" in row.config ||
      "requestHash" in row.config
    )
      return false;
    const host = URL.parse(row.source)?.hostname ?? "";
    return [row.name, host].some((value) => value.toLowerCase().includes(search));
  });
}

type Props = {
  installs: CapabilityInstall[];
  bots: ListedBot[];
  spaceId: string;
  spaceName: string;
  ready: boolean;
};

function useRecordLabel() {
  const { t, i18n } = useLingui();
  return (row: CapabilityInstall) => {
    const url = URL.parse(row.source);
    const origin = url?.protocol === "https:" ? url.origin : t`来源待核对`;
    const time = new Date(row.createdAt).toLocaleString(i18n.locale || "zh-CN");
    return (
      <span className="flex flex-wrap gap-x-3 wrap-anywhere">
        <span>{origin}</span>
        <span>
          <Trans>安装时间</Trans> {time}
        </span>
      </span>
    );
  };
}

export function McpRelink({ installs, ...props }: Props) {
  const { t } = useLingui();
  const label = useRecordLabel();
  const [selected, setSelected] = useState<string | null>(null);
  const row = installs.find((item) => item.id === selected);
  const bots = props.bots.filter(
    (bot) => bot.conversationMode !== "private" || bot.canChangeConversationMode,
  );
  return (
    <>
      <SettingsGroup title={t`待关联的旧安装`}>
        {installs.map((item) => (
          <SettingsRow
            key={item.id}
            label={item.name}
            description={label(item)}
            control={
              <Button
                variant="secondary"
                size="sm"
                disabled={!props.ready}
                onClick={() => setSelected(item.id)}
              >
                <Trans>补关联</Trans>
              </Button>
            }
          />
        ))}
      </SettingsGroup>
      {row ? (
        <RelinkDialog
          {...props}
          key={JSON.stringify([
            row.id,
            row.digest,
            row.createdAt,
            URL.parse(row.source)?.origin,
            row.name,
            row.secretConfigured,
            bots.map(({ id, name }) => [id, name]),
          ])}
          row={row}
          bots={bots}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

function matchesPreview(
  preview: Preview,
  selection: Selection,
  row: CapabilityInstall,
  spaceId: string,
  bots: ListedBot[],
) {
  if (
    preview.spaceId !== spaceId ||
    preview.installId !== row.id ||
    preview.name !== row.name ||
    preview.origin !== URL.parse(row.source)?.origin ||
    (preview.auth !== "none") !== row.secretConfigured ||
    preview.installedAt !== row.createdAt ||
    preview.assignments.length !== selection.assignments.length ||
    !McpRelinkConfirmation.safeParse({
      ...selection,
      confirmed: true,
      previewDigest: preview.previewDigest,
    }).success
  )
    return false;
  return selection.assignments.every(({ botId, allowedTools }) => {
    const grant = preview.assignments.find((item) => item.botId === botId);
    return (
      grant &&
      grant.botName === bots.find((bot) => bot.id === botId)?.name &&
      grant.allowedTools.length === allowedTools.length &&
      allowedTools.every((name) => grant.allowedTools.includes(name))
    );
  });
}

function RelinkDialog({
  row,
  bots,
  spaceId,
  spaceName,
  ready,
  onClose,
}: Omit<Props, "installs"> & {
  row: CapabilityInstall;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const label = useRecordLabel();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const { refresh } = useMcpChanges();
  const [draft, setDraft] = useState(new Map<string, string>());
  const [review, setReview] = useState<{ preview: Preview; selection: Selection } | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [issue, setIssue] = useState("");
  function change(botId: string, value: string | null) {
    const next = new Map(draft);
    if (value === null) next.delete(botId);
    else next.set(botId, value);
    setDraft(next);
    setIssue("");
  }
  function edit() {
    setReview(null);
    setAccepted(false);
  }
  function failed(error: Error) {
    edit();
    switch (errorCode(error)) {
      case "MCP_RELINK_SOURCE":
        return setIssue(t`无法核实原安装来源，请从可信地址重新安装。`);
      case "MCP_RELINK_CREDENTIAL":
        return setIssue(t`原凭据不可用，请先重新连接原账号。`);
      case "MCP_RELINK_EXISTS":
        return setIssue(t`该安装已关联，请返回连接列表刷新后管理。`);
      case "FORBIDDEN":
      case "UNAUTHORIZED":
      case "SPACE_PAUSED":
        return setIssue(t`无法授权，请核对原安装账号、空间和 Agent 管理权限。`);
      case "MCP_RELINK_STALE":
        return setIssue(t`安装或权限已变化，请重新预览。`);
      default:
        return setIssue(t`无法核实关联结果，请刷新连接列表后重试。`);
    }
  }
  const preview = useSave({
    save: (input: Selection, rpc) => rpc.capabilities.previewMcpRelink(input),
    onSaved: (result, selection) => {
      if (!matchesPreview(result, selection, row, spaceId, bots)) {
        setIssue(t`预览与所选范围不一致，请刷新连接列表后重试。`);
        return;
      }
      setIssue("");
      setReview({ preview: result, selection });
    },
    onFailed: failed,
  });
  const confirm = useSave({
    save: (input: Confirmation, rpc) => rpc.capabilities.confirmMcpRelink(input),
    onFailed: failed,
    onSaved: (result) => {
      onClose();
      // Refresh after closing. A linked record disappears from the directory of pending installs.
      void refresh();
      void client.invalidateQueries({ queryKey: queries.capabilities.list.key() });
      if (result.created) toast.success(t`已关联并启用连接`);
      else toast.info(t`安装已关联，原有权限未更改。`);
    },
    closesScreen: true,
  });
  const pending = preview.pending || confirm.pending;
  const disabled = pending || !ready;
  const assignments = Array.from(draft, ([botId, value]) => ({
    botId,
    allowedTools: value
      .split("\n")
      .map((name) => name.trim())
      .filter(Boolean),
  }));
  const input = McpRelinkSelection.safeParse({ installId: row.id, assignments });
  const methods = { none: t`无需认证`, bearer: t`访问令牌`, header: t`请求头认证` };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent size="md" showCloseButton={!pending}>
        <DialogHeader className="px-6 pt-5 pe-12">
          <DialogTitle>{review ? t`核对授权范围` : t`补关联旧安装`}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {spaceName} / {row.name}
            {review ? <span className="ms-3">{methods[review.preview.auth]}</span> : null}
            {label(row)}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto px-6 py-4">
          {issue ? <Notice tone="error">{issue}</Notice> : null}
          {review ? (
            <>
              <SettingsGroup>
                {review.preview.assignments.map(({ botId, botName, allowedTools }) => (
                  <SettingsRow
                    key={botId}
                    label={botName}
                    description={
                      <span className="block whitespace-pre-wrap wrap-anywhere">
                        {allowedTools.join("\n")}
                      </span>
                    }
                  />
                ))}
              </SettingsGroup>
              <Field orientation="horizontal">
                <FieldLabel>
                  <Checkbox
                    checked={accepted}
                    disabled={disabled}
                    onCheckedChange={(value) => setAccepted(value === true)}
                  />
                  <Trans>仅授权以上 Agent 使用列出的工具</Trans>
                </FieldLabel>
              </Field>
            </>
          ) : bots.length ? (
            <>
              <p className="text-body-sm text-muted-foreground">
                <Trans>
                  选择 Agent，按服务文档填写准确的工具名，每行一个。预览不会连接外部服务。
                </Trans>
              </p>
              {bots.map((bot) => {
                const value = draft.get(bot.id);
                const grant = assignments.find((item) => item.botId === bot.id);
                const invalid =
                  !!value &&
                  !McpRelinkSelection.safeParse({ installId: row.id, assignments: [grant] })
                    .success;
                const name = bot.name;
                return (
                  <Field key={bot.id}>
                    <FieldLabel className="wrap-anywhere">
                      <Checkbox
                        checked={value !== undefined}
                        disabled={disabled}
                        onCheckedChange={(checked) => change(bot.id, checked === true ? "" : null)}
                      />
                      {name}
                    </FieldLabel>
                    {value !== undefined ? (
                      <Textarea
                        aria-label={`${name} ${t`工具名`}`}
                        value={value}
                        aria-invalid={invalid}
                        disabled={disabled}
                        spellCheck={false}
                        autoCapitalize="off"
                        onChange={(event) => change(bot.id, event.target.value)}
                      />
                    ) : null}
                    {invalid ? (
                      <FieldError>
                        <Trans>
                          请填写不重复的工具名，不支持通配符。每个最多 200 个字符，最多 500 个工具。
                        </Trans>
                      </FieldError>
                    ) : null}
                  </Field>
                );
              })}
            </>
          ) : (
            <Notice tone="warning">
              <Trans>当前空间没有可授权的 Agent。</Trans>
            </Notice>
          )}
        </div>
        <DialogFooter className="mx-0 mb-0">
          {review ? (
            <>
              <Button variant="secondary" disabled={pending} onClick={edit}>
                <Trans>返回修改</Trans>
              </Button>
              <Button
                disabled={disabled || !accepted}
                onClick={() =>
                  confirm.run({
                    ...review.selection,
                    confirmed: true,
                    previewDigest: review.preview.previewDigest,
                  })
                }
              >
                <Trans>确认关联并启用</Trans>
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" disabled={pending} onClick={onClose}>
                <Trans>取消</Trans>
              </Button>
              <Button
                disabled={disabled || !input.success}
                onClick={() => {
                  if (input.success) preview.run(input.data);
                }}
              >
                <Trans>预览授权</Trans>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
