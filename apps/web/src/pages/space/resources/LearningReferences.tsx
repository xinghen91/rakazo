import { Trans, useLingui } from "@lingui/react/macro";
import type { ListedBot } from "@rakazo/contracts";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import { Button, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Notice } from "../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";

type Receipt = Awaited<ReturnType<RpcClient["assets"]["references"]>>["items"][number];

type Agent = Pick<ListedBot, "id" | "spaceId" | "ownerId" | "archivedAt">;

export function LearningReferences({ bot }: { bot?: Agent } = {}) {
  const user = useQueryUserId();
  const space = useBoundSpaceId();
  if (!space) return null;
  // Shared agents can be editable without being owned by the viewer.
  if (bot && (!user || !bot.id || bot.ownerId !== user || bot.spaceId !== space || bot.archivedAt))
    return null;
  return <References key={JSON.stringify([user, space, bot?.id])} space={space} botId={bot?.id} />;
}

function References({ space, botId }: { space: string; botId?: string }) {
  const { t } = useLingui();
  const { references } = useSpaceQueries().assets;
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const list = useQuery({
    ...references.queryOptions({
      input: { limit: 12, ...(botId ? { botId } : {}), ...(cursor ? { cursor } : {}) },
    }),
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const [removed, setRemoved] = useState(false);
  const [failedBindingId, setFailedBindingId] = useState<string | null>(null);
  function refresh() {
    if (cursor) setPages([]);
    else void list.refetch();
  }
  const unbind = useSave({
    save: (bindingId: string, rpc) => rpc.assets.unbind({ bindingId, confirmed: true }),
    stale: [references.key()],
    onSaved: () => {
      setFailedBindingId(null);
      setRemoved(true);
      setPages([]);
    },
    onFailed: (_error, bindingId) => {
      setFailedBindingId(bindingId);
      refresh();
    },
  });
  const busy = list.isFetching || unbind.pending;
  const next = list.data?.nextCursor;
  const items = list.data?.items.filter((item) => !botId || item.botId === botId);
  const canRetryFailed = Boolean(
    failedBindingId && !botId && items?.some((item) => item.bindingId === failedBindingId),
  );
  const denied = ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"].includes(String(errorCode(list.error)));
  function navigate(stack: string[]) {
    setRemoved(false);
    setFailedBindingId(null);
    unbind.reset();
    setPages(stack);
  }
  return (
    <SettingsGroup
      title={botId ? t`绑定的知识、经验与记忆` : t`我的引用与订阅`}
      action={
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setRemoved(false);
            setFailedBindingId(null);
            unbind.reset();
            refresh();
          }}
        >
          {list.isError ? t`重新读取` : t`刷新引用`}
        </Button>
      }
    >
      <SettingsRow
        label={t`引用和订阅均固定在所选版本`}
        description={
          botId
            ? t`仅显示此 Agent 的绑定。订阅不会自动升级，解绑请前往市场。`
            : t`订阅不会自动升级，目前不发送更新提醒。已失效或无权查看的内容可能不再列出。`
        }
      />
      {unbind.error ? (
        <Notice tone="error">
          <Trans>未能确认解绑结果，原始公共资产未受影响。请刷新核对或重试。</Trans>{" "}
          <Button
            type="button"
            variant="text"
            disabled={busy}
            onClick={() => {
              setFailedBindingId(null);
              unbind.reset();
              refresh();
            }}
          >
            <Trans>重新核对</Trans>
          </Button>
          {canRetryFailed && failedBindingId ? (
            <>
              {" "}
              <Button
                type="button"
                variant="text"
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  setRemoved(false);
                  unbind.run(failedBindingId);
                }}
              >
                <Trans>重试解绑</Trans>
              </Button>
            </>
          ) : null}
        </Notice>
      ) : null}
      {removed ? (
        <p role="status" className="px-4 py-2 text-body-sm">
          <Trans>已处理解绑请求，仅解除当前引用或订阅，不影响原始公共资产。</Trans>
        </p>
      ) : null}
      {unbind.pending ? (
        <p role="status" className="px-4 py-2 text-body-sm text-muted-foreground">
          <Trans>正在解除当前引用或订阅…</Trans>
        </p>
      ) : null}
      {list.isError ? (
        <Notice tone={denied ? "warning" : "error"}>
          {denied
            ? t`当前空间的引用记录不可用，请核对访问权限。`
            : t`未能读取引用记录，请从首页重新读取。`}
        </Notice>
      ) : list.isPaused ? (
        <Notice tone="warning">
          <Trans>连接恢复后将重新核对引用权限。</Trans>
        </Notice>
      ) : list.isPending || list.isFetching || !list.isFetchedAfterMount ? (
        <SettingsRow label={t`正在读取引用记录…`} control={<Spinner />} />
      ) : (
        <>
          {items?.length ? (
            <ReferenceRows
              key={JSON.stringify([cursor, list.dataUpdatedAt])}
              items={items}
              space={space}
              busy={busy}
              remove={
                botId
                  ? undefined
                  : (bindingId) => {
                      if (busy) return;
                      setRemoved(false);
                      setFailedBindingId(null);
                      unbind.run(bindingId);
                    }
              }
            />
          ) : (
            <SettingsRow label={cursor || next ? t`本页暂无可见记录` : t`暂无可见的引用或订阅`} />
          )}
          {cursor || next ? (
            <div className="flex flex-wrap justify-end gap-2 px-4 py-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy || !cursor}
                onClick={() => navigate(pages.slice(0, -1))}
              >
                <Trans>上一页</Trans>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy || !next || pages.includes(next)}
                onClick={() => next && navigate([...pages, next])}
              >
                <Trans>下一页</Trans>
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SettingsGroup>
  );
}

function ReferenceRows({
  items,
  space,
  busy,
  remove,
}: {
  items: Receipt[];
  space: string;
  busy: boolean;
  remove?: (bindingId: string) => void;
}) {
  const { t, i18n } = useLingui();
  const [selected, setSelected] = useState<Receipt>();
  const labels = { knowledge: t`知识`, experience: t`经验`, memory: t`记忆` };
  const queries = useSpaceQueries();
  const bots = useQuery({
    ...queries.bots.list.queryOptions(),
    enabled: !!remove && items.some((item) => item.botId !== null),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  function target(botId: string | null) {
    if (botId === null) return t`仅个人收藏，不供 Agent 使用`;
    if (bots.isFetching) return t`正在核对目标 Agent…`;
    const bot =
      bots.isSuccess &&
      !bots.isPaused &&
      bots.data.find((row) => row.id === botId && row.spaceId === space && !row.archivedAt);
    return bot ? t`指定 Agent「${scrubMonitoringText(bot.name)}」` : t`无法核实指定的 Agent`;
  }
  return items.map((item) => {
    const { bindingId, kind, mode, pin, botId } = item;
    const title = scrubMonitoringText(item.title);
    const action = mode === "subscribe" ? t`取消订阅` : t`解除引用`;
    const recipient = remove ? target(botId) : null;
    const version = t`第 ${pin.version} 版`;
    const created = i18n.date(new Date(item.createdAt), {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return (
      <SettingsRow
        key={bindingId}
        label={<span className="wrap-anywhere">{title}</span>}
        description={
          <div className="space-y-1 wrap-anywhere">
            <div className="flex flex-wrap gap-x-3">
              <span>{labels[kind]}</span>
              <span>{mode === "subscribe" ? t`订阅` : t`引用`}</span>
              <span>{version}</span>
              <span>
                <Trans>已锁版</Trans>
              </span>
              <span>{created}</span>
            </div>
            {recipient ? <p>{recipient}</p> : null}
          </div>
        }
        control={
          remove ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (!busy) setSelected(item);
              }}
            >
              {action}
            </Button>
          ) : null
        }
      >
        {remove && selected === item ? (
          <ConfirmDialog
            title={t`确认${action}？`}
            description={t`「${title}」${version}，${recipient}。仅解除当前引用或订阅，不影响原始公共资产，也不会删除其他绑定。`}
            confirmLabel={t`确认解绑`}
            busy={busy}
            confirmDisabled={busy}
            onCancel={() => setSelected(undefined)}
            onConfirm={() => {
              if (busy) return;
              setSelected(undefined);
              remove(bindingId);
            }}
          />
        ) : null}
      </SettingsRow>
    );
  });
}
