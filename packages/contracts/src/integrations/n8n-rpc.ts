import { oc } from "@orpc/contract";
import { z } from "zod";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";

const httpUrlString = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        !parsed.username &&
        !parsed.password
      );
    } catch {
      return false;
    }
  }, "Must be an http(s) URL without embedded userinfo");

export const N8nTriggerSchema = z.enum(["manual", "webhook", "schedule"]);
export type N8nTrigger = z.infer<typeof N8nTriggerSchema>;

/** The connection's public settings; the API key is never returned. */
export const N8nConnectionSchema = z.object({
  id: Id,
  baseUrl: z.string(),
  hasApiKey: z.boolean(),
  /** The editor account the embedded editor signs in as, when saved. */
  loginEmail: z.string().nullable(),
  /** Whether the last editor sign-in succeeded. */
  loginStatus: z.enum(["unknown", "ok", "error"]),
  loginMessage: z.string().nullable(),
  status: z.enum(["unknown", "ok", "error"]),
  message: z.string().nullable(),
  checkedAt: IsoDate.nullable(),
  updatedAt: IsoDate,
});
export type N8nConnection = z.infer<typeof N8nConnectionSchema>;

export const SaveN8nLoginInput = z.object({
  email: z.string().trim().email().max(200),
  /** Omitted or empty keeps the stored password. */
  password: z.string().max(500).refine(hasNoNulByte, NO_NUL_MESSAGE).optional(),
});
export type SaveN8nLoginInput = z.infer<typeof SaveN8nLoginInput>;

export const SaveN8nConnectionInput = z.object({
  baseUrl: httpUrlString,
  /** Omitted or empty keeps the stored key. */
  apiKey: z
    .string()
    .max(4096)
    .refine(hasNoNulByte, NO_NUL_MESSAGE)
    .optional(),
});
export type SaveN8nConnectionInput = z.infer<typeof SaveN8nConnectionInput>;

export const N8nWorkflowSchema = z.object({
  id: Id,
  workflowId: z.string(),
  name: z.string(),
  description: z.string(),
  trigger: N8nTriggerSchema,
  botId: Id.nullable(),
  enabled: z.boolean(),
  webhookPath: z.string().nullable(),
  lastRunAt: IsoDate.nullable(),
  lastStatus: z.string().nullable(),
  lastMessage: z.string().nullable(),
});
export type N8nWorkflow = z.infer<typeof N8nWorkflowSchema>;

export const SaveN8nWorkflowInput = z.object({
  id: Id.optional(),
  workflowId: z.string().trim().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE),
  name: z.string().trim().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE),
  description: z.string().max(2000).refine(hasNoNulByte, NO_NUL_MESSAGE).default(""),
  trigger: N8nTriggerSchema.default("manual"),
  botId: Id.nullable().optional(),
  enabled: z.boolean().default(true),
  webhookPath: z
    .string()
    .max(500)
    .refine(hasNoNulByte, NO_NUL_MESSAGE)
    .nullable()
    .optional(),
});
export type SaveN8nWorkflowInput = z.infer<typeof SaveN8nWorkflowInput>;

/** One workflow as n8n's `/api/v1/workflows` lists it. */
export const N8nRemoteWorkflowSchema = z.object({
  id: z.string(),
  name: z.string(),
  active: z.boolean(),
});
export type N8nRemoteWorkflow = z.infer<typeof N8nRemoteWorkflowSchema>;

export const N8nRunSchema = z.object({
  id: Id,
  workflowId: z.string(),
  workflowRowId: Id.nullable(),
  workflowName: z.string().nullable(),
  runId: Id.nullable(),
  status: z.enum(["running", "succeeded", "failed"]),
  message: z.string().nullable(),
  createdAt: IsoDate,
});
export type N8nRun = z.infer<typeof N8nRunSchema>;

const TriggerPayload = z
  .record(z.string(), z.unknown())
  .refine((value) => JSON.stringify(value).length <= 32_000, "Payload is too large");

export const n8nRpc = {
  n8n: {
    /** The Space's connection, or null before it is set up. */
    get: oc.output(N8nConnectionSchema.nullable()),
    saveConnection: oc
      .input(SaveN8nConnectionInput)
      .output(N8nConnectionSchema),
    /** Reaches n8n with the stored key and records the result. */
    testConnection: oc.output(N8nConnectionSchema),
    removeConnection: oc.output(z.object({ ok: z.literal(true) })),
    /** Saves the editor account and signs in to n8n to verify it. */
    saveLogin: oc.input(SaveN8nLoginInput).output(N8nConnectionSchema),
    /** A one-time token the `/n8n` proxy exchanges for an n8n editor session. */
    createEditorToken: oc.output(z.object({ token: z.string(), expiresAt: IsoDate })),
    /** The workflows the n8n instance lists for the key. */
    listRemoteWorkflows: oc.output(z.array(N8nRemoteWorkflowSchema)),
    listWorkflows: oc.output(z.array(N8nWorkflowSchema)),
    saveWorkflow: oc.input(SaveN8nWorkflowInput).output(N8nWorkflowSchema),
    removeWorkflow: oc.input(z.object({ id: Id })).output(z.object({ ok: z.literal(true) })),
    /** Runs the workflow through n8n and records the outcome. */
    trigger: oc
      .input(z.object({ workflowId: Id, payload: TriggerPayload.optional() }))
      .output(N8nRunSchema),
    listRuns: oc
      .input(z.object({ workflowId: Id.optional(), limit: z.number().int().min(1).max(200).default(50) }).optional())
      .output(z.array(N8nRunSchema)),
  },
};
