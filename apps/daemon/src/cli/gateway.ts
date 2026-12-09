#!/usr/bin/env node
import path from "node:path";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { startGateway } from "../gateway/server.js";

const whitelist = (process.env.AI_PC_BRIDGE_WHITELIST ?? "")
  .split(path.delimiter)
  .map((entry) => entry.trim())
  .filter((entry) => entry !== "");

if (whitelist.length === 0) {
  process.stderr.write(
    "AI_PC_BRIDGE_WHITELIST 未设置；多个目录请用系统路径分隔符（Windows 为 ;）分隔\n",
  );
  process.exit(1);
}

const mode = (process.env.AI_PC_BRIDGE_MODE ?? "assist") as PermissionMode;

const portRaw = Number(process.env.AI_PC_BRIDGE_PORT ?? "");
const port = Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535 ? portRaw : undefined;
const tokenEnv = (process.env.AI_PC_BRIDGE_TOKEN ?? "").trim();
const token = tokenEnv !== "" ? tokenEnv : undefined;

const gateway = await startGateway({
  whitelist,
  mode,
  ...(port !== undefined ? { port } : {}),
  ...(token !== undefined ? { token } : {}),
  onShutdown: () => {
    process.exit(0);
  },
});

process.stderr.write(
  `[ai-pc-bridge] 网关已启动 http://127.0.0.1:${gateway.port}（权限 ${mode}，白名单 ${whitelist.length} 个目录）\n`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void gateway.stop().finally(() => {
      process.exit(0);
    });
  });
}
