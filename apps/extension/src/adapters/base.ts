import {
  attachFiles,
  detectGenerating,
  extractMessageText,
  humanType,
  queryFirst,
  readConversationId,
  readInput as readDomInput,
  submitInput as submitDomInput,
} from "./dom.js";
import type { AdapterConfig, SiteAdapter } from "./types.js";

export class DomSiteAdapter implements SiteAdapter {
  constructor(protected readonly config: AdapterConfig) {}

  get id(): string {
    return this.config.id;
  }

  get label(): string {
    return this.config.label;
  }

  matches(location: Location): boolean {
    const hostname = location.hostname.toLowerCase();
    return this.config.hosts.some(
      (host) => hostname === host.toLowerCase() || hostname.endsWith(`.${host.toLowerCase()}`),
    );
  }

  conversationId(): string {
    return readConversationId(location, this.config.conversationPatterns);
  }

  assistantMessages(): Element[] {
    const unique = new Set<Element>();
    for (const selector of this.config.assistantMessage) {
      let nodes: NodeListOf<Element>;
      try {
        nodes = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const node of nodes) {
        unique.add(node);
      }
    }
    const all = [...unique];
    const outermost = all.filter(
      (candidate) => !all.some((other) => other !== candidate && other.contains(candidate)),
    );
    return outermost.sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
  }

  latestAssistantMessage(): Element | null {
    const messages = this.assistantMessages();
    return messages.length > 0 ? (messages[messages.length - 1] ?? null) : null;
  }

  messageText(element: Element): string {
    return extractMessageText(element);
  }

  isGenerating(): boolean {
    return detectGenerating(document, this.config.stopButton);
  }

  inputElement(): HTMLElement | null {
    return queryFirst(document, this.config.input);
  }

  fillInput(text: string): Promise<boolean> {
    const input = this.inputElement();
    return input === null ? Promise.resolve(false) : humanType(input, text);
  }

  attachImages(files: File[]): boolean {
    return attachFiles(document, this.inputElement(), files);
  }

  inputText(): string {
    const input = this.inputElement();
    return input === null ? "" : readDomInput(input);
  }

  submitInput(): boolean {
    const input = this.inputElement();
    return input === null ? false : submitDomInput(input, this.config.sendButton);
  }
}
