import type { PermissionMode, RiskLevel } from "@ai-pc-bridge/shared";
import type { TaskStepStatus } from "../shared/ipc";
import type { Locale } from "../shared/locale";

const RISK: Record<Locale, Record<RiskLevel, string>> = {
  zh: { low: "低风险", medium: "中风险", high: "高风险", critical: "危急" },
  en: { low: "Low risk", medium: "Medium risk", high: "High risk", critical: "Critical" },
};

const ACTIONS: Record<Locale, Record<string, string>> = {
  zh: {
    "fs.delete": "删除文件",
    "fs.overwrite": "覆盖已有文件",
    "shell.command": "执行终端命令",
    "office.write": "写入办公文档",
    "web.submit": "网页提交",
    "web.payment": "支付操作",
    "web.upload": "网页上传文件",
    "desktop.input": "桌面输入",
    "external.message": "发送外部消息",
    "credential.access": "访问凭据",
  },
  en: {
    "fs.delete": "Delete file",
    "fs.overwrite": "Overwrite file",
    "shell.command": "Run shell command",
    "office.write": "Write office document",
    "web.submit": "Web form submit",
    "web.payment": "Payment",
    "web.upload": "Web file upload",
    "desktop.input": "Desktop input",
    "external.message": "Send external message",
    "credential.access": "Access credentials",
  },
};

const SCOPES: Record<Locale, Record<string, string>> = {
  zh: { file: "文件", directory: "目录", command: "命令", webpage: "网页", desktop_app: "桌面应用", account: "账号", system: "系统" },
  en: {
    file: "File",
    directory: "Directory",
    command: "Command",
    webpage: "Web page",
    desktop_app: "Desktop app",
    account: "Account",
    system: "System",
  },
};

const STEP_STATUS: Record<Locale, Record<TaskStepStatus, string>> = {
  zh: {
    pending: "等待中",
    running: "执行中",
    succeeded: "成功",
    failed: "失败",
    cancelled: "已取消",
    awaiting_approval: "等待审批",
    skipped: "已跳过",
  },
  en: {
    pending: "Pending",
    running: "Running",
    succeeded: "Succeeded",
    failed: "Failed",
    cancelled: "Cancelled",
    awaiting_approval: "Awaiting approval",
    skipped: "Skipped",
  },
};

const MODE_DESC: Record<Locale, Record<PermissionMode, string>> = {
  zh: {
    readonly: "只放行读取类工具，其余一律拦截",
    assist: "常规读写放行；覆盖文件、执行命令等需你审批",
    auto: "常规操作与低风险命令自动执行；高危红线仍强制审批",
  },
  en: {
    readonly: "Read-only tools only; everything else is blocked",
    assist: "Routine reads/writes allowed; overwrites and commands need approval",
    auto: "Routine operations and low-risk commands run automatically; red lines still need approval",
  },
};

export interface UiText {
  loading: string;
  noApprovals: string;
  panelTitle: string;
  status: Record<"starting" | "unconfigured" | "connecting" | "connected" | "disconnected" | "stopped", string>;
  emergencyReset: string;
  emergencyStop: string;
  emergencyResetToast: string;
  emergencyStopToast: string;
  permissionTitle: string;
  switchedToast: (mode: string) => string;
  hotkeyPrefix: string;
  hotkeyUnregistered: (message: string) => string;
  pairingTitle: string;
  gatewayPort: string;
  extensionStatus: string;
  extensionOnline: string;
  extensionOffline: string;
  pairingToken: string;
  copyToken: string;
  copyTokenToast: string;
  startPairing: string;
  startPairingToast: string;
  pairingHint: string;
  whitelistTitle: string;
  whitelistEmpty: string;
  remove: string;
  removeToast: (dir: string) => string;
  addDirectory: string;
  addDirectoryToast: (dir: string) => string;
  timelineTab: (count: number) => string;
  auditTab: (count: number) => string;
  refresh: string;
  refreshToast: string;
  stepsEmpty: string;
  auditEmpty: string;
  failed: string;
  unknownError: string;
  countdownAutoTitle: string;
  countdownDenyTitle: string;
  autoNote: string;
  toolLabel: string;
  scopeLabel: string;
  approveOnce: string;
  deny: string;
  denyNow: string;
  takeover: string;
  queueMore: (count: number) => string;
  debugTitle: string;
  debugHint: string;
  debugSimulate: string;
  debugSimulateToast: string;
  bypassTitle: string;
  bypassEnable: string;
  bypassDisable: string;
  bypassOn: string;
  bypassOff: string;
  bypassHint: string;
  startupTitle: string;
  startupEnable: string;
  startupDisable: string;
  startupOn: string;
  startupOff: string;
  startupHint: string;
}

