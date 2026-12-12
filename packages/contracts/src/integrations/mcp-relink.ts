import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, IsoDate } from "../ids.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const grant = z.strictObject({
  botId: Id,
  allowedTools: z
    .array(Id.max(200).refine((name) => name.trim() === name && !name.includes("*")))
    .min(1)
    .max(500)
    .refine((names) => new Set(names).size === names.length),
});
// Only the selection crosses the wire. The session and the original install supply the binding.
export const McpRelinkSelection = z.strictObject({
  installId: Id,
  assignments: z
    .array(grant)
    .min(1)
    .max(500)
    .refine((items) => new Set(items.map((item) => item.botId)).size === items.length),
});

export const McpRelinkConfirmation = McpRelinkSelection.extend({
  confirmed: z.literal(true),
  previewDigest: digest,
});

export const mcpRelinkRpc = {
  previewMcpRelink: oc.input(McpRelinkSelection).output(
    z.strictObject({
      installId: Id,
      installedAt: IsoDate,
      spaceId: Id,
      name: z.string(),
      origin: z.url({ protocol: /^https$/ }).refine((value) => URL.parse(value)?.origin === value),
      auth: z.enum(["none", "bearer", "header"]),
      assignments: z.array(grant.extend({ botName: z.string() })),
      previewDigest: digest,
    }),
  ),
  confirmMcpRelink: oc
    .input(McpRelinkConfirmation)
    .output(z.strictObject({ installId: Id, serverId: Id, created: z.boolean() })),
};
