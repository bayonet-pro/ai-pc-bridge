import { fingerprintBlock, parseCallBlocks } from "../protocol/call-block.js";
import type { ParsedCall } from "../protocol/call-block.js";
import type { ExecuteResult } from "../protocol/result.js";
import type { RelayStateStore } from "../protocol/state.js";

// null 表示不限回合；仍可用 paused/急停中止接力
export const DEFAULT_MAX_ROUNDS: number | null = null;

export type SkipReason = "duplicate" | "paused" | "round_limit" | "invalid";

export interface RelaySkip {
  raw: string;
  reason: SkipReason;
  detail?: string;
}

export interface RelayOutcome {
  executed: Array<{ call: ParsedCall; result: ExecuteResult }>;
  skipped: RelaySkip[];
  roundsUsed: number;
  limitReached: boolean;
}

export interface RelayOptions {
  store: RelayStateStore;
  execute: (call: ParsedCall) => Promise<ExecuteResult>;
  maxRounds?: number | null;
}

export class RelayController {
  readonly store: RelayStateStore;
  private readonly execute: (call: ParsedCall) => Promise<ExecuteResult>;
  private readonly maxRounds: number | null;

  constructor(options: RelayOptions) {
    this.store = options.store;
    this.execute = options.execute;
    this.maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
  }

  get paused(): boolean {
    return this.store.paused;
  }

  async setPaused(paused: boolean): Promise<void> {
    await this.store.setPaused(paused);
  }

  async resetRounds(conversation: string): Promise<void> {
    await this.store.setRounds(conversation, 0);
  }

  private async run(call: ParsedCall): Promise<ExecuteResult> {
    try {
      return await this.execute(call);
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "EXECUTION_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  async handleMessage(conversation: string, text: string): Promise<RelayOutcome> {
    const { calls, invalid } = parseCallBlocks(text);
    const skipped: RelaySkip[] = invalid.map((item) => ({
      raw: item.raw,
      reason: "invalid" as const,
      detail: item.reason,
    }));
    const roundsBefore = this.store.getRounds(conversation);

    if (calls.length === 0) {
      return { executed: [], skipped, roundsUsed: roundsBefore, limitReached: false };
    }
    if (this.store.paused) {
      return {
        executed: [],
        skipped: [
          ...skipped,
          ...calls.map((call) => ({ raw: call.raw, reason: "paused" as const })),
        ],
        roundsUsed: roundsBefore,
        limitReached: false,
      };
    }
    if (this.maxRounds !== null && roundsBefore >= this.maxRounds) {
      return {
        executed: [],
        skipped: [
          ...skipped,
          ...calls.map((call) => ({ raw: call.raw, reason: "round_limit" as const })),
        ],
        roundsUsed: roundsBefore,
        limitReached: true,
      };
    }

    const executed: Array<{ call: ParsedCall; result: ExecuteResult }> = [];
    // 去重键带上整条消息指纹：同一条消息重扫/刷新不重跑，但 AI 在新消息里重试同一调用会再次执行
    const messageKey = fingerprintBlock(text, 0);
    for (const call of calls) {
      const key = `${conversation}|${messageKey}|${call.fingerprint}`;
      if (this.store.isProcessed(key)) {
        skipped.push({ raw: call.raw, reason: "duplicate" });
        continue;
      }
      await this.store.markProcessed(key);
      executed.push({ call, result: await this.run(call) });
    }

    const roundsUsed = executed.length > 0 ? roundsBefore + 1 : roundsBefore;
    if (executed.length > 0) {
      await this.store.setRounds(conversation, roundsUsed);
    }
    return {
      executed,
      skipped,
      roundsUsed,
      limitReached: this.maxRounds !== null && roundsUsed >= this.maxRounds,
    };
  }
}
