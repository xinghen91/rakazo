export function sanitizeWorktreeBranch(ticketRef: string, slug?: string): string {
  const baseRef = ticketRef.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  const cleanSlug = (slug ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleanSlug ? `task/${baseRef}-${cleanSlug}` : `task/${baseRef || "work"}`;
}

export function buildWorktreeSetupCommands(params: {
  worktreePath: string;
  branchName: string;
  baseBranch?: string;
}): string[] {
  const base = params.baseBranch?.trim() || "main";
  return [
    `git fetch origin ${base}`,
    `git worktree add -b ${params.branchName} ${params.worktreePath} origin/${base}`,
  ];
}
