import type { PermissionMode } from "@ai-pc-bridge/shared";

export type Locale = "zh" | "en";

export function resolveLocale(raw?: string | null): Locale {
  return typeof raw === "string" && raw.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export const MODE_LABELS: Record<Locale, Record<PermissionMode, string>> = {
  zh: { readonly: "只看", assist: "帮我干活", auto: "完全放手" },
  en: { readonly: "View only", assist: "Help me", auto: "Full auto" },
};
