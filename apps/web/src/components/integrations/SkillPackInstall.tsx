import { Trans, useLingui } from "@lingui/react/macro";
import type { PluginPreview, RpcInput } from "@rakazo/contracts";
import { Button, Checkbox, Field, FieldLabel, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useQueryUserId, useSave, useSpaceQueries } from "../../lib/query/query";
import { SpaceRpcProvider, useBoundSpaceId } from "../../lib/query/space-rpc";
import { errorCode } from "../../lib/query/user-error";
import { ConfirmDialog } from "../ConfirmDialog";
import { Notice } from "../Notice";

type Command = RpcInput<"capabilities/installSkills">;
type Space = { id: string; name: string };
type Props = {
  preview: PluginPreview;

  suggestedAgent?: string;
  onChanged: () => Promise<unknown>;
};

export function SkillPackInstall({ spaces, ...props }: Props & { spaces: Space[] }) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const queries = useSpaceQueries();
  // The quick-entry dialog can use the server's default space before a space is selected.
  const needsIdentity = !user || !bound;
  const me = useQuery({
    ...queries.me.queryOptions(),
    enabled: needsIdentity,
    retry: false,
    refetchOnMount: "always",
  });
  if (needsIdentity && (me.isPending || me.isFetching)) return <Spinner />;
  const userId = user ?? me.data?.userId;
  const spaceId = bound ?? me.data?.spaceId;
  const space = spaces.find((item) => item.id === spaceId);
  if (
    !userId ||
    !space ||
    (needsIdentity &&
      (me.isError || me.isPaused || me.data?.spaceId !== space.id || me.data.userId !== userId))
  ) {
    return (
      <Notice tone="warning">
        <Trans>无法核实当前账号或目标空间，请重新打开技能市场。</Trans>
      </Notice>
    );
  }
  return (
    <SpaceRpcProvider spaceId={space.id} key={JSON.stringify([userId, space.id])}>
      <SkillRecipients {...props} space={space} userId={userId} />
    </SpaceRpcProvider>
  );
}

