import { DomSiteAdapter } from "./base.js";
import type { AdapterConfig } from "./types.js";

const CONFIG: AdapterConfig = {
  id: "mock",
  label: "Mock AI",
  hosts: [],
  conversationPatterns: [],
  input: ["#mock-input"],
  sendButton: ["#mock-send"],
  stopButton: ["#mock-stop"],
  assistantMessage: ['[data-role="assistant"]'],
};

export class MockSiteAdapter extends DomSiteAdapter {
  constructor() {
    super(CONFIG);
  }

  override matches(_location: Location): boolean {
    return document.documentElement.getAttribute("data-pc-bridge-mock") === "true";
  }
}

export function createMockAdapter(): MockSiteAdapter {
  return new MockSiteAdapter();
}
