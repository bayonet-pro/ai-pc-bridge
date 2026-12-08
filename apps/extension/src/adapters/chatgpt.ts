import { DomSiteAdapter } from "./base.js";
import type { AdapterConfig } from "./types.js";

const CONFIG: AdapterConfig = {
  id: "chatgpt",
  label: "ChatGPT",
  hosts: ["chatgpt.com", "chat.openai.com"],
  conversationPatterns: [/\/c\/([0-9a-f-]{8,})/i, /\/g\/[^/]+\/c\/([0-9a-f-]{8,})/i],
  input: [
    "#prompt-textarea",
    'div[contenteditable="true"][id="prompt-textarea"]',
    "textarea[data-id]",
    'div[contenteditable="true"]',
  ],
  sendButton: [
    '[data-testid="send-button"]',
    'button[aria-label="Send prompt"]',
    'button[aria-label*="发送"]',
  ],
  stopButton: [
    '[data-testid="stop-button"]',
    'button[aria-label="Stop generating"]',
    'button[aria-label*="停止"]',
  ],
  assistantMessage: [
    '[data-message-author-role="assistant"]',
    'article[data-testid^="conversation-turn"] [data-message-author-role="assistant"]',
  ],
};

export function createChatGptAdapter(): DomSiteAdapter {
  return new DomSiteAdapter(CONFIG);
}
