import { Trans, useLingui } from "@lingui/react/macro";
import type { WorkspaceAppDescriptor } from "@rakazo/contracts";
import {
  BotAvatar,
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  GroupAvatar,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bot,
  Calendar,
  CheckSquare,
  FileArchive,
  FileText,
  Filter,
  FolderKanban,
  Inbox,
  Layers,
  LayoutGrid,
  Link2,
  Mail,
  MessagesSquare,
  Monitor,
  Settings2,
  Store,
  Table2,
  Users,
  Wrench,
  Zap,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { queryClient, useQueryUserId, useSpaceQueries } from "../../lib/query/query";
import { selectSpace } from "../../lib/query/rpc";
import { marketplaceEntry } from "../space/resources/MarketplacePageLinks";

export function WorkspaceQuickSearch({
  open,
  onOpenChange,
  apps,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apps: readonly WorkspaceAppDescriptor[];
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const userId = useQueryUserId();
  const queries = useSpaceQueries();
  const enabled = open && Boolean(userId);
  const spacesQuery = useQuery({ ...queries.spaces.list.queryOptions(), enabled }, queryClient);
  const botsQuery = useQuery({ ...queries.bots.list.queryOptions(), enabled }, queryClient);
  const groupsQuery = useQuery({ ...queries.groups.list.queryOptions(), enabled }, queryClient);

  const spaces = spacesQuery.data?.spaces ?? [];
  const activeSpaceId = spacesQuery.data?.current?.id ?? spaces[0]?.id;
  const bots = (botsQuery.data ?? []).filter((bot) => !bot.archivedAt);
  const groups = (groupsQuery.data ?? []).filter((group) => !group.archivedAt);
  const hasApp = (id: WorkspaceAppDescriptor["id"]) => apps.some((app) => app.id === id);

  function go(to: string) {
    onOpenChange(false);
    navigate(to);
  }

  function openSpace(spaceId: string) {
    onOpenChange(false);
    if (selectSpace(spaceId)) {
      void queryClient.invalidateQueries();
    }
    navigate("/app/board");
  }

  const workspaceDestinations = [
    { to: "/app/home", label: t`首页`, icon: LayoutGrid, keywords: "home overview metrics" },
    { to: "/app/inbox", label: t`收件箱`, icon: Inbox, keywords: "inbox notifications" },
    { to: "/app/board/mine", label: t`我的任务`, icon: CheckSquare, keywords: "my tickets tasks" },
    { to: "/app/board", label: t`任务看板`, icon: LayoutGrid, keywords: "board kanban tasks" },
    { to: "/app", label: t`全部对话`, icon: MessagesSquare, keywords: "chats messages" },
    { to: "/app/board/agents", label: t`全部 Agent`, icon: Bot, keywords: "agents bots" },
    {
      to: marketplaceEntry("agents", "/app/board", activeSpaceId),
      label: t`统一市场`,
      icon: Store,
      keywords: "marketplace templates skills mcp",
    },
    {
      to: "/app/board/people",
      label: t`成员与资源`,
      icon: Users,
      keywords: "people directory crews",
    },
    { to: "/app/board/sprints", label: t`迭代`, icon: Layers, keywords: "sprints cycles" },
    { to: "/app/board/triage", label: t`分拣台`, icon: Filter, keywords: "triage queue" },
    { to: "/app/board/views", label: t`视图`, icon: Layers, keywords: "views saved" },
    { to: "/app/board/projects", label: t`专项`, icon: FolderKanban, keywords: "projects epics" },
    {
      to: "/app/board/inspections",
      label: t`组织巡检看板`,
      icon: Activity,
      keywords: "inspections dashboard",
    },
    {
      to: "/app/board/automations",
      label: t`Agent 自动化`,
      icon: Zap,
      keywords: "automations routines",
    },
    { to: "/app/documents", label: t`文档库`, icon: FileText, keywords: "documents wiki docs" },
    {
      to: "/app/board/skills",
      label: t`技能与连接器`,
      icon: Wrench,
      keywords: "skills connectors",
    },
  ];

  const webAppDestinations = [
    ...(hasApp("mail")
      ? [{ to: "/app/mail", label: t`邮件`, icon: Mail, keywords: "mail email inbox" }]
      : []),
    ...(hasApp("calendar")
      ? [{ to: "/app/calendar", label: t`日历`, icon: Calendar, keywords: "calendar schedule" }]
      : []),
    ...(hasApp("collections")
      ? [{ to: "/app/collections", label: t`CRM`, icon: Table2, keywords: "crm collections table" }]
      : []),
    { to: "/app/artifacts", label: t`产物`, icon: FileArchive, keywords: "artifacts files output" },
  ];

  const settingsDestinations = [
    {
      to: "/app/board/settings/general",
      label: t`全部设置`,
      icon: Settings2,
      keywords: "settings org",
    },
    {
      to: "/app/board/settings/computers",
      label: t`本地机器与服务`,
      icon: Monitor,
      keywords: "computers runtime",
    },
    {
      to: "/app/board/settings/external-sync",
      label: t`外部应用集成`,
      icon: Link2,
      keywords: "integrations sync",
    },
  ];

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`全局搜索`}
      description={t`快速跳转到页面、空间、Web 应用或对话`}
    >
      <Command>
        <CommandInput placeholder={t`搜索页面、空间、应用或 Agent…`} />
        <CommandList>
          <CommandEmpty>
            <Trans>没有找到匹配的结果</Trans>
          </CommandEmpty>
          <CommandGroup heading={t`工作空间`}>
            {workspaceDestinations.map(({ to, label, icon: Icon, keywords }) => (
              <CommandItem key={to} value={`${label} ${keywords}`} onSelect={() => go(to)}>
                <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
                <span>{label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading={t`Web 应用`}>
            {webAppDestinations.map(({ to, label, icon: Icon, keywords }) => (
              <CommandItem key={to} value={`${label} ${keywords}`} onSelect={() => go(to)}>
                <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
                <span>{label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          {spaces.length > 0 ? (
            <CommandGroup heading={t`我的空间`}>
              {spaces.map((space) => (
                <CommandItem
                  key={space.id}
                  value={`space ${space.name}`}
                  onSelect={() => openSpace(space.id)}
                >
                  <FolderKanban aria-hidden="true" className="size-4 text-muted-foreground" />
                  <span className="truncate">{space.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {bots.length > 0 || groups.length > 0 ? (
            <CommandGroup heading={t`对话`}>
              {bots.slice(0, 12).map((bot) => (
                <CommandItem
                  key={bot.id}
                  value={`bot agent ${bot.name} ${bot.description ?? ""}`}
                  onSelect={() => go(`/app/${bot.id}`)}
                >
                  <BotAvatar
                    avatarSet={bot.avatarSet}
                    color={bot.color}
                    identity={bot.id}
                    size={18}
                  />
                  <span className="truncate">{bot.name}</span>
                </CommandItem>
              ))}
              {groups.slice(0, 8).map((group) => (
                <CommandItem
                  key={group.id}
                  value={`group crew ${group.name}`}
                  onSelect={() => go(`/app/g/${group.id}`)}
                >
                  <GroupAvatar members={group.members ?? []} size={18} />
                  <span className="truncate">{group.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          <CommandGroup heading={t`设置`}>
            {settingsDestinations.map(({ to, label, icon: Icon, keywords }) => (
              <CommandItem key={to} value={`${label} ${keywords}`} onSelect={() => go(to)}>
                <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
                <span>{label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
