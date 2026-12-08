export { BridgeError } from "./errors.js";
export type { BridgeErrorCode } from "./errors.js";
export { PathGuard, defaultDeniedPaths } from "./fs/path-guard.js";
export type { PathGuardOptions } from "./fs/path-guard.js";
export { SnapshotStore } from "./storage/snapshots.js";
export type { SnapshotRecord } from "./storage/snapshots.js";
export {
  TOOL_DEFINITIONS,
  createToolContext,
  executeTool,
  listTools,
} from "./tools/index.js";
export type { ToolDescriptor } from "./tools/index.js";
export type { ToolContext, ToolSuccess } from "./tools/types.js";
export type { ToolArtifact, RiskLevel } from "@ai-pc-bridge/shared";
