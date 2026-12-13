import { useLingui } from "@lingui/react/macro";
import type {
  CreateTicketInput,
  TicketField,
  TicketFieldValue,
  TicketFieldValues,
  TicketPriority,
} from "@rakazo/contracts";
import {
  TICKET_DESCRIPTION_MAX_LENGTH,
  TICKET_PRIORITIES,
  TICKET_TITLE_MAX_LENGTH,
} from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert } from "react-native";
import { FormModalSheet } from "../../components/native/form-modal-sheet";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsSwitch,
} from "../../components/settings/settings-group";
import { LoadFailure } from "../../components/ui/load-failure";
import { MenuPicker } from "../../components/ui/menu-picker";
import { selectedSpaceId } from "../api/api";
import { errorText } from "../api/user-error";
import { native } from "../native/native";
import { formRead, queryClient, rpcQuery, useSave } from "../query/query";

export function NewTicketSheet({
  visible,
  onClose,
  onCreated,
}: {
  visible: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useLingui();
  const botsQuery = useQuery({ ...formRead(rpcQuery("bots/list")), enabled: visible }, queryClient);
  const bots = botsQuery.data ?? [];
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assigneeBotId, setAssigneeBotId] = useState<string | null>(null);
  const [priority, setPriority] = useState<TicketPriority>("normal");
  const types = useQuery(
    { ...formRead(rpcQuery("boards/workflows")), enabled: visible },
    queryClient,
  );
  const workflows = types.data?.workflows?.filter(({ active }) => active) ?? [];
  const [typeId, setTypeId] = useState<string | null>();
  const [stage, setStage] = useState<string>();
  const [fieldValues, setValues] = useState<TicketFieldValues>({});
  const workflowId =
    typeId === undefined ? workflows.find(({ isDefault }) => isDefault)?.id : typeId;
  const type = workflows.find(({ id }) => id === workflowId);
  const hasMemberField = Boolean(type?.fields.some(({ kind }) => kind === "member"));
  const fallbackSpace = useQuery(
    { ...formRead(rpcQuery("me")), enabled: visible && hasMemberField && !selectedSpaceId() },
    queryClient,
  );
  const spaceId = selectedSpaceId() ?? fallbackSpace.data?.spaceId;
  const memberQuery = useQuery(
    {
      ...formRead(rpcQuery("spaces/members/list", { spaceId: spaceId ?? "" })),
      enabled: visible && Boolean(spaceId) && hasMemberField,
    },
    queryClient,
  );
  const members =
    memberQuery.data?.members.map((m) => ({
      key: m.userId,
      label: accountDisplay(m, t`Member`).label,
    })) ?? [];

  const resolvedOwner = bots.some((bot) => bot.id === assigneeBotId) ? assigneeBotId : null;

  useEffect(() => {
    if (!visible) {
      setTitle("");
      setDescription("");
      setAssigneeBotId(null);
      setPriority("normal");
      setTypeId(undefined);
      setStage(undefined);
      setValues({});
    }
  }, [visible]);

  const priorityLabels: Record<TicketPriority, string> = {
    lowest: t`Lowest`,
    low: t`Low`,
    normal: t`Normal`,
    high: t`High`,
    urgent: t`Urgent`,
  };

  const create = useSave({
    save: async (
      input: Pick<CreateTicketInput, "workflowId" | "stageKey" | "fieldValues"> & {
        title: string;
        description?: string;
        assigneeBotId: string | null;
        priority: TicketPriority;
      },
      send,
    ) => {
      await send("tickets/create", input);
    },
    stale: [rpcQuery("tickets/list", {}).queryKey.slice(0, -1)],
    onSaved: () => {
      onCreated();
      onClose();
    },
    onFailed: (cause) => Alert.alert(t`Could not create ticket`, errorText(cause, t`Try again.`)),
  });

  const canSave = Boolean(title.trim());

  function submit() {
    const trimmed = title.trim();
    if (!trimmed || create.pending) return;
    create.run({
      title: trimmed,
      ...(typeId === null
        ? { workflowId: null }
        : type
          ? {
              workflowId: type.id,
              stageKey: stage ?? type.defaultStage,
              fieldValues,
            }
          : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      assigneeBotId: resolvedOwner,
      priority,
    });
  }

  return (
    <FormModalSheet
      visible={visible}
      title={t`New ticket`}
      confirmLabel={t`Create`}
      canConfirm={canSave}
      busy={create.pending}
      onClose={onClose}
      onConfirm={submit}
    >
      <SettingsGroup>
        <SettingsInputRow
          accessibilityLabel={t`Title`}
          autoFocus
          editable={!create.pending}
          maxLength={TICKET_TITLE_MAX_LENGTH}
          onChangeText={setTitle}
          placeholder={t`Title`}
          returnKeyType="next"
          value={title}
        />
        <SettingsInputRow
          accessibilityLabel={t`Description`}
          editable={!create.pending}
          maxLength={TICKET_DESCRIPTION_MAX_LENGTH}
          multiline
          onChangeText={setDescription}
          placeholder={t`Description (optional)`}
          value={description}
        />
      </SettingsGroup>
      {workflows.length ? (
        <SettingsGroup>
          <MenuPicker
            label={t`Ticket type`}
            value={workflowId ?? ""}
            disabled={create.pending}
            choices={[
              { key: "", label: t`No ticket type` },
              ...workflows.map(({ id, name }) => ({ key: id, label: name })),
            ]}
            onChange={(id) => {
              setTypeId(id || null);
              setStage(undefined);
              setValues({});
            }}
          />
          {type ? (
            <>
              <MenuPicker
                label={t`Stage`}
                value={stage ?? type.defaultStage}
                disabled={create.pending}
                choices={type.stages.map(({ key, name }) => ({ key, label: name }))}
                onChange={setStage}
              />
              {type.fields.map((field) => (
                <FieldInput
                  key={field.key}
                  field={field}
                  members={members}
                  disabled={create.pending}
                  value={
                    Object.hasOwn(fieldValues, field.key)
                      ? fieldValues[field.key]
                      : field.defaultValue
                  }
                  onChange={(value) => setValues((before) => ({ ...before, [field.key]: value }))}
                />
              ))}
            </>
          ) : null}
        </SettingsGroup>
      ) : null}
      {botsQuery.isPending && bots.length === 0 ? (
        <ActivityIndicator color={native.secondaryLabel} />
      ) : botsQuery.error && bots.length === 0 ? (
        <LoadFailure
          message={errorText(botsQuery.error, t`Could not load bots.`)}
          onRetry={() => void botsQuery.refetch()}
        />
      ) : (
        <SettingsGroup>
          <MenuPicker
            label={t`Owner`}
            value={resolvedOwner ?? ""}
            disabled={create.pending}
            choices={[
              { key: "", label: t`Unassigned` },
              ...bots.map((bot) => ({ key: bot.id, label: bot.name })),
            ]}
            onChange={(value) => setAssigneeBotId(value || null)}
          />
          <MenuPicker
            label={t`Priority`}
            value={priority}
            disabled={create.pending}
            choices={TICKET_PRIORITIES.map((value) => ({
              key: value,
              label: priorityLabels[value],
            }))}
            onChange={(value) => setPriority(value as TicketPriority)}
          />
        </SettingsGroup>
      )}
    </FormModalSheet>
  );
}

function FieldInput({
  field,
  value,
  members,
  disabled,
  onChange,
}: {
  field: TicketField;
  value: TicketFieldValue | undefined;
  members: { key: string; label: string }[];
  disabled: boolean;
  onChange: (value: TicketFieldValue) => void;
}) {
  const { t } = useLingui();
  const label = field.required ? `${field.name} *` : field.name;
  const options =
    field.kind === "member"
      ? members
      : (field.options ?? []).map(({ key, name }) => ({ key, label: name }));
  if (field.kind === "multiSelect") {
    const selected = Array.isArray(value) ? value : [];
    return options.map(({ key, label: choice }) => (
      <SettingsSwitch
        key={key}
        label={choice}
        detail={label}
        value={selected.includes(key)}
        disabled={disabled}
        onChange={(checked) =>
          onChange(checked ? [...selected, key] : selected.filter((item) => item !== key))
        }
      />
    ));
  }
  if (field.kind === "select" || field.kind === "member" || field.kind === "boolean") {
    return (
      <MenuPicker
        label={label}
        value={value == null ? "" : String(value)}
        disabled={disabled}
        choices={[
          { key: "", label: t`None` },
          ...(field.kind === "boolean"
            ? [
                { key: "true", label: t`Yes` },
                { key: "false", label: t`No` },
              ]
            : options),
        ]}
        onChange={(next) =>
          onChange(!next ? null : field.kind === "boolean" ? next === "true" : next)
        }
      />
    );
  }
  return (
    <SettingsInputRow
      accessibilityLabel={label}
      placeholder={label}
      editable={!disabled}
      multiline={field.kind === "richText"}
      keyboardType={
        field.kind === "number" ? "decimal-pad" : field.kind === "url" ? "url" : "default"
      }
      value={value == null ? "" : String(value)}
      onChangeText={(next) =>
        onChange(
          !next
            ? null
            : field.kind === "number" && Number.isFinite(Number(next))
              ? Number(next)
              : next,
        )
      }
      maxLength={field.kind === "date" ? 10 : 10_000}
    />
  );
}
