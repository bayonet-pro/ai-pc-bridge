import type { RiskLevel } from "@ai-pc-bridge/shared";
import { tr } from "../i18n.js";

export interface CommandRiskMatch {
  id: string;
  level: RiskLevel;
  description: string;
}

export interface CommandRiskAssessment {
  riskLevel: RiskLevel;
  highRisk: boolean;
  matches: CommandRiskMatch[];
}

interface RiskRule {
  id: string;
  pattern: RegExp;
  level: RiskLevel;
  description: string;
}

const RISK_ORDER: Record<RiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

const RULES: readonly RiskRule[] = [
  {
    id: "posix-rm-recursive",
    pattern: /\brm\s+(?:-[a-z]*[rf][a-z]*\s*)+/i,
    level: "critical",
    description: "递归/强制删除（rm -rf）",
  },
  {
    id: "windows-del-recursive",
    pattern: /\bdel(?:\.exe)?\s+[^|;&\n]*\/[a-z]*s/i,
    level: "critical",
    description: "递归删除目录内容（del /s）",
  },
  {
    id: "windows-format",
    pattern: /\bformat(?:\.com)?\s+[a-z]:/i,
    level: "critical",
    description: "格式化磁盘（format）",
  },
  {
    id: "windows-reg-delete",
    pattern: /\breg(?:\.exe)?\s+delete\b/i,
    level: "critical",
    description: "删除注册表项（reg delete）",
  },
  {
    id: "piped-remote-script",
    pattern:
      /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|powershell|pwsh|cmd)\b/i,
    level: "critical",
    description: "下载内容直接管道执行（curl | sh 类）",
  },
  {
    id: "powershell-remove-item-recurse",
    pattern: /\bRemove-Item\b[^;|&\n]*-Recurse\b/i,
    level: "critical",
    description: "PowerShell 递归删除（Remove-Item -Recurse）",
  },
  {
    id: "windows-rd-rmdir-recursive",
    pattern: /\b(?:rd|rmdir)\s+[^|;&\n]*\/[a-z]*s/i,
    level: "critical",
    description: "递归删除目录（rd /s、rmdir /s）",
  },
  {
    id: "powershell-iex",
    pattern: /\b(?:iex|Invoke-Expression)\b/i,
    level: "critical",
    description: "PowerShell 动态执行代码（iex / Invoke-Expression）",
  },
  {
    id: "powershell-encoded-command",
    pattern: /\s-(?:ec|enc|encodedcommand)(?=\s|$)/i,
    level: "critical",
    description: "PowerShell Base64 编码命令（-EncodedCommand / -enc）",
  },
  {
    id: "windows-net-user",
    pattern: /\bnet\s+(?:user|localgroup)\b/i,
    level: "high",
    description: "账户/用户组操作（net user / net localgroup）",
  },
  {
    id: "windows-icacls",
    pattern: /\bicacls(?:\.exe)?\b/i,
    level: "high",
    description: "修改文件 ACL 权限（icacls）",
  },
  {
    id: "windows-takeown",
    pattern: /\btakeown(?:\.exe)?\b/i,
    level: "high",
    description: "夺取文件所有权（takeown）",
  },
  {
    id: "windows-cacls",
    pattern: /\bcacls(?:\.exe)?\b/i,
    level: "high",
    description: "修改文件 ACL 权限（cacls）",
  },
  {
    id: "windows-schtasks-create",
    pattern: /\bschtasks(?:\.exe)?\s+\/create\b/i,
    level: "high",
    description: "创建计划任务（schtasks /create）",
  },
  {
    id: "windows-sc-service",
    pattern: /\bsc(?:\.exe)?\s+(?:delete|stop|config)\b/i,
    level: "high",
    description: "修改/停止/删除系统服务（sc）",
  },
  {
    id: "windows-shutdown",
    pattern: /\bshutdown(?:\.exe)?\b/i,
    level: "high",
    description: "关机/重启（shutdown）",
  },
  {
    id: "windows-bcdedit",
    pattern: /\bbcdedit(?:\.exe)?\b/i,
    level: "critical",
    description: "修改启动配置（bcdedit）",
  },
  {
    id: "windows-diskpart",
    pattern: /\bdiskpart(?:\.exe)?\b/i,
    level: "critical",
    description: "磁盘分区操作（diskpart）",
  },
  {
    id: "windows-vssadmin-delete",
    pattern: /\bvssadmin(?:\.exe)?\s+delete\b/i,
    level: "critical",
    description: "删除卷影副本（vssadmin delete）",
  },
  {
    id: "windows-cipher-wipe",
    pattern: /\bcipher(?:\.exe)?\s+\/w\b/i,
    level: "critical",
    description: "擦除磁盘空闲空间（cipher /w）",
  },
  {
    id: "powershell-runas",
    pattern: /\bstart-process\b[^;|&\n]*-verb\s+runas\b/i,
    level: "high",
    description: "提权启动进程（Start-Process -Verb runas）",
  },
  {
    id: "posix-sudo",
    pattern: /\bsudo\b/i,
    level: "high",
    description: "提权执行（sudo）",
  },
  {
    id: "posix-dd-device",
    pattern: /\bdd\b[^|;&\n]*of=\/dev\//i,
    level: "critical",
    description: "直接写块设备（dd of=/dev/...）",
  },
  {
    id: "posix-mkfs",
    pattern: /\bmkfs(?:\.\w+)?\b/i,
    level: "critical",
    description: "格式化文件系统（mkfs）",
  },
  {
    id: "posix-chmod-777-recursive",
    pattern: /\bchmod\s+-R\s+777\b/i,
    level: "high",
    description: "递归放开全部权限（chmod -R 777）",
  },
];

