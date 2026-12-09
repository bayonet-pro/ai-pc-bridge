export interface SiteAdapter {
  readonly id: string;
  readonly label: string;
  matches(location: Location): boolean;
  conversationId(): string;
  assistantMessages(): Element[];
  latestAssistantMessage(): Element | null;
  messageText(element: Element): string;
  isGenerating(): boolean;
  inputElement(): HTMLElement | null;
  fillInput(text: string): boolean | Promise<boolean>;
  attachImages(files: File[]): boolean | Promise<boolean>;
  inputText(): string;
  submitInput(): boolean;
}

export interface AdapterSelectors {
  input: string[];
  sendButton: string[];
  stopButton: string[];
  assistantMessage: string[];
}

export interface AdapterConfig extends AdapterSelectors {
  id: string;
  label: string;
  hosts: string[];
  conversationPatterns: RegExp[];
}
