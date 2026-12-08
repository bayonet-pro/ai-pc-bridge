import { DomSiteAdapter } from "./base.js";
import type { AdapterConfig } from "./types.js";

const CONFIG: AdapterConfig = {
  id: "deepseek",
  label: "DeepSeek",
  hosts: ["chat.deepseek.com"],
  conversationPatterns: [/\/a\/chat\/s\/([0-9a-f-]{8,})/i],
  input: ["textarea#chat-input", "textarea", 'div[contenteditable="true"]'],
  sendButton: [
    '[data-testid="send-button"]',
    'button[aria-label*="发送"]',
    ".ds-send-button",
    'div[role="button"][aria-label*="发送"]',
  ],
  stopButton: [
    '[data-testid="stop-button"]',
    'button[aria-label*="停止"]',
    ".ds-stop-button",
  ],
  assistantMessage: [".ds-markdown", '[class*="ds-markdown"]', 'div[class*="message-content"]'],
};

export function createDeepSeekAdapter(): DomSiteAdapter {
  return new DomSiteAdapter(CONFIG);
}
