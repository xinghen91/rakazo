import { Trans, useLingui } from "@lingui/react/macro";
import type { OrgLanguage, SaveOrgProfileSettings } from "@rakazo/contracts";
import {
  Button,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  OptionSelect,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Notice } from "../../../components/Notice";
import { UI_LOCALE_STORAGE_KEY } from "../../../lib/locale/ui-locale";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { applyOrgDefaultLanguage } from "./apply-workspace-preferences";
import { ReadOnlyNotice, SettingsCardBlock, SettingsSection } from "./SettingsSection";

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: OrgLanguage; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en", label: "English" },
];

const PRIORITY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "4", label: "4 级（无最低档）" },
  { value: "5", label: "5 级（含最低档）" },
];

/** Organization profile: name, URL slug, description, default language and priority levels. */
export function OrgGeneralSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.workspaceSettings.org.get.queryOptions());
  const [draft, setDraft] = useState<SaveOrgProfileSettings | null>(null);
  useEffect(() => {
    if (query.data) {
      setDraft({
        name: query.data.name,
        slug: query.data.slug,
        description: query.data.description,
        defaultLanguage: query.data.defaultLanguage,
        priorityLevels: query.data.priorityLevels,
      });
    }
  }, [query.data]);
  const save = useSave({
    save: (input: SaveOrgProfileSettings, rpc) => rpc.workspaceSettings.org.save(input),
    stale: [queries.workspaceSettings.org.get.queryKey()],
    onSaved: (saved) => {
      let hasExplicitUserLocale = false;
      try {
        hasExplicitUserLocale = Boolean(localStorage.getItem(UI_LOCALE_STORAGE_KEY));
      } catch {
        hasExplicitUserLocale = false;
      }
      applyOrgDefaultLanguage(saved.defaultLanguage, hasExplicitUserLocale);
    },
    failed: t`Could not save organization settings.`,
  });
  if (query.isPending || !draft) return null;
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  const canManage = query.data.canManage;
  const dirty =
    draft.name !== query.data.name ||
    draft.slug !== query.data.slug ||
    draft.description !== query.data.description ||
    draft.defaultLanguage !== query.data.defaultLanguage ||
    draft.priorityLevels !== query.data.priorityLevels;
  return (
    <SettingsSection
      title={<Trans>组织设置</Trans>}
      description={<Trans>管理此工作空间的名称、地址、默认语言和任务优先级。</Trans>}
      actions={
        canManage ? (
          <>
            <Button
              variant="ghost"
              disabled={!dirty || save.pending}
              onClick={() =>
                setDraft({
                  name: query.data.name,
                  slug: query.data.slug,
                  description: query.data.description,
                  defaultLanguage: query.data.defaultLanguage,
                  priorityLevels: query.data.priorityLevels,
                })
              }
            >
              <Trans>还原</Trans>
            </Button>
            <Button
              disabled={!dirty || save.pending}
              onClick={() =>
                save.run({
                  name: draft.name.trim(),
                  slug: draft.slug.trim(),
                  description: draft.description.trim(),
                  defaultLanguage: draft.defaultLanguage,
                  priorityLevels: draft.priorityLevels,
                })
              }
            >
              {save.pending ? <Trans>保存中…</Trans> : <Trans>保存更改</Trans>}
            </Button>
          </>
        ) : null
      }
    >
      {!canManage ? (
        <ReadOnlyNotice>
          <Trans>只有组织所有者和管理员可以更改这些设置。</Trans>
        </ReadOnlyNotice>
      ) : null}
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      <SettingsCardBlock title={<Trans>组织资料</Trans>}>
        <div className="flex flex-col gap-5">
          <Field data-invalid={save.error ? true : undefined}>
            <FieldLabel htmlFor="org-name">
              <Trans>组织名称</Trans>
            </FieldLabel>
            <Input
              id="org-name"
              value={draft.name}
              maxLength={80}
              disabled={!canManage || save.pending}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
            <FieldDescription>
              <Trans>显示在邀请、邮件和每个空间的工作空间切换器中。</Trans>
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="org-slug">
              <Trans>组织 URL</Trans>
            </FieldLabel>
            <div className="flex items-center gap-2">
              <span className="text-caption text-muted-foreground">rakazo.app/</span>
              <Input
                id="org-slug"
                value={draft.slug}
                maxLength={80}
                disabled={!canManage || save.pending}
                onChange={(event) => setDraft({ ...draft, slug: event.target.value })}
              />
            </div>
            <FieldDescription>
              <Trans>仅使用小写字母、数字和连字符。</Trans>
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="org-description">
              <Trans>组织描述</Trans>
            </FieldLabel>
            <Textarea
              id="org-description"
              value={draft.description}
              maxLength={500}
              rows={3}
              disabled={!canManage || save.pending}
              placeholder={t`这个组织负责什么？`}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </Field>
        </div>
      </SettingsCardBlock>
      <SettingsCardBlock
        title={<Trans>默认值</Trans>}
        description={<Trans>新空间和新成员从这里开始。</Trans>}
      >
        <div className="flex flex-col gap-5">
          <Field>
            <FieldLabel htmlFor="org-language">
              <Trans>组织默认语言</Trans>
            </FieldLabel>
            <OptionSelect
              id="org-language"
              value={draft.defaultLanguage}
              options={LANGUAGE_OPTIONS}
              disabled={!canManage || save.pending}
              onValueChange={(defaultLanguage) => setDraft({ ...draft, defaultLanguage })}
            />
            <FieldDescription>
              <Trans>用于邀请邮件、新建任务类型与状态名称。</Trans>
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="org-priority-levels">
              <Trans>任务优先级级别</Trans>
            </FieldLabel>
            <OptionSelect
              id="org-priority-levels"
              value={String(draft.priorityLevels)}
              options={PRIORITY_OPTIONS}
              disabled={!canManage || save.pending}
              onValueChange={(value) =>
                setDraft({ ...draft, priorityLevels: value === "5" ? 5 : 4 })
              }
            />
            <FieldDescription>
              <Trans>4 级为紧急、高、普通、低。5 级额外提供最低档。</Trans>
            </FieldDescription>
          </Field>
        </div>
      </SettingsCardBlock>
    </SettingsSection>
  );
}
