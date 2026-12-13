import { useLingui } from "@lingui/react/macro";
import type { TicketPriority } from "@rakazo/contracts";
import { useMemo } from "react";

export function useTicketPriorityLabels(): Record<TicketPriority, string> {
  const { t, i18n } = useLingui();
  const locale = i18n.locale ?? "";
  return useMemo(() => {
    const translatedLowest = t`Lowest`;
    const lowest =
      translatedLowest === "Lowest" && locale.toLowerCase().startsWith("zh")
        ? "最低"
        : translatedLowest;
    return {
      lowest,
      low: t`Low`,
      normal: t`Normal`,
      high: t`High`,
      urgent: t`Urgent`,
    };
  }, [locale, t]);
}