const ZH: UiText = {
  loading: "正在连接本地网关…",
  noApprovals: "没有待审批的操作",
  panelTitle: "AI PC Bridge 控制面板",
  status: {
    starting: "启动中",
    unconfigured: "未配置白名单",
    connecting: "连接中",
    connected: "网关已连接",
    disconnected: "网关未连接",
    stopped: "已停止",
  },
  emergencyReset: "解除急停",
  emergencyStop: "紧急停止",
  emergencyResetToast: "急停已解除",
  emergencyStopToast: "已触发全局急停",
  permissionTitle: "权限档位",
  switchedToast: (mode) => `已切换到「${mode}」`,
  hotkeyPrefix: "全局急停快捷键：",
  hotkeyUnregistered: (message) => `（未注册成功：${message}）`,
  pairingTitle: "浏览器扩展配对",
  gatewayPort: "网关端口",
  extensionStatus: "扩展状态",
  extensionOnline: "在线",
  extensionOffline: "未连接",
  pairingToken: "配对 Token",
  copyToken: "一键复制配对 Token",
  copyTokenToast: "配对 Token 已复制",
  startPairing: "开启一键自动配对（60 秒）",
  startPairingToast: "自动配对窗口已开启",
  pairingHint: "点击后 60 秒内，在扩展弹窗点「自动配对」，端口与 Token 会自动填入，无需手动复制粘贴。",
  whitelistTitle: "目录白名单",
  whitelistEmpty: "尚未授权任何目录，AI 无法访问本机文件。",
  remove: "移除",
  removeToast: (dir) => `已移除 ${dir}`,
  addDirectory: "添加授权目录…",
  addDirectoryToast: (dir) => `已添加授权目录 ${dir}`,
  timelineTab: (count) => `任务时间轴（${count}）`,
  auditTab: (count) => `审计记录（${count}）`,
  refresh: "刷新",
  refreshToast: "审计记录已刷新",
  stepsEmpty: "暂无任务步骤。AI 发起工具调用后会在此实时显示。",
  auditEmpty: "暂无审计记录。",
  failed: "失败",
  unknownError: "未知错误",
  countdownAutoTitle: "倒计时结束将自动执行，点「现在不行」可立即取消",
  countdownDenyTitle: "超时未响应将自动拒绝",
  autoNote: "3 秒真鼠标保护：倒计时结束将自动执行；点「现在不行」立即取消，急停快捷键随时有效。",
  toolLabel: "工具",
  scopeLabel: "影响范围",
  approveOnce: "允许一次",
  deny: "拒绝",
  denyNow: "现在不行（拒绝）",
  takeover: "我来接管",
  queueMore: (count) => `另有 ${count} 个待审批操作`,
  debugTitle: "验收调试",
  debugHint: "发起一条会被风险规则命中的模拟命令（echo Remove-Item -Recurse），用于肉眼验收右下角置顶审批弹窗。",
  debugSimulate: "模拟高危审批",
  debugSimulateToast: "已发起模拟高危命令",
  bypassTitle: "高危自动通过",
  bypassEnable: "开启高危自动通过",
  bypassDisable: "关闭高危自动通过",
  bypassOn: "已开启",
  bypassOff: "已关闭",
  bypassHint: "开启后，命中高危规则的操作（如递归删除、格式化磁盘）不再弹审批、直接执行，审计记录标记为 auto_bypass；急停与只看模式仍然有效。请仅在完全信任 AI 任务时开启。",
  startupTitle: "开机启动",
  startupEnable: "开启开机启动",
  startupDisable: "关闭开机启动",
  startupOn: "已开启",
  startupOff: "已关闭",
  startupHint: "开机后在托盘静默启动，不弹出控制面板；点击托盘图标可随时打开面板。",
};

