import type {
  CapabilityInstall,
  PluginPart,
  PluginPreview,
  SpaceAvailability,
} from "@rakazo/contracts";
import {
  McpRemoteEndpointSchema,
  PluginPartSchema,
  PluginPreviewSchema,
  SpaceAvailabilitySchema,
} from "@rakazo/contracts";
import { installedPluginParts } from "../integrations/plugin-catalog.js";

type Revision = Pick<PluginPreview, "resolvedSha" | "digest">;
type Scope = { organization: true } | { organization: false; availability: SpaceAvailability };

/**
 * Server-resolved facts for one installation. Grants must be effective, scoped IDs
 * (identity, space, resource, tool), never historical grants or credential values.
 * The preview alone cannot establish access, local edits or live dependencies.
 */
export type MarketUpgrade = {
  action: "upgrade" | "rollback";
  install: CapabilityInstall;
  candidate: PluginPreview;
  parts?: readonly PluginPart[];
  scope: Scope;
  current: { grants: readonly string[]; dependencies: readonly string[] };
  proposed: { grants: readonly string[]; dependencies: readonly string[] };
  localChanges: readonly string[];
  references: readonly string[];
  /** IDs still resolvable after a removal or scope reduction, checked by the caller. */
  retainedReferences?: readonly string[];
  activeRuns: readonly string[];
  /** Current policy/assignment revision, invalidated on revocation. */
  policyRevision: string;
  /** A policy denial cannot be overridden by a reviewer. */
  expansionPolicy: "deny" | "require-consent";
  /** Trusted history lookup, scoped to this install and checked against current approval. */
  rollbackTarget?: Revision & { installId: string; approved: boolean };
};

function unique(values: readonly string[]) {
  return [...new Set(values)].sort();
}
function changes(before: readonly string[], after: readonly string[]) {
  const old = new Set(before);
  const next = new Set(after);
  return {
    added: [...next].filter((value) => !old.has(value)).sort(),
    removed: [...old].filter((value) => !next.has(value)).sort(),
  };
}
function changed(diff: ReturnType<typeof changes>) {
  return diff.added.length > 0 || diff.removed.length > 0;
}
function sameRevision(left: Revision, right: Revision) {
  return left.resolvedSha === right.resolvedSha && left.digest === right.digest;
}
function available(preview: PluginPreview, part: PluginPart) {
  return part === "skills" ? preview.skills.length > 0 : preview.mcpServers.length > 0;
}
function validScope(scope: Scope) {
  return (
    scope?.organization === true ||
    (scope?.organization === false && SpaceAvailabilitySchema.safeParse(scope.availability).success)
  );
}
function spaces(scope: Scope) {
  return scope.organization ? [] : scope.availability.spaceIds;
}
function allSpaces(scope: Scope) {
  return !scope.organization && scope.availability.allSpaces;
}

function manifest(preview: PluginPreview, parts: readonly PluginPart[]) {
  const skills = parts.includes("skills") ? preview.skills : [];
  const servers = parts.includes("connector") ? preview.mcpServers : [];
  const ambiguous = [skills, servers].some((items) => {
    const names = items.map((item) => item.name.trim().toLowerCase());
    return names.includes("") || new Set(names).size !== names.length;
  });
  if (
    ambiguous ||
    servers.some((server) => !McpRemoteEndpointSchema.safeParse(server.endpoint).success)
  )
    return;
  return { skills, servers };
}

