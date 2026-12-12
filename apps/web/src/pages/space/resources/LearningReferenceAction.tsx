import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { RpcInput, RpcOutput } from "@rakazo/contracts";
import { appContract } from "@rakazo/contracts";
import { refreshQueriesAfterSignal } from "@rakazo/core";
import { Button, OptionSelect } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";

type Item = RpcOutput<"assets/catalog">["items"][number];
type Target = RpcInput<"assets/previewReference">;
type Preview = RpcOutput<"assets/previewReference">;
type Receipt = RpcOutput<"assets/reference">;
type Props = { item: Item; onUnavailable: () => void };
const assets = appContract.assets;

function matches(result: Preview | Receipt, target: Target, item: Item) {
  const { pin } = result;
  return (
    result.kind === item.kind &&
    result.mode === target.mode &&
    result.botId === target.botId &&
    pin.publicationId === item.publicationId &&
    pin.editionId === item.editionId &&
    pin.revisionId === item.revisionId &&
    pin.version === item.version &&
    pin.contentDigest === item.contentDigest
  );
}

export function LearningReferenceAction({ item, onUnavailable }: Props) {
  const space = useBoundSpaceId();
  const user = useQueryUserId();
  if (
    !space ||
    !["knowledge", "experience", "memory"].includes(item.kind) ||
    item.status !== "published" ||
    item.decision !== "approve" ||
    (item.validFrom !== null && !(Date.parse(item.validFrom) <= Date.now())) ||
    (item.validUntil !== null && !(Date.parse(item.validUntil) > Date.now())) ||
    item.withdrawnAt !== null
  )
    return null;
  return (
    <Action
      key={JSON.stringify([
        space,
        user,
        item.publicationId,
        item.revisionId,
        item.editionId,
        item.version,
        item.contentDigest,
      ])}
      item={item}
      space={space}
      onUnavailable={onUnavailable}
    />
  );
}

