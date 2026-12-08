export { BridgeError } from "./errors.js";
export type { BridgeErrorCode } from "./errors.js";
export { PathGuard, defaultDeniedPaths } from "./fs/path-guard.js";
export type { PathGuardOptions } from "./fs/path-guard.js";
export { SnapshotStore } from "./storage/snapshots.js";
export type { SnapshotRecord, SnapshotStoreOptions } from "./storage/snapshots.js";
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
  ChainStepUpdate,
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
export type { ToolContext, ToolEnforcement, ToolSuccess } from "./tools/types.js";
export { AuditLogger, redactSecrets } from "./audit/logger.js";
export type {
  AuditEvent,
  AuditEventType,
  AuditLoggerOptions,
  AuditRecord,
} from "./audit/logger.js";
export {
  ApprovalQueue,
  EmergencyController,
  PolicyEngine,
  RED_LINE_TAGS,
  createSafetyRuntime,
} from "./policy/index.js";
export type {
  ApprovalDecisionKind,
  ApprovalDecider,
  ApprovalOutcome,
  ApprovalQueueOptions,
  ApprovalRequestInput,
  EmergencyControllerOptions,
  PolicyApprovalSpec,
  PolicyEngineOptions,
  PolicyEvaluationInput,
  PolicyVerdict,
  SafetyRuntime,
  SafetyRuntimeOptions,
  ToolPolicyInfo,
} from "./policy/index.js";
export type { ToolArtifact, RiskLevel } from "@ai-pc-bridge/shared";
export {
  GATEWAY_HOST,
  LocalGateway,
  TOKEN_BYTES,
  createGateway,
  generateToken,
  isHostAllowed,
  isOriginAllowed,
  readRuntimeFile,
  removeRuntimeFile,
  runtimeFilePath,
  startGateway,
  tokensMatch,
  writeRuntimeFile,
} from "./gateway/index.js";
export type {
  ClientInfo,
  ClientRole,
  Gateway,
  GatewayEvent,
  GatewayOptions,
  GatewayState,
  RuntimeInfo,
  TaskStepUpdateEvent,
} from "./gateway/index.js";
export {
  ChainRunToolArgs,
  createMcpServer,
  startStdioMcpServer,
} from "./mcp/index.js";
export type {
  ChainRunToolArgsType,
  McpBridgeOptions,
  McpToolResult,
  StdioMcpHandle,
  StdioMcpOptions,
} from "./mcp/index.js";
