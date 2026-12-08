import type { ToolArtifact } from "@ai-pc-bridge/shared";
import type { PathGuard } from "../fs/path-guard.js";
import type { SnapshotStore } from "../storage/snapshots.js";

export interface ToolContext {
  guard: PathGuard;
  snapshots: SnapshotStore;
  signal?: AbortSignal;
}

export interface ToolSuccess {
  ok: true;
  summary: string;
  data?: unknown;
  artifacts?: ToolArtifact[];
  truncated?: boolean;
}
