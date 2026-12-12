import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { RpcOutput } from "@rakazo/contracts";
import { Button, OptionSelect, Spinner } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Notice } from "../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSpaceQueries } from "../../../lib/query/query";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import { LearningEdition, readEdition } from "./LearningEdition";
import { LearningReferenceAction } from "./LearningReferenceAction";

type Item = RpcOutput<"assets/catalog">["items"][number];
const kinds: Item["kind"][] = ["skill", "agent", "mcp", "knowledge", "experience", "memory"];

export function LearningCatalog() {
  const space = useBoundSpaceId();
  const user = useQueryUserId();
  return space ? <Catalog key={JSON.stringify([user, space])} /> : null;
}

function Catalog() {
  const { t } = useLingui();
  const labels = {
    skill: t`技能`,
    agent: t`Agent`,
    mcp: t`MCP`,
    knowledge: t`知识`,
    experience: t`经验`,
    memory: t`记忆`,
  };
  const catalog = useSpaceQueries().assets.catalog;
  const client = useQueryClient();
  const [kind, setKind] = useState<Item["kind"] | "">("");
  const [blocked, setBlocked] = useState(false);
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const options = catalog.queryOptions({
    input: { limit: 12, ...(cursor ? { cursor } : {}), ...(kind ? { kind } : {}) },
  });
  const query = useQuery({
    ...options,
    enabled: !blocked,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const denied = ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(
    String(errorCode(query.error)),
  );
  const key = options.queryKey;
  useEffect(() => {
    // A failed refetch normally leaves the last successful response in the cache.
    if (query.isError && query.data) client.removeQueries({ queryKey: key, exact: true });
  }, [client, key, query.isError, query.data]);
  const next = query.data?.nextCursor;
  function refresh() {
    setBlocked(false);
    if (cursor) setPages([]);
    else if (!blocked) void query.refetch();
  }
  return (
    <SettingsGroup
      title={t`已发布资产`}
      action={
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={query.isFetching}
          onClick={refresh}
        >
          {blocked || query.isError ? t`重试` : t`刷新目录`}
        </Button>
      }
    >
      <SettingsRow
        label={t`资产类型`}
        control={
          <OptionSelect
            aria-label={t`资产类型`}
            disabled={blocked}
            size="sm"
            value={kind}
            options={[
              { value: "", label: t`全部类型` },
              ...kinds.map((value) => ({ value, label: labels[value] })),
            ]}
            onValueChange={(value) => {
              setKind(value);
              setPages([]);
            }}
          />
        }
      />
      {blocked || query.isError ? (
        <Notice tone={blocked || denied ? "warning" : "error"}>
          {blocked || denied ? (
            <Trans>当前空间的资产目录已不可用，请核对访问权限。</Trans>
          ) : (
            <Trans>未能读取资产目录，请重试。</Trans>
          )}
        </Notice>
      ) : query.isPaused ? (
        <Notice tone="warning">
          <Trans>连接恢复后将重新核对访问权限。</Trans>
        </Notice>
      ) : query.isPending || query.isFetching || !query.isFetchedAfterMount ? (
        <SettingsRow label={t`正在读取目录…`} control={<Spinner />} />
      ) : (
        <>
          <Entries
            key={JSON.stringify([kind, cursor, query.dataUpdatedAt])}
            items={query.data.items}
            labels={labels}
            onUnavailable={() => {
              setBlocked(true);
              client.removeQueries({ queryKey: key, exact: true });
            }}
          />
          {pages.length || next ? (
            <div className="flex items-center justify-end gap-2 px-4 py-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!pages.length}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                <Trans>上一页</Trans>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!next || pages.includes(next)}
                onClick={() => next && setPages([...pages, next])}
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

function Entries({
  items,
  labels,
  onUnavailable,
}: {
  onUnavailable: () => void;
  items: Item[];
  labels: Record<Item["kind"], string>;
}) {
  const { t, i18n } = useLingui();
  const [selected, setSelected] = useState<string>();
  const [now, setNow] = useState(Date.now);
  const visible = items.filter(
    (item) =>
      item.status === "published" &&
      item.decision === "approve" &&
      item.withdrawnAt === null &&
      (item.validFrom === null || Date.parse(item.validFrom) <= now) &&
      (item.validUntil === null || Date.parse(item.validUntil) > now),
  );
  const expiry = Math.min(
    ...visible.map((item) => (item.validUntil ? Date.parse(item.validUntil) : Infinity)),
  );
  useTimeout(
    () => setNow(Date.now()),
    Number.isFinite(expiry) ? Math.min(2_147_483_647, Math.max(0, expiry - Date.now())) : null,
    now,
  );
  if (!visible.length) return <SettingsRow label={t`暂无可查看的已发布资产`} />;
  const date = (value: string) =>
    i18n.date(new Date(value), { dateStyle: "medium", timeStyle: "short" });
  return visible.map((item) => {
    const open = selected === item.publicationId;
    const edition = readEdition(item.redactedEdition, item.kind);
    const title = typeof edition === "string" ? undefined : edition?.title;
    const type = labels[item.kind];
    const audience = item.audience === "space" ? t`当前空间` : t`当前组织`;
    const validity = item.validUntil
      ? item.validFrom
        ? t`${date(item.validFrom)} 至 ${date(item.validUntil)}`
        : t`有效至 ${date(item.validUntil)}`
      : item.validFrom
        ? t`自 ${date(item.validFrom)} 起长期有效`
        : t`长期有效`;
    return (
      <SettingsRow
        key={item.publicationId}
        label={<span className="break-words">{title || type}</span>}
        description={
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {title ? <span>{type}</span> : null}
            <span>
              <Trans>第 {item.version} 版</Trans>
            </span>
            <span>{audience}</span>
            <span>{validity}</span>
          </div>
        }
        control={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!edition}
            aria-expanded={open}
            aria-label={open ? t`收起${title || type}` : t`预览${title || type}`}
            onClick={() => setSelected(open ? undefined : item.publicationId)}
          >
            {!edition ? t`内容不可用` : open ? t`收起` : t`预览`}
          </Button>
        }
      >
        {open ? (
          <div className="mt-3 border-t pt-3">
            <LearningEdition content={item.redactedEdition} />
            {edition ? <LearningReferenceAction item={item} onUnavailable={onUnavailable} /> : null}
          </div>
        ) : null}
      </SettingsRow>
    );
  });
}
