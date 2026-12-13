import { Trans, useLingui } from "@lingui/react/macro";
import type { BotTemplateListing, ListedBot } from "@rakazo/contracts";
import { BOT_NAME_MAX_LENGTH, isBotTemplateChanged } from "@rakazo/contracts";
import {
  Button,
  Empty,
  EmptyTitle,
  Field,
  FieldLabel,
  FormActions,
  Input,
  Spinner,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, LayoutTemplate } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { useBotTemplateCopy } from "../../../components/bot-templates/bot-template-copy";
import { TemplateContents } from "../../../components/bot-templates/bot-templates-dialog";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import type { MarketVisit } from "./MarketplacePageLinks";

export function AgentTemplateMarket({
  verifyingPolicy,
  visit,
  spaceName,
  effectiveModel,
  modelSource,
  onClose,
  onOpen,
}: {
  verifyingPolicy?: boolean;
  visit?: MarketVisit;
  spaceName: string;
  effectiveModel?: string;
  modelSource?: string;
  onClose: () => void;
  onOpen: (bot: ListedBot, template?: BotTemplateListing) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const copy = useBotTemplateCopy();
  const templates = useQuery({ ...queries.bots.templates.queryOptions(), staleTime: 0 });
  const [search, setSearch] = useState(visit?.template ? "" : (visit?.query ?? ""));
  const [preview, setPreview] = useState<BotTemplateListing>();
  const [name, setName] = useState("");
  const [requested, setRequested] = useState(visit?.template);
  const match = templates.data?.find((item) => item.id === requested);
  useEffect(() => {
    if (!requested || !match || !templates.isSuccess || templates.isFetching) return;
    setName(copy(match).name);
    setPreview(match);
    setRequested(undefined);
  }, [requested, match, templates.isSuccess, templates.isFetching, copy]);
  const current = templates.data?.find((item) => item.id === preview?.id);
  const changed =
    preview && (!current || current.version !== preview.version || current.botId !== preview.botId);
  const install = useSave({
    save: async (item: BotTemplateListing, rpc) => {
      if (item.botId) return rpc.bots.get({ botId: item.botId });
      const result = await rpc.bots.createFromTemplate({
        templateId: item.id,
        version: item.version,
        name: name.trim(),
      });
      return result.bot;
    },
    stale: (item) =>
      item.botId
        ? []
        : [
            queries.bots.list.key(),
            queries.spaces.list.key(),
            queries.bots.templates.key(),
            queries.agentSkills.list.key(),
            queries.routines.list.key(),
          ],
    onSaved: (bot, item) => onOpen(bot, item),
    closesScreen: true,
    onFailed: (error) => {
      if (isBotTemplateChanged(error)) void templates.refetch();
    },
  });
  const query = search.trim().toLocaleLowerCase();
  const matches = templates.data?.filter((item) => {
    const { name, summary } = copy(item);
    return [name, summary, ...item.skills.map((skill) => skill.name)].some((text) =>
      text.toLocaleLowerCase().includes(query),
    );
  });
  const stale =
    !install.pending && (changed || (install.error && isBotTemplateChanged(install.error)));
  const canSubmit = Boolean(
    preview &&
      !verifyingPolicy &&
      !templates.isFetching &&
      !stale &&
      !install.pending &&
      (preview.botId || name.trim()),
  );
  function submitPreview() {
    if (!preview || !canSubmit) return;
    install.run(preview);
  }
  return (
    <OverlayDialog
      size="lg"
      title={preview ? copy(preview).name : t`Agent marketplace`}
      description={
        <>
          {spaceName}
          {preview ? <span className="ms-2">{t`Version ${preview.version}`}</span> : null}
        </>
      }
      closeDisabled={install.pending}
      onClose={onClose}
      headerLeading={
        preview ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t`Back to templates`}
            disabled={install.pending}
            onClick={() => {
              install.reset();
              setPreview(undefined);
            }}
          >
            <ArrowLeft className="rtl:rotate-180" />
          </Button>
        ) : null
      }
    >
      {visit && !install.pending ? (
        <Link to={visit.back} replace className="inline-flex text-body-sm hover:underline">
          <Trans>返回统一市场</Trans>
        </Link>
      ) : null}
      {templates.error ? (
        <Notice tone="error">
          {errorText(templates.error, t`Could not load templates`)}{" "}
          <Button variant="text" onClick={() => void templates.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </Notice>
      ) : templates.isPending || (requested && templates.isFetching) ? (
        <Spinner aria-label={t`Loading templates`} />
      ) : preview ? (
        <div className="space-y-5">
          {visit && !preview.botId ? (
            <p className="text-body-sm text-muted-foreground">{t`确认在 ${spaceName} 使用此模板创建 Agent`}</p>
          ) : null}
          <p className="break-words text-body">{copy(preview).summary}</p>
          <TemplateContents name={name || copy(preview).name} template={preview} plainText />
          {!preview.botId && effectiveModel ? (
            <SettingsGroup>
              <SettingsRow
                label={t`Effective model`}
                description={modelSource}
                control={<span className="break-words">{effectiveModel}</span>}
              />
              <SettingsRow
                label={t`Conversations`}
                description={t`You can adjust visibility and model after creation.`}
                control={t`Shared`}
              />
            </SettingsGroup>
          ) : null}
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              submitPreview();
            }}
          >
            {!preview.botId ? (
              <Field>
                <FieldLabel htmlFor={id}>
                  <Trans>Agent name</Trans>
                </FieldLabel>
                <Input
                  id={id}
                  value={name}
                  maxLength={BOT_NAME_MAX_LENGTH}
                  onChange={(event) => {
                    if (install.error && !stale) install.reset();
                    setName(event.target.value);
                  }}
                  disabled={install.pending}
                />
              </Field>
            ) : null}
            {stale ? (
              <Notice tone="warning">
                <Trans>This template changed. Go back and review it again.</Trans>
              </Notice>
            ) : install.error ? (
              <Notice tone="error">
                {errorText(
                  install.error,
                  preview.botId ? t`Could not open the agent` : t`Could not create the agent`,
                )}
              </Notice>
            ) : null}
            <FormActions>
              <Button type="submit" disabled={!canSubmit}>
                {install.pending ? <Spinner /> : null}
                {preview.botId ? t`Open existing agent` : t`Create agent from template`}
              </Button>
            </FormActions>
          </form>
        </div>
      ) : (
        <div className="space-y-4">
          {requested && !match ? (
            <Notice tone="warning">
              <Trans>原模板已不可用，请重新选择。</Trans>
            </Notice>
          ) : null}
          <Input
            type="search"
            aria-label={t`Search templates`}
            placeholder={t`Search templates and skills`}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {matches?.length ? (
            <ul className="divide-y divide-border">
              {matches.map((item) => {
                const { name, summary } = copy(item);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-start hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={() => {
                        install.reset();
                        setRequested(undefined);
                        setName(name);
                        setPreview(item);
                      }}
                    >
                      <LayoutTemplate className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium">{name}</span>
                        <span className="block text-body-sm text-muted-foreground">{summary}</span>
                      </span>
                      <span className="text-label text-muted-foreground">
                        {item.botId
                          ? t`Installed`
                          : item.community
                            ? t`Shared on this server`
                            : t`Built-in`}
                      </span>
                      <ChevronRight className="size-4 shrink-0 rtl:rotate-180" />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty>
              <EmptyTitle>
                <Trans>No matching templates</Trans>
              </EmptyTitle>
            </Empty>
          )}
        </div>
      )}
    </OverlayDialog>
  );
}
