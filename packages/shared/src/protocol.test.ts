import { describe, expect, it } from "vitest";
import {
  ApprovalRequestSchema,
  PERMISSION_MODE_LABELS,
  PermissionModeSchema,
  ToolCallRequestSchema,
  ToolCallResultSchema,
} from "./protocol.js";

describe("PermissionModeSchema", () => {
  it("accepts the three permission modes", () => {
    for (const mode of ["readonly", "assist", "auto"] as const) {
      expect(PermissionModeSchema.parse(mode)).toBe(mode);
      expect(PERMISSION_MODE_LABELS[mode]).toBeTruthy();
    }
  });

  it("rejects unknown modes", () => {
    expect(PermissionModeSchema.safeParse("godmode").success).toBe(false);
  });
});

describe("ToolCallRequestSchema", () => {
  it("defaults args to an empty object", () => {
    const parsed = ToolCallRequestSchema.parse({
      id: "call-1",
      stepId: "step-1",
      tool: "fs_list_dir",
    });
    expect(parsed.args).toEqual({});
  });

  it("requires a step id", () => {
    const result = ToolCallRequestSchema.safeParse({ id: "call-1", tool: "fs_list_dir" });
    expect(result.success).toBe(false);
  });
});

describe("ToolCallResultSchema", () => {
  it("parses a compact result with defaults", () => {
    const parsed = ToolCallResultSchema.parse({
      id: "call-1",
      stepId: "step-1",
      tool: "fs_list_dir",
      ok: true,
      durationMs: 12.5,
      summary: "3 个文件",
    });
    expect(parsed.truncated).toBe(false);
    expect(parsed.artifacts).toEqual([]);
  });

  it("rejects negative duration", () => {
    const result = ToolCallResultSchema.safeParse({
      id: "call-1",
      stepId: "step-1",
      tool: "fs_list_dir",
      ok: false,
      durationMs: -1,
      summary: "",
    });
    expect(result.success).toBe(false);
  });
});

describe("ApprovalRequestSchema", () => {
  const base = {
    id: "approval-1",
    callId: "call-1",
    stepId: "step-1",
    actionType: "fs.delete",
    tool: "fs_delete",
    summary: "删除 D:/work/report.xlsx",
    impact: { scope: "file", targets: ["D:/work/report.xlsx"] },
    riskLevel: "high",
    countdownSeconds: 15,
    createdAt: "2026-12-09T00:00:00Z",
  };

  it("coerces createdAt into a Date", () => {
    const parsed = ApprovalRequestSchema.parse(base);
    expect(parsed.createdAt).toBeInstanceOf(Date);
  });

  it("rejects non-positive countdown", () => {
    expect(ApprovalRequestSchema.safeParse({ ...base, countdownSeconds: 0 }).success).toBe(false);
  });

  it("rejects unknown action types", () => {
    expect(ApprovalRequestSchema.safeParse({ ...base, actionType: "fs.rename" }).success).toBe(
      false,
    );
  });
});