type Manifest = NonNullable<ReturnType<typeof manifest>>;
function compareManifests(before: Manifest, after: Manifest) {
  const skills = changes(
    before.skills.map((item) => item.name),
    after.skills.map((item) => item.name),
  );
  const servers = changes(
    before.servers.map((item) => item.name),
    after.servers.map((item) => item.name),
  );
  const oldFiles = new Map(before.skills.map((skill) => [skill.name, skill.files]));
  const newFiles = new Map(after.skills.map((skill) => [skill.name, skill.files]));
  const files = unique([...oldFiles.keys(), ...newFiles.keys()]).flatMap((skill) => {
    const paths = changes(oldFiles.get(skill) ?? [], newFiles.get(skill) ?? []);
    return changed(paths) ? [{ skill, ...paths }] : [];
  });
  const connections = after.servers.flatMap((server) => {
    const previous = before.servers.find((item) => item.name === server.name);
    if (!previous) return [];
    // Report which fields changed without returning endpoint query strings or OAuth URLs.
    const endpoint = previous.endpoint !== server.endpoint;
    const transport = previous.transport !== server.transport;
    const issuer = previous.oauthAuthorizationServer !== server.oauthAuthorizationServer;
    const client = Boolean(previous.oauthClientRequired) !== Boolean(server.oauthClientRequired);
    const headers = changes(
      previous.staticHeaderKeys.map((key) => key.toLowerCase()),
      server.staticHeaderKeys.map((key) => key.toLowerCase()),
    );
    return endpoint || transport || issuer || client || changed(headers)
      ? [{ server: server.name, endpoint, transport, issuer, client, headers }]
      : [];
  });
  return { skills, servers, files, connections };
}