function Action({ item, space, onUnavailable }: Props & { space: string }) {
  const { t } = useLingui();
  const [mode, setMode] = useState<Target["mode"]>();
  const [botId, setBotId] = useState<string | null>(null);
  const [done, setDone] = useState<Receipt>();
  const queries = useSpaceQueries();
  const user = useQueryUserId();
  const bots = useQuery({
    ...queries.bots.list.queryOptions(),
    enabled: !!mode && !done,
    retry: false,
    refetchOnMount: "always",
    staleTime: 0,
  });
  const choices =
    bots.isSuccess && !bots.isFetching && !bots.isPaused
      ? bots.data.filter(
          (bot) =>
            bot.spaceId === space &&
            !bot.archivedAt &&
            (!bot.ownerId || !user || bot.ownerId === user),
        )
      : [];
  const personal = t`仅个人收藏`;
  const name = botId === null ? personal : choices.find((bot) => bot.id === botId)?.name;
  const client = useQueryClient();
  const [failure, setFailure] = useState("");
  const [generation, bump] = useState(0);
  function unavailable(error: Error) {
    const code = String(errorCode(error));
    if (["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(code)) {
      onUnavailable();
      return true;
    }
    return false;
  }
  const save = useSave({
    save: async ({ input }: { input: RpcInput<"assets/reference">; title: string }, rpc) => {
      const response = await rpc.assets.reference(input);
      void refreshQueriesAfterSignal(client, { queryKey: queries.assets.references.key() });
      return response;
    },
    onSaved: (response, { input, title }) => {
      const result = assets.reference["~orpc"].outputSchema!.safeParse(response).data;
      if (!result || !matches(result, input, item) || result.title !== title)
        return onUnavailable();
      setDone(result);
    },
    onFailed: (error) => {
      if (unavailable(error)) return;
      if (["CONFLICT", "BAD_REQUEST", "PRECONDITION_FAILED"].includes(String(errorCode(error)))) {
        bump((n) => n + 1);
        setFailure(t`确认信息已失效，请重新预览。`);
      }
    },
  });
  const saving = save.pending;
  function clear() {
    save.reset();
    setFailure("");
  }
  function reset() {
    clear();
    setMode(undefined);
    setBotId(null);
    setDone(undefined);
  }
  if (done)
    return (
      <Notice tone="success" className="mt-3">
        {done.mode === "subscribe"
          ? t`已订阅第 ${done.pin.version} 版，版本已固定。`
          : t`已引用第 ${done.pin.version} 版。`}{" "}
        <Button type="button" variant="text" onClick={reset}>
          <Trans>完成</Trans>
        </Button>
      </Notice>
    );
  if (!mode)
    return (
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => setMode("reference")}>
          <Trans>引用</Trans>
        </Button>
        <Button type="button" variant="secondary" size="sm" onClick={() => setMode("subscribe")}>
          <Trans>订阅</Trans>
        </Button>
      </div>
    );
  const { publicationId, revisionId, editionId, version, contentDigest } = item;
  const target = {
    pin: { publicationId, revisionId, editionId, version, contentDigest },
    mode,
    botId,
  };
  return (
    <div className="mt-3 space-y-3 border-t pt-3 text-body-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span>{mode === "reference" ? t`引用目标` : t`订阅目标`}</span>
        <OptionSelect
          aria-label={t`使用者`}
          className="w-auto max-w-full"
          size="sm"
          value={botId ?? ""}
          disabled={saving}
          options={[
            { value: "", label: personal },
            ...choices.map((bot) => ({ value: bot.id, label: bot.name })),
          ]}
          onValueChange={(value) => {
            clear();
            setBotId(value || null);
          }}
        />
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={reset}>
          <Trans>取消</Trans>
        </Button>
      </div>
      {botId === null ? (
        <p className="text-muted-foreground">
          <Trans>仅你可用，不分配给任何 Agent。</Trans>
        </p>
      ) : null}
      {mode === "subscribe" ? (
        <p className="text-muted-foreground">
          <Trans>订阅固定当前版本，不会自动更新。</Trans>
        </p>
      ) : null}
      {bots.isError ? (
        <Notice tone="warning">
          <Trans>无法读取可选 Agent。</Trans>{" "}
          <Button type="button" variant="text" onClick={() => void bots.refetch()}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : null}
      {failure ? (
        <Notice tone="warning">{failure}</Notice>
      ) : save.error ? (
        <Notice tone="warning">
          <Trans>请求未完成，请重试。</Trans>
        </Notice>
      ) : null}
      {name ? (
        <Confirmation
          key={JSON.stringify([mode, botId, name, generation])}
          item={item}
          target={target}
          name={name}
          onUnavailable={onUnavailable}
          saving={saving}
          onCheck={clear}
          onConfirm={(input, title) => save.run({ input, title })}
          unavailable={unavailable}
        />
      ) : botId ? (
        <p>
          <Trans>请重新选择可用的 Agent。</Trans>
        </p>
      ) : null}
    </div>
  );
}

function Confirmation({
  item,
  target,
  name,
  onUnavailable,
  saving,
  onCheck,
  onConfirm,
  unavailable,
}: Props & {
  target: Target;
  name: string;
  saving: boolean;
  onCheck: () => void;
  onConfirm: (input: RpcInput<"assets/reference">, title: string) => void;
  unavailable: (error: Error) => boolean;
}) {
  const { t, i18n } = useLingui();

  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState("");
  const [requestId, setRequestId] = useState("");
  const subscribe = target.mode === "subscribe";
  const deadline = preview
    ? Math.min(
        Date.parse(preview.expiresAt),
        item.validUntil ? Date.parse(item.validUntil) : Infinity,
      )
    : 0;
  function expire() {
    setPreview(undefined);
    setMessage(t`确认已过期，请重新预览。`);
  }
  const check = useSave({
    save: (input: Target, rpc) => rpc.assets.previewReference(input),
    onSaved: (response) => {
      const result = assets.previewReference["~orpc"].outputSchema!.safeParse(response).data;
      if (!result || !matches(result, target, item)) return onUnavailable();
      if (item.validUntil && Date.parse(item.validUntil) <= Date.now()) return onUnavailable();
      if (Date.parse(result.expiresAt) <= Date.now()) return expire();
      setRequestId(crypto.randomUUID());
      setPreview(result);
    },
    onFailed: (error) => {
      if (!unavailable(error)) setMessage(t`无法核对该版本和目标，请重新预览。`);
    },
  });
  useTimeout(
    expire,
    preview && !saving ? Math.min(2_147_483_647, Math.max(0, deadline - Date.now())) : null,
    preview,
  );
  function confirm() {
    if (!preview || saving) return;
    if (item.validUntil && Date.parse(item.validUntil) <= Date.now()) return onUnavailable();
    if (Date.now() >= deadline) return expire();

    setMessage("");
    onConfirm(
      { ...target, confirmed: true, previewKey: preview.previewKey, requestId },
      preview.title,
    );
  }
  return (
    <div className="space-y-2">
      {message ? <Notice tone="warning">{message}</Notice> : null}
      {preview ? (
        <>
          <p className="break-words">{t`${preview.title}，第 ${preview.pin.version} 版，${name}，依赖 ${preview.dependencyCount} 项`}</p>
          <p className="text-muted-foreground">{t`请在 ${i18n.date(new Date(deadline), { dateStyle: "medium", timeStyle: "medium" })} 前确认。`}</p>
          <Button type="button" size="sm" disabled={saving} onClick={confirm}>
            {saving ? t`正在保存…` : subscribe ? t`确认订阅` : t`确认引用`}
          </Button>
        </>
      ) : (
        <Button
          type="button"
          size="sm"
          disabled={check.pending || saving}
          onClick={() => {
            setMessage("");
            onCheck();
            check.run(target);
          }}
        >
          {check.pending ? t`正在核对…` : subscribe ? t`预览订阅` : t`预览引用`}
        </Button>
      )}
    </div>
  );
}
