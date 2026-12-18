/** The path the web server proxies to the configured n8n instance (see `n8nProxy`). */
export const N8N_EDITOR_PATH = "/n8n";

/** The n8n editor for one workflow, its overview when none is given, or a new workflow. */
export function n8nEditorUrl(workflowId?: string | null): string {
  if (workflowId) return `${N8N_EDITOR_PATH}/workflow/${encodeURIComponent(workflowId)}`;
  return `${N8N_EDITOR_PATH}/home/workflows`;
}
