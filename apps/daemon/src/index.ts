export { BridgeError } from "./errors.js";
export type { BridgeErrorCode } from "./errors.js";
export { PathGuard, defaultDeniedPaths } from "./fs/path-guard.js";
export type { PathGuardOptions } from "./fs/path-guard.js";
export { SnapshotStore } from "./storage/snapshots.js";
export type { SnapshotRecord } from "./storage/snapshots.js";
export {
  MAX_CHAIN_STEPS,
  resolveTemplates,
  runChain,
} from "./chain/runner.js";
export type {
  ChainRunOptions,
  ChainRunResult,
  ChainStepDefinition,
  ChainStepResult,
  ChainStepStatus,
} from "./chain/runner.js";
export { killProcessTree, runShellCommand } from "./shell/exec.js";
export type { ShellRunOptions, ShellRunOutcome } from "./shell/exec.js";
export { assessCommandRisk } from "./shell/risk.js";
export type { CommandRiskAssessment, CommandRiskMatch } from "./shell/risk.js";
export {
  TOOL_DEFINITIONS,
  createToolContext,
  executeTool,
  listTools,
} from "./tools/index.js";
export type { ToolDescriptor } from "./tools/index.js";
export type { ToolContext, ToolSuccess } from "./tools/types.js";
export type { ToolArtifact, RiskLevel } from "@ai-pc-bridge/shared";
