import { createChatGptAdapter } from "./chatgpt.js";
import { createClaudeAdapter } from "./claude.js";
import { createDeepSeekAdapter } from "./deepseek.js";
import { createDoubaoAdapter } from "./doubao.js";
import { createMockAdapter } from "./mock.js";
import type { SiteAdapter } from "./types.js";

export type { AdapterConfig, AdapterSelectors, SiteAdapter } from "./types.js";
export { DomSiteAdapter } from "./base.js";
export { createChatGptAdapter } from "./chatgpt.js";
export { createClaudeAdapter } from "./claude.js";
export { createDeepSeekAdapter } from "./deepseek.js";
export { createDoubaoAdapter } from "./doubao.js";
export { createMockAdapter, MockSiteAdapter } from "./mock.js";

export function createAdapters(): SiteAdapter[] {
  return [
    createDeepSeekAdapter(),
    createChatGptAdapter(),
    createClaudeAdapter(),
    createDoubaoAdapter(),
    createMockAdapter(),
  ];
}

export function pickAdapter(location: Location): SiteAdapter | null {
  return createAdapters().find((adapter) => adapter.matches(location)) ?? null;
}