function inspect(input: MarketUpgrade) {
  const { install, candidate, action } = input;
  const before = PluginPreviewSchema.safeParse(install.config).data;
  const after = PluginPreviewSchema.safeParse(candidate).data;
  if (install.kind !== "plugin") return { error: "unsupported-install" } as const;
  if (install.manageable === false || (install.organization && !install.manageable))
    return { error: "not-manageable" } as const;
  if (
    !before ||
    !after ||
    before.resolvedSha !== install.version ||
    before.digest !== install.digest
  )
    return { error: "invalid-revision" } as const;
  const [repo, folder, ...extra] = install.source.split("#");
  const pinned = (sha: string) => `${repo}@${sha}${folder ? `#${folder}` : ""}`;
  if (
    !repo ||
    extra.length ||
    !/^https:\/\/[a-zA-Z0-9.-]+\/[\w.-]+\/[\w.-]+$/.test(repo) ||
    repo.split("/").some((part) => part === "." || part === "..") ||
    folder
      ?.split("/")
      .some((part) => !part || part === "." || part === ".." || /[%?\\]/.test(part)) ||
    (before.pinnedSource !== undefined && before.pinnedSource !== pinned(before.resolvedSha)) ||
    after.installedSource !== install.source ||
    after.pinnedSource !== pinned(after.resolvedSha) ||
    (before.installedSource !== undefined && before.installedSource !== install.source)
  )
    return { error: "source-mismatch" } as const;
  if (before.resolvedSha === after.resolvedSha && before.digest !== after.digest)
    return { error: "digest-mismatch" } as const;
  if (
    action === "rollback" &&
    (input.rollbackTarget?.approved !== true ||
      input.rollbackTarget.installId !== install.id ||
      !sameRevision(input.rollbackTarget, after))
  )
    return { error: "unapproved-rollback" } as const;
  if (action !== "rollback" && action !== "upgrade") return { error: "invalid-action" } as const;
  const legacy = install.config.parts === undefined;
  if (!legacy && !PluginPartSchema.array().safeParse(install.config.parts).success)
    return { error: "invalid-parts" } as const;
  const active = installedPluginParts(install.config).filter(
    (part) => !legacy || available(before, part),
  );
  const proposed = PluginPartSchema.array().safeParse(input.parts ?? active).data;
  if (
    !active.length ||
    active.some((part) => !available(before, part)) ||
    !proposed?.length ||
    proposed.some((part) => !available(after, part))
  )
    return { error: "missing-part" } as const;
  if (new Set(active).size !== active.length || new Set(proposed).size !== proposed.length)
    return { error: "invalid-parts" } as const;
  const oldManifest = manifest(before, active);
  const newManifest = manifest(after, proposed);
  if (!oldManifest || !newManifest) return { error: "invalid-manifest" } as const;
  if (
    (input.expansionPolicy !== "deny" && input.expansionPolicy !== "require-consent") ||
    typeof input.policyRevision !== "string" ||
    !input.policyRevision.trim() ||
    [
      input.current?.grants,
      input.current?.dependencies,
      input.proposed?.grants,
      input.proposed?.dependencies,
      input.references,
      input.retainedReferences ?? [],
      input.activeRuns,
      input.localChanges,
    ].some((ids) => !Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id.trim()))
  )
    return { error: "missing-context" } as const;
  const currentScope: Scope = install.organization
    ? { organization: true }
    : { organization: false, availability: install.availability! };
  if (!validScope(currentScope) || !validScope(input.scope))
    return { error: "unknown-scope" } as const;
  if (currentScope.organization !== input.scope.organization)
    return { error: "ownership-change" } as const;
  const scope = {
    beforeAll: allSpaces(currentScope),
    afterAll: allSpaces(input.scope),
    ...changes(spaces(currentScope), spaces(input.scope)),
  };
  const parts = changes(active, proposed);
  const grants = changes(input.current.grants, input.proposed.grants);
  const dependencies = changes(input.current.dependencies, input.proposed.dependencies);
  const details = compareManifests(oldManifest, newManifest);
  const scopeChanged = scope.beforeAll !== scope.afterAll || (!scope.beforeAll && changed(scope));
  const expanded =
    grants.added.length > 0 ||
    (!scope.beforeAll && (scope.afterAll || scope.added.length > 0)) ||
    parts.added.length > 0 ||
    details.servers.added.length > 0 ||
    details.skills.added.length > 0 ||
    details.connections.some(
      (item) =>
        item.endpoint ||
        item.issuer ||
        item.transport ||
        item.client ||
        item.headers.added.length > 0,
    );
  const permissionsChanged =
    expanded ||
    scopeChanged ||
    changed(grants) ||
    changed(parts) ||
    changed(details.servers) ||
    changed(details.skills) ||
    details.connections.length > 0;
  const builtinNames = changes(before.builtinNames ?? [], after.builtinNames ?? []);
  const incomplete =
    (proposed.includes("skills") && builtinNames.added.length > 0) ||
    after.skipped.some((item) =>
      item.kind === "skill_invalid"
        ? proposed.includes("skills")
        : item.kind.startsWith("mcp_")
          ? proposed.includes("connector")
          : true,
    );
  const canBreakReferences =
    parts.removed.length > 0 ||
    details.skills.removed.length > 0 ||
    details.servers.removed.length > 0 ||
    details.files.some((file) => file.removed.length > 0) ||
    dependencies.removed.length > 0 ||
    (scopeChanged && (scope.beforeAll || scope.removed.length > 0));
  const unresolvedReferences = changes(
    input.references,
    input.retainedReferences ?? (canBreakReferences ? [] : input.references),
  ).removed;
  const diff = {
    unresolvedReferences,
    from: { version: before.version, resolvedSha: before.resolvedSha, digest: before.digest },
    to: { version: after.version, resolvedSha: after.resolvedSha, digest: after.digest },
    ...details,
    builtinNames,
    scope,
    parts,
    grants,
    dependencies,
    expanded,
    permissionsChanged,
    localChanges: unique(input.localChanges),
    incomplete,
  };
  const unchanged =
    sameRevision(before, after) &&
    !permissionsChanged &&
    !changed(dependencies) &&
    !details.files.length;
  return { diff, unchanged };
}

/**
 * Evidence is supplied by the trusted caller, from the exact snapshot it reviewed
 * or tested. Recompute against live state before switching. Never accept a client
 * assertion of approval. Keep this comparison internal (it includes endpoint URLs).
 */