function SkillRecipients({
  space,
  userId,
  preview,
  suggestedAgent,
  onChanged,
}: Props & { space: Space; userId: string }) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const roster = useQuery({
    ...queries.bots.list.queryOptions(),
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const agents = (roster.data ?? []).filter(
    (bot) => bot.spaceId === space.id && bot.ownerId === userId && !bot.archivedAt,
  );
  const suggested = agents.find((bot) => bot.id === suggestedAgent);
  const [choice, setChoice] = useState<string[]>();
  const selected = choice ?? (suggested ? [suggested.id] : []);
  const recipients = agents.filter((bot) => selected.includes(bot.id));
  const invalid = recipients.length !== selected.length;
  const [review, setReview] = useState<Command>();
  const [done, setDone] = useState(false);
  const install = useSave({
    save: (input: Command, rpc) => rpc.capabilities.installSkills(input),
    onSaved: () => {
      setReview(undefined);
      setDone(true);
      return onChanged();
    },
    onFailed: (error) => {
      setReview(undefined);
      if (errorCode(error) === "FORBIDDEN") void roster.refetch();
    },
  });
  const loading = roster.isPending || roster.isFetching || roster.isPaused;
  const busy = loading || install.pending;
  const blocked =
    busy || roster.isError || invalid || !preview.pinnedSource || selected.length > 1000;
  const botIds = [...selected].sort();
  const last = install.input;
  const retry = last && install.error && JSON.stringify(last.botIds) === JSON.stringify(botIds);
  function prepare() {
    if (blocked || !preview.pinnedSource) return;
    setReview(
      retry
        ? last
        : {
            name: preview.name,
            source: preview.pinnedSource,
            pluginDigest: preview.digest,
            botIds,
            requestId: crypto.randomUUID(),
          },
    );
  }
  if (done)
    return (
      <Notice tone="success">
        <Trans>技能包已安装，请在技能列表中查看授权。</Trans>
      </Notice>
    );
  if (roster.isError || (roster.isSuccess && !roster.data))
    return (
      <Notice tone="error">
        <Trans>无法读取当前空间的 Agent。</Trans>
        <Button variant="text" onClick={() => void roster.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  if (loading && !install.pending) return <Spinner aria-label={t`正在核对 Agent`} />;
  return (
    <section className="space-y-3 wrap-anywhere" data-testid="skill-pack-install">
      <SectionHeading variant="title">
        <Trans>选择可使用技能的 Agent</Trans>
      </SectionHeading>
      <p className="text-body-sm text-muted-foreground">
        <Trans>
          仅为你安装到「{space.name}」。所选 Agent 可使用包内全部技能，不会连接 MCP 服务。
        </Trans>
      </p>
      {suggestedAgent && !suggested ? (
        <Notice tone="warning">
          <Trans>原目标 Agent 不可用，请重新核对授权对象。</Trans>
        </Notice>
      ) : null}
      {agents.length ? (
        <div className="max-h-56 space-y-3 overflow-y-auto rounded-xl border border-border p-3">
          {agents.map((bot, index) => (
            <Field key={bot.id} orientation="horizontal">
              <Checkbox
                id={id + index}
                checked={selected.includes(bot.id)}
                disabled={busy}
                onCheckedChange={(checked) => {
                  setChoice(
                    checked ? [...selected, bot.id] : selected.filter((value) => value !== bot.id),
                  );
                  setReview(undefined);
                }}
              />
              <FieldLabel htmlFor={id + index}>{bot.name}</FieldLabel>
            </Field>
          ))}
        </div>
      ) : null}
      {invalid ? (
        <Notice tone="warning">
          <Trans>已选 Agent 已不可用，请清空后重新选择。</Trans>
          <Button variant="text" disabled={busy} onClick={() => setChoice([])}>
            <Trans>清空选择</Trans>
          </Button>
        </Notice>
      ) : selected.length > 1000 ? (
        <Notice tone="warning">
          <Trans>一次最多选择 1000 个 Agent。</Trans>
        </Notice>
      ) : !selected.length ? (
        <Notice tone="warning">
          <Trans>未选择 Agent。安装后无人获权，可稍后在技能配置中授权。</Trans>
        </Notice>
      ) : null}
      {install.error && errorCode(install.error) === "FORBIDDEN" ? (
        <Notice tone="error">
          <Trans>没有安装权限或所选 Agent 已不可用，请重新核对。</Trans>
        </Notice>
      ) : retry ? (
        <Notice tone="error">
          {errorCode(install.error) === "CONFLICT"
            ? t`安装状态或预览已变化，请返回并重新核对。`
            : t`未能确认安装结果，请核对授权后重试。`}
        </Notice>
      ) : null}
      <div className="flex justify-end">
        <Button type="button" disabled={blocked} onClick={prepare}>
          {install.pending ? t`正在安装…` : retry ? t`重试安装` : t`Add`}
        </Button>
      </div>
      {review && !invalid && JSON.stringify(review.botIds) === JSON.stringify(botIds) ? (
        <ConfirmDialog
          title={t`确认安装「${preview.name}」？`}
          description={t`仅安装到你的「${space.name}」，共 ${preview.skills.length} 项技能。`}
          confirmLabel={t`确认安装`}
          variant="default"
          busy={install.pending}
          confirmDisabled={blocked}
          onCancel={() => setReview(undefined)}
          onConfirm={() => {
            if (!blocked) install.run(review);
          }}
        >
          <p className="max-h-48 overflow-auto wrap-anywhere text-body-sm">
            {recipients.length
              ? t`仅授权给：${recipients.map((bot) => bot.name).join("、")}`
              : t`不授权给任何 Agent。安装后无人获权。`}
          </p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
