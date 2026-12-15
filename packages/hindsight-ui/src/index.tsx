/**
 * Hindsight memory UI, mounted inside a host application.
 *
 * The control plane's own pages are reused as components: the bank overview,
 * a memory bank's workspace and the knowledge-bank list/detail. The host's URL
 * carries the control-plane location (see shims/next-navigation.tsx), so every
 * link and navigation the ported components make stays inside the host route.
 */

import type { ReactNode } from "react";
import { lazy, useEffect, useState } from "react";
import "./theme.css";
import { BankProvider, useBank } from "@/lib/bank-context";
import { FeaturesProvider } from "@/lib/features-context";
import { ThemeProvider } from "@/lib/theme-context";
import { HostLocaleContext, HostThemeContext } from "@/shims/host";
import type { Locale } from "@/shims/locale";
import { normalizeLocale } from "@/shims/locale";
import type { Messages } from "@/shims/next-intl";
import { loadCatalog, NextIntlClientProvider } from "@/shims/next-intl";
import { memoryHref, useMemoryLocation } from "@/shims/next-navigation";

const BankSelector = lazy(() =>
  import("@/components/bank-selector").then((module) => ({ default: module.BankSelector })),
);
const BanksOverview = lazy(() =>
  import("@/components/banks-overview").then((module) => ({ default: module.BanksOverview })),
);
const BankPage = lazy(() =>
  import("@/components/bank-page").then((module) => ({ default: module.BankPage })),
);
const KnowledgeBanksList = lazy(() =>
  import("@/components/knowledge-banks-list").then((module) => ({
    default: module.KnowledgeBanksList,
  })),
);
const KnowledgeBankPage = lazy(() =>
  import("@/components/knowledge-bank-page").then((module) => ({
    default: module.KnowledgeBankPage,
  })),
);

export interface HindsightMemoryPageProps {
  /** The host's active UI locale, mapped onto the control plane's catalogs. */
  locale?: string;
  /** Switches the host's language; the control plane's language picker calls it. */
  onLocaleChange?: (locale: Locale) => void;
  /** The host's current theme, so the control plane's toggle reads the right state. */
  theme?: "light" | "dark";
  /** Flips the host's theme; the control plane's toggle calls it. */
  onThemeChange?: (theme: "light" | "dark") => void;
  /** Rendered while the message catalog loads. */
  loadingFallback?: ReactNode;
  /** Rendered when the message catalog fails to load. */
  errorFallback?: ReactNode;
}

/**
 * The control plane's own list pages (`/dashboard`, `/knowledge-banks`) mount the
 * header themselves: it owns the create-bank dialog that the list's buttons ask
 * for by window event, plus the language and theme controls. No bank is on
 * screen here, so the header's bank-scoped state is cleared.
 */
function BankListPage({ kind, children }: { kind: "memory" | "knowledge"; children: ReactNode }) {
  const { setCurrentBank } = useBank();
  useEffect(() => {
    setCurrentBank(null);
  }, [setCurrentBank]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <BankSelector kind={kind} />
      {children}
    </div>
  );
}

function MemoryShell() {
  const { pathname, kind } = useMemoryLocation();

  if (kind === "knowledge") {
    return pathname === "/knowledge-banks" ? (
      <BankListPage kind="knowledge">
        <KnowledgeBanksList />
      </BankListPage>
    ) : (
      <KnowledgeBankPage />
    );
  }
  if (kind === "memory") return <BankPage />;
  return (
    <BankListPage kind="memory">
      <BanksOverview />
    </BankListPage>
  );
}

function MemoryFrame({
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
  loadingFallback,
  errorFallback,
  children,
}: HindsightMemoryPageProps & { children: ReactNode }) {
  const [catalog, setCatalog] = useState<Messages | null>(null);
  const [failed, setFailed] = useState(false);
  const active = normalizeLocale(locale);

  useEffect(() => {
    let cancelled = false;
    setCatalog(null);
    setFailed(false);
    loadCatalog(active)
      .then((messages) => {
        if (!cancelled) setCatalog(messages);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  if (failed) {
    return errorFallback ?? <div className="p-6 text-sm text-muted-foreground">加载失败</div>;
  }
  if (!catalog) {
    return loadingFallback ?? <div className="p-6 text-sm text-muted-foreground">正在加载…</div>;
  }

  return (
    <HostLocaleContext.Provider value={{ locale: active, onLocaleChange }}>
      <HostThemeContext.Provider value={{ theme: theme ?? "light", onThemeChange }}>
        <NextIntlClientProvider locale={active} messages={catalog}>
          <ThemeProvider>
            <FeaturesProvider>
              <BankProvider>{children}</BankProvider>
            </FeaturesProvider>
          </ThemeProvider>
        </NextIntlClientProvider>
      </HostThemeContext.Provider>
    </HostLocaleContext.Provider>
  );
}

/** Host integration point: `/app/memory` (plus `?bank=…&view=…` for a bank). */
export function HindsightMemoryPage(props: HindsightMemoryPageProps = {}) {
  return (
    <div className="rk-hindsight flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <MemoryFrame {...props}>
        <MemoryShell />
      </MemoryFrame>
    </div>
  );
}

/** Builds the in-app link to a Hindsight bank, for callers outside this module. */
export function hindsightBankHref(bankId: string, view = "home"): string {
  return memoryHref(`/banks/${encodeURIComponent(bankId)}`, `?view=${view}`);
}

export type { Locale } from "@/shims/locale";
export { MEMORY_ROUTE } from "@/shims/next-navigation";
export { setToastSink, type ToastSink } from "@/shims/sonner";
