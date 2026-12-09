import type { ToolArtifact } from "@ai-pc-bridge/shared";
import type { AuditLogger } from "../audit/logger.js";
import type { PathGuard } from "../fs/path-guard.js";
import type { ApprovalQueue } from "../policy/approval-queue.js";
import type { EmergencyController } from "../policy/emergency.js";
import type { PolicyEngine } from "../policy/engine.js";
import type { SnapshotStore } from "../storage/snapshots.js";

export interface ToolEnforcement {
  policy: PolicyEngine;
  approvals: ApprovalQueue;
  emergency?: EmergencyController;
  audit?: AuditLogger;
  callId?: string;
  chainId?: string;
  stepId?: string;
}

export interface ExtensionBridge {
  call: (method: string, params?: unknown, options?: { timeoutMs?: number }) => Promise<unknown>;
}

export interface DesktopBridge {
  call: <T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ) => Promise<T>;
}

export interface ToolContext {
  guard: PathGuard;
  snapshots: SnapshotStore;
  signal?: AbortSignal;
  enforcement?: ToolEnforcement;
  extension?: ExtensionBridge;
  desktop?: DesktopBridge;
}

export interface ToolImagePayload {
  fileName: string;
  mimeType: string;
  base64: string;
  sizeBytes: number;
}

export interface ToolSuccess {
  ok: true;
  summary: string;
  data?: unknown;
  artifacts?: ToolArtifact[];
  truncated?: boolean;
  images?: ToolImagePayload[];
}
