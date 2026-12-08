import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface RuntimeInfo {
  host: "127.0.0.1";
  port: number;
  token: string;
  pid: number;
  startedAt: string;
  version: string;
}

export const GATEWAY_HOST = "127.0.0.1" as const;
export const TOKEN_BYTES = 32;

export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

export function runtimeFilePath(): string {
  return (
    process.env.AI_PC_BRIDGE_RUNTIME_FILE ?? path.join(homedir(), ".ai-pc-bridge", "runtime.json")
  );
}

export async function writeRuntimeFile(info: RuntimeInfo, filePath = runtimeFilePath()): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await writeFile(filePath, `${JSON.stringify(info, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return filePath;
}

export async function removeRuntimeFile(filePath = runtimeFilePath()): Promise<void> {
  await rm(filePath, { force: true });
}

export function removeRuntimeFileSync(filePath = runtimeFilePath()): void {
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
  } catch {
    // 退出清理失败不应影响进程退出
  }
}

export async function readRuntimeFile(filePath = runtimeFilePath()): Promise<RuntimeInfo | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as RuntimeInfo;
  } catch {
    return null;
  }
}
