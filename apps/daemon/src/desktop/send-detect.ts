export interface SendTargetInfo {
  controlName?: string;
  automationId?: string;
  processName?: string;
  windowTitle?: string;
}

const CHAT_PROCESS_NAMES = new Set(
  [
    "wechat.exe",
    "weixin.exe",
    "wxwork.exe",
    "dingtalk.exe",
    "lark.exe",
    "feishu.exe",
    "outlook.exe",
    "olk.exe",
    "hxoutlook.exe",
    "foxmail.exe",
    "thunderbird.exe",
    "telegram.exe",
    "slack.exe",
    "discord.exe",
    "qq.exe",
    "tim.exe",
    "teams.exe",
    "ms-teams.exe",
    "skype.exe",
    "zoom.exe",
  ].map((name) => name.toLowerCase()),
);

const CHAT_TITLE_KEYWORDS = [
  "微信",
  "企业微信",
  "wechat",
  "weixin",
  "钉钉",
  "dingtalk",
  "飞书",
  "feishu",
  "lark",
  "outlook",
  "foxmail",
  "邮件",
  "邮箱",
  "mail",
  "telegram",
  "slack",
  "discord",
  "qq",
  "teams",
  "skype",
  "消息",
];

const CN_SEND_PREFIX = /^(发送|发出|提交|回复)/;
const EN_SEND_PREFIX = /^(send|sendmessage|submit|reply)(?![a-z])/i;
const SEND_AUTOMATION_ID = /(send|submit|reply)/i;

function normalize(text: string | undefined): string {
  return (text ?? "")
    .replace(/^[\s>&]+/, "")
    .replace(/\.{2,}$/, "")
    .trim();
}

export function matchSendControl(info: Pick<SendTargetInfo, "controlName" | "automationId">): boolean {
  const name = normalize(info.controlName).replace(/\s+/g, "");
  if (name !== "" && (CN_SEND_PREFIX.test(name) || EN_SEND_PREFIX.test(name))) {
    return true;
  }
  const automationId = normalize(info.automationId).replace(/\s+/g, "");
  return automationId !== "" && SEND_AUTOMATION_ID.test(automationId);
}

export function isChatOfficeContext(
  info: Pick<SendTargetInfo, "processName" | "windowTitle">,
): boolean {
  const processName = (info.processName ?? "").trim().toLowerCase();
  if (processName !== "" && CHAT_PROCESS_NAMES.has(processName)) {
    return true;
  }
  const title = (info.windowTitle ?? "").toLowerCase();
  return title !== "" && CHAT_TITLE_KEYWORDS.some((keyword) => title.includes(keyword));
}

export function isExternalSendTarget(info: SendTargetInfo): boolean {
  return matchSendControl(info) && isChatOfficeContext(info);
}
