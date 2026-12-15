import { useLingui } from "@lingui/react/macro";
import { HindsightMemoryPage, setToastSink } from "@rakazo/hindsight-ui";
import { resolveAppearance } from "@rakazo/ui-tokens";
import { toast } from "@rakazo/ui-web";
import { useEffect } from "react";
import { activateUiLocale } from "../../lib/locale/i18n";
import { persistUiLocale } from "../../lib/locale/ui-locale";
import { readSystemAppearance, uiAppearancePreference } from "../../lib/preferences/ui-appearance";
import "@rakazo/hindsight-ui/theme.css";

let toastSinkWired = false;

/** `/app/memory`: Hindsight's memory UI, running inside Rakazo's workspace shell. */
export function MemoryPage() {
  // Subscribes to the host's active locale, so a language switch re-renders the memory UI.
  const { i18n } = useLingui();
  const preference = uiAppearancePreference.use();
  const appearance = resolveAppearance(preference, readSystemAppearance());

  useEffect(() => {
    if (toastSinkWired) return;
    toastSinkWired = true;
    setToastSink({
      success: (message, options) => toast.success(message, { description: options?.description }),
      error: (message, options) => toast.error(message, { description: options?.description }),
      info: (message, options) => toast.info(message, { description: options?.description }),
      warning: (message, options) => toast.warning(message, { description: options?.description }),
    });
  }, []);

  return (
    <HindsightMemoryPage
      locale={i18n.locale}
      onLocaleChange={(next) => {
        const uiLocale = next === "pt" ? "pt-BR" : next === "yue-Hant" ? "zh-TW" : next;
        persistUiLocale(uiLocale);
        void activateUiLocale(uiLocale);
      }}
      theme={appearance === "dark" ? "dark" : "light"}
      onThemeChange={(next) => uiAppearancePreference.set(next)}
      loadingFallback={<div className="p-6 text-sm text-muted-foreground">正在加载记忆库…</div>}
      errorFallback={
        <div className="p-6 text-sm text-muted-foreground">记忆库界面加载失败，请刷新重试。</div>
      }
    />
  );
}
