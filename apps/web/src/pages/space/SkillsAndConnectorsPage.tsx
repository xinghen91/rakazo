import { Trans, useLingui } from "@lingui/react/macro";
import type { AgentSkillCatalogEntry, AgentSkillSource, McpServer } from "@rakazo/contracts";
import { mcpServerConnection } from "@rakazo/contracts";
import {
  Badge,
  Button,
  buttonVariants,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Plug, Plus, RefreshCw, Search, Sparkles, Trash2, Wrench } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";

type SkillsTab = "skills" | "connectors";
type SourceFilter = "all" | AgentSkillSource;
type SortKey = "name" | "source";

export function SkillsAndConnectorsDirectory({ embedded = false }: { embedded?: boolean }) {
  const { t } = useLingui();
  const rail = useAppRail();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const formId = useId();

  const [tab, setTab] = useState<SkillsTab>("skills");
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [sortBy, setSortBy] = useState<SortKey>("name");
  const [addingSkill, setAddingSkill] = useState(false);
  const [skillName, setSkillName] = useState("");
  const [skillDescription, setSkillDescription] = useState("");
  const [skillBody, setSkillBody] = useState("");
  const [addingMcp, setAddingMcp] = useState(false);
  const [mcpName, setMcpName] = useState("");
  const [mcpEndpoint, setMcpEndpoint] = useState("");

  const skillsQuery = useQuery(queries.agentSkills.list.queryOptions());
  const mcpQuery = useQuery(queries.mcp.servers.list.queryOptions());
  const botsQuery = useQuery(queries.bots.list.queryOptions());

  const createSkill = useMutation({
    mutationFn: () =>
      rpc.agentSkills.create({
        name: skillName.trim(),
        description: skillDescription.trim(),
        body: skillBody.trim() || undefined,
      }),
    onSuccess: async () => {
      setSkillName("");
      setSkillDescription("");
      setSkillBody("");
      setAddingSkill(false);
      await queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.key() });
    },
  });

  const deleteSkill = useMutation({
    mutationFn: (skillId: string) => rpc.agentSkills.remove({ skillId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.key() });
    },
  });

  const createMcp = useMutation({
    mutationFn: () =>
      rpc.mcp.servers.create({
        name: mcpName.trim(),
        transport: "streamable-http",
        endpoint: mcpEndpoint.trim(),
      }),
    onSuccess: async () => {
      setMcpName("");
      setMcpEndpoint("");
      setAddingMcp(false);
      await queryClient.invalidateQueries({ queryKey: queries.mcp.servers.list.key() });
    },
  });

  const testMcp = useMutation({
    mutationFn: (id: string) => rpc.mcp.servers.test({ id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.mcp.servers.list.key() });
    },
  });

  const removeMcp = useMutation({
    mutationFn: (id: string) => rpc.mcp.servers.remove({ id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.mcp.servers.list.key() });
    },
  });

  const skills = skillsQuery.data ?? [];
  const servers = mcpQuery.data ?? [];
  const bots = botsQuery.data ?? [];
  const needle = search.trim().toLowerCase();

  const filteredSkills = useMemo(() => {
    const rows = skills.filter((skill) => {
      if (sourceFilter !== "all" && skill.source !== sourceFilter) return false;
      if (!needle) return true;
      return (
        skill.name.toLowerCase().includes(needle) ||
        skill.description.toLowerCase().includes(needle)
      );
    });
    return [...rows].sort((a, b) =>
      sortBy === "source" ? a.source.localeCompare(b.source) : a.name.localeCompare(b.name),
    );
  }, [skills, sourceFilter, needle, sortBy]);

  const filteredServers = useMemo(
    () =>
      servers.filter((server) => {
        if (!needle) return true;
        return (
          server.name.toLowerCase().includes(needle) ||
          server.description.toLowerCase().includes(needle) ||
          (server.endpoint ?? "").toLowerCase().includes(needle)
        );
      }),
    [servers, needle],
  );

  const mutationError =
    createSkill.error ?? deleteSkill.error ?? createMcp.error ?? testMcp.error ?? removeMcp.error;
  const loadError = skillsQuery.error ?? mcpQuery.error;

  const body = (
    <div className="space-y-5" data-testid="skills-connectors-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg border bg-muted/40 p-1">
          <button
            type="button"
            onClick={() => setTab("skills")}
            data-active={tab === "skills" || undefined}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-body-sm transition-colors ${
              tab === "skills"
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Sparkles className="size-4" />
            <Trans>Skills</Trans>
            <span className="tabular-nums text-caption text-muted-foreground">{skills.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("connectors")}
            data-active={tab === "connectors" || undefined}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-body-sm transition-colors ${
              tab === "connectors"
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Plug className="size-4" />
            <Trans>Connectors</Trans>
            <span className="tabular-nums text-caption text-muted-foreground">
              {servers.length}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t`Search skills and connectors`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t`Search by name or description`}
              className="pl-9"
            />
          </div>
          {tab === "skills" ? (
            <>
              <OptionSelect<SourceFilter>
                aria-label={t`Filter by source`}
                value={sourceFilter}
                onValueChange={setSourceFilter}
                options={[
                  { value: "all", label: t`All sources` },
                  { value: "user", label: t`Manual` },
                  { value: "builtin", label: t`Built-in` },
                  { value: "plugin", label: t`Plugin` },
                ]}
              />
              <OptionSelect<SortKey>
                aria-label={t`Sort skills`}
                value={sortBy}
                onValueChange={setSortBy}
                options={[
                  { value: "name", label: t`Sort by name` },
                  { value: "source", label: t`Sort by source` },
                ]}
              />
              <Button onClick={() => setAddingSkill((open) => !open)}>
                <Plus className="size-4" />
                <Trans>Add skill</Trans>
              </Button>
            </>
          ) : (
            <Button onClick={() => setAddingMcp((open) => !open)}>
              <Plus className="size-4" />
              <Trans>Add connector</Trans>
            </Button>
          )}
        </div>
      </div>

      {loadError ? <Notice tone="error">{errorText(loadError)}</Notice> : null}
      {mutationError ? <Notice tone="error">{errorText(mutationError)}</Notice> : null}

      {tab === "skills" && addingSkill ? (
        <form
          className="space-y-3 rounded-lg border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!skillName.trim() || !skillDescription.trim()) return;
            createSkill.mutate();
          }}
        >
          <p className="font-medium text-foreground">
            <Trans>New skill</Trans>
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${formId}-skill-name`}>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-skill-name`}
                value={skillName}
                onChange={(event) => setSkillName(event.target.value)}
                placeholder={t`release-checklist`}
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-skill-desc`}>
                <Trans>Description</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-skill-desc`}
                value={skillDescription}
                onChange={(event) => setSkillDescription(event.target.value)}
                placeholder={t`Steps for verifying a release before shipping`}
                required
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={`${formId}-skill-body`}>
              <Trans>Instructions</Trans>
            </FieldLabel>
            <Textarea
              id={`${formId}-skill-body`}
              rows={4}
              value={skillBody}
              onChange={(event) => setSkillBody(event.target.value)}
              placeholder={t`Markdown instructions loaded when an agent applies this skill`}
            />
          </Field>
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={createSkill.isPending}>
              <Trans>Create skill</Trans>
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAddingSkill(false)}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </form>
      ) : null}

      {tab === "connectors" && addingMcp ? (
        <form
          className="space-y-3 rounded-lg border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!mcpName.trim() || !mcpEndpoint.trim()) return;
            createMcp.mutate();
          }}
        >
          <p className="font-medium text-foreground">
            <Trans>New MCP connector</Trans>
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${formId}-mcp-name`}>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-mcp-name`}
                value={mcpName}
                onChange={(event) => setMcpName(event.target.value)}
                placeholder={t`Internal knowledge MCP`}
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-mcp-url`}>
                <Trans>Endpoint URL</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-mcp-url`}
                type="url"
                value={mcpEndpoint}
                onChange={(event) => setMcpEndpoint(event.target.value)}
                placeholder="http://127.0.0.1:8080/mcp"
                required
              />
            </Field>
          </div>
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={createMcp.isPending}>
              <Trans>Add connector</Trans>
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAddingMcp(false)}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </form>
      ) : null}

      {tab === "skills" ? (
        skillsQuery.isPending ? (
          <div className="flex items-center gap-2 py-8 text-body-sm text-muted-foreground">
            <Spinner />
            <Trans>Loading</Trans>
          </div>
        ) : filteredSkills.length === 0 ? (
          <p className="rounded-lg border border-dashed p-8 text-center text-body-sm text-muted-foreground">
            <Trans>No skills in this Space yet</Trans>
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {filteredSkills.map((skill) => (
              <SkillCard
                key={skill.id}
                skill={skill}
                agentNames={bots.map((bot) => bot.name)}
                deleting={deleteSkill.isPending}
                onDelete={() => deleteSkill.mutate(skill.id)}
              />
            ))}
          </div>
        )
      ) : mcpQuery.isPending ? (
        <div className="flex items-center gap-2 py-8 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading</Trans>
        </div>
      ) : filteredServers.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-body-sm text-muted-foreground">
          <Trans>No MCP connectors configured yet</Trans>
        </p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {filteredServers.map((server) => (
            <ConnectorRow
              key={server.id}
              server={server}
              agentCount={bots.length}
              testing={testMcp.isPending}
              removing={removeMcp.isPending}
              onTest={() => testMcp.mutate(server.id)}
              onRemove={() => removeMcp.mutate(server.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <header>
          <SectionHeading as="h2" variant="heading">
            <Trans>Skills and connectors</Trans>
          </SectionHeading>
          <p className="mt-1 text-body-sm text-muted-foreground">
            <Trans>Manage reusable agent skills and MCP tool connectors for this Space.</Trans>
          </p>
        </header>
        {body}
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <Link
          to="/app/board"
          aria-label={t`Back to board`}
          className="app-no-drag inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft />
        </Link>
        <SectionHeading as="h1" className="mr-auto flex items-center gap-2">
          <Wrench className="size-5" />
          <Trans>Skills</Trans>
        </SectionHeading>
        <Link
          to="/app/board/settings"
          className={buttonVariants({ variant: "secondary", className: "app-no-drag" })}
        >
          <Trans>All settings</Trans>
        </Link>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">{body}</main>
    </div>
  );
}

export function SkillsAndConnectorsPage() {
  return <SkillsAndConnectorsDirectory />;
}

function SkillCard({
  skill,
  agentNames,
  deleting,
  onDelete,
}: {
  skill: AgentSkillCatalogEntry;
  agentNames: string[];
  deleting: boolean;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const sourceText =
    skill.source === "user" ? t`Manual` : skill.source === "plugin" ? t`Plugin` : t`Built-in`;
  return (
    <article className="flex flex-col justify-between gap-3 rounded-lg border bg-card p-4">
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-medium text-foreground">{skill.name}</h3>
          <div className="flex shrink-0 items-center gap-1">
            <Badge variant="secondary">{sourceText}</Badge>
            {skill.organization ? (
              <Badge variant="outline">
                <Trans>Organization</Trans>
              </Badge>
            ) : null}
          </div>
        </div>
        <p className="text-body-sm text-muted-foreground">{skill.description}</p>
      </div>
      <div className="flex items-center justify-between gap-2 border-t pt-2.5 text-caption text-muted-foreground">
        <span className="truncate">
          {agentNames.length > 0
            ? t`Available to ${agentNames.length} agents`
            : t`No agents in Space`}
        </span>
        {!skill.readOnly ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={deleting}
            aria-label={t`Delete ${skill.name}`}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function ConnectorRow({
  server,
  agentCount,
  testing,
  removing,
  onTest,
  onRemove,
}: {
  server: McpServer;
  agentCount: number;
  testing: boolean;
  removing: boolean;
  onTest: () => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const status = mcpServerConnection(server);
  const statusLabel =
    status === "connected"
      ? t`Connected`
      : status === "disabled"
        ? t`Disabled`
        : status === "not_working"
          ? t`Error`
          : status === "needs_sign_in" || status === "needs_client"
            ? t`Sign-in required`
            : t`Ready`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Plug className="size-4 text-primary" />
          <span className="font-medium text-foreground">{server.name}</span>
          <Badge variant={status === "not_working" ? "destructive" : "secondary"}>
            {statusLabel}
          </Badge>
          <Badge variant="outline">{server.transport}</Badge>
          <span className="text-caption text-muted-foreground">
            {server.allBots ? t`All agents (${agentCount})` : t`Selected agents`}
          </span>
        </div>
        {server.endpoint || server.description ? (
          <p className="truncate text-caption text-muted-foreground">
            {server.description || server.endpoint}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" variant="secondary" size="sm" disabled={testing} onClick={onTest}>
          <RefreshCw className="size-3.5" />
          <Trans>Test</Trans>
        </Button>
        {server.manageable !== false ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={removing}
            aria-label={t`Remove ${server.name}`}
            onClick={onRemove}
          >
            <Trash2 className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </li>
  );
}
