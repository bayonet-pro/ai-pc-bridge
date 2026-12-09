export type Locale = "zh" | "en";

export function extensionLocale(): Locale {
  const i18n = (globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }).chrome?.i18n;
  const language = i18n?.getUILanguage?.() ?? "";
  return language.toLowerCase().startsWith("zh") ? "zh" : language === "" ? "zh" : "en";
}

export function t(zh: string, en: string): string {
  return extensionLocale() === "en" ? en : zh;
}
