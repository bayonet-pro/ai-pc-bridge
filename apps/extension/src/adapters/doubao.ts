import { DomSiteAdapter } from "./base.js";
import type { AdapterConfig } from "./types.js";

const CONFIG: AdapterConfig = {
  id: "doubao",
  label: "豆包",
  hosts: ["www.doubao.com", "doubao.com"],
  conversationPatterns: [/\/chat\/([0-9A-Za-z_-]{6,})/],
  input: [
    '[data-testid="chat_input_input"]',
    "textarea[placeholder]",
    'div[contenteditable="true"]',
  ],
  sendButton: [
    '[data-testid="chat_input_send_button"]',
    'button[aria-label*="发送"]',
    "#flow-end-msg-send",
  ],
  stopButton: [
    '[data-testid="stop-button"]',
    'button[aria-label*="停止"]',
    ".stop-generate-btn",
  ],
  assistantMessage: [
    '[data-testid="receive_message"]',
    '[class*="receive-message"]',
    '[class*="message-content"]',
  ],
};

export function createDoubaoAdapter(): DomSiteAdapter {
  return new DomSiteAdapter(CONFIG);
}
