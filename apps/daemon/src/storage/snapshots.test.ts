import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BridgeError } from "../errors.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { SnapshotStore } from "./snapshots.js";

describe("SnapshotStore", () => {
  let base = "";
  let sourceDir = "";
  let snapDir = "";

  beforeAll(async () => {
    base = await makeTempDir();
    sourceDir = path.join(base, "source");
    snapDir = path.join(base, "snapshots");
    await mkdir(sourceDir, { recursive: true });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("备份到独立快照目录且不在源目录残留 .bak", async () => {
    const file = path.join(sourceDir, "report.md");
    await writeFile(file, "v1", "utf8");
    const store = new SnapshotStore(snapDir);
    const record = await store.backup(file);
    if (!record) {
      throw new Error("预期应生成快照");
    }
    expect(record.snapshotPath.startsWith(snapDir)).toBe(true);
    expect(await readFile(record.snapshotPath, "utf8")).toBe("v1");
    expect(record.bytes).toBe(2);
    const leftovers = await readdir(sourceDir);
    expect(leftovers).toEqual(["report.md"]);
  });

  it("目标不存在时返回 null", async () => {
    const store = new SnapshotStore(snapDir);
    await expect(store.backup(path.join(sourceDir, "missing.txt"))).resolves.toBeNull();
  });

  it("拒绝备份目录", async () => {
    const store = new SnapshotStore(snapDir);
    await expect(store.backup(sourceDir)).rejects.toBeInstanceOf(BridgeError);
  });
});