const EN: UiText = {
  loading: "Connecting to the local gateway…",
  noApprovals: "No pending approvals",
  panelTitle: "AI PC Bridge Control Panel",
  status: {
    starting: "Starting",
    unconfigured: "No whitelist configured",
    connecting: "Connecting",
    connected: "Gateway connected",
    disconnected: "Gateway disconnected",
    stopped: "Stopped",
  },
  emergencyReset: "Reset emergency stop",
  emergencyStop: "Emergency stop",
  emergencyResetToast: "Emergency stop cleared",
  emergencyStopToast: "Global emergency stop triggered",
  permissionTitle: "Permission mode",
  switchedToast: (mode) => `Switched to “${mode}”`,
  hotkeyPrefix: "Emergency-stop shortcut: ",
  hotkeyUnregistered: (message) => ` (not registered: ${message})`,
  pairingTitle: "Browser extension pairing",
  gatewayPort: "Gateway port",
  extensionStatus: "Extension status",
  extensionOnline: "Online",
  extensionOffline: "Disconnected",
  pairingToken: "Pairing token",
  copyToken: "Copy pairing token",
  copyTokenToast: "Pairing token copied",
  startPairing: "Enable one-click auto-pair (60 s)",
  startPairingToast: "Auto-pair window opened",
  pairingHint: "Within 60 seconds, click “Auto-pair” in the extension popup; port and token are filled in automatically.",
  whitelistTitle: "Directory whitelist",
  whitelistEmpty: "No authorized directories yet; AI cannot access local files.",
  remove: "Remove",
  removeToast: (dir) => `Removed ${dir}`,
  addDirectory: "Add authorized directory…",
  addDirectoryToast: (dir) => `Added authorized directory ${dir}`,
  timelineTab: (count) => `Task timeline (${count})`,
  auditTab: (count) => `Audit log (${count})`,
  refresh: "Refresh",
  refreshToast: "Audit log refreshed",
  stepsEmpty: "No task steps yet. Tool calls from the AI appear here in real time.",
  auditEmpty: "No audit entries yet.",
  failed: "Failed",
  unknownError: "Unknown error",
  countdownAutoTitle: "Runs automatically when the countdown ends; click “Not now” to cancel",
  countdownDenyTitle: "Denied automatically if not answered in time",
  autoNote: "3-second real-mouse guard: runs automatically when the countdown ends; click “Not now” to cancel, the emergency stop works at any time.",
  toolLabel: "Tool",
  scopeLabel: "Scope",
  approveOnce: "Allow once",
  deny: "Deny",
  denyNow: "Not now (deny)",
  takeover: "Take over",
  queueMore: (count) => `${count} more pending approval(s)`,
  debugTitle: "Acceptance debug",
  debugHint: "Runs a simulated command that hits the risk rules (echo Remove-Item -Recurse) to visually verify the top-most approval popup.",
  debugSimulate: "Simulate high-risk approval",
  debugSimulateToast: "Simulated high-risk command sent",
  bypassTitle: "High-risk auto-approve",
  bypassEnable: "Enable high-risk auto-approve",
  bypassDisable: "Disable high-risk auto-approve",
  bypassOn: "On",
  bypassOff: "Off",
  bypassHint: "When on, operations that hit high-risk rules (recursive delete, disk format, etc.) execute without an approval prompt and are audited as auto_bypass; emergency stop and view-only mode still apply. Enable only when you trust the AI task completely.",
  startupTitle: "Start with Windows",
  startupEnable: "Enable auto-start",
  startupDisable: "Disable auto-start",
  startupOn: "On",
  startupOff: "Off",
  startupHint: "Starts silently in the tray at sign-in without opening the panel; click the tray icon to open the panel anytime.",
};

export function uiText(locale: Locale): UiText {
  return locale === "en" ? EN : ZH;
}

export function riskLabel(locale: Locale, risk: RiskLevel): string {
  return RISK[locale][risk];
}

export function actionLabel(locale: Locale, action: string): string {
  return ACTIONS[locale][action] ?? action;
}

export function scopeLabel(locale: Locale, scope: string): string {
  return SCOPES[locale][scope] ?? scope;
}

export function stepStatusLabel(locale: Locale, status: TaskStepStatus): string {
  return STEP_STATUS[locale][status];
}

export function modeDescription(locale: Locale, mode: PermissionMode): string {
  return MODE_DESC[locale][mode];
}

export function formatTime(iso: string, locale: Locale = "zh"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "--:--:--";
  }
  return date.toLocaleTimeString(locale === "en" ? "en-US" : "zh-CN", { hour12: false });
}

export function stepStatusClass(status: TaskStepStatus): string {
  return `status status-${status}`;
}
