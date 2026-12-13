import { Trans, useLingui } from "@lingui/react/macro";
import { Badge, Button, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Monitor, RefreshCw, Server } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ComputerDeviceSettings } from "../../../components/computers/ComputerDeviceSettings";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { SettingsCardBlock, SettingsSection } from "./SettingsSection";

const LOCAL_RUNTIMES = ["OpenCode", "Codex", "Hermes", "Pi", "ZCode"] as const;
const RUNTIME_SELECTION_KEY = "rakazo.computers.runtimeSelection";

function readStoredRuntimeSelection(): string[] {
  try {
    const raw = localStorage.getItem(RUNTIME_SELECTION_KEY);
    if (!raw) return [...LOCAL_RUNTIMES];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...LOCAL_RUNTIMES];
    const allowed = new Set<string>(LOCAL_RUNTIMES);
    return parsed.filter(
      (value): value is string => typeof value === "string" && allowed.has(value),
    );
  } catch {
    return [...LOCAL_RUNTIMES];
  }
}

function writeStoredRuntimeSelection(selection: string[]): void {
  try {
    localStorage.setItem(RUNTIME_SELECTION_KEY, JSON.stringify(selection));
  } catch {
    // Ignore storage write errors in private browsing mode.
  }
}

/**
 * Machines connected to this workspace: the local host when the desktop app provides one,
 * and the cloud Team Computers this Space's agents run on.
 */
export function ComputersSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const meQuery = useQuery(queries.me.queryOptions());
  const providerQuery = useQuery({
    ...queries.computerProvider.get.queryOptions(),
    retry: false,
  });
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [probing, setProbing] = useState(false);

  const refresh = useSave({
    save: async (_: undefined, rpc) => {
      setProbing(true);
      try {
        const results = await Promise.all(
          (botsQuery.data ?? []).map((bot) =>
            rpc.computer
              .status({ botId: bot.id })
              .then((status) => [bot.id, status.state] as const)
              .catch(() => [bot.id, "unknown"] as const),
          ),
        );
        setStatuses(Object.fromEntries(results));
        return { ok: true as const };
      } finally {
        setProbing(false);
      }
    },
    failed: t`Could not refresh machines.`,
  });
  const me = meQuery.data;
  const bots = botsQuery.data ?? [];
  const spaceName = (spaceId: string) =>
    spacesQuery.data?.spaces.find((space) => space.id === spaceId)?.name ?? spaceId;
  const _runningLocally = me?.computerHost === "this-mac";
  const [runtimeSelection, setRuntimeSelection] = useState<string[]>(readStoredRuntimeSelection);
  return (
    <SettingsSection
      title={<Trans>机器</Trans>}
      description={<Trans>管理连接到组织的机器和运行时。</Trans>}
      actions={
        <Button
          variant="outline"
          disabled={refresh.pending || probing}
          onClick={() => void refresh.run(undefined)}
        >
          <RefreshCw className={probing ? "animate-spin" : undefined} data-icon="inline-start" />
          <Trans>刷新机器</Trans>
        </Button>
      }
    >
      {refresh.error ? <Notice tone="error">{errorText(refresh.error)}</Notice> : null}
      <SettingsCardBlock title={<Trans>本地</Trans>}>
        <ComputerDeviceSettings />
        <div className="mt-4 border-t border-border pt-4">
          <p className="text-caption font-medium text-muted-foreground">
            <Trans>可用 Runtime</Trans>
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {LOCAL_RUNTIMES.map((runtime) => {
              const selected = runtimeSelection.includes(runtime);
              return (
                <button
                  key={runtime}
                  type="button"
                  aria-pressed={selected}
                  className={`rounded-full border px-2.5 py-1 text-caption transition-colors ${
                    selected
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:bg-muted"
                  }`}
                  onClick={() =>
                    setRuntimeSelection((current) => {
                      const next = current.includes(runtime)
                        ? current.filter((value) => value !== runtime)
                        : [...current, runtime];
                      writeStoredRuntimeSelection(next);
                      return next;
                    })
                  }
                >
                  {runtime}
                </button>
              );
            })}
          </div>
        </div>
      </SettingsCardBlock>
      <SettingsCardBlock
        title={<Trans>共享机器</Trans>}
        description={<Trans>空间成员共用的云端机器，用于执行 Agent 任务。</Trans>}
      >
        {botsQuery.isPending ? (
          <div className="flex justify-center py-6">
            <Spinner aria-label={t`Loading machines`} />
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {bots.map((bot) => (
              <li key={bot.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <Monitor className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/app/${bot.id}`}
                    className="truncate text-body font-medium hover:underline"
                  >
                    {bot.name}
                  </Link>
                  <div className="flex items-center gap-2 truncate text-caption text-muted-foreground">
                    <span className="truncate">{spaceName(bot.spaceId)}</span>
                    <span className="shrink-0">
                      {bot.computerMode === "dedicated" ? t`专属机器` : t`共享机器`}
                    </span>
                  </div>
                </div>
                <Badge variant="outline">{statuses[bot.id] ?? t`点击刷新检测`}</Badge>
              </li>
            ))}
            {!bots.length ? (
              <li className="py-4 text-center text-caption text-muted-foreground">
                <Trans>还没有共享机器。</Trans>
              </li>
            ) : null}
          </ul>
        )}
      </SettingsCardBlock>
      <SettingsCardBlock
        title={<Trans>机器提供方</Trans>}
        description={<Trans>新建机器默认使用的运行位置。</Trans>}
      >
        {providerQuery.data ? (
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <p className="truncate text-body">{providerQuery.data.provider}</p>
            </div>
            <span className="text-caption text-muted-foreground">
              {providerQuery.data.signedIn === "active" ? t`已连接` : t`未登录`}
            </span>
          </div>
        ) : (
          <p className="text-caption text-muted-foreground">
            <Trans>当前部署未配置云端机器提供方。</Trans>
          </p>
        )}
        <p className="mt-3 border-t border-border pt-3 text-caption text-muted-foreground">
          <Trans>机器的创建、停止和重启在对话的计算机面板中操作。</Trans>
        </p>
      </SettingsCardBlock>
    </SettingsSection>
  );
}
