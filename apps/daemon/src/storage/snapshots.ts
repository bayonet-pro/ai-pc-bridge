import { copyFile, lstat, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { BridgeError } from "../errors.js";

export interface SnapshotRecord {
  originalPath: string;
  snapshotPath: string;
  bytes: number;
  createdAt: Date;
}

export class SnapshotStore {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir =
      baseDir ??
      process.env.AI_PC_BRIDGE_SNAPSHOT_DIR ??
      path.join(tmpdir(), "ai-pc-bridge", "snapshots");
  }

  get directory(): string {
    return this.baseDir;
  }

  async backup(filePath: string): Promise<SnapshotRecord | null> {
    let stats;
    try {
      stats = await lstat(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
    if (!stats.isFile()) {
      throw new BridgeError("NOT_A_FILE", `无法备份非普通文件: ${filePath}`);
    }
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const dir = path.join(this.baseDir, id);
    await mkdir(dir, { recursive: true });
    const snapshotPath = path.join(dir, path.basename(filePath));
    await copyFile(filePath, snapshotPath);
    return { originalPath: filePath, snapshotPath, bytes: stats.size, createdAt: new Date() };
  }
}
