import { Trans, useLingui } from "@lingui/react/macro";
import {
  Button,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  OptionSelect,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { authClient } from "../../../lib/auth/auth";
import { timezoneOptions } from "../../../lib/locale/local-timezone";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { SettingsCardBlock, SettingsSection } from "./SettingsSection";

/** Personal profile settings: display name, email, and IANA timezone. */
export function ProfileSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const meQuery = useQuery(queries.me.queryOptions());
  const nameId = useId();
  const tzId = useId();
  const [nameDraft, setNameDraft] = useState("");
  const [tzDraft, setTzDraft] = useState("Asia/Shanghai");

  useEffect(() => {
    if (meQuery.data) {
      setNameDraft(meQuery.data.name || "");
      setTzDraft(
        meQuery.data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      );
    }
  }, [meQuery.data]);

  const save = useSave({
    save: async (input: { name: string; timezone: string }, rpc) => {
      if (meQuery.data && input.name !== meQuery.data.name) {
        const res = await authClient.updateUser({ name: input.name });
        if (res && "error" in res && res.error) {
          throw new Error(res.error.message || t`Could not update display name.`);
        }
      }
      if (meQuery.data && input.timezone !== (meQuery.data.timezone ?? "")) {
        await rpc.preferences.update({ timezone: input.timezone });
      }
      await queryClient.invalidateQueries({ queryKey: queries.me.queryKey() });
      return input;
    },
    onSaved: () => toast(t`个人资料已保存`),
    failed: t`Could not save profile.`,
  });

  if (meQuery.isPending) return null;
  if (meQuery.error) return <Notice tone="error">{errorText(meQuery.error)}</Notice>;
  const me = meQuery.data;
  const initialTz = me.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const dirty = nameDraft.trim() !== (me.name || "") || tzDraft !== initialTz;

  return (
    <SettingsSection
      title={<Trans>个人资料</Trans>}
      description={<Trans>管理你在空间、任务评论和通知中显示的个人身份信息。</Trans>}
      actions={
        <Button
          disabled={!dirty || save.pending || !nameDraft.trim()}
          onClick={() => save.run({ name: nameDraft.trim(), timezone: tzDraft })}
        >
          {save.pending ? <Trans>保存中…</Trans> : <Trans>保存更改</Trans>}
        </Button>
      }
    >
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      <SettingsCardBlock title={<Trans>基本信息</Trans>}>
        <div className="flex flex-col gap-5">
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>显示名称</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              value={nameDraft}
              maxLength={80}
              disabled={save.pending}
              onChange={(event) => setNameDraft(event.target.value)}
            />
            <FieldDescription>
              <Trans>会显示在任务处理人、评论和成员列表中。</Trans>
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>
              <Trans>登录邮箱</Trans>
            </FieldLabel>
            <Input value={me.email} disabled readOnly />
          </Field>
          <Field>
            <FieldLabel htmlFor={tzId}>
              <Trans>时区</Trans>
            </FieldLabel>
            <OptionSelect
              id={tzId}
              value={tzDraft}
              disabled={save.pending}
              options={timezoneOptions(tzDraft).map((zone) => ({
                value: zone,
                label: zone.replaceAll("_", " "),
              }))}
              onValueChange={setTzDraft}
            />
            <FieldDescription>
              <Trans>用于定时自动化、日程提醒和到期时间展示。</Trans>
            </FieldDescription>
          </Field>
        </div>
      </SettingsCardBlock>
    </SettingsSection>
  );
}
