import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, CreateGroupInput, Group, UpdateGroupInput } from "@rakazo/contracts";
import { GROUP_MEMBER_MAX, GROUP_MEMBER_MIN, GROUP_NAME_MAX_LENGTH } from "@rakazo/contracts";
import {
  BotAvatar,
  Button,
  Checkbox,
  Input,
  SectionHeading,
  Switch,
  Textarea,
} from "@rakazo/ui-web";
import { Label } from "@rakazo/ui-web/components/ui/label";
import { Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Notice } from "../../components/Notice";
import { selectedSpaceId } from "../../lib/query/rpc";
import { useBoundSpaceId } from "../../lib/query/space-rpc";
import { errorCode, errorText } from "../../lib/query/user-error";
import { useEventListener } from "../../lib/use-event-listener";
import { DeleteItemDialog } from "../shell/create-delete-dialogs";
import { PanelHeader, panelBodyFill } from "../shell/panel-header";
import { crewCandidates, useCrewLeader } from "./crews/CrewLeader";

function validSelection(name: string, selected: readonly string[]) {
  return (
    Boolean(name.trim()) &&
    selected.length >= GROUP_MEMBER_MIN &&
    selected.length <= GROUP_MEMBER_MAX
  );
}

function sameMembers(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false;
  const rightIds = new Set(right);
  return left.every((id) => rightIds.has(id));
}

function MemberPicker({
  bots,
  selected,
  onChange,
  onOpenBot,
  initiallyExpanded = false,
}: {
  bots: Bot[];
  selected: string[];
  onChange: (selected: string[]) => void;
  onOpenBot?: (botId: string) => void;
  initiallyExpanded?: boolean;
}) {
  const { t } = useLingui();
  const listId = useId();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [query, setQuery] = useState("");
  // Every bot ever selected this session, picked here or arriving with a
  // refreshed group, stays listed when collapsed, so an unchecked member
  // remains re-checkable until the form is saved.
  const [everPicked, setEverPicked] = useState<ReadonlySet<string>>(() => new Set(selected));
  if (selected.some((id) => !everPicked.has(id))) {
    setEverPicked(new Set([...everPicked, ...selected]));
  }
  const selectable = useMemo(
    () => bots.filter((bot) => !bot.archivedAt && bot.access !== "selected"),
    [bots],
  );
  // The filter field only exists in the expanded view; never let a stale
  // query hide members when the list is collapsed.
  const needle = expanded ? query.trim().toLowerCase() : "";
  const visible = useMemo(() => {
    const base = expanded ? selectable : selectable.filter((bot) => everPicked.has(bot.id));
    if (!needle) return base;
    return base.filter((bot) => bot.name.toLowerCase().includes(needle));
  }, [expanded, selectable, everPicked, needle]);

  function toggle(botId: string) {
    if (selected.includes(botId)) {
      onChange(selected.filter((id) => id !== botId));
    } else if (selected.length < GROUP_MEMBER_MAX) {
      onChange([...selected, botId]);
    }
  }

  return (
    <div className="mt-5 flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between">
        <span className="text-body text-muted-foreground">
          <Trans>Members ({selected.length})</Trans>
        </span>
        <Button
          variant="text"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
          className="font-normal"
        >
          {expanded ? <Trans>Show selected</Trans> : <Trans>Show all</Trans>}
        </Button>
      </div>
      {expanded ? (
        <>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t`Filter bots`}
            aria-label={t`Filter bots`}
            className="mt-2"
          />
          <p className="mt-2 text-body text-muted-foreground">
            <Trans>
              Pick {GROUP_MEMBER_MIN}–{GROUP_MEMBER_MAX}
            </Trans>
          </p>
        </>
      ) : null}
      <div id={listId} className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
        {visible.map((bot) => {
          const checked = selected.includes(bot.id);
          return (
            <div
              key={bot.id}
              className={`flex w-full items-center rounded-xl px-2.5 py-2.5 ${
                checked ? "bg-accent" : "hover:bg-accent"
              }`}
            >
              <button
                type="button"
                onClick={() => onOpenBot?.(bot.id)}
                className="flex min-w-0 flex-1 items-center gap-3 text-start"
              >
                <BotAvatar
                  avatarSet={bot.avatarSet}
                  color={bot.color}
                  identity={bot.id}
                  size={32}
                  status={bot.status}
                />
                <span className="flex-1 text-body-lg text-foreground" dir="auto">
                  {bot.name}
                </span>
              </button>
              <Checkbox
                checked={checked}
                aria-label={
                  checked ? t`Remove ${bot.name} from the group` : t`Add ${bot.name} to the group`
                }
                onCheckedChange={() => toggle(bot.id)}
              />
            </div>
          );
        })}
        {visible.length === 0 ? (
          <p className="px-2.5 py-2.5 text-body text-muted-foreground">
            {expanded ? <Trans>No bots match</Trans> : <Trans>No members yet</Trans>}
          </p>
        ) : null}
      </div>
    </div>
  );
}

