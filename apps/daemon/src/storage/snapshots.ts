import { copyFile, lstat, mkdir, readdir, rm } from "node:fs/promises";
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

export interface SnapshotStoreOptions {
  keep?: number;
  now?: () => Date;
}

const DEFAULT_KEEP = 50;

function resolveKeep(value: number | undefined): number {
  if (value !== undefined && Number.isInteger(value) && value > 0) {
    return value;
  }
  const fromEnv = Number(process.env.AI_PC_BRIDGE_SNAPSHOT_KEEP);
  return Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_KEEP;
}

export class SnapshotStore {
  private readonly baseDir: string;
  private readonly keep: number;
  private readonly now: () => Date;

  constructor(baseDir?: string, options: SnapshotStoreOptions = {}) {
    this.baseDir =
      baseDir ??
      process.env.AI_PC_BRIDGE_SNAPSHOT_DIR ??
      path.join(tmpdir(), "ai-pc-bridge", "snapshots");
    this.keep = resolveKeep(options.keep);
    this.now = options.now ?? (() => new Date());
  }

  get directory(): string {
    return this.baseDir;
  }

  get retainCount(): number {
    return this.keep;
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
    const createdAt = this.now();
    const id = `${createdAt.toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const dir = path.join(this.baseDir, id);
    await mkdir(dir, { recursive: true });
    const snapshotPath = path.join(dir, path.basename(filePath));
    await copyFile(filePath, snapshotPath);
    await this.prune();
    return { originalPath: filePath, snapshotPath, bytes: stats.size, createdAt };
  }

  async prune(keep: number = this.keep): Promise<number> {
    let names: string[];
    try {
      const entries = await readdir(this.baseDir, { withFileTypes: true });
      names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    } catch {
      return 0;
    }
    const excess = names.length - keep;
    if (excess <= 0) {
      return 0;
    }
    let removed = 0;
    for (const name of names.slice(0, excess)) {
      try {
        await rm(path.join(this.baseDir, name), { recursive: true, force: true });
        removed += 1;
      } catch {
        // 清理失败不应影响本次备份
      }
    }
    return removed;
  }
}
