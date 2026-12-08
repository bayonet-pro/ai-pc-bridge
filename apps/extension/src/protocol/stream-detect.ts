export interface StreamSnapshot {
  text: string;
  generating: boolean;
}

export type StreamState = "streaming" | "settled";

export interface GenerationWatchOptions {
  settleMs?: number;
  now?: () => number;
}

const DEFAULT_SETTLE_MS = 800;

export class GenerationWatch {
  private readonly settleMs: number;
  private readonly now: () => number;
  private lastText = "";
  private lastChangeAt: number;

  constructor(options: GenerationWatchOptions = {}) {
    this.settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
    this.now = options.now ?? (() => Date.now());
    this.lastChangeAt = this.now();
  }

  update(snapshot: StreamSnapshot): StreamState {
    const now = this.now();
    if (snapshot.generating || snapshot.text !== this.lastText) {
      this.lastText = snapshot.text;
      this.lastChangeAt = now;
      return "streaming";
    }
    return now - this.lastChangeAt >= this.settleMs ? "settled" : "streaming";
  }

  reset(): void {
    this.lastText = "";
    this.lastChangeAt = this.now();
  }
}
