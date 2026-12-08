import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { BridgeError } from "../errors.js";

export async function ensureParentDir(filePath: string, create: boolean): Promise<void> {
  const parent = path.dirname(filePath);
  if (create) {
    await mkdir(parent, { recursive: true });
    return;
  }
  let stats;
  try {
    stats = await stat(parent);
  } catch {
    throw new BridgeError("NOT_FOUND", `目标目录不存在: ${parent}`);
  }
  if (!stats.isDirectory()) {
    throw new BridgeError("NOT_A_DIRECTORY", `目标父路径不是目录: ${parent}`);
  }
}

export async function writeFileAtomic(filePath: string, data: string | Buffer): Promise<number> {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.tmp-${randomUUID()}`,
  );
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return Buffer.byteLength(data);
}
