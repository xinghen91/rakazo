import type { ResolvedLearningAsset } from "../../learning/resolve.js";
import { resolveLearningAssets, revalidateLearningAssets } from "../../learning/resolve.js";
import {
  learningSearchArgs,
  SEARCH_LEARNING_ASSETS,
} from "../../learning/search.tool-definition.js";
import type { ToolHandler } from "./run-tool-gate.js";

type Citation = Pick<ResolvedLearningAsset, "title" | "summary" | "version" | "kind">;

/** Personal bookmarks and references outside the owner's direct thread are never model context. */
export function learningSearchHandler(
  search: typeof resolveLearningAssets = resolveLearningAssets,
  recheck: typeof revalidateLearningAssets = revalidateLearningAssets,
): ToolHandler {
  return async (ctx, call) => {
    const { source, thread, bot, run, tools } = ctx;
    const input = learningSearchArgs.safeParse(call.args);
    const denied = () =>
      call.finish({ error: "Learning references unavailable for this request." });
    if (
      !input.success ||
      !source.ownerStartedRun ||
      source.messagingChannelRun ||
      source.voiceCall ||
      (run.trigger !== "user" && run.trigger !== "follow_up") ||
      thread.groupId ||
      thread.externalConversationId ||
      thread.ticketId ||
      thread.helperBotId ||
      ctx.privateMemberUserId ||
      thread.memberUserId ||
      thread.memberBotId ||
      thread.id !== run.threadId ||
      thread.botId !== run.botId ||
      thread.userId !== run.userId ||
      thread.spaceId !== run.spaceId ||
      bot.id !== run.botId ||
      bot.userId !== run.userId ||
      bot.spaceId !== run.spaceId ||
      bot.archivedAt ||
      tools.disabled.has(SEARCH_LEARNING_ASSETS) ||
      !tools.builtins.some((tool) => tool.name === SEARCH_LEARNING_ASSETS) ||
      !tools.offered.some((tool) => tool.name === SEARCH_LEARNING_ASSETS)
    )
      return denied();

    const { spaceId, userId, botId } = run;
    const actor = { spaceId, userId, botId };
    const { prisma } = ctx.deps;
    let results: Citation[];
    try {
      if (await ctx.trust.receivedOutsideMessage()) return denied();
      const rows = await search(prisma, {
        ...actor,
        purpose: "search",
        ...input.data,
      });
      const visible = await recheck(prisma, actor, rows);
      if (await ctx.trust.receivedOutsideMessage()) return denied();
      results = visible.map(({ title, summary, version, kind }) => ({
        title,
        summary,
        version,
        kind,
      }));
    } catch {
      return denied();
    }

    // The dispatcher marks these results as outside content. Only persist a marker
    // on gated calls, so replay cannot supply a stale version after revocation.
    const marker = { requiresFreshSearch: true };
    const settled = await call.finish(marker);
    if (settled !== marker) return settled;
    return { results, untrusted: true };
  };
}
