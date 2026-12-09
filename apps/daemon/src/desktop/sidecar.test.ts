import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BridgeError } from "../errors.js";
import { DesktopSidecar, findSidecarExe } from "./sidecar.js";

const FAKE = `const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const req = JSON.parse(line);
  const reply = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
  switch (req.method) {
    case "ping":
      reply({ id: req.id, result: { pid: process.pid } });
      break;
    case "echo":
      reply({ id: req.id, result: req.params });
      break;
    case "fail":
      reply({ id: req.id, error: { code: "WINDOW_NOT_FOUND", message: "窗口不存在" } });
      break;
    case "pattern-fail":
      reply({ id: req.id, error: { code: "PATTERN_UNAVAILABLE", message: "控件不支持 Value" } });
      break;
    case "boom":
      process.stderr.write("boom-detail\\n");
      setTimeout(() => process.exit(2), 60);
      break;
    case "missing-dep":
      process.stderr.write("ModuleNotFoundError: No module named 'uiautomation'\\n");
      setTimeout(() => process.exit(1), 60);
      break;
    case "slow":
      setTimeout(() => reply({ id: req.id, result: { slow: true } }), 2000);
      break;
    default:
      reply({ id: req.id, result: { method: req.method } });
  }
});
`;

let dir = "";
let fakePath = "";
const sidecars: DesktopSidecar[] = [];

function createSidecar(): DesktopSidecar {
  const sidecar = new DesktopSidecar({
    command: process.execPath,
    args: [fakePath],
    defaultTimeoutMs: 5_000,
  });
  sidecars.push(sidecar);
  return sidecar;
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pc-bridge-sidecar-"));
  fakePath = path.join(dir, "fake-bridge.cjs");
  await writeFile(fakePath, FAKE, "utf8");
});

afterEach(async () => {
  await Promise.all(sidecars.splice(0).map((sidecar) => sidecar.dispose()));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("DesktopSidecar", () => {
  it("按行 JSON-RPC 请求/响应并懒启动子进程", async () => {
    const sidecar = createSidecar();
    expect(sidecar.running).toBe(false);
    const pong = await sidecar.call<{ pid: number }>("ping");
    expect(typeof pong.pid).toBe("number");
    expect(sidecar.running).toBe(true);
    const echoed = await sidecar.call<{ a: number }>("echo", { a: 1 });
    expect(echoed).toEqual({ a: 1 });
  });

  it("映射窗口不存在到 NOT_FOUND、Pattern 缺失到 INVALID_ARGUMENT", async () => {
    const sidecar = createSidecar();
    await expect(sidecar.call("fail")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sidecar.call("pattern-fail")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("子进程崩溃时拒绝挂起调用并附带 stderr", async () => {
    const sidecar = createSidecar();
    const error = await sidecar.call("boom").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe("SIDECAR_UNAVAILABLE");
    expect((error as BridgeError).message).toContain("boom-detail");
    expect(sidecar.running).toBe(false);
  });

  it("缺少 Python 依赖时给出可执行的排查提示", async () => {
    const sidecar = createSidecar();
    const error = await sidecar.call("missing-dep").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe("SIDECAR_UNAVAILABLE");
    expect((error as BridgeError).message).toContain("requirements.txt");
  });

  it("调用超时后重启侧车，后续调用可恢复", async () => {
    const sidecar = createSidecar();
    await expect(sidecar.call("slow", {}, { timeoutMs: 150 })).rejects.toMatchObject({
      code: "IO_ERROR",
    });
    expect(sidecar.running).toBe(false);
    const pong = await sidecar.call<{ pid: number }>("ping");
    expect(typeof pong.pid).toBe("number");
  });

  it("dispose 拒绝挂起调用并杀死子进程", async () => {
    const sidecar = createSidecar();
    const pending = sidecar.call("slow", {}, { timeoutMs: 10_000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    await sidecar.dispose();
    await rejection;
    expect(sidecar.running).toBe(false);
  });

  it("非 Windows 平台返回 SIDECAR_UNAVAILABLE", async () => {
    const sidecar = new DesktopSidecar({ platform: "linux" });
    await expect(sidecar.call("ping")).rejects.toMatchObject({
      code: "SIDECAR_UNAVAILABLE",
    });
  });

  it("缺少侧车脚本返回 SIDECAR_UNAVAILABLE", async () => {
    const sidecar = new DesktopSidecar({
      platform: "win32",
      scriptPath: path.join(dir, "missing-uia_bridge.py"),
    });
    await expect(sidecar.call("ping")).rejects.toMatchObject({
      code: "SIDECAR_UNAVAILABLE",
    });
  });

  it("findSidecarExe 优先环境变量，其次打包资源与开发构建目录", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pc-bridge-sidecar-exe-"));
    try {
      const devExeDir = path.join(root, "sidecars", "win-uia", "dist");
      await mkdir(devExeDir, { recursive: true });
      const devExe = path.join(devExeDir, "uia_bridge.exe");
      await writeFile(devExe, "fake", "utf8");
      expect(findSidecarExe(root, undefined, null)).toBe(devExe);

      const resDir = path.join(root, "resources");
      await mkdir(path.join(resDir, "sidecar"), { recursive: true });
      const packagedExe = path.join(resDir, "sidecar", "uia_bridge.exe");
      await writeFile(packagedExe, "fake", "utf8");
      expect(findSidecarExe(path.join(root, "empty"), undefined, resDir)).toBe(packagedExe);

      const envExe = path.join(root, "env", "uia_bridge.exe");
      await mkdir(path.dirname(envExe), { recursive: true });
      await writeFile(envExe, "fake", "utf8");
      expect(findSidecarExe(devExeDir, envExe, resDir)).toBe(envExe);
      expect(findSidecarExe(path.join(root, "empty"), path.join(root, "missing.exe"), null)).toBe(
        devExe,
      );

      const isolated = await mkdtemp(path.join(tmpdir(), "pc-bridge-sidecar-missing-"));
      try {
        expect(findSidecarExe(isolated, undefined, null)).toBeNull();
      } finally {
        await rm(isolated, { recursive: true, force: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
