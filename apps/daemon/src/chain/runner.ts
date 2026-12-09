import { randomUUID } from "node:crypto";
import type { RiskLevel } from "@ai-pc-bridge/shared";
import { BridgeError } from "../errors.js";
import { tr } from "../i18n.js";
import { TOOL_DEFINITIONS, executeTool } from "../tools/index.js";
import type { ToolContext } from "../tools/types.js";

export const MAX_CHAIN_STEPS = 32;

export interface ChainStepDefinition {
  id: string;
  tool: string;
  args?: unknown;
  saveAs?: string;
}

export interface ChainStepUpdate {
  chainId: string;
  stepId: string;
  tool: string;
  index: number;
  total: number;
  status: "running" | ChainStepStatus;
  durationMs?: number;
  summary?: string;
  error?: { code: string; message: string };
}

export interface ChainRunOptions {
  compact?: boolean;
  signal?: AbortSignal;
  onStep?: (update: ChainStepUpdate) => void;
}

export type ChainStepStatus = "succeeded" | "failed" | "cancelled" | "skipped";

export interface ChainStepResult {
  id: string;
  tool: string;
  status: ChainStepStatus;
  durationMs: number;
  summary: string;
  riskLevel?: RiskLevel;
  truncated?: boolean;
  artifactPaths: string[];
  error?: { code: string; message: string };
  data?: unknown;
}

export interface ChainRunResult {
  chainId: string;
  ok: boolean;
  compact: boolean;
  cancelled: boolean;
  durationMs: number;
  steps: ChainStepResult[];
  summary: string;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_$.\-]+)\s*\}\}/g;

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function lookupBinding(bindings: ReadonlyMap<string, unknown>, pathExpression: string): unknown {
  const segments = pathExpression.split(".");
  const root = segments.shift();
  if (!root || !bindings.has(root)) {
    throw new BridgeError("INVALID_ARGUMENT", `模板变量不存在: {{${pathExpression}}}`);
  }
  let current: unknown = bindings.get(root);
  for (const segment of segments) {
    if (current === null || current === undefined) {
      throw new BridgeError("INVALID_ARGUMENT", `模板变量路径无效: {{${pathExpression}}}`);
    }
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        throw new BridgeError("INVALID_ARGUMENT", `模板变量数组下标无效: {{${pathExpression}}}`);
      }
      current = current[index];
      continue;
    }
    if (typeof current !== "object") {
      throw new BridgeError("INVALID_ARGUMENT", `模板变量路径无效: {{${pathExpression}}}`);
    }
    if (segment === "__proto__" || segment === "constructor" || segment === "prototype") {
      throw new BridgeError("INVALID_ARGUMENT", `模板变量路径非法: {{${pathExpression}}}`);
    }
    const record = current as Record<string, unknown>;
    if (!Object.hasOwn(record, segment)) {
      throw new BridgeError("INVALID_ARGUMENT", `模板变量路径不存在: {{${pathExpression}}}`);
    }
    current = record[segment];
  }
  return current;
}

export function resolveTemplates(
  value: unknown,
  bindings: ReadonlyMap<string, unknown>,
): unknown {
  if (typeof value === "string") {
    const whole = /^\{\{\s*([A-Za-z0-9_$.\-]+)\s*\}\}$/.exec(value);
    if (whole) {
      return lookupBinding(bindings, whole[1] ?? "");
    }
    return value.replace(PLACEHOLDER, (_match, pathExpression: string) =>
      stringifyValue(lookupBinding(bindings, pathExpression)),
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplates(item, bindings));
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = resolveTemplates(item, bindings);
    }
    return result;
  }
  return value;
}

function validateSteps(steps: ChainStepDefinition[]): void {
  if (steps.length === 0) {
    throw new BridgeError("INVALID_ARGUMENT", "串联任务至少需要 1 个步骤");
  }
  if (steps.length > MAX_CHAIN_STEPS) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `串联步骤数超过上限（${steps.length} > ${MAX_CHAIN_STEPS}）`,
    );
  }
  const seen = new Set<string>();
  for (const step of steps) {
    if (!step.id || step.id.trim() === "") {
      throw new BridgeError("INVALID_ARGUMENT", "串联步骤缺少 id");
    }
    if (seen.has(step.id)) {
      throw new BridgeError("INVALID_ARGUMENT", `串联步骤 id 重复: ${step.id}`);
    }
    seen.add(step.id);
    if (!TOOL_DEFINITIONS.some((definition) => definition.name === step.tool)) {
      throw new BridgeError("UNKNOWN_TOOL", `未知工具: ${step.tool}`);
    }
  }
}

