import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { PathGuard } from "./path-guard.js";

const isWindows = process.platform === "win32";

describe("PathGuard", () => {
  let base = "";
  let allowed = "";
  let outside = "";

  const makeGuard = (deniedPaths: string[] = []): PathGuard =>
    new PathGuard({ whitelist: [allowed], deniedPaths });

  beforeAll(async () => {
    base = await makeTempDir();
    allowed = path.join(base, "allowed");
    outside = path.join(base, "outside");
    await mkdir(path.join(allowed, "sub"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(allowed, "hello.txt"), "hello", "utf8");
    await writeFile(path.join(outside, "secret.txt"), "secret", "utf8");
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("允许访问白名单内的已存在文件", async () => {
    const resolved = await makeGuard().resolveExisting(path.join(allowed, "hello.txt"));
    const expected = await realpath(path.join(allowed, "hello.txt"));
    expect(resolved.toLowerCase()).toBe(expected.toLowerCase());
  });

  it("允许在白名单内创建尚不存在的文件", async () => {
    const resolved = await makeGuard().resolveForWrite(path.join(allowed, "sub", "new.txt"));
    expect(resolved.toLowerCase()).toContain("new.txt");
  });

  it("拦截 ../ 路径穿越", async () => {
    const traversal = `${allowed}${path.sep}..${path.sep}${path.basename(outside)}${path.sep}secret.txt`;
    await expect(makeGuard().resolveExisting(traversal)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
    });
  });

  it("拦截具有相同前缀的兄弟目录", async () => {
    const sibling = `${allowed}-evil`;
    await mkdir(sibling, { recursive: true });
    await writeFile(path.join(sibling, "x.txt"), "x", "utf8");
    await expect(makeGuard().resolveExisting(path.join(sibling, "x.txt"))).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
    });
  });

  it.skipIf(!isWindows)("Windows 下路径大小写不敏感", async () => {
    const resolved = await makeGuard().resolveExisting(path.join(allowed, "HELLO.TXT"));
    expect(path.basename(resolved).toLowerCase()).toBe("hello.txt");
  });

  it("拦截符号链接 / 目录联接逃逸", async () => {
    const linkPath = path.join(allowed, "escape-link");
    let linked = true;
    try {
      await symlink(outside, linkPath, isWindows ? "junction" : "dir");
    } catch {
      linked = false;
    }
    if (!linked) {
      return;
    }
    await expect(
      makeGuard().resolveExisting(path.join(linkPath, "secret.txt")),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
    await expect(
      makeGuard().resolveForWrite(path.join(linkPath, "brand-new.txt")),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it.skipIf(!isWindows)("拦截 Windows 设备路径与网络共享路径", async () => {
    await expect(makeGuard().resolveForWrite("\\\\?\\C:\\evil.txt")).rejects.toMatchObject({
      code: "INVALID_PATH",
    });
    await expect(makeGuard().resolveForWrite("\\\\.\\C:\\evil.txt")).rejects.toMatchObject({
      code: "INVALID_PATH",
    });
    await expect(
      makeGuard().resolveForWrite("\\\\server\\share\\evil.txt"),
    ).rejects.toMatchObject({ code: "INVALID_PATH" });
  });

  it.skipIf(!isWindows)("拦截 Windows 保留设备名", async () => {
    await expect(makeGuard().resolveForWrite(path.join(allowed, "CON.txt"))).rejects.toMatchObject(
      { code: "INVALID_PATH" },
    );
  });

  it("拒绝相对路径", async () => {
    await expect(makeGuard().resolveExisting("relative.txt")).rejects.toMatchObject({
      code: "INVALID_PATH",
    });
  });

  it.skipIf(!isWindows)("默认黑名单拦截系统敏感目录，即使被显式加入白名单", async () => {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const guard = new PathGuard({ whitelist: [systemRoot] });
    await expect(
      guard.resolveExisting(path.join(systemRoot, "System32", "kernel32.dll")),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("空白名单直接报错", () => {
    expect(() => new PathGuard({ whitelist: [] })).toThrowError(/白名单/);
  });
});
