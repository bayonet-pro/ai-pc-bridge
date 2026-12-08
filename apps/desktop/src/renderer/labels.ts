import type { PermissionMode, RiskLevel } from "@ai-pc-bridge/shared";
import type { TaskStepStatus } from "../shared/ipc";

export const RISK_LABELS: Record<RiskLevel, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
  critical: "危急",
};

export const ACTION_LABELS: Record<string, string> = {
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
};

export const SCOPE_LABELS: Record<string, string> = {
  file: "文件",
  directory: "目录",
  command: "命令",
  webpage: "网页",
  desktop_app: "桌面应用",
  account: "账号",
  system: "系统",
};

export const STATUS_LABELS: Record<TaskStepStatus, string> = {
  pending: "等待中",
  running: "执行中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已取消",
  awaiting_approval: "等待审批",
  skipped: "已跳过",
};

export const MODE_DESCRIPTIONS: Record<PermissionMode, string> = {
  readonly: "只放行读取类工具，其余一律拦截",
  assist: "常规读写放行；覆盖文件、执行命令等需你审批",
  auto: "常规操作与低风险命令自动执行；高危红线仍强制审批",
};

export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "--:--:--";
  }
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function stepStatusClass(status: TaskStepStatus): string {
  return `status status-${status}`;
}
