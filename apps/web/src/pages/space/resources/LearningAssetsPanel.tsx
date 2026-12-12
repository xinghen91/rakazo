import { Trans, useLingui } from "@lingui/react/macro";
import { organizationOfSpace } from "@rakazo/core";
import { Badge, Button, OptionSelect, Spinner } from "@rakazo/ui-web";
import type { UseQueryOptions } from "@tanstack/react-query";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsListRow,
  SettingsRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import { LearningAssetsReview } from "./LearningAssetsReview";
import { LearningAssetsEdition, readEdition } from "./LearningEdition";

type Assets = RpcClient["assets"];
type Candidate = Awaited<ReturnType<Assets["candidates"]>>["items"][number];
const kinds: Candidate["kind"][] = ["skill", "agent", "mcp", "knowledge", "experience", "memory"];
const statuses: Candidate["status"][] = ["draft", "needs_evidence", "conflict", "requirement"];
type Filters = Pick<
  Parameters<Assets["candidates"]>[0],
  "ticketId" | "projectId" | "productId" | "industryProfileRevisionId" | "topicDigest"
>;
type Props = { spaceId?: string; organizationId?: string; filters?: Filters };

// A cached management response is not proof of continued source access.
const sensitive = {
  gcTime: 0,
  retry: false,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
} satisfies Pick<UseQueryOptions, "gcTime" | "retry" | "refetchOnMount" | "refetchOnWindowFocus">;

export function LearningAssetsPanel({ spaceId, organizationId, filters }: Props = {}) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const listener = spaceId === undefined && bound === undefined ? window : null;
  const read = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, read);
  useEventListener(listener, "storage", read);
  const target = spaceId ?? (bound === undefined ? selected : bound);
  const queries = useSpaceQueries();
  const spaces = useQuery({ ...queries.spaces.list.queryOptions(), enabled: !target });
  const space = target ?? spaces.data?.current?.id;
  if (!space)
    return spaces.isPending ? (
      <Spinner />
    ) : (
      <ReadError error={spaces.error} retry={() => void spaces.refetch()} />
    );
  return (
    <SpaceRpcProvider spaceId={space} key={JSON.stringify([user, space, organizationId, filters])}>
      <AssetAccess spaceId={space} organizationId={organizationId} filters={filters} />
    </SpaceRpcProvider>
  );
}

function AssetAccess({ spaceId, organizationId, filters }: Props) {
  const queries = useSpaceQueries();
  const access = useQuery({ ...queries.organizations.list.queryOptions(), ...sensitive });
  if (access.isFetching || access.isPending) return <Spinner />;
  if (access.error) return <ReadError error={access.error} retry={() => void access.refetch()} />;
  const org = organizationOfSpace(access.data.organizations, spaceId);
  if (
    !org ||
    (organizationId && org.id !== organizationId) ||
    (org.role !== "owner" && org.role !== "admin")
  )
    return (
      <Notice tone="warning">
        <Trans>只有当前空间所属组织的所有者和管理员可以管理候选资产。</Trans>
      </Notice>
    );
  return <AssetList key={org.id} filters={filters} />;
}

function ReadError({ error, retry }: { error: unknown; retry: () => void }) {
  const denied = ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(String(errorCode(error)));
  return (
    <Notice tone={denied ? "warning" : "error"}>
      {denied ? (
        <Trans>当前内容已不可用，请核对空间和访问权限。</Trans>
      ) : (
        <Trans>未能读取候选资产，请重试。</Trans>
      )}
      <Button type="button" variant="text" onClick={retry}>
        <Trans>重新读取</Trans>
      </Button>
    </Notice>
  );
}

function useLabels() {
  const { t } = useLingui();
  return {
    kinds: {
      skill: t`技能`,
      agent: t`Agent`,
      mcp: t`MCP`,
      knowledge: t`知识`,
      experience: t`经验`,
      memory: t`记忆`,
    },
    statuses: {
      draft: t`草稿`,
      needs_evidence: t`需补证`,
      conflict: t`存在冲突`,
      requirement: t`接入需求`,
    },
    audience: { space: t`当前空间`, organization: t`当前组织` },
    stage: (item: Candidate) =>
      item.withdrawnAt
        ? t`已撤回`
        : item.publicationId
          ? t`已发布`
          : item.decision === "approve"
            ? t`通过待发布`
            : item.decision === "reject"
              ? t`已退回`
              : item.decision === "request_evidence"
                ? t`已要求补证`
                : item.submittedAt
                  ? t`待审核`
                  : t`未提交`,
  };
}

function Pager({
  next,
  pages,
  go,
}: {
  next: string | null;
  pages: string[];
  go: (pages: string[]) => void;
}) {
  if (!next && !pages.length) return null;
  return (
    <div className="flex items-center justify-end gap-2 px-3 py-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={!pages.length}
        onClick={() => go(pages.slice(0, -1))}
      >
        <Trans>上一页</Trans>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={!next || pages.includes(next)}
        onClick={() => next && go([...pages, next])}
      >
        <Trans>下一页</Trans>
      </Button>
    </div>
  );
}

