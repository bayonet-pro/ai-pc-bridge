import type { PermissionMode } from "@ai-pc-bridge/shared";
import type { SkipReason } from "../core/relay.js";
import type { ParsedCall } from "../protocol/call-block.js";
import type { ToolHint } from "../protocol/prompt.js";
import type { ExecuteResult } from "../protocol/result.js";

export interface BridgeStatus {
  paired: boolean;
  port: number | null;
  connected: boolean;
  connecting: boolean;
  disconnected: boolean;
  mode: PermissionMode | null;
  emergency: boolean;
  enabled: boolean;
  paused: boolean;
  maxRounds: number | null;
  tools: ToolHint[];
  whitelist: string[];
  lastError?: string;
}

export interface ExecutedEntry {
  call: ParsedCall;
  result: ExecuteResult;
}

export interface SkippedEntry {
  raw: string;
  reason: SkipReason;
  detail?: string;
}

export interface HandleMessageResponse {
  ok: boolean;
  executed: ExecutedEntry[];
  skipped: SkippedEntry[];
  roundsUsed: number;
  limitReached: boolean;
  error?: string;
}

export interface PromptResponse {
  ok: boolean;
  prompt: string;
  error?: string;
}

export interface TestConnectionResponse {
  ok: boolean;
  mode?: PermissionMode;
  toolCount?: number;
  whitelistCount?: number;
  error?: string;
}

export interface SimpleResponse {
  ok: boolean;
  error?: string;
}

export type ExtensionRequest =
  | { type: "bridge:status" }
  | { type: "bridge:set-enabled"; enabled: boolean }
  | { type: "bridge:set-paused"; paused: boolean }
  | { type: "bridge:handle-message"; conversation: string; text: string }
  | { type: "bridge:reset-rounds"; conversation: string }
  | { type: "bridge:prompt" }
  | { type: "bridge:emergency-stop" }
  | { type: "popup:get-status" }
  | { type: "popup:save-config"; port: number; token: string }
  | { type: "popup:stop-connection" }
  | { type: "popup:test-connection"; port: number; token: string }
  | { type: "popup:clear-ledger" };

export type ExtensionResponse =
  | BridgeStatus
  | HandleMessageResponse
  | PromptResponse
  | TestConnectionResponse
  | SimpleResponse;

export interface StatusChangedBroadcast {
  type: "bridge:status-changed";
  status: BridgeStatus;
}

export async function sendToBackground<T extends ExtensionResponse>(
  message: ExtensionRequest,
): Promise<T> {
  return (await chrome.runtime.sendMessage(message)) as T;
}
