#!/usr/bin/env node
import path from "node:path";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { startStdioMcpServer } from "../mcp/stdio.js";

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

await startStdioMcpServer({ whitelist, mode });