function AssetList({ filters }: Pick<Props, "filters">) {
  const { t } = useLingui();
  const labels = useLabels();
  const queries = useSpaceQueries();
  const [kind, setKind] = useState<Candidate["kind"] | "">("");
  const [status, setStatus] = useState<Candidate["status"] | "">("");
  const [pages, setPages] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>();
  const [message, setMessage] = useState("");
  const cursor = pages.at(-1);
  const list = useQuery({
    ...queries.assets.candidates.queryOptions({
      input: {
        ...filters,
        ...(kind ? { kind } : {}),
        ...(status ? { status } : {}),
        ...(cursor ? { cursor } : {}),
        limit: 20,
      },
    }),
    ...sensitive,
  });
  function go(next: string[]) {
    setSelected(undefined);
    setMessage("");
    setPages(next);
  }
  function refresh() {
    go([]);
    if (!cursor) void list.refetch();
  }
  const item = list.data?.items.find((row) => row.revisionId === selected);
  return (
    <div className={`mx-auto space-y-5 ${SETTINGS_CONTENT_WIDTH}`}>
      <SettingsGroup
        title={t`候选资产`}
        action={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={refresh}
            disabled={list.isFetching}
          >
            <Trans>刷新候选</Trans>
          </Button>
        }
      >
        <div className="grid grid-cols-2 gap-2 p-3">
          <OptionSelect
            aria-label={t`资产类型`}
            value={kind}
            options={[
              { value: "", label: t`全部类型` },
              ...kinds.map((value) => ({ value, label: labels.kinds[value] })),
            ]}
            onValueChange={(value) => {
              setKind(value);
              go([]);
            }}
          />
          <OptionSelect
            aria-label={t`候选状态`}
            value={status}
            options={[
              { value: "", label: t`全部状态` },
              ...statuses.map((value) => ({ value, label: labels.statuses[value] })),
            ]}
            onValueChange={(value) => {
              setStatus(value);
              go([]);
            }}
          />
        </div>
        {list.isPending || list.isFetching ? (
          <SettingsRow label={t`正在读取候选…`} />
        ) : list.error ? (
          <ReadError error={list.error} retry={refresh} />
        ) : (
          <>
            {!list.data.items.length ? <SettingsRow label={t`暂无符合条件的候选资产`} /> : null}
            {list.data.items.map((row, index) => (
              <SettingsListRow
                key={row.revisionId}
                label={t`${index + 1}. ${labels.kinds[row.kind]} 第 ${row.version} 版`}
                onClick={() => {
                  setMessage("");
                  setSelected(selected === row.revisionId ? undefined : row.revisionId);
                }}
              >
                <span className="hidden text-body-sm text-muted-foreground sm:inline">
                  {labels.audience[row.audience]}
                </span>
                <Badge variant={row.revisionId === selected ? "default" : "secondary"}>
                  {labels.stage(row)}
                </Badge>
              </SettingsListRow>
            ))}
            <Pager next={list.data.nextCursor} pages={pages} go={go} />
          </>
        )}
      </SettingsGroup>
      {message ? <Notice tone="success">{message}</Notice> : null}
      {item && list.isSuccess && !list.isFetching ? (
        <Detail
          key={item.revisionId}
          item={item}
          refresh={refresh}
          done={(text) => {
            refresh();
            setMessage(text);
          }}
        />
      ) : null}
    </div>
  );
}

