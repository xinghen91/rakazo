import { createHmac } from "node:crypto";
import { closeServerFoundation } from "@rakazo/adapters";
import { isBlockedAuthPath } from "@rakazo/auth";
import type { Pool, PrismaClient } from "@rakazo/db";
import type { Logger } from "@rakazo/logging";
import { bestEffort } from "@rakazo/logging";
import type { Hono } from "hono";
import { emptyAuthBodyAsJson, withAuthLibraryFailures } from "./auth/auth-library-failures.js";
import { createAuthResponseAudit } from "./auth/security-audit.js";
import { isTrustedOrigin } from "./auth/trusted-origins.js";
import { mountUserDeviceRoutes } from "./auth/user-devices.js";
import { mountLocalComputerHost } from "./computers/local-settings.js";
import { marketingEmailRoutes } from "./email/marketing-email.js";
import type { AppEnv } from "./env.js";
import type { AppLifecycle } from "./http/app-lifecycle.js";
import { requestClientIp, withClientIp } from "./http/client-ip.js";
import { pluginSubmissionRoutes } from "./integrations/plugin-submissions.js";
import { settleWithTimeout } from "./messaging/team-chat-startup.js";
import { cspReportRoutes } from "./telemetry/csp-report.js";
import { desktopSsoRoutes } from "./telemetry/desktop-sso.js";
import { monitoringRoutes } from "./telemetry/monitoring.js";

// A stop that hands runs back is allowed 30 seconds before the process is killed.
const REQUEST_DRAIN_MS = 20_000;

interface MountAuthAndDevicesDeps {
  app: Hono;
  env: AppEnv;
  prisma: PrismaClient;
  auth: { handler(request: Request): Promise<Response> };
  readSession: (
    request: Request,
  ) => Promise<{ user: { id: string }; session: { id: string } } | null>;
  userDeviceHub: Parameters<typeof mountUserDeviceRoutes>[1]["hub"] | undefined;
  userDevices: Parameters<typeof mountUserDeviceRoutes>[1]["devices"] | undefined;
  userDeviceSecret: string;
  browserEgressEnabled: boolean;
  publishSpaceChange: Parameters<typeof mountUserDeviceRoutes>[1]["publishSpaceChange"];
}

export function mountAuthAndDeviceRoutes(deps: MountAuthAndDevicesDeps) {
  const { app, env, prisma, auth, readSession, userDeviceHub, userDevices } = deps;
  const auditAuthResponse = createAuthResponseAudit();
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = new URL(c.req.url).pathname.replace("/api/auth", "");
    if (isBlockedAuthPath(path)) {
      return c.json({ error: "Not available in version 1" }, 404);
    }
    const ip = requestClientIp(c);
    const response = await withAuthLibraryFailures(() =>
      auth.handler(withClientIp(emptyAuthBodyAsJson(c.req.raw), ip)),
    );
    await auditAuthResponse(path, ip, response);
    return response;
  });
  mountLocalComputerHost(app, {
    token: env.desktopStackToken,
    sandboxProvider: env.sandboxProvider,
    prisma,
  });
  if (userDeviceHub && userDevices) {
    mountUserDeviceRoutes(app, {
      prisma,
      hub: userDeviceHub,
      devices: userDevices,
      forwardSecret: deps.userDeviceSecret,
      browserEgressEnabled: deps.browserEgressEnabled,
      publishSpaceChange: deps.publishSpaceChange,
      pairingSecret: createHmac("sha256", env.encryptionKey)
        .update("rakazo:user-device-pair:v1")
        .digest("hex"),
      session: async (request) => {
        const found = await readSession(request);
        return found ? { userId: found.user.id, sessionId: found.session.id } : null;
      },
      trustedOrigin: (origin) => isTrustedOrigin(origin, env),
    });
  }
}

interface MountAuxiliaryRoutesDeps {
  app: Hono;
  env: AppEnv;
  prisma: PrismaClient;
  analytics: Parameters<typeof desktopSsoRoutes>[0];
  email: Parameters<typeof pluginSubmissionRoutes>[0]["email"];
  onEmailError: Parameters<typeof pluginSubmissionRoutes>[0]["onEmailError"];
  localEmailEmulator: { sent: unknown } | undefined;
  readSession: (request: Request) => Promise<{ user: { id: string } } | null>;
}

