import { Trans } from "@lingui/react/macro";
import { Kbd } from "@rakazo/ui-web";
import { SettingsCardBlock, SettingsSection } from "./SettingsSection";

const SHORTCUT_GROUPS = [
  {
    title: "全局导航",
    items: [
      { label: "打开全局命令面板 / 搜索", keys: ["⌘", "K"] },
      { label: "切换到任务看板", keys: ["G", "B"] },
      { label: "切换到收件箱", keys: ["G", "I"] },
      { label: "切换到我的任务", keys: ["G", "M"] },
      { label: "打开全部设置", keys: ["⌘", ","] },
    ],
  },
  {
    title: "任务与看板操作",
    items: [
      { label: "新建任务", keys: ["C"] },
      { label: "切换看板 / 列表视图", keys: ["V"] },
      { label: "在当前视图中筛选", keys: ["F"] },
      { label: "关闭详情抽屉或弹窗", keys: ["Esc"] },
    ],
  },
  {
    title: "对话与 Agent",
    items: [
      { label: "发送消息", keys: ["Enter"] },
      { label: "消息内换行", keys: ["Shift", "Enter"] },
      { label: "在对话中查找", keys: ["⌘", "F"] },
      { label: "切换侧边栏", keys: ["⌘", "\\"] },
    ],
  },
] as const;

/** Reference table of keyboard shortcuts across chats, tasks and settings. */
export function ShortcutsSettings() {
  return (
    <SettingsSection
      title={<Trans>快捷键</Trans>}
      description={<Trans>使用键盘快捷键在任务、收件箱、Agent 对话和设置之间快速切换。</Trans>}
    >
      {SHORTCUT_GROUPS.map((group) => (
        <SettingsCardBlock key={group.title} title={group.title}>
          <ul className="divide-y divide-border">
            {group.items.map((item) => (
              <li
                key={item.label}
                className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
              >
                <span className="text-body">{item.label}</span>
                <span className="flex items-center gap-1">
                  {item.keys.map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </SettingsCardBlock>
      ))}
    </SettingsSection>
  );
}