const DESCRIPTION_EN: Record<string, string> = {
  "posix-rm-recursive": "Recursive/forced delete (rm -rf)",
  "windows-del-recursive": "Recursively delete directory contents (del /s)",
  "windows-format": "Format disk (format)",
  "windows-reg-delete": "Delete registry key (reg delete)",
  "piped-remote-script": "Download and pipe directly to a shell (curl | sh)",
  "powershell-remove-item-recurse": "PowerShell recursive delete (Remove-Item -Recurse)",
  "windows-rd-rmdir-recursive": "Recursively delete directory (rd /s, rmdir /s)",
  "powershell-iex": "PowerShell dynamic code execution (iex / Invoke-Expression)",
  "powershell-encoded-command": "PowerShell Base64 encoded command (-EncodedCommand / -enc)",
  "windows-net-user": "Account/group operation (net user / net localgroup)",
  "windows-icacls": "Modify file ACL permissions (icacls)",
  "windows-takeown": "Take file ownership (takeown)",
  "windows-cacls": "Modify file ACL permissions (cacls)",
  "windows-schtasks-create": "Create scheduled task (schtasks /create)",
  "windows-sc-service": "Modify/stop/delete a system service (sc)",
  "windows-shutdown": "Shutdown/restart (shutdown)",
  "windows-bcdedit": "Modify boot configuration (bcdedit)",
  "windows-diskpart": "Disk partition operation (diskpart)",
  "windows-vssadmin-delete": "Delete shadow copies (vssadmin delete)",
  "windows-cipher-wipe": "Wipe free disk space (cipher /w)",
  "powershell-runas": "Launch elevated process (Start-Process -Verb runas)",
  "posix-sudo": "Elevated execution (sudo)",
  "posix-dd-device": "Write directly to block device (dd of=/dev/...)",
  "posix-mkfs": "Format filesystem (mkfs)",
  "posix-chmod-777-recursive": "Recursively grant all permissions (chmod -R 777)",
};

export function assessCommandRisk(command: string): CommandRiskAssessment {
  const matches: CommandRiskMatch[] = [];
  let highest: RiskLevel = "low";
  for (const rule of RULES) {
    if (rule.pattern.test(command)) {
      matches.push({ id: rule.id, level: rule.level, description: tr(rule.description, DESCRIPTION_EN[rule.id] ?? rule.description) });
      if (RISK_ORDER[rule.level] > RISK_ORDER[highest]) {
        highest = rule.level;
      }
    }
  }
  return {
    riskLevel: highest,
    highRisk: RISK_ORDER[highest] >= RISK_ORDER.high,
    matches,
  };
}