export function mountAuxiliaryPublicRoutes(deps: MountAuxiliaryRoutesDeps) {
  const { app, env, prisma, analytics, email, onEmailError, localEmailEmulator, readSession } = deps;
  if (localEmailEmulator && env.nodeEnv === "development") {
    app.get(
      "/api/dev/emails",
      () =>
        new Response(JSON.stringify(localEmailEmulator.sent), {
          headers: { "cache-control": "no-store", "content-type": "application/json" },
        }),
    );
  }
  app.route(
    "/",
    monitoringRoutes(
      env.browserMonitoring,
      fetch,
      async (request) => (await readSession(request))?.user.id,
    ),
  );
  app.route("/", cspReportRoutes(requestClientIp)).route("/", desktopSsoRoutes(analytics));
  app.route(
    "/",
    pluginSubmissionRoutes({
      prisma,
      email,
      env,
      clientIp: requestClientIp,
      onEmailError,
    }),
  );
  app.route("/", marketingEmailRoutes(prisma, env.authSecret));
}

interface AppHealthSnapshotInput {
  env: AppEnv;
  integrations: Array<{ describe(): { id: string } } | undefined>;
  messaging: unknown;
  email: { describe(): { id: string } } | undefined;
  billingProvider: { describe(): { id: string } } | undefined;
  realtime: { describe(): { id: string } };
  secrets: { describe(): { capabilities: { degraded?: boolean } } };
}

export function createAppHealthSnapshot(input: AppHealthSnapshotInput) {
  const { env, integrations, messaging, email, billingProvider, realtime, secrets } = input;
  return {
    runtime: env.agentRuntime,
    sandbox: env.sandboxProvider,
    integrations: integrations.flatMap((provider) => (provider ? [provider.describe().id] : [])),
    messaging: Boolean(messaging),
    email: email?.describe().id ?? null,
    billing: billingProvider?.describe().id ?? null,
    jobs: env.wakeupDriver,
    realtime: realtime.describe().id,
    secrets: secrets.describe(),
    degraded: secrets.describe().capabilities.degraded ?? false,
    revision: env.gitSha ?? null,
  };
}

interface AppStopDeps {
  runDrain: { end(): void };
  shutdown: AbortController;
  runs: { stop(): Promise<void> } | undefined;
  phoneCalls: { drain(): Promise<void> };
  messagingRuntime: { stopReceiving(): Promise<void>; stop(): Promise<void> } | undefined;
  inFlight: { settled(): Promise<unknown> };
  auth: { disposeOidcDiscovery(): void };
  userDeviceHub: { close(): Promise<void> } | undefined;
  oauthLogins: { abortAll(): Promise<void> };
  stopReferralEmails: (() => Promise<void>) | undefined;
  stopHomeRetention: (() => Promise<void>) | undefined;
  stopOrganizationDeletions: () => Promise<void>;
  reconciler: { stop(): Promise<void> } | undefined;
  oauthTokenUpgrade: Promise<unknown>;
  mcpArgsMove: Promise<unknown>;
  botEmail: { drain?: () => Promise<void> } | undefined;
  email: { drain?: () => Promise<void> } | undefined;
  foundation: Parameters<typeof closeServerFoundation>[0];
  foundationCloseOptions: Parameters<typeof closeServerFoundation>[1];
  pool: Pool | undefined;
  ownedJobPool: Pool | undefined;
  analytics: { flush(): Promise<void> } | undefined;
  logger: Logger;
}

export function createAppStopHandler(deps: AppStopDeps): AppLifecycle["stop"] {
  let stopped: Promise<void> | undefined;
  return (options = {}) => {
    if (!options.letRunsFinish) deps.runDrain.end();
    stopped ??= (async () => {
      // Abort boot waits before draining jobs, so stop() never waits out waitForComputerReady,
      // and end run claims at once while ordinary requests still finish.
      deps.shutdown.abort();
      // Aborted runs and live phone calls hand themselves back while realtime is still open.
      const runsStopped = Promise.all([deps.runs?.stop(), deps.phoneCalls.drain()]);
      // The next release polls for chat messages now; replies from turns still running send.
      await deps.messagingRuntime?.stopReceiving();
      await options.connectionsClosed;
      // Handlers still running would otherwise query the pool after it ends.
      const requestsSettled = settleWithTimeout(deps.inFlight.settled(), REQUEST_DRAIN_MS);
      deps.auth.disposeOidcDiscovery();
      await deps.userDeviceHub?.close();
      await deps.oauthLogins.abortAll();
      await deps.stopReferralEmails?.();
      await deps.stopHomeRetention?.();
      await deps.stopOrganizationDeletions();
      await deps.reconciler?.stop();
      await deps.oauthTokenUpgrade;
      await deps.mcpArgsMove;
      await runsStopped;
      await deps.messagingRuntime?.stop();
      await requestsSettled;
      await deps.botEmail?.drain?.();
      await deps.email?.drain?.();
      await closeServerFoundation(deps.foundation, deps.foundationCloseOptions);
      await bestEffort("close database pool", deps.pool?.end());
      await bestEffort("close job database pool", deps.ownedJobPool?.end());
      await deps.analytics?.flush();
      await deps.logger.flush({ timeoutMs: 2_000 });
    })();
    return stopped;
  };
}