type CreateGroupProps = {
  bots: Bot[];
  onCancel: () => void;
  onCreate: (input: CreateGroupInput) => Promise<void>;
  onOpenBot?: (botId: string) => void;
};

export function CreateGroupForm(props: CreateGroupProps) {
  const bound = useBoundSpaceId();
  const scope = bound === undefined ? selectedSpaceId() : bound;
  // A default-space shell can have no explicit selection yet.
  const spaces = new Set(props.bots.map((bot) => bot.spaceId));
  const spaceId = scope ?? (spaces.size === 1 ? props.bots[0]?.spaceId : undefined);
  return (
    <NewCrew key={spaceId} {...props} bots={spaceId ? crewCandidates(props.bots, spaceId) : []} />
  );
}

function NewCrew({ bots, onCancel, onCreate, onOpenBot }: CreateGroupProps) {
  const { t } = useLingui();
  const nameId = useId();
  const [name, setName] = useState("");
  const [picked, setSelected] = useState<string[]>([]);
  const selected = picked.filter((id) => bots.some((bot) => bot.id === id));
  if (picked.length !== selected.length) setSelected(selected);
  const [submitting, setSubmitting] = useState(false);
  const leader = useCrewLeader(bots, selected, undefined, submitting);
  const valid = validSelection(name, selected) && !!leader.leaderBotId;
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (submitting || !valid) return;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({ name: name.trim(), botIds: selected, leaderBotId: leader.leaderBotId });
    } catch (cause) {
      setError(errorText(cause, t`Could not create group`));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <PanelHeader>
        <span className="text-body text-muted-foreground">
          <Trans>New group</Trans>
        </span>
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label={t`Cancel new group`}
          onClick={onCancel}
          className="text-muted-foreground"
        >
          <X className="size-4.5" strokeWidth={1.75} />
        </Button>
      </PanelHeader>
      <div className={`flex ${panelBodyFill} min-h-0 flex-col`}>
        {error ? (
          <Notice tone="error" className="mb-3">
            {error}
          </Notice>
        ) : null}
        <Label htmlFor={nameId} className="block text-body text-muted-foreground">
          <Trans>Name</Trans>
          <Input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t`Name this group`}
            maxLength={GROUP_NAME_MAX_LENGTH}
            className="mt-2"
          />
        </Label>
        {leader.field}
        <MemberPicker
          bots={bots}
          selected={selected}
          onChange={setSelected}
          onOpenBot={onOpenBot}
          initiallyExpanded
        />
        <Button
          className="mt-5 w-full"
          disabled={submitting || !valid}
          onClick={() => void create()}
        >
          {submitting ? <Trans>Creating…</Trans> : <Trans>Create group</Trans>}
        </Button>
      </div>
    </>
  );
}

type GroupSettingsProps = {
  group: Group;
  bots: Bot[];
  onSave: (input: Omit<UpdateGroupInput, "groupId">) => Promise<void>;
  onRemove: () => Promise<void>;
  onClose: () => void;
  onOpenBot?: (botId: string) => void;
  /** A full-screen overlay is on top, so Escape belongs to it. */
  covered?: boolean;
  pages?: ReactNode;
};

export function GroupSettings(props: GroupSettingsProps) {
  return <GroupEditor key={JSON.stringify([props.group.spaceId, props.group.id])} {...props} />;
}

