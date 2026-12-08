import { realpath } from "node:fs/promises";
import path from "node:path";
import { BridgeError } from "../errors.js";

export interface PathGuardOptions {
  whitelist: string[];
  deniedPaths?: string[];
  platform?: NodeJS.Platform;
}

const WINDOWS_DEVICE_PREFIX = /^\\\\[?.]\\/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function defaultDeniedPaths(platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") {
    return [];
  }
  const env = process.env;
  const userProfile = env.USERPROFILE;
  const appData = env.APPDATA;
  const localAppData = env.LOCALAPPDATA;
  const candidates: Array<string | undefined> = [
    env.SystemRoot ?? "C:\\Windows",
    env.ProgramFiles ?? "C:\\Program Files",
    env["ProgramFiles(x86)"],
    env.ProgramW6432,
    env.ProgramData ?? "C:\\ProgramData",
    "C:\\$Recycle.Bin",
    "C:\\System Volume Information",
    "C:\\Recovery",
    appData ? path.join(appData, "Microsoft", "Credentials") : undefined,
    appData ? path.join(appData, "Microsoft", "Protect") : undefined,
    appData ? path.join(appData, "Microsoft", "Vault") : undefined,
    localAppData ? path.join(localAppData, "Microsoft", "Credentials") : undefined,
    localAppData ? path.join(localAppData, "Microsoft", "Vault") : undefined,
    userProfile ? path.join(userProfile, ".ssh") : undefined,
    userProfile ? path.join(userProfile, ".aws") : undefined,
    userProfile ? path.join(userProfile, ".kube") : undefined,
    userProfile ? path.join(userProfile, ".gnupg") : undefined,
  ];
  return candidates.filter((entry): entry is string => Boolean(entry));
}

export class PathGuard {
  private readonly platform: NodeJS.Platform;
  private readonly whitelist: readonly string[];
  private readonly denyList: readonly string[];

  constructor(options: PathGuardOptions) {
    this.platform = options.platform ?? process.platform;
    if (options.whitelist.length === 0) {
      throw new BridgeError("INVALID_ARGUMENT", "目录白名单不能为空");
    }
    this.whitelist = options.whitelist.map((entry) => this.validate(entry, "白名单目录"));
    this.denyList = (options.deniedPaths ?? defaultDeniedPaths(this.platform)).map((entry) =>
      this.normalizeKey(this.validate(entry, "禁用目录")),
    );
  }

  get whitelistPaths(): readonly string[] {
    return this.whitelist;
  }

  async resolveExisting(input: string): Promise<string> {
    const absolute = this.validate(input, "path");
    let canonical: string;
    try {
      canonical = await realpath(absolute);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw new BridgeError("NOT_FOUND", `路径不存在: ${absolute}`);
      }
      if (code === "EACCES" || code === "EPERM") {
        throw new BridgeError("PERMISSION_DENIED", `无权限访问: ${absolute}`);
      }
      throw error;
    }
    await this.assertCanonicalAllowed(canonical, absolute);
    return canonical;
  }

  async resolveForWrite(input: string): Promise<string> {
    const absolute = this.validate(input, "path");
    const canonical = await this.realpathLoose(absolute);
    await this.assertCanonicalAllowed(canonical, absolute);
    return canonical;
  }

  private async assertCanonicalAllowed(canonical: string, requested: string): Promise<void> {
    const key = this.normalizeKey(canonical);
    for (const denied of this.denyList) {
      if (this.isWithin(denied, key)) {
        throw new BridgeError("PATH_NOT_ALLOWED", `目标位于受保护的系统敏感目录: ${canonical}`);
      }
    }
    const roots = await this.resolveRoots();
    if (!roots.some((root) => this.isWithin(root, key))) {
      throw new BridgeError("PATH_NOT_ALLOWED", `目标不在授权白名单内: ${requested}`);
    }
  }

  private async resolveRoots(): Promise<string[]> {
    const roots: string[] = [];
    for (const root of this.whitelist) {
      try {
        roots.push(this.normalizeKey(await realpath(root)));
      } catch {
        continue;
      }
    }
    return roots;
  }

  private isWithin(parentKey: string, childKey: string): boolean {
    if (parentKey === childKey) {
      return true;
    }
    const relative = path.relative(parentKey, childKey);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  }

  private normalizeKey(target: string): string {
    return this.platform === "win32" ? target.toLowerCase() : target;
  }

  private validate(input: string, label: string): string {
    if (typeof input !== "string" || input.trim() === "") {
      throw new BridgeError("INVALID_PATH", `${label} 不能为空`);
    }
    if (input.includes("\0")) {
      throw new BridgeError("INVALID_PATH", `${label} 包含非法字符`);
    }
    if (this.platform === "win32") {
      if (WINDOWS_DEVICE_PREFIX.test(input)) {
        throw new BridgeError("INVALID_PATH", `${label} 不允许使用 Windows 设备路径: ${input}`);
      }
      if (input.startsWith("\\\\")) {
        throw new BridgeError("INVALID_PATH", `${label} 不允许使用网络共享路径: ${input}`);
      }
      for (const segment of input.split(/[\\/]+/)) {
        if (WINDOWS_RESERVED_NAME.test(segment)) {
          throw new BridgeError("INVALID_PATH", `${label} 包含 Windows 保留设备名: ${segment}`);
        }
      }
    }
    if (!path.isAbsolute(input)) {
      throw new BridgeError("INVALID_PATH", `${label} 必须是绝对路径: ${input}`);
    }
    return path.resolve(input);
  }

  private async realpathLoose(target: string): Promise<string> {
    let current = target;
    const tail: string[] = [];
    for (;;) {
      try {
        const resolved = await realpath(current);
        return tail.length === 0 ? resolved : path.join(resolved, ...tail.slice().reverse());
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EACCES" || code === "EPERM") {
          throw new BridgeError("PERMISSION_DENIED", `无权限解析路径: ${target}`);
        }
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          throw error;
        }
        const parent = path.dirname(current);
        if (parent === current) {
          throw new BridgeError("INVALID_PATH", `无法解析路径: ${target}`);
        }
        tail.push(path.basename(current));
        current = parent;
      }
    }
  }
}