function Detail({
  item,
  refresh,
  done,
}: {
  item: Candidate;
  refresh: () => void;
  done: (message: string) => void;
}) {
  const { t, i18n } = useLingui();
  const labels = useLabels();
  const queries = useSpaceQueries();
  const [blocked, setBlocked] = useState(false);
  const { revisionId, parentRevisionId } = item;
  const compare = useQuery({
    ...queries.assets.compare.queryOptions({
      input: { revisionId },
    }),
    ...sensitive,
  });
  const evidence = useInfiniteQuery({
    ...queries.assets.evidence.infiniteOptions({
      input: (cursor: string | null) => ({ revisionId, ...(cursor ? { cursor } : {}), limit: 20 }),
      initialPageParam: null,
      getNextPageParam: (page) => page.nextCursor,
    }),
    ...sensitive,
  });
  if (blocked)
    return (
      <Notice tone="warning">
        <Trans>版本、审核资格或访问权限已变化，请刷新候选后重新核对。</Trans>
        <Button variant="text" onClick={refresh}>
          <Trans>重新读取</Trans>
        </Button>
      </Notice>
    );
  if (compare.error || evidence.error)
    return <ReadError error={compare.error ?? evidence.error} retry={refresh} />;
  if (compare.isFetching || compare.isPending || evidence.isPending || evidence.isFetching)
    return <Spinner aria-label={t`读取版本与证据`} />;
  const {
    candidate: row,
    changes,
    redactedEdition,
    applicability,
    affectedBindings,
    baseRevisionId,
  } = compare.data;
  const entries = evidence.data.pages.flatMap((page) => page.items);
  if (
    row.revisionId !== revisionId ||
    row.assetId !== item.assetId ||
    row.kind !== item.kind ||
    row.parentRevisionId !== parentRevisionId ||
    row.validFrom !== item.validFrom ||
    row.validUntil !== item.validUntil ||
    row.dependencyIds.length !== item.dependencyIds.length ||
    row.dependencyIds.some((id) => !item.dependencyIds.includes(id)) ||
    row.version !== item.version ||
    row.manifestVersion !== item.manifestVersion ||
    row.contentDigest !== item.contentDigest ||
    row.evidenceDigest !== item.evidenceDigest ||
    row.permissionDigest !== item.permissionDigest ||
    row.audience !== item.audience ||
    row.policyRevision !== item.policyRevision ||
    row.reviewId !== item.reviewId ||
    row.publicationId !== item.publicationId ||
    row.withdrawnAt !== item.withdrawnAt ||
    row.submittedAt !== item.submittedAt ||
    row.status !== item.status ||
    row.decision !== item.decision ||
    (baseRevisionId !== null && baseRevisionId !== parentRevisionId) ||
    entries.some((entry) => entry.revisionId !== revisionId)
  )
    return (
      <Notice tone="warning">
        <Trans>版本或证据已变化，请刷新候选后重新核对。</Trans>
      </Notice>
    );
  const date = (value: string) =>
    i18n.date(new Date(value), { dateStyle: "medium", timeStyle: "short" });
  const changeNames = {
    content: t`内容`,
    evidence: t`证据`,
    permissions: t`权限`,
    audience: t`受众`,
    dependencies: t`依赖`,
    validity: t`有效期`,
  };
  const sources = { conversation: t`工作会话`, document: t`知识文档`, memory: t`共享记忆` };
  const roles = {
    support: t`支持`,
    conflict: t`冲突`,
    counterexample: t`反例`,
    supplement: t`补充`,
  };
  const scope = labels.audience[row.audience];
  const content = readEdition(redactedEdition, row.kind);
  const title = t`${labels.kinds[row.kind]} 第 ${row.version} 版`;
  const validity = t`${row.validFrom ? date(row.validFrom) : t`不限起点`} 至 ${row.validUntil ? date(row.validUntil) : t`长期有效`}`;
  return (
    <>
      <SettingsGroup title={title} action={<Badge variant="secondary">{labels.stage(row)}</Badge>}>
        <SettingsRow
          label={
            baseRevisionId
              ? t`对比第 ${row.version - 1} 版`
              : parentRevisionId
                ? t`上版依据已不可见`
                : t`初始版本`
          }
          description={
            changes.length
              ? changes.map((change) => changeNames[change]).join("、")
              : t`没有差异记录`
          }
        />
        <SettingsRow label={content && typeof content !== "string" ? content.title : t`脱敏内容`}>
          {content ? (
            <LearningAssetsEdition content={content} kind={row.kind} />
          ) : (
            <p className="text-body-sm text-muted-foreground">
              <Trans>暂无可核验的脱敏内容</Trans>
            </p>
          )}
        </SettingsRow>
        {typeof content === "string" || !content ? (
          <SettingsRow label={t`适用范围`} description={applicability || t`未提供`} />
        ) : null}
        <SettingsRow label={t`${scope}，${labels.statuses[row.status]}`} description={validity} />
        <SettingsRow
          label={t`依赖 ${row.dependencyIds.length} 项，影响 ${affectedBindings} 个绑定`}
          description={t`授权第 ${row.policyRevision} 版，清单第 ${row.manifestVersion} 版`}
        />
        {row.submittedAt ? (
          <SettingsRow label={t`提交时间`} description={date(row.submittedAt)} />
        ) : null}
        {row.withdrawnAt ? (
          <SettingsRow label={t`撤回时间`} description={date(row.withdrawnAt)} />
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={t`可见证据`}>
        {entries.length ? (
          entries.map((entry, index) => (
            <SettingsRow
              key={index}
              label={t`${sources[entry.kind]}（${roles[entry.role]}）`}
              description={t`${date(entry.businessAt)}，片段位置 ${entry.startOffset} 至 ${entry.endOffset}`}
            />
          ))
        ) : (
          <SettingsRow label={t`当前没有可查看的证据`} />
        )}
        {evidence.hasNextPage ? (
          <div className="px-4 py-2">
            <Button variant="secondary" size="sm" onClick={() => void evidence.fetchNextPage()}>
              <Trans>加载更多证据</Trans>
            </Button>
          </div>
        ) : null}
      </SettingsGroup>
      <LearningAssetsReview
        comparison={compare.data}
        readable={!!content}
        title={title}
        scope={scope}
        validity={validity}
        evidence={entries}
        done={done}
        block={() => setBlocked(true)}
      />
    </>
  );
}
