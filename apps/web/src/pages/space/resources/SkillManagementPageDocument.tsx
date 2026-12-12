import { Trans, useLingui } from "@lingui/react/macro";
import type { AgentSkill, AgentSkillCatalogEntry, CapabilityInstall } from "@rakazo/contracts";
import { UpdateAgentSkillInput } from "@rakazo/contracts";
import { buildSkillMd, ClientError, installedPluginSkills, parseSkillMd } from "@rakazo/core";
import {
  Button,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FormActions,
  Input,
  SectionHeading,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FilePlus, PenLine, Trash2, Upload } from "lucide-react";
import { useId, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { AvailabilityControl } from "../../../components/integrations/space-availability";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { hasSkillAssignment } from "./SkillManagementPageAssignment";

type DocumentProps = {
  entry?: AgentSkillCatalogEntry;
  entries: AgentSkillCatalogEntry[];
  install?: CapabilityInstall;
  onClose: () => void;
  onSaved: (skillId: string) => void;
  onAssignment: (skillId: string) => void;
  onPack: (installId: string) => void;
};

type Draft = {
  name: string;
  description: string;
  body: string;
  frontmatter?: Record<string, unknown>;
};
type Edit = { mode: "new" | "copy" | "edit"; draft: Draft; original?: AgentSkill };
type Attachment = NonNullable<UpdateAgentSkillInput["file"]>;

function toDraft(skill: AgentSkill, copy: boolean): Draft {
  const parsed = parseSkillMd(skill.content);
  const value =
    "error" in parsed
      ? { name: skill.name, description: skill.description, body: skill.content }
      : parsed;
  return { ...value, name: copy ? "" : value.name };
}

export async function readSkillDocument(files: readonly File[]): Promise<Draft | null> {
  const { openAgentImportArchive, looksLikeCredential, containsRandomToken } = await import(
    "@rakazo/core/agent-import"
  );
  const [file] = files;
  if (!file) return null;
  let content: string;
  if (files.length === 1 && !file.webkitRelativePath && /\.zip$/i.test(file.name)) {
    if (file.size > 16 * 1024 * 1024) return null;
    const archive = openAgentImportArchive(new Uint8Array(await file.arrayBuffer()), undefined, {
      findHome: false,
    });
    const paths = archive.paths.filter((path) => path.split("/").at(-1) === "SKILL.md");
    if (paths.length !== 1) return null;
    content = new TextDecoder("utf-8", { fatal: true }).decode(archive.readBytes(paths[0]!));
  } else {
    const documents = files.filter((entry) => entry.name.toLowerCase() === "skill.md");
    if (documents.length !== 1 || documents[0]!.size > 400_000) return null;
    content = new TextDecoder("utf-8", { fatal: true }).decode(await documents[0]!.arrayBuffer());
  }
  if (content.length > 100_000 || looksLikeCredential(content) || containsRandomToken(content))
    return null;
  const parsed = parseSkillMd(content);
  return "error" in parsed ? null : parsed;
}

export function SkillDocumentDialog({
  entry,
  entries,
  install,
  onClose,
  onSaved,
  onAssignment,
  onPack,
}: DocumentProps) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const field = useId();
  const [edit, setEdit] = useState<Edit | null>(
    entry ? null : { mode: "new", draft: { name: "", description: "", body: "" } },
  );
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [reading, setReading] = useState(false);
  const [confirmation, setConfirmation] = useState<"remove" | "file" | "discard" | null>(null);
  const detail = useQuery({
    ...queries.agentSkills.get.queryOptions({ input: { skillId: entry?.id } }),
    enabled: Boolean(entry),
    refetchOnMount: "always",
  });
  const skill = entry && !detail.isError && detail.data?.id === entry.id ? detail.data : undefined;
  const writable = skill?.source === "user" && !skill.readOnly;
  const files =
    install &&
    installedPluginSkills(install.config)?.find(({ name }) => name === skill?.name)?.files;
  const invalidate = [
    queries.agentSkills.key(),
    queries.availability.items.key(),
    queries.routines.list.key(),
  ];
  const save = useSave({
    save: async (
      change:
        | { write: "create"; content: string }
        | {
            write: "update" | "remove" | "file";
            original: AgentSkill;
            content?: string;
            file?: Attachment;
          },
      rpc,
    ) => {
      if (change.write === "create") return rpc.agentSkills.create({ content: change.content });
      const skillId = change.original.id;
      const current = await rpc.agentSkills.get({ skillId });
      if (
        current.readOnly ||
        current.source !== "user" ||
        current.updatedAt !== change.original.updatedAt ||
        current.content !== change.original.content
      ) {
        throw new ClientError("CONFLICT", t`技能已变更，请重新打开并核对后再保存。`);
      }
      if (change.write === "remove") {
        await rpc.agentSkills.remove({ skillId });
        return null;
      }
      return rpc.agentSkills.update(
        change.write === "file"
          ? { skillId, file: change.file }
          : { skillId, content: change.content },
      );
    },
    stale: invalidate,
    failed: t`技能未能保存`,
    onFailed: () => setConfirmation(null),
    onSaved: (saved, change) => {
      setConfirmation(null);
      if (!saved) {
        toast.success(t`技能已删除`);
        onClose();
        return;
      }
      client.setQueryData(
        queries.agentSkills.get.queryKey({ input: { skillId: saved.id } }),
        saved,
      );
      toast.success(change.write === "file" ? t`附属文件已保存` : t`技能已保存`);
      setEdit(null);
      setAttachment(null);
      onSaved(saved.id);
    },
  });
  const busy = save.pending || reading;
  const draft = edit?.draft;
  const conflict =
    draft &&
    entries.some(
      (item) =>
        item.id !== edit?.original?.id &&
        item.name.toLowerCase() === draft.name.trim().toLowerCase(),
    );
  const stale = edit?.original && (!writable || skill?.updatedAt !== edit.original.updatedAt);
  const fileValid =
    attachment &&
    skill &&
    UpdateAgentSkillInput.safeParse({ skillId: skill.id, file: attachment }).success;
  const dirty = edit?.original
    ? JSON.stringify(toDraft(edit.original, false)) !== JSON.stringify(draft)
    : Boolean(
        draft?.name || draft?.description || draft?.body || attachment?.path || attachment?.content,
      );
  const title = edit
    ? edit.mode === "new"
      ? t`新建技能`
      : edit.mode === "copy"
        ? t`复制技能`
        : t`编辑技能`
    : attachment
      ? t`新增或替换附属文件`
      : entry?.name;
  function cancel() {
    if (!entry) return onClose();
    setEdit(null);
    setAttachment(null);
  }
  function update(next: Partial<Draft>) {
    setEdit((value) => value && { ...value, draft: { ...value.draft, ...next } });
  }
  async function importDocument(files: File[]) {
    if (!files.length) return;
    setReading(true);
    try {
      const imported = await readSkillDocument(files);
      if (!imported) {
        toast.error(t`请选择只含一个有效 SKILL.md 的文件夹、ZIP 或文档，并检查是否含敏感信息。`);
        return;
      }
      setEdit({ mode: "new", draft: imported });
    } catch {
      toast.error(t`无法读取技能文档，请检查文件格式与大小。`);
    } finally {
      setReading(false);
    }
  }
  return (
    <OverlayDialog
      title={title}
      size="lg"
      closeDisabled={busy}
      onClose={() => (dirty ? setConfirmation("discard") : onClose())}
      testId="skill-document"
    >
      {draft && edit ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || conflict || stale || !draft.name.trim() || !draft.description.trim())
              return;
            const content = buildSkillMd(draft);
            if (content.length > 100_000) return toast.error(t`技能文档不能超过 100000 个字符。`);
            save.run(
              edit.original
                ? { write: "update", original: edit.original, content }
                : { write: "create", content },
            );
          }}
        >
          <FieldGroup>
            {edit.mode === "new" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {[false, true].map((directory) => {
                    const picker = `${field}-${directory ? "folder" : "file"}`;
                    return (
                      <div key={picker}>
                        <input
                          type="file"
                          id={picker}
                          hidden
                          multiple={directory}
                          accept={directory ? undefined : ".md,.zip"}
                          ref={(node) => {
                            if (directory) node?.setAttribute("webkitdirectory", "");
                          }}
                          onChange={(event) => {
                            void importDocument(Array.from(event.target.files ?? []));
                            event.target.value = "";
                          }}
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => document.getElementById(picker)?.click()}
                        >
                          <Upload data-icon="inline-start" />
                          {directory ? t`选择文件夹` : t`导入 SKILL.md 或 ZIP`}
                        </Button>
                      </div>
                    );
                  })}
                </div>
                <p className="text-label text-muted-foreground">
                  <Trans>仅导入 SKILL.md。保存后可单独添加引用文件。</Trans>
                </p>
              </div>
            ) : null}
            {edit.mode === "copy" ? (
              <Notice tone="warning">
                <Trans>副本只包含技能文档，请核对附属文件和工具依赖。</Trans>
              </Notice>
            ) : null}
            {stale ? (
              <Notice tone="warning">
                <Trans>原技能已变更，请先保留修改并重新打开。</Trans>
              </Notice>
            ) : null}
            <Field>
              <FieldLabel htmlFor={`${field}-name`}>
                <Trans>技能名称</Trans>
              </FieldLabel>
              <Input
                id={`${field}-name`}
                value={draft.name}
                onChange={(event) => update({ name: event.target.value })}
                required
                disabled={busy}
                maxLength={80}
                aria-invalid={Boolean(conflict)}
              />
              {conflict ? (
                <FieldError>
                  <Trans>已有同名技能，请换一个名称。</Trans>
                </FieldError>
              ) : null}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${field}-description`}>
                <Trans>适用场景</Trans>
              </FieldLabel>
              <Textarea
                id={`${field}-description`}
                value={draft.description}
                onChange={(event) => update({ description: event.target.value })}
                required
                disabled={busy}
                maxLength={2000}
                rows={2}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${field}-body`}>
                <Trans>执行说明</Trans>
              </FieldLabel>
              <Textarea
                id={`${field}-body`}
                className="min-h-40 font-mono text-body-sm"
                value={draft.body}
                onChange={(event) => update({ body: event.target.value })}
                disabled={busy}
                rows={9}
                maxLength={100000}
              />
            </Field>
            {!edit.original ? (
              <p className="text-label text-muted-foreground">
                <Trans>新建技能默认在你的全部空间可用，保存后可调整范围。</Trans>
              </p>
            ) : null}
            <FormActions>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => (dirty ? setConfirmation("discard") : cancel())}
              >
                <Trans>取消</Trans>
              </Button>
              <Button
                type="submit"
                disabled={Boolean(
                  busy ||
                    conflict ||
                    stale ||
                    !dirty ||
                    !draft.name.trim() ||
                    !draft.description.trim(),
                )}
              >
                {busy ? <Spinner /> : null}
                <Trans>保存技能</Trans>
              </Button>
            </FormActions>
          </FieldGroup>
        </form>
      ) : detail.error ? (
        <Notice tone="error">
          {errorText(detail.error, t`无法加载技能`)}{" "}
          <Button variant="text" onClick={() => void detail.refetch()}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : !skill ? (
        <Spinner aria-label={t`正在读取技能`} />
      ) : attachment && writable ? (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${field}-path`}>
              <Trans>相对路径</Trans>
            </FieldLabel>
            <Input
              id={`${field}-path`}
              value={attachment.path}
              maxLength={240}
              placeholder="references/guide.md"
              disabled={busy}
              onChange={(event) => setAttachment({ ...attachment, path: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${field}-file`}>
              <Trans>纯文本内容</Trans>
            </FieldLabel>
            <Textarea
              id={`${field}-file`}
              rows={12}
              className="min-h-48 font-mono text-body-sm"
              value={attachment.content}
              disabled={busy}
              onChange={(event) => setAttachment({ ...attachment, content: event.target.value })}
            />
            {attachment.path && !fileValid ? (
              <FieldError>
                <Trans>
                  请核对文件路径和内容。仅支持 100000 字节以内的文本，不能替换 SKILL.md。
                </Trans>
              </FieldError>
            ) : null}
          </Field>
          <FormActions>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => (dirty ? setConfirmation("discard") : cancel())}
            >
              <Trans>取消</Trans>
            </Button>
            <Button disabled={busy || !fileValid} onClick={() => setConfirmation("file")}>
              <Trans>保存文件</Trans>
            </Button>
          </FormActions>
        </FieldGroup>
      ) : (
        <div className="space-y-5">
          <p className="whitespace-pre-wrap break-words text-body">{skill.description}</p>
          <div className="flex flex-wrap items-center gap-2 text-label text-muted-foreground">
            {skill.organization ? <Trans>组织共享</Trans> : null}
            {skill.readOnly ? <Trans>只读</Trans> : null}
            {skill.source !== "builtin" ? (
              <time dateTime={skill.updatedAt}>
                <Trans>更新于 {new Date(skill.updatedAt).toLocaleString()}</Trans>
              </time>
            ) : null}
            {writable && !skill.organization ? (
              <AvailabilityControl
                kind="skill"
                id={skill.id}
                availability={skill.availability}
                onChanged={() =>
                  Promise.all(
                    [queries.agentSkills.key(), queries.availability.items.key()].map((queryKey) =>
                      client.invalidateQueries({ queryKey }),
                    ),
                  )
                }
              />
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {hasSkillAssignment(skill) ? (
              <Button variant="secondary" onClick={() => onAssignment(skill.id)}>
                <Trans>Agent 授权</Trans>
              </Button>
            ) : null}
            {install ? (
              <Button variant="secondary" onClick={() => onPack(install.id)}>
                <Trans>管理技能包</Trans>
              </Button>
            ) : null}
            {writable ? (
              <Button variant="secondary" onClick={() => setAttachment({ path: "", content: "" })}>
                <FilePlus data-icon="inline-start" />
                <Trans>新增或替换文件</Trans>
              </Button>
            ) : null}
          </div>
          <div className="space-y-2">
            <SectionHeading variant="label">SKILL.md</SectionHeading>
            <pre
              className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-4 font-mono text-body-sm"
              dir="auto"
            >
              {skill.content}
            </pre>
          </div>
          {files?.length ? (
            <div>
              <SectionHeading variant="label">
                <Trans>附属文件</Trans>
              </SectionHeading>
              <ul>
                {files.map((path) => (
                  <li className="break-all font-mono text-body-sm" key={path}>
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <FormActions
            destructive={
              writable ? (
                <Button
                  variant="destructive-secondary"
                  disabled={busy}
                  onClick={() => setConfirmation("remove")}
                >
                  <Trash2 data-icon="inline-start" />
                  <Trans>删除技能</Trans>
                </Button>
              ) : null
            }
          >
            <Button
              variant="secondary"
              onClick={() => setEdit({ mode: "copy", draft: toDraft(skill, true) })}
            >
              <Copy data-icon="inline-start" />
              <Trans>复制后编辑</Trans>
            </Button>
            {writable ? (
              <Button
                disabled={busy}
                onClick={() =>
                  setEdit({ mode: "edit", original: skill, draft: toDraft(skill, false) })
                }
              >
                <PenLine data-icon="inline-start" />
                <Trans>编辑</Trans>
              </Button>
            ) : null}
          </FormActions>
        </div>
      )}
      {confirmation ? (
        <ConfirmDialog
          title={
            confirmation === "remove"
              ? t`删除“${skill?.name}”？`
              : confirmation === "discard"
                ? t`放弃未保存的修改？`
                : t`写入“${attachment?.path}”？`
          }
          description={
            confirmation === "remove"
              ? t`这会从所有可用空间删除技能及附属文件。若只需停止使用，请调整 Agent 授权。`
              : confirmation === "file"
                ? t`相同路径的已有内容将被覆盖，当前无法预览原文件。`
                : undefined
          }
          confirmLabel={
            confirmation === "remove"
              ? t`确定删除`
              : confirmation === "discard"
                ? t`放弃修改`
                : t`确认写入`
          }
          busy={busy}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            if (confirmation === "discard") {
              setConfirmation(null);
              cancel();
            } else if (skill && writable && confirmation === "remove")
              save.run({ write: "remove", original: skill });
            else if (skill && writable && attachment && fileValid)
              save.run({ write: "file", original: skill, file: attachment });
          }}
        />
      ) : null}
    </OverlayDialog>
  );
}