export async function runChain(
  steps: ChainStepDefinition[],
  ctx: ToolContext,
  options: ChainRunOptions = {},
): Promise<ChainRunResult> {
  validateSteps(steps);
  const compact = options.compact ?? true;
  const chainId = `chain-${randomUUID().slice(0, 8)}`;
  const chainStartedAt = Date.now();
  const bindings = new Map<string, unknown>();
  const results: ChainStepResult[] = [];
  let stopped = false;
  let cancelled = false;
  const ownScope =
    !options.signal && !ctx.signal ? ctx.enforcement?.emergency?.createScope() : undefined;
  const signal = options.signal ?? ctx.signal ?? ownScope?.signal;

  const total = steps.length;
  const record = (index: number, result: ChainStepResult): void => {
    results.push(result);
    options.onStep?.({
      chainId,
      stepId: result.id,
      tool: result.tool,
      index,
      total,
      status: result.status,
      durationMs: result.durationMs,
      summary: result.summary,
      error: result.error,
    });
  };

  try {
  for (const [index, step] of steps.entries()) {
    if (signal?.aborted) {
      cancelled = true;
    }
    if (stopped || cancelled) {
      record(index, {
        id: step.id,
        tool: step.tool,
        status: "skipped",
        durationMs: 0,
        summary: cancelled
          ? tr("未执行（任务已取消）", "Not run (task cancelled)")
          : tr("未执行（前序步骤失败）", "Not run (previous step failed)"),
        artifactPaths: [],
      });
      continue;
    }
    options.onStep?.({
      chainId,
      stepId: step.id,
      tool: step.tool,
      index,
      total,
      status: "running",
    });
    const stepStartedAt = Date.now();
    const descriptor = TOOL_DEFINITIONS.find((definition) => definition.name === step.tool);
    try {
      const resolvedArgs = resolveTemplates(step.args ?? {}, bindings);
      const result = await executeTool(step.tool, resolvedArgs, {
        ...ctx,
        signal,
        enforcement: ctx.enforcement
          ? { ...ctx.enforcement, chainId, stepId: step.id, callId: `${chainId}:${step.id}` }
          : undefined,
      });
      bindings.set(step.id, result);
      if (step.saveAs) {
        bindings.set(step.saveAs, result);
      }
      bindings.set("last", result);
      record(index, {
        id: step.id,
        tool: step.tool,
        status: "succeeded",
        durationMs: Date.now() - stepStartedAt,
        summary: result.summary,
        riskLevel: descriptor?.riskLevel,
        truncated: result.truncated,
        artifactPaths: (result.artifacts ?? []).map((artifact) => artifact.path),
        ...(compact ? {} : { data: result.data }),
      });
    } catch (error) {
      const durationMs = Date.now() - stepStartedAt;
      const bridgeError =
        error instanceof BridgeError
          ? error
          : new BridgeError("IO_ERROR", error instanceof Error ? error.message : String(error));
      if (bridgeError.code === "ABORTED" || signal?.aborted) {
        cancelled = true;
        record(index, {
          id: step.id,
          tool: step.tool,
          status: "cancelled",
          durationMs,
          summary: tr("已取消", "Cancelled"),
          riskLevel: descriptor?.riskLevel,
          artifactPaths: [],
          error: { code: bridgeError.code, message: bridgeError.message },
        });
        continue;
      }
      if (bridgeError.code === "TAKEN_OVER" || bridgeError.code === "EMERGENCY_STOP") {
        cancelled = true;
        record(index, {
          id: step.id,
          tool: step.tool,
          status: "cancelled",
          durationMs,
          summary:
            bridgeError.code === "TAKEN_OVER"
              ? tr("已由人工接管，串联中止", "Taken over by a human; chain stopped")
              : tr("全局急停，串联中止", "Global emergency stop; chain stopped"),
          riskLevel: descriptor?.riskLevel,
          artifactPaths: [],
          error: { code: bridgeError.code, message: bridgeError.message },
        });
        continue;
      }
      stopped = true;
      record(index, {
        id: step.id,
        tool: step.tool,
        status: "failed",
        durationMs,
        summary: tr(`步骤失败: ${bridgeError.message}`, `Step failed: ${bridgeError.message}`),
        riskLevel: descriptor?.riskLevel,
        artifactPaths: [],
        error: { code: bridgeError.code, message: bridgeError.message },
      });
    }
  }
  } finally {
    if (ownScope) {
      ctx.enforcement?.emergency?.releaseScope(ownScope);
    }
  }

  return {
    chainId,
    ok: !stopped && !cancelled,
    compact,
    cancelled,
    durationMs: Date.now() - chainStartedAt,
    steps: results,
    summary: results
      .map((step) => `[${step.status}] ${step.id}: ${step.summary}`)
      .join("\n"),
  };
}
