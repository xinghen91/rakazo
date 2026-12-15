"use client";

import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { localeNames, locales } from "@/i18n/config";
import { useHostLocale } from "@/shims/host";
import type { Locale } from "@/shims/locale";
import { useLocale, useTranslations } from "@/shims/next-intl";

/** The current locale and a function that asks the host to switch to another one. */
export function useSwitchLocale() {
  const locale = useLocale();
  const { onLocaleChange } = useHostLocale();
  const switchLocale = (newLocale: Locale) => onLocaleChange?.(newLocale);
  return { locale, switchLocale };
}

export function LanguageSwitcher() {
  const t = useTranslations("common");
  const { locale, switchLocale } = useSwitchLocale();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" title={t("changeLanguage")}>
          <Languages className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {locales.map((l) => (
          <DropdownMenuItem
            key={l}
            onClick={() => switchLocale(l)}
            className={l === locale ? "bg-accent" : ""}
          >
            {localeNames[l]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
