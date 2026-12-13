import { Trans, useLingui } from "@lingui/react/macro";
import type { UserWorkspaceSettings, WorkspaceDensity, WorkspaceTheme } from "@rakazo/contracts";
import { WORKSPACE_DENSITIES, WORKSPACE_THEMES } from "@rakazo/contracts";
import { Button, FieldLabel, OptionSelect, Switch } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Monitor, Moon, Palette, Sun, Type, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { applyWorkspacePreferences } from "./apply-workspace-preferences";
import { SettingsCardBlock, SettingsSection } from "./SettingsSection";

const THEME_META: Record<
  WorkspaceTheme,
  { label: string; description: string; icon: typeof Sun; applies: "light" | "dark" | null }
> = {
  system: {
    label: "跟随系统",
    description: "随操作系统在浅色和深色之间切换。",
    icon: Monitor,
    applies: null,
  },
  light: { label: "浅色", description: "明亮的浅灰蓝界面。", icon: Sun, applies: "light" },
  dark: { label: "深色", description: "低亮度的深色界面。", icon: Moon, applies: "dark" },
  "magic-blue": {
    label: "魔法蓝",
    description: "带蓝色光晕的深色主题。",
    icon: Palette,
    applies: "dark",
  },
  "classic-dark": {
    label: "经典深色",
    description: "对比更强的传统深色主题。",
    icon: Moon,
    applies: "dark",
  },
};

const DENSITY_META: Record<WorkspaceDensity, { label: string; description: string }> = {
  compact: { label: "紧凑", description: "在一屏内显示更多任务和消息。" },
  default: { label: "默认", description: "均衡的间距与可读性。" },
  comfortable: { label: "宽松", description: "更大的行距，阅读更轻松。" },
};

/** Appearance and behaviour of this account's workspace, applied across devices. */
export function PreferencesSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.workspaceSettings.user.get.queryOptions());
  const orgQuery = useQuery(queries.workspaceSettings.org.get.queryOptions());
  const [draft, setDraft] = useState<UserWorkspaceSettings | null>(null);
  const titleId = useId();
  useEffect(() => {
    if (query.data) setDraft(query.data);
  }, [query.data]);
  const key = queries.workspaceSettings.user.get.queryKey();
  const save = useSave({
    save: (input: UserWorkspaceSettings, rpc) => rpc.workspaceSettings.user.save(input),
    stale: [key],
    onSaved: (saved) => {
      applyWorkspacePreferences(saved, orgQuery.data?.defaultLanguage);
    },
    failed: t`Could not save preferences.`,
  });
  if (query.isPending || !draft) return null;
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  const dirty =
    draft.theme !== query.data.theme ||
    draft.language !== query.data.language ||
    draft.density !== query.data.density ||
    draft.autoOpenSessionOnAssign !== query.data.autoOpenSessionOnAssign ||
    draft.autoOpenSessionOnCommand !== query.data.autoOpenSessionOnCommand ||
    JSON.stringify(draft.notificationChannels) !== JSON.stringify(query.data.notificationChannels);
  return (
    <SettingsSection
      title={<Trans>偏好设置</Trans>}
      description={<Trans>主题、语言、密度和任务会话的默认行为。</Trans>}
      actions={
        <Button
          disabled={!dirty || save.pending}
          onClick={() =>
            save.run({ ...draft, notificationChannels: query.data.notificationChannels })
          }
        >
          {save.pending ? <Trans>保存中…</Trans> : <Trans>保存更改</Trans>}
        </Button>
      }
    >
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      <SettingsCardBlock title={<Trans>外观</Trans>}>
        <div className="flex flex-col gap-4">
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend id={titleId} className="sr-only">
              <Trans>主题</Trans>
            </legend>
            {WORKSPACE_THEMES.map((theme) => {
              const meta = THEME_META[theme];
              const Icon = meta.icon;
              const selected = draft.theme === theme;
              return (
                <button
                  key={theme}
                  type="button"
                  className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                    selected ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
                  }`}
                  onClick={() => setDraft({ ...draft, theme })}
                >
                  <span
                    className={`flex size-9 shrink-0 items-center justify-center rounded-md ${
                      meta.applies === "dark"
                        ? "bg-slate-900 text-slate-100"
                        : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-body font-medium">{meta.label}</span>
                    <span className="mt-0.5 block text-caption text-muted-foreground">
                      {meta.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </fieldset>
        </div>
      </SettingsCardBlock>
      <SettingsCardBlock title={<Trans>语言与密度</Trans>}>
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="flex items-center gap-1.5 text-body font-medium">
                <Type className="size-4 text-muted-foreground" />
                <Trans>界面语言</Trans>
              </p>
              <p className="mt-0.5 text-caption text-muted-foreground">
                <Trans>切换后立即生效，并同步到此账号的其他设备。</Trans>
              </p>
            </div>
            <OptionSelect
              aria-label={t`界面语言`}
              value={draft.language}
              options={[
                { value: "zh-CN", label: "简体中文" },
                { value: "en", label: "English" },
              ]}
              onValueChange={(language) =>
                setDraft({ ...draft, language: language as UserWorkspaceSettings["language"] })
              }
            />
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
            <div>
              <p className="text-body font-medium">
                <Trans>界面密度</Trans>
              </p>
              <p className="mt-0.5 text-caption text-muted-foreground">
                {DENSITY_META[draft.density].description}
              </p>
            </div>
            <OptionSelect
              aria-label={t`界面密度`}
              value={draft.density}
              options={WORKSPACE_DENSITIES.map((density) => ({
                value: density,
                label: DENSITY_META[density].label,
              }))}
              onValueChange={(density) => setDraft({ ...draft, density })}
            />
          </div>
        </div>
      </SettingsCardBlock>
      <SettingsCardBlock
        title={<Trans>任务会话</Trans>}
        description={<Trans>任务需要你处理时，是否自动打开对应会话。</Trans>}
      >
        <div className="flex flex-col gap-4">
          <SwitchRow
            id="pref-open-on-assign"
            label={<Trans>分配给我时自动打开任务会话</Trans>}
            description={<Trans>任务被指派给当前账号后，自动切换到它的会话。</Trans>}
            checked={draft.autoOpenSessionOnAssign}
            onChange={(autoOpenSessionOnAssign) => setDraft({ ...draft, autoOpenSessionOnAssign })}
          />
          <SwitchRow
            id="pref-open-on-command"
            label={<Trans>收到指令时自动打开任务会话</Trans>}
            description={<Trans>通过命令或自动化触发任务时，自动打开会话。</Trans>}
            checked={draft.autoOpenSessionOnCommand}
            onChange={(autoOpenSessionOnCommand) =>
              setDraft({ ...draft, autoOpenSessionOnCommand })
            }
          />
          <p className="flex items-start gap-1.5 border-t border-border pt-3 text-caption text-muted-foreground">
            <Zap className="mt-0.5 size-3.5 shrink-0" />
            <Trans>关闭后，这些任务仍会进入收件箱，你可以稍后统一处理。</Trans>
          </p>
        </div>
      </SettingsCardBlock>
    </SettingsSection>
  );
}

function SwitchRow({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string;
  label: ReactNode;
  description: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <FieldLabel htmlFor={id} className="text-body font-medium">
          {label}
        </FieldLabel>
        <p className="mt-0.5 text-caption text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