function GroupEditor({
  group,
  bots,
  onSave,
  onRemove,
  onClose,
  onOpenBot,
  covered = false,
  pages,
}: GroupSettingsProps) {
  const { t } = useLingui();
  const nameId = useId();
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? "");
  const [instructions, setInstructions] = useState(group.instructions ?? "");
  const [sharedTaskDirectory, setSharedTaskDirectory] = useState(group.sharedTaskDirectory ?? true);
  const [selected, setSelected] = useState(group.members.map((member) => member.botId));
  // The panel can open on a cached group. A refreshed one replaces whatever was not edited, so a
  // save does not send the cached name or members back as a change.
  const [shownGroup, setShownGroup] = useState(group);
  if (group !== shownGroup) {
    setShownGroup(group);
    if (name === shownGroup.name) setName(group.name);
    const shownMembers = shownGroup.members.map((member) => member.botId);
    if (sameMembers(selected, shownMembers)) {
      setSelected(group.members.map((member) => member.botId));
    }
  }
  const [original] = useState(group);
  const [conflict, setConflict] = useState(false);
  const available = crewCandidates(bots, group.spaceId);
  const [saving, setSaving] = useState(false);
  const leader = useCrewLeader(available, selected, group, saving);
  const changed =
    conflict ||
    original.updatedAt !== group.updatedAt ||
    original.leaderBotId !== group.leaderBotId ||
    original.leaderConfirmed !== group.leaderConfirmed ||
    selected.some((id) => !available.some((bot) => bot.id === id));
  const ready = !changed && validSelection(name, selected) && !!leader.leaderBotId;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Closing while a save is in flight would let its completion close the panel
  // again after a reopen. While the delete confirmation or an overlay is open,
  // Escape belongs to it.
  useEventListener(saving || confirmingDelete || covered ? null : window, "keydown", (event) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      onClose();
    }
  });

  async function save() {
    if (saving || !ready) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({
        leaderBotId: leader.leaderBotId,
        expectedUpdatedAt: group.updatedAt,
        expectedBotIds: group.members.map((member) => member.botId),
        name: name.trim() !== group.name ? name.trim() : undefined,
        description:
          description.trim() !== (group.description ?? "") ? description.trim() : undefined,
        instructions:
          instructions.trim() !== (group.instructions ?? "") ? instructions.trim() : undefined,
        sharedTaskDirectory:
          sharedTaskDirectory !== (group.sharedTaskDirectory ?? true)
            ? sharedTaskDirectory
            : undefined,
        botIds: sameMembers(
          selected,
          group.members.map((member) => member.botId),
        )
          ? undefined
          : selected,
      });
    } catch (cause) {
      if (errorCode(cause) === "CONFLICT" || errorCode(cause) === "NOT_FOUND") setConflict(true);
      else setError(errorText(cause, t`Could not save group`));
      return;
    } finally {
      setSaving(false);
    }
    // A save that finishes after the user switched chats must not close
    // whatever panel is open there.
    if (mounted.current) onClose();
  }

  return (
    <>
      <PanelHeader>
        <span className="text-body text-muted-foreground">
          <Trans>Group settings</Trans>
        </span>
        <Button
          variant="floating"
          size="icon-lg"
          aria-label={t`Close panel`}
          disabled={saving}
          onClick={onClose}
        >
          <X className="size-4.5" strokeWidth={1.75} />
        </Button>
      </PanelHeader>
      <div className={`flex ${panelBodyFill} min-h-0 flex-col`}>
        {error ? (
          <Notice tone="error" className="mb-3">
            {error}
          </Notice>
        ) : null}
        <Label htmlFor={nameId} className="block text-body text-muted-foreground">
          <Trans>Name</Trans>
          <Input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={GROUP_NAME_MAX_LENGTH}
            className="mt-2"
          />
        </Label>
        <Label
          htmlFor={`${nameId}-description`}
          className="mt-4 block text-body text-muted-foreground"
        >
          <Trans>Description</Trans>
          <Input
            id={`${nameId}-description`}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={400}
            className="mt-2"
          />
        </Label>
        <Label
          htmlFor={`${nameId}-instructions`}
          className="mt-4 block text-body text-muted-foreground"
        >
          <Trans>Crew instructions</Trans>
          <Textarea
            id={`${nameId}-instructions`}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            maxLength={4000}
            rows={4}
            className="mt-2"
          />
        </Label>
        {changed ? (
          <Notice tone="error" className="mt-3">
            <Trans>小队或成员已变更，请重新打开设置并核对队长。</Trans>
          </Notice>
        ) : null}
        {leader.field}
        <MemberPicker
          bots={available}
          selected={selected}
          onChange={setSelected}
          onOpenBot={onOpenBot}
        />
        <Label
          htmlFor={`${nameId}-shared`}
          className="mt-4 flex items-center justify-between gap-3 text-body"
        >
          <span>
            <Trans>Share the task directory</Trans>
            <span className="mt-0.5 block text-label text-muted-foreground">
              <Trans>
                Members on one machine share the task's directory and its local changes.
              </Trans>
            </span>
          </span>
          <Switch
            id={`${nameId}-shared`}
            aria-label={t`Share the task directory`}
            checked={sharedTaskDirectory}
            onCheckedChange={setSharedTaskDirectory}
          />
        </Label>
        <Button className="mt-5 w-full" disabled={saving || !ready} onClick={() => void save()}>
          {saving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
        </Button>
        {pages ? (
          <section className="mt-6">
            <SectionHeading variant="label" className="mb-2">
              <Trans>Pages</Trans>
            </SectionHeading>
            {pages}
          </section>
        ) : null}
        <Button
          variant="destructive-secondary"
          className="mt-4 w-full"
          disabled={saving}
          onClick={() => setConfirmingDelete(true)}
        >
          <Trash2 data-icon="inline-start" />
          <Trans>Delete group</Trans>
        </Button>
        {confirmingDelete ? (
          <DeleteItemDialog
            item={group}
            noun="group"
            onCancel={() => setConfirmingDelete(false)}
            onConfirm={onRemove}
          />
        ) : null}
      </div>
    </>
  );
}
