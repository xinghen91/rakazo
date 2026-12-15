import type { AgentRunModel, SecretStore } from "@rakazo/adapter-kit";
import { savedThinkingLevel } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { findModelCredential, findModelCredentialById } from "@rakazo/db";
import { approvedModelCreditOffering, modelCreditOfferings } from "../model-credits/offerings.js";
import { approvedModelCreditMaterial } from "../model-credits/routing.js";
import { resolvedModelRunFields, resolveOrganizationModelKey } from "../runs/turn/run-model.js";
import { hostedModelCreditObserver } from "./credits/model-credit-observer.js";
import { loadAdminDeploymentModelKey, matchingAdminDeploymentModel } from "./deployment-model.js";
import {
  persistRefreshedModelCredential,
  refreshStoredModelCredential,
  resolveStoredModelAuth,
  retireToReconnectMarker,
} from "./model-credential-refresh.js";
import { modelProviderAllowed, modelProviderAllowlist } from "./model-provider-allowlist.js";
import {
  deploymentModelRole,
  memberHoldsUnspentCreditGrant,
  ORGANIZATION_MODEL_CONNECTION_PREFIX,
  resolveMemberMainModel,
} from "./model-roles.js";
import { modelBilling } from "./model-secret.js";
import { hasHostedModelCredits, validateCreditOfferingChoice } from "./model-selection.js";
import { connectionModelSettings } from "./model-settings.js";

/** The bot whose model a one-shot call runs on, as the callers already hold it. */
export type OneShotModelBot = {
  id: string;
  spaceId: string;
  userId: string;
  name: string;
  modelProvider: string | null;
  modelId: string | null;
  modelCredentialId?: string | null;
};

export interface OneShotModelDeps {
  prisma: PrismaClient;
  secrets: SecretStore;
  deploymentProvider: string;
  deploymentModel: string;
  deploymentModelKey?: string;
  providerOverride?: string;
  modelOverride?: string;
  /** The instance flag (`MCP_ALLOW_PRIVATE_ENDPOINT`). */
  allowPrivateEndpoint?: boolean;
}

/**
 * The model a one-shot call (a judge, a brief writer) runs on: the bot's own pinned connection when
 * it has one, else the member's main model, else the deployment fallback. Secrets the lookup read
 * are handed to the caller so what it logs can be redacted.
 */
