import { Trans, useLingui } from "@lingui/react/macro";
import { Badge, Button, Input, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Bot, Hash, LayoutGrid, MessageCircle, MessageSquare, Search, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";

type ChatLayoutMode = "wechat" | "slack" | "multi";

export function WorkspaceChatPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [layoutMode, setLayoutMode] = useState<ChatLayoutMode>("wechat");
  const [query, setQuery] = useState("");
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());

  const needle = query.trim().toLowerCase();
  const bots = useMemo(
    () =>
      (botsQuery.data ?? []).filter(
        (b) =>
          !needle ||
          b.name.toLowerCase().includes(needle) ||
          (b.description ?? "").toLowerCase().includes(needle),
      ),
    [botsQuery.data, needle],
  );
  const groups = useMemo(
    () =>
      (groupsQuery.data ?? []).filter(
        (g) => !needle || g.name.toLowerCase().includes(needle),
      ),
    [groupsQuery.data, needle],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="rk-page-header">
        <MessageSquare className="size-4 text-primary" />
        <h1 className="text-body font-semibold">
          <Trans>Agent 对话与协作小队</Trans>
        </h1>
        <div className="ml-auto flex items-center gap-2">
          <div className="relative hidden w-48 sm:block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t`搜索会话或 Agent...`}
              className="h-8 pl-8 text-caption"
            />
          </div>
          <Link to="/app/board/marketplace">
            <Button size="sm" variant="secondary">
              <Trans>从市场添加 Agent</Trans>
            </Button>
          </Link>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        <section className="space-y-3">
          <h2 className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
            {layoutMode === "slack" ? <Trans># 单 Agent 频道</Trans> : <Trans>单 Agent 会话</Trans>}
          </h2>
          {botsQuery.isPending ? (
            <Spinner />
          ) : bots.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              <Trans>当前空间暂无匹配的 Agent，可前往市场一键安装。</Trans>
            </p>
          ) : (
            <div
              className={
                layoutMode === "slack"
                  ? "space-y-1.5"
                  : layoutMode === "multi"
                    ? "grid grid-cols-1 gap-3 lg:grid-cols-2"
                    : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
              }
            >
              {bots.map((bot) => (
                <Link
                  key={bot.id}
                  to={`/app/${bot.id}`}
                  className="rk-surface-card flex items-center justify-between gap-3 p-3.5 transition-colors hover:border-primary/50"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Bot className="size-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="truncate text-body-sm font-medium">
                        {layoutMode === "slack" ? `# ${bot.name}` : bot.name}
                      </p>
                      <p className="truncate text-caption text-muted-foreground">
                        {bot.modelId
                          ? `${bot.modelId} · ${bot.boundSkillNames?.length ?? 0} 项技能`
                          : t`点击进入实时会话`}
                      </p>
                    </div>
                  </div>
                  <Badge variant="secondary">Agent</Badge>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <h2 className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
            {layoutMode === "slack" ? <Trans># 多 Agent 协作频道</Trans> : <Trans>多 Agent 小队群聊</Trans>}
          </h2>
          {groupsQuery.isPending ? (
            <Spinner />
          ) : groups.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              <Trans>暂无协作小队，可在设置中心创建小队并配置并行/串行/路由编排模式。</Trans>
            </p>
          ) : (
            <div
              className={
                layoutMode === "slack"
                  ? "space-y-1.5"
                  : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
              }
            >
              {groups.map((group) => (
                <Link
                  key={group.id}
                  to={`/app/g/${group.id}`}
                  className="rk-surface-card flex items-center justify-between gap-3 p-3.5 transition-colors hover:border-primary/50"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Users className="size-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="truncate text-body-sm font-medium">
                        {layoutMode === "slack" ? `# ${group.name}` : group.name}
                      </p>
                      <p className="truncate text-caption text-muted-foreground">
                        {t`${group.members.length} 名成员`}
                      </p>
                    </div>
                  </div>
                  <Badge variant="outline">Crew</Badge>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>

      <footer className="flex items-center justify-between border-t bg-muted/30 px-4 py-2">
        <span className="text-caption text-muted-foreground">
          <Trans>对话布局模式</Trans>
        </span>
        <div className="rk-pill-group">
          {(
            [
              { id: "wechat", label: t`微信模式`, icon: MessageCircle },
              { id: "slack", label: t`Slack 模式`, icon: Hash },
              { id: "multi", label: t`多会话模式`, icon: LayoutGrid },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              className="rk-pill"
              data-active={layoutMode === mode.id || undefined}
              onClick={() => setLayoutMode(mode.id)}
            >
              <mode.icon className="size-3.5" />
              <span>{mode.label}</span>
            </button>
          ))}
        </div>
      </footer>
    </div>
  );
}
