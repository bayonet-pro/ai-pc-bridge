import { DomSiteAdapter } from "./base.js";
import type { AdapterConfig } from "./types.js";

const CONFIG: AdapterConfig = {
  id: "claude",
  label: "Claude",
  hosts: ["claude.ai"],
  conversationPatterns: [/\/chat\/([0-9a-f-]{8,})/i],
  input: [
    'div.ProseMirror[contenteditable="true"]',
    'fieldset div[contenteditable="true"]',
    'div[contenteditable="true"]',
  ],
  sendButton: [
    'button[aria-label="Send Message"]',
    'button[aria-label="Send message"]',
    'button[aria-label*="发送"]',
  ],
  stopButton: [
    'button[aria-label="Stop Response"]',
    'button[aria-label="Stop response"]',
    'button[aria-label*="停止"]',
  ],
  assistantMessage: [
    "[data-is-streaming]",
    'div[data-testid="chat-message"]',
    ".font-claude-message",
    '[class*="font-claude-message"]',
  ],
};

export function createClaudeAdapter(): DomSiteAdapter {
  return new DomSiteAdapter(CONFIG);
}
