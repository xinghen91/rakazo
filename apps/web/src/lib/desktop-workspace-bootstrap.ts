import type { LabFeature, Me } from "@rakazo/contracts";
import { WORKSPACE_APPS } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { applyAccountCapabilities, peekInitialBootstrap } from "./bootstrap";
import { desktopBridge } from "./platform/desktop";
import { rpc } from "./query/rpc";

const DESKTOP_WORKSPACE_INIT_PREFIX = "rakazo:desktop:workspace-apps-v1:";
const DESKTOP_WORKSPACE_FEATURES: readonly LabFeature[] = WORKSPACE_APPS.map((app) => app.id);

const hydratedUsers = new Set<string>();

function readDesktopInitialized(userId: string): boolean {
  try {
    return window.localStorage.getItem(`${DESKTOP_WORKSPACE_INIT_PREFIX}${userId}`) === "1";
  } catch {
    return false;
  }
}

function writeDesktopInitialized(userId: string): void {
  try {
    window.localStorage.setItem(`${DESKTOP_WORKSPACE_INIT_PREFIX}${userId}`, "1");
  } catch {
    // Ignore restricted storage environments.
  }
}

async function readCurrentAccount(): Promise<Me | undefined> {
  const primed = peekInitialBootstrap();
  if (primed) {
    const bootstrap = await bestEffort("read primed bootstrap capabilities", primed);
    if (bootstrap?.me) return bootstrap.me;
  }
  return bestEffort("read account capabilities", rpc.me());
}

/**
 * Ensures account Labs capabilities are hydrated even when a user lands directly on a workspace
 * route instead of Chat, and turns on the integrated Web workspace apps once on first desktop use.
 */
export async function hydrateWorkspaceCapabilities(userId: string): Promise<boolean> {
  if (!userId || hydratedUsers.has(userId)) return false;
  hydratedUsers.add(userId);
  const account = await readCurrentAccount();
  if (!account) {
    hydratedUsers.delete(userId);
    return false;
  }
  applyAccountCapabilities(account);
  if (!desktopBridge()) {
    return account.labs?.includes("board") ?? false;
  }
  if (readDesktopInitialized(account.userId)) {
    return account.labs?.includes("board") ?? false;
  }
  const currentLabs = new Set<string>(account.labs ?? []);
  const availableLabs = account.labsAvailable ? new Set<string>(account.labsAvailable) : null;
  const missing = DESKTOP_WORKSPACE_FEATURES.filter(
    (feature) =>
      !currentLabs.has(feature) && (availableLabs === null || availableLabs.has(feature)),
  );
  if (missing.length === 0) {
    writeDesktopInitialized(account.userId);
    return currentLabs.has("board");
  }
  let latest = account;
  let allEnabled = true;
  for (const feature of missing) {
    const updated = await bestEffort(
      `enable desktop workspace app ${feature}`,
      rpc.preferences.update({ labToggle: { feature, enabled: true } }),
    );
    if (updated) {
      latest = updated;
    } else {
      allEnabled = false;
    }
  }
  applyAccountCapabilities(latest);
  if (allEnabled) writeDesktopInitialized(account.userId);
  return latest.labs?.includes("board") ?? false;
}
