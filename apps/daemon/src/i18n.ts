export type DaemonLocale = "zh" | "en";

export function resolveDaemonLocale(
  raw: string | undefined = process.env.AI_PC_BRIDGE_LOCALE,
): DaemonLocale {
  return typeof raw === "string" && raw.toLowerCase().startsWith("en") ? "en" : "zh";
}

export function tr(zh: string, en: string): string {
  return resolveDaemonLocale() === "en" ? en : zh;
}
