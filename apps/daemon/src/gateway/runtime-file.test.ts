import { stat } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import {
  TOKEN_BYTES,
  generateToken,
  readRuntimeFile,
  removeRuntimeFile,
  runtimeFilePath,
  writeRuntimeFile,
} from "./runtime-file.js";
import type { RuntimeInfo } from "./runtime-file.js";

describe("运行时凭证文件", () => {
  let base = "";

  beforeAll(async () => {
    base = await makeTempDir();
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("token 为 32 字节高熵随机值", () => {
    const first = generateToken();
    const second = generateToken();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(TOKEN_BYTES).toBe(32);
    expect(first).not.toBe(second);
  });

  it("写入 runtime.json 后可读回，删除后消失", async () => {
    const filePath = path.join(base, "nested", "runtime.json");
    const info: RuntimeInfo = {
      host: "127.0.0.1",
      port: 18787,
      token: generateToken(),
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: "0.1.0",
    };
    await writeRuntimeFile(info, filePath);
    expect(await readRuntimeFile(filePath)).toEqual(info);
    if (process.platform !== "win32") {
      const stats = await stat(filePath);
      expect(stats.mode & 0o777).toBe(0o600);
    }
    await removeRuntimeFile(filePath);
    expect(await readRuntimeFile(filePath)).toBeNull();
  });

  it("默认路径位于用户主目录下的 .ai-pc-bridge", () => {
    const previous = process.env.AI_PC_BRIDGE_RUNTIME_FILE;
    delete process.env.AI_PC_BRIDGE_RUNTIME_FILE;
    try {
      expect(runtimeFilePath().endsWith(path.join(".ai-pc-bridge", "runtime.json"))).toBe(true);
    } finally {
      if (previous !== undefined) {
        process.env.AI_PC_BRIDGE_RUNTIME_FILE = previous;
      }
    }
  });
});
