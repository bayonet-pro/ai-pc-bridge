export interface KeyValueStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export interface PersistedRelayState {
  ledger: string[];
  rounds: Record<string, number>;
  paused: boolean;
}

export const RELAY_STATE_KEY = "pc-bridge:relay";

const DEFAULT_LEDGER_LIMIT = 500;

function emptyState(): PersistedRelayState {
  return { ledger: [], rounds: {}, paused: false };
}

function normalizeState(value: unknown): PersistedRelayState {
  if (typeof value !== "object" || value === null) {
    return emptyState();
  }
  const record = value as Partial<PersistedRelayState>;
  const ledger = Array.isArray(record.ledger)
    ? record.ledger.filter((entry): entry is string => typeof entry === "string")
    : [];
  const rounds: Record<string, number> = {};
  if (typeof record.rounds === "object" && record.rounds !== null) {
    for (const [key, count] of Object.entries(record.rounds)) {
      if (typeof count === "number" && Number.isInteger(count) && count >= 0) {
        rounds[key] = count;
      }
    }
  }
  return { ledger, rounds, paused: record.paused === true };
}

export class RelayStateStore {
  private readonly storage: KeyValueStorage;
  private readonly limit: number;
  private state: PersistedRelayState = emptyState();
  private loaded = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(storage: KeyValueStorage, options: { limit?: number } = {}) {
    this.storage = storage;
    this.limit = options.limit ?? DEFAULT_LEDGER_LIMIT;
  }

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }
    this.state = normalizeState(await this.storage.get<unknown>(RELAY_STATE_KEY));
    this.loaded = true;
  }

  get paused(): boolean {
    return this.state.paused;
  }

  isProcessed(key: string): boolean {
    return this.state.ledger.includes(key);
  }

  getRounds(conversation: string): number {
    return this.state.rounds[conversation] ?? 0;
  }

  async markProcessed(key: string): Promise<void> {
    this.state.ledger = [...this.state.ledger.filter((entry) => entry !== key), key];
    if (this.state.ledger.length > this.limit) {
      this.state.ledger = this.state.ledger.slice(-this.limit);
    }
    await this.persist();
  }

  async setRounds(conversation: string, rounds: number): Promise<void> {
    this.state.rounds = { ...this.state.rounds, [conversation]: rounds };
    await this.persist();
  }

  async setPaused(paused: boolean): Promise<void> {
    this.state.paused = paused;
    await this.persist();
  }

  async clear(conversation?: string): Promise<void> {
    if (conversation === undefined) {
      this.state = emptyState();
    } else {
      const prefix = `${conversation}|`;
      this.state = {
        ledger: this.state.ledger.filter((entry) => !entry.startsWith(prefix)),
        rounds: Object.fromEntries(
          Object.entries(this.state.rounds).filter(([key]) => key !== conversation),
        ),
        paused: this.state.paused,
      };
    }
    await this.persist();
  }

  private persist(): Promise<void> {
    const snapshot: PersistedRelayState = {
      ledger: [...this.state.ledger],
      rounds: { ...this.state.rounds },
      paused: this.state.paused,
    };
    this.writeQueue = this.writeQueue
      .then(() => this.storage.set(RELAY_STATE_KEY, snapshot))
      .catch(() => {
        // 状态持久化失败不应中断当前会话
      });
    return this.writeQueue;
  }
}

export class MemoryStorage implements KeyValueStorage {
  private readonly values = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.values.get(key) as T | undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
}
