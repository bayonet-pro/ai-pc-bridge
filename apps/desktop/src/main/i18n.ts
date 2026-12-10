import type { Locale } from "../shared/locale.js";

export interface MainMessages {
  gatewayStarting: string;
  gatewayExited: string;
  fixedPortBusy: string;
  connectingGateway: string;
  gatewayDisconnected: string;
  gatewayStartFailed: (message: string) => string;
  gatewayFailTitle: string;
  dirEmpty: string;
  keepOneWhitelist: string;
  gatewayNotConnected: string;
  emergencyNoGateway: string;
  emergencyStoppedTitle: string;
  emergencyStoppedBody: (aborted: number, rejected: number) => string;
  emergencyFailedTitle: string;
  emergencyReasonTray: string;
  emergencyReasonPanel: string;
  emergencyReasonHotkey: string;
  simulateNoGateway: string;
  simulateReadonly: string;
  simulateNoWhitelist: string;
  simulateStarted: string;
  pickDirectoryTitle: string;
  tokenUnavailable: string;
  clipboardFailed: string;
  tokenCopied: string;
  pairingWindowOpened: string;
  pairingWindowOpenedMessage: string;
  hotkeyUnavailableTitle: string;
  unconfiguredMessage: string;
  panelTitle: string;
  approvalTitle: string;
  autoLaunchOn: string;
  autoLaunchOff: string;
  autoLaunchFailed: (message: string) => string;
  bypassOn: string;
  bypassOff: string;
  bypassFailed: (message: string) => string;
}

const ZH: MainMessages = {
  gatewayStarting: "正在启动本地网关…",
  gatewayExited: "本地网关已退出",
  fixedPortBusy: "固定端口被占用，改用随机端口重试…",
  connectingGateway: "正在连接网关…",
  gatewayDisconnected: "网关连接已断开",
  gatewayStartFailed: (message) => `网关启动失败：${message}`,
  gatewayFailTitle: "AI PC Bridge 网关启动失败",
  dirEmpty: "目录不能为空",
  keepOneWhitelist: "至少需要保留一个授权目录",
  gatewayNotConnected: "网关未连接",
  emergencyNoGateway: "网关未连接，无法触发急停",
  emergencyStoppedTitle: "AI PC Bridge 已急停",
  emergencyStoppedBody: (aborted, rejected) => `已中止 ${aborted} 个任务，拒绝 ${rejected} 个审批`,
  emergencyFailedTitle: "AI PC Bridge 急停失败",
  emergencyReasonTray: "托盘菜单触发急停",
  emergencyReasonPanel: "主面板触发急停",
  emergencyReasonHotkey: "全局快捷键触发急停",
  simulateNoGateway: "网关未连接，请先添加白名单目录并等待连接",
  simulateReadonly: "当前为「只看」档，不会触发审批；请先切换到「帮我干活」或「完全放手」",
  simulateNoWhitelist: "请先添加白名单目录",
  simulateStarted: "已发起模拟高危命令，请在右下角弹窗中审批",
  pickDirectoryTitle: "选择允许 AI 访问的文件夹",
  tokenUnavailable: "网关未启动，暂无配对 Token",
  clipboardFailed: "写入剪贴板失败，请检查剪贴板权限后重试",
  tokenCopied: "配对 Token 已复制到剪贴板",
  pairingWindowOpened: "自动配对窗口已开启（60 秒）：请在扩展弹窗点「自动配对」",
  pairingWindowOpenedMessage: "自动配对窗口已开启",
  hotkeyUnavailableTitle: "AI PC Bridge 快捷键不可用",
  unconfiguredMessage: "请先在主面板添加允许 AI 访问的文件夹",
  panelTitle: "AI PC Bridge 控制面板",
  approvalTitle: "AI PC Bridge 高危操作确认",
  autoLaunchOn: "已开启开机启动（静默进托盘）",
  autoLaunchOff: "已关闭开机启动",
  autoLaunchFailed: (message) => `设置开机启动失败：${message}`,
  bypassOn: "高危自动通过已开启：高危操作不再弹审批，直接执行",
  bypassOff: "高危自动通过已关闭：高危操作恢复人工审批",
  bypassFailed: (message) => `高危自动通过设置失败：${message}`,
};

const EN: MainMessages = {
  gatewayStarting: "Starting the local gateway…",
  gatewayExited: "Local gateway exited",
  fixedPortBusy: "Fixed port is busy; retrying on a random port…",
  connectingGateway: "Connecting to the gateway…",
  gatewayDisconnected: "Gateway connection lost",
  gatewayStartFailed: (message) => `Gateway failed to start: ${message}`,
  gatewayFailTitle: "AI PC Bridge gateway failed to start",
  dirEmpty: "Directory cannot be empty",
  keepOneWhitelist: "At least one authorized directory must remain",
  gatewayNotConnected: "Gateway is not connected",
  emergencyNoGateway: "Gateway is not connected; cannot trigger emergency stop",
  emergencyStoppedTitle: "AI PC Bridge emergency stop",
  emergencyStoppedBody: (aborted, rejected) => `Aborted ${aborted} task(s) and denied ${rejected} approval(s)`,
  emergencyFailedTitle: "AI PC Bridge emergency stop failed",
  emergencyReasonTray: "Emergency stop triggered from the tray menu",
  emergencyReasonPanel: "Emergency stop triggered from the main panel",
  emergencyReasonHotkey: "Emergency stop triggered by the global shortcut",
  simulateNoGateway: "Gateway is not connected; add a whitelisted directory and wait for the connection",
  simulateReadonly: "View-only mode does not trigger approvals; switch to Help me or Full auto first",
  simulateNoWhitelist: "Add a whitelisted directory first",
  simulateStarted: "Simulated high-risk command sent; approve or deny it in the bottom-right popup",
  pickDirectoryTitle: "Choose a folder AI is allowed to access",
  tokenUnavailable: "Gateway is not running; no pairing token yet",
  clipboardFailed: "Failed to write to the clipboard; check clipboard permissions and retry",
  tokenCopied: "Pairing token copied to the clipboard",
  pairingWindowOpened: "Auto-pair window opened (60 s): click “Auto-pair” in the extension popup",
  pairingWindowOpenedMessage: "Auto-pair window opened",
  hotkeyUnavailableTitle: "AI PC Bridge shortcut unavailable",
  unconfiguredMessage: "Add a folder that AI is allowed to access in the main panel first",
  panelTitle: "AI PC Bridge Control Panel",
  approvalTitle: "AI PC Bridge High-Risk Action",
  autoLaunchOn: "Auto-start enabled (starts silently to the tray)",
  autoLaunchOff: "Auto-start disabled",
  autoLaunchFailed: (message) => `Failed to set auto-start: ${message}`,
  bypassOn: "High-risk auto-approve enabled: high-risk actions run without a prompt",
  bypassOff: "High-risk auto-approve disabled: high-risk actions need approval again",
  bypassFailed: (message) => `Failed to set high-risk auto-approve: ${message}`,
};

export function mainMessages(locale: Locale): MainMessages {
  return locale === "en" ? EN : ZH;
}