export async function resolveOneShotModel(
  deps: OneShotModelDeps,
  bot: OneShotModelBot,
  registerSecrets: (values: string[]) => void,
): Promise<{ model: AgentRunModel } | null> {
  const settings = await deps.prisma.deploymentSettings.findUnique({
    where: { id: "default" },
  });
  const scope = { userId: bot.userId, spaceId: bot.spaceId };
  const member = await resolveMemberMainModel(
    { prisma: deps.prisma, secretStore: deps.secrets },
    scope,
  );
  const requestedProvider = deps.providerOverride ?? bot.modelProvider;
  const requestedModel = deps.modelOverride ?? bot.modelId;
  const allowlist = modelProviderAllowlist();
  const refused = (provider: string | null | undefined) =>
    provider != null && !modelProviderAllowed(allowlist, provider);
  // A member's own key for a refused provider is never read, even for the operator's judge.
  const overrideCredential =
    requestedProvider && !refused(requestedProvider)
      ? ((!deps.providerOverride && bot.modelCredentialId
          ? await findModelCredentialById(
              deps.prisma,
              scope,
              bot.modelCredentialId,
              requestedProvider,
            )
          : null) ?? (await findModelCredential(deps.prisma, scope, requestedProvider)))
      : null;
  const explicitJudgeOverride = Boolean(deps.providerOverride && deps.modelOverride);
  const useOverride = Boolean(
    requestedProvider &&
      requestedModel &&
      (explicitJudgeOverride ||
        overrideCredential ||
        (settings?.modelCreditsEnabled &&
          modelCreditOfferings() &&
          approvedModelCreditOffering(requestedProvider, requestedModel))),
  );
  // The member's main model runs on its connection, or on funded deployment credits.
  const main =
    member &&
    (member.organizationConnectionId ||
      member.creditOfferingId ||
      member.credentialId ||
      member.credential ||
      (settings?.modelCreditsEnabled &&
        (!modelCreditOfferings() || approvedModelCreditOffering(member.provider, member.modelId)) &&
        (await hasHostedModelCredits(deps.prisma, scope, member.provider))))
      ? member
      : null;
  const fallback = deploymentModelRole("main", {
    settings,
    deployment: { provider: deps.deploymentProvider, model: deps.deploymentModel },
    unspentCreditGrant:
      settings?.modelCreditsEnabled === true &&
      (await memberHoldsUnspentCreditGrant(deps.prisma, scope)),
  }).primary;
  // The operator's own judge setting is deployment configuration, not a user choice, so
  // the allowlist never refuses it. Any other pin the list refuses is skipped rather than
  // failing the decision, so a member with an allowed main model still gets one.
  const pinned = useOverride && (explicitJudgeOverride || !refused(requestedProvider));
  // An unavailable organization choice cannot spend on the deployment fallback.
  if (!pinned && member?.organizationConnectionId && refused(member.provider)) return null;
  const mainModel = main && !refused(main.provider) ? main : null;
  const credential = pinned ? overrideCredential : (mainModel?.credential ?? null);
  const provider = pinned ? requestedProvider : (mainModel ?? fallback)?.provider;
  const modelId = pinned ? requestedModel : (mainModel ?? fallback)?.modelId;
  if (!provider || !modelId) return null;

  if (!pinned && mainModel?.organizationConnectionId) {
    const resolved = await resolveOrganizationModelKey(
      {
        prisma: deps.prisma,
        secretStore: deps.secrets,
        mcpAllowPrivateEndpoint: deps.allowPrivateEndpoint,
      },
      scope,
      `${ORGANIZATION_MODEL_CONNECTION_PREFIX}${mainModel.organizationConnectionId}`,
      mainModel.provider,
      mainModel.modelId,
      registerSecrets,
    );
    return {
      model: {
        provider: mainModel.provider,
        id: mainModel.modelId,
        ...resolvedModelRunFields(resolved),
      },
    };
  }

  const hosted =
    settings?.modelCreditsEnabled && (await hasHostedModelCredits(deps.prisma, scope, provider));
  if (!pinned && mainModel?.credentialId && !credential) return null;
  const offeringId = !pinned ? mainModel?.creditOfferingId : undefined;
  if (
    offeringId &&
    (!settings?.modelCreditsEnabled ||
      !(await validateCreditOfferingChoice(
        deps.prisma,
        deps.secrets,
        scope,
        provider,
        modelId,
        offeringId,
      )))
  )
    return null;
  if (!credential || hosted) {
    if (modelCreditOfferings() && !settings?.modelCreditsEnabled) return null;
    const material = await approvedModelCreditMaterial(
      deps.prisma,
      deps.secrets,
      provider,
      modelId,
    );
    const admin =
      !hosted && !pinned && !mainModel && matchingAdminDeploymentModel(settings, provider, modelId);
    const apiKey =
      material?.apiKey ??
      (admin
        ? await loadAdminDeploymentModelKey(deps.secrets, admin.cipher)
        : provider === deps.deploymentProvider
          ? deps.deploymentModelKey
          : undefined);
    const callObserver = settings?.modelCreditsEnabled
      ? await hostedModelCreditObserver(deps.prisma, scope)
      : undefined;
    return {
      model: {
        provider,
        id: modelId,
        ...material,
        ...(apiKey ? { apiKey } : {}),
        callObserver,
        billing: modelBilling({ credits: Boolean(callObserver || material) }),
      },
    };
  }

  const secret = await deps.prisma.secret.findFirst({
    where: { id: credential.secretId, userId: bot.userId, spaceId: null },
  });
  if (!secret) return null;
  const plaintext = await deps.secrets.load(secret.ciphertext, secret.id);
  const retire = retireToReconnectMarker(
    deps.prisma,
    deps.secrets,
    { userId: bot.userId, spaceId: bot.spaceId },
    credential,
  );
  const auth = await resolveStoredModelAuth(
    deps.prisma,
    deps.secrets,
    scope,
    credential,
    plaintext,
    provider,
  );
  const parsed = auth.secret;
  const modelSettings = connectionModelSettings(parsed, provider, modelId, credential);
  const billing = modelBilling({ secret: parsed });
  const limit = {
    ...(modelSettings.maxTokens !== undefined ? { maxTokens: modelSettings.maxTokens } : {}),
    ...(modelSettings.contextWindow !== undefined
      ? { contextWindow: modelSettings.contextWindow }
      : {}),
    ...(modelSettings.reasoning !== undefined ? { reasoning: modelSettings.reasoning } : {}),
    thinkingLevel: savedThinkingLevel(
      modelSettings.thinkingLevel,
      { modelId: credential.defaultModel, thinkingLevel: credential.thinkingLevel },
      modelId,
    ),
  };
  const context = parsed.kind === "oauth" ? {} : { cacheCapabilities: parsed.cacheCapabilities };
  if (parsed.kind === "oauth") {
    return {
      model: {
        provider,
        id: modelId,
        billing,
        ...limit,
        oauth: {
          credential: { ...parsed.credential },
          persist: persistRefreshedModelCredential(deps.prisma, deps.secrets, scope, secret.id),
          refresh: refreshStoredModelCredential(
            deps.prisma,
            deps.secrets,
            scope,
            credential,
            provider,
          ),
          retire,
        },
      },
    };
  }
  if (parsed.kind === "openai_compatible") {
    return {
      model: {
        provider,
        id: modelId,
        billing,
        apiKey: parsed.apiKey,
        baseUrl: parsed.baseUrl,
        headers: parsed.headers,
        allowPrivateEndpoint: deps.allowPrivateEndpoint === true,

        ...limit,
        ...context,
      },
    };
  }
  if (parsed.kind === "cli") {
    if (!(parsed.enabledModelIds ?? []).includes(modelId)) return null;
    return {
      model: {
        provider,
        id: modelId,
        billing,
        ...limit,
        ...context,
      },
    };
  }
  return {
    model: {
      provider,
      id: modelId,
      billing,
      apiKey: auth.apiKey,
      projectId: parsed.projectId,
      region: parsed.region,
      zeroDataRetention: parsed.zeroDataRetention,
      ...limit,
      ...context,
    },
  };
}