function snapshot(input: MarketUpgrade) {
  const { install, candidate } = input;
  const normalize = (preview: PluginPreview) => ({
    sha: preview.resolvedSha,
    digest: preview.digest,
    version: preview.version,
    skipped: preview.skipped.map((item) => [item.kind, item.name]),
    builtinNames: unique(preview.builtinNames ?? []),
    skills: preview.skills.map((skill) => [skill.name, unique(skill.files ?? [])]),
    servers: preview.mcpServers.map((server) => [
      server.name,
      server.endpoint,
      server.transport,
      server.oauthAuthorizationServer,
      !!server.oauthClientRequired,
      unique(server.staticHeaderKeys),
    ]),
  });
  const scope = (value: SpaceAvailability | undefined) =>
    value && [value.allSpaces, unique(value.spaceIds)];
  return JSON.stringify([
    input.action,
    install.id,
    install.source,
    !!install.organization,
    scope(install.availability),
    input.policyRevision,
    input.expansionPolicy,
    normalize(PluginPreviewSchema.parse(install.config)),
    normalize(candidate),
    install.config.parts === undefined ? null : unique(installedPluginParts(install.config)),
    input.parts ? unique(input.parts) : null,
    input.scope.organization,
    scope(input.scope.organization ? undefined : input.scope.availability),
    unique(input.current.grants),
    unique(input.proposed.grants),
    unique(input.current.dependencies),
    unique(input.proposed.dependencies),
    unique(input.localChanges),
    unique(input.references),
    input.retainedReferences && unique(input.retainedReferences),
  ]);
}

const reviewKey = Symbol("market upgrade review");
/** Opaque in-memory comparison only. Capture before review and recapture live facts before switching. */
export function captureMarketUpgrade(input: MarketUpgrade) {
  const captured = inspect(input).error ? undefined : snapshot(input);
  return Object.freeze({ [reviewKey]: (key: string) => captured === key });
}

type Evidence = {
  review?: "approved" | "denied";
  verification?: "passed" | "failed";
  /** Immutable server snapshot captured before review and verification. */
  checked: ReturnType<typeof captureMarketUpgrade>;
};

/** Pure preflight. A switch is only for future runs. It never edits an install, grants or references. */
export function planMarketUpgrade(input: MarketUpgrade, evidence?: Evidence) {
  const { install } = input;
  const keep = {
    installId: install.id,
    version: install.version,
    digest: install.digest,
    activeRuns: unique(input.activeRuns ?? []),
    references: unique(input.references ?? []),
    preserveLocalChanges: true,
  } as const;
  const result = inspect(input);
  if (result.error) return { status: "blocked", reason: result.error, keep } as const;
  const { diff, unchanged } = result;
  const base = { diff, keep };
  if (diff.incomplete) return { ...base, status: "blocked", reason: "incomplete-preview" } as const;
  if (input.action === "rollback" && diff.expanded)
    return { ...base, status: "blocked", reason: "rollback-expands-access" } as const;
  if (diff.expanded && input.expansionPolicy === "deny")
    return { ...base, status: "blocked", reason: "expansion-denied" } as const;
  if (diff.unresolvedReferences.length)
    return { ...base, status: "blocked", reason: "references-at-risk" } as const;
  if (unchanged) return { ...base, status: "unchanged" } as const;
  if (evidence && !evidence.checked?.[reviewKey]?.(snapshot(input)))
    return { ...base, status: "blocked", reason: "stale-evidence" } as const;
  if (evidence?.review === "denied")
    return { ...base, status: "blocked", reason: "review-denied" } as const;
  if (evidence?.verification === "failed")
    return { ...base, status: "blocked", reason: "verification-failed" } as const;
  const requiresReview =
    diff.permissionsChanged ||
    diff.files.some((file) => file.removed.length > 0) ||
    changed(diff.dependencies) ||
    diff.localChanges.length > 0 ||
    input.action === "rollback";
  if (requiresReview && evidence?.review !== "approved")
    return { ...base, status: "needs-review" } as const;
  if (evidence?.verification !== "passed")
    return { ...base, status: "needs-verification" } as const;
  return {
    ...base,
    status: "ready",
    futureRuns: { resolvedSha: diff.to.resolvedSha, digest: diff.to.digest },
  } as const;
}
