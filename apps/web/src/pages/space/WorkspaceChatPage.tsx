import { Trans, useLingui } from "@lingui/react/macro";
import { Badge, Button, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Bot, MessageSquare, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";

export function WorkspaceChatPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());

  const bots = botsQuery.data ?? [];
  const groups = groupsQuery.data ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="rk-page-header">
        <MessageSquare className="size-4 text-primary" />
        <h1 className="text-body font-semibold">
          <Trans>Agent 对话与协作小队</Trans>
        </h1>
        <Link to="/app/board/marketplace" className="ml-auto">
          <Button size="sm" variant="secondary">
            <Trans>从市场添加 Agent</Trans>
          </Button>
        </Link>
      </header>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        <section className="space-y-3">
          <h2 className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
            <Trans>单 Agent 会话</Trans>
          </h2>
          {botsQuery.isPending ? (
            <Spinner />
          ) : bots.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              <Trans>当前空间暂无 Agent，可前往市场一键安装。</Trans>
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {bots.map((bot) => (
                <Link
                  key={bot.id}
                  to={`/app/${bot.id}`}
                  className="rk-surface-card flex items-center justify-between gap-3 p-3.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Bot className="size-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="truncate text-body-sm font-medium">{bot.name}</p>
                      <p className="truncate text-caption text-muted-foreground">
                        {t`点击进入实时会话`}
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
            <Trans>多 Agent 小队群聊</Trans>
          </h2>
          {groupsQuery.isPending ? (
            <Spinner />
          ) : groups.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              <Trans>暂无协作小队，可在设置中心创建小队并配置并行/串行/路由编排模式。</Trans>
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {groups.map((group) => (
                <Link
                  key={group.id}
                  to={`/app/groups/${group.id}`}
                  className="rk-surface-card flex items-center justify-between gap-3 p-3.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Users className="size-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="truncate text-body-sm font-medium">{group.name}</p>
                      <p className="truncate text-caption text-muted-foreground">
                        {t`${group.members.length} 名成员`}
                      </p>
                    </div>
                  </div>
                  <Badge variant="secondary">{group.orchestrationMode ?? "parallel"}</Badge>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
