import { z } from "zod";

export const PermissionModeSchema = z.enum(["readonly", "assist", "auto"]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  readonly: "只看",
  assist: "帮我干活",
  auto: "完全放手",
};

export const PermissionStateSchema = z.object({
  mode: PermissionModeSchema,
  updatedAt: z.coerce.date(),
});
export type PermissionState = z.infer<typeof PermissionStateSchema>;

export const RiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const StepStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "awaiting_approval",
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

const IdSchema = z.string().min(1);

export const ToolCallRequestSchema = z.object({
  id: IdSchema,
  chainId: IdSchema.optional(),
  stepId: IdSchema,
  tool: z.string().min(1),
  args: z.record(z.unknown()).default({}),
  requestedAt: z.coerce.date().optional(),
});
export type ToolCallRequest = z.infer<typeof ToolCallRequestSchema>;

export const ToolErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean().default(false),
});
export type ToolError = z.infer<typeof ToolErrorSchema>;

export const ToolArtifactSchema = z.object({
  path: z.string().min(1),
  bytes: z.number().int().nonnegative().optional(),
  mimeType: z.string().optional(),
});
export type ToolArtifact = z.infer<typeof ToolArtifactSchema>;

export const ToolCallResultSchema = z.object({
  id: IdSchema,
  stepId: IdSchema,
  tool: z.string().min(1),
  ok: z.boolean(),
  durationMs: z.number().nonnegative(),
  truncated: z.boolean().default(false),
  summary: z.string(),
  data: z.unknown().optional(),
  error: ToolErrorSchema.optional(),
  artifacts: z.array(ToolArtifactSchema).default([]),
});
export type ToolCallResult = z.infer<typeof ToolCallResultSchema>;

export const ApprovalActionTypeSchema = z.enum([
  "fs.delete",
  "fs.overwrite",
  "shell.command",
  "office.write",
  "web.submit",
  "web.payment",
  "web.upload",
  "desktop.input",
  "external.message",
  "credential.access",
]);
export type ApprovalActionType = z.infer<typeof ApprovalActionTypeSchema>;

export const ApprovalScopeSchema = z.enum([
  "file",
  "directory",
  "command",
  "webpage",
  "desktop_app",
  "account",
  "system",
]);
export type ApprovalScope = z.infer<typeof ApprovalScopeSchema>;

export const ApprovalRequestSchema = z.object({
  id: IdSchema,
  callId: IdSchema,
  stepId: IdSchema.optional(),
  actionType: ApprovalActionTypeSchema,
  tool: z.string().min(1),
  summary: z.string().min(1),
  impact: z.object({
    scope: ApprovalScopeSchema,
    targets: z.array(z.string()),
    detail: z.string().optional(),
  }),
  riskLevel: RiskLevelSchema,
  countdownSeconds: z.number().int().positive(),
  autoApproveOnTimeout: z.boolean().optional(),
  createdAt: z.coerce.date(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const ApprovalDecisionSchema = z.object({
  approvalId: IdSchema,
  decision: z.enum(["approve_once", "deny", "takeover"]),
  decidedBy: z.enum(["user", "timeout", "emergency_stop"]),
  decidedAt: z.coerce.date(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;
