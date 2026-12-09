export const DEFAULT_EMERGENCY_ACCELERATOR = "CommandOrControl+Shift+X";

const RESERVED_PATTERNS = [
  /^(commandorcontrol|ctrl|control)\s*\+\s*shift\s*\+\s*(esc|escape)$/i,
  /^alt\s*\+\s*(f4|tab)$/i,
];

export function isReservedAccelerator(accelerator: string): boolean {
  const normalized = accelerator.trim().replace(/\s+/g, "");
  return RESERVED_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function resolveAccelerator(configured?: string): string {
  const candidate = configured?.trim() ?? "";
  if (candidate === "" || isReservedAccelerator(candidate)) {
    return DEFAULT_EMERGENCY_ACCELERATOR;
  }
  return candidate;
}

export interface HotkeyState {
  accelerator: string;
  registered: boolean;
  message?: string;
}

export type ShortcutRegistrar = (accelerator: string, callback: () => void) => boolean;

export function registerEmergencyHotkey(
  configured: string | undefined,
  register: ShortcutRegistrar,
  onTrigger: () => void,
  locale: "zh" | "en" = "zh",
): HotkeyState {
  const accelerator = resolveAccelerator(configured);
  try {
    const registered = register(accelerator, onTrigger);
    if (registered) {
      return { accelerator, registered: true };
    }
    return {
      accelerator,
      registered: false,
      message:
        locale === "en"
          ? `Global shortcut ${accelerator} could not be registered (possibly taken by another app); trigger the emergency stop from the tray menu`
          : `全局快捷键 ${accelerator} 注册失败（可能被其它程序占用），请使用托盘菜单触发急停`,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      accelerator,
      registered: false,
      message:
        locale === "en"
          ? `Global shortcut ${accelerator} failed to register: ${reason}`
          : `全局快捷键 ${accelerator} 注册异常：${reason}`,
    };
  }
}
