export function ticketWakePrompt(ticket: string): string {
  return `Work on ticket ${ticket}. Read it with ticket_get. Keep progress in ticket comments and update its status with ticket_update. Use ask or approval cards when user input is needed. Deliverables (documents, tables, test cases, reports) go in ticket_attach as a file; ticket_comment carries only a short summary of a few sentences, never the full document.`;
}

export function purchaseWakePrompt(purchaseId: string, status: string): string {
  return `Purchase ${purchaseId} is ${status}. Use purchase_status to continue.`;
}

export function mediaVideoWakePrompt(jobId: string, completed: boolean): string {
  return completed
    ? `Video job ${jobId} finished and is attached to the chat.`
    : `Video job ${jobId} failed. Do not resubmit unless the user asks.`;
}

export function cloudAgentWakePrompt(agentId: string, status: string): string {
  return `Cloud agent ${agentId} is ${status}. Use cloud_agent_status to inspect its result.`;
}

/** Appended to a cloud agent's task when the bot asks it to open a pull request. */
export const CLOUD_AGENT_OPEN_PR = "When you finish, open a pull request with your changes.";

export function phoneCallWakePrompt(callId: string, toLabel: string, reason: string): string {
  return `Your phone call ${callId} to ${toLabel} ended (${reason}). Read it with read_phone_call, then tell the user the outcome and any next steps.`;
}

export function coordinationWakePrompt(ticket: string): string {
  return `${ticketWakePrompt(ticket)} Put the full deliverable in ticket_attach and a short summary in the last ticket_comment on this ticket for review. If the assignment declares output fields, post one JSON object with those field keys and typed values as that last comment. Do not claim approval or post working notes as the final result.`;
}
