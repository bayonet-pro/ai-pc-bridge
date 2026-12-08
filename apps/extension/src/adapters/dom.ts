import { CALL_FENCE, RESULT_FENCE } from "../protocol/call-block.js";

const LANGUAGE_ATTRIBUTES = ["data-language", "data-lang", "data-code-language"] as const;
const LANGUAGE_TOKEN = /^[A-Za-z0-9_+#.-]{1,32}$/;
const BLOCK_TAGS = new Set([
  "DIV",
  "P",
  "LI",
  "UL",
  "OL",
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "TABLE",
  "TR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
]);
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "BUTTON", "SVG", "TEXTAREA", "NOSCRIPT"]);

export function isVisible(element: Element | null): boolean {
  let current: Element | null = element;
  for (let depth = 0; current !== null && depth < 8; depth += 1) {
    if (current.getAttribute("hidden") !== null) {
      return false;
    }
    if (current.getAttribute("aria-hidden") === "true") {
      return false;
    }
    const view = current.ownerDocument?.defaultView;
    const style = view?.getComputedStyle(current);
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
      return false;
    }
    current = current.parentElement;
  }
  return element !== null;
}

export function queryFirst(root: ParentNode, selectors: string[]): HTMLElement | null {
  for (const selector of selectors) {
    let found: Element | null = null;
    try {
      found = root.querySelector(selector);
    } catch {
      continue;
    }
    if (found !== null && isVisible(found)) {
      return found as HTMLElement;
    }
  }
  return null;
}

function codeTextOf(pre: Element): string {
  const code = pre.querySelector("code");
  if (code !== null) {
    return code.textContent ?? "";
  }
  const clone = pre.cloneNode(true) as Element;
  clone.querySelectorAll("button, [role='button'], textarea, svg").forEach((node) => {
    node.remove();
  });
  return clone.textContent ?? "";
}

function findHeaderLabel(pre: Element): string | null {
  const scopes: Element[] = [pre];
  const parent = pre.parentElement;
  if (parent !== null) {
    scopes.push(parent);
  }
  for (const scope of scopes) {
    for (const child of scope.children) {
      if (child === pre || child.tagName === "CODE" || child.contains(pre)) {
        continue;
      }
      const text = (child.textContent ?? "").trim();
      if (text.length > 0 && text.length <= 32 && LANGUAGE_TOKEN.test(text)) {
        return text.toLowerCase();
      }
    }
  }
  return null;
}

function inferLanguage(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return "";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return "";
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  if (items.length === 0) {
    return "";
  }
  const records = items.filter(
    (item): item is Record<string, unknown> =>
      typeof item === "object" && item !== null && !Array.isArray(item),
  );
  if (records.length !== items.length) {
    return "";
  }
  if (!records.every((record) => typeof record.tool === "string")) {
    return "";
  }
  return records.every((record) => typeof record.ok === "boolean") ? RESULT_FENCE : CALL_FENCE;
}

function detectLanguage(pre: Element): string {
  const code = pre.querySelector("code");
  for (const element of [code, pre]) {
    if (element === null) {
      continue;
    }
    for (const attribute of LANGUAGE_ATTRIBUTES) {
      const value = element.getAttribute(attribute)?.trim();
      if (value !== undefined && value !== "" && LANGUAGE_TOKEN.test(value)) {
        return value.toLowerCase();
      }
    }
    const className = element.getAttribute("class") ?? "";
    const match = /(?:^|\s)(?:language|lang)-([A-Za-z0-9_+#.-]{1,32})/.exec(className);
    if (match?.[1] !== undefined) {
      return match[1].toLowerCase();
    }
  }
  const header = findHeaderLabel(pre);
  if (header !== null) {
    return header;
  }
  return inferLanguage(codeTextOf(pre));
}

function renderCodeBlock(pre: Element): string {
  const language = detectLanguage(pre);
  const body = codeTextOf(pre).replace(/\s+$/, "");
  return ["```" + language, body, "```"].join("\n");
}

function appendNode(node: Node, parts: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    parts.push(node.textContent ?? "");
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return;
  }
  const element = node as Element;
  const tag = element.tagName.toUpperCase();
  if (SKIPPED_TAGS.has(tag)) {
    return;
  }
  if (tag === "PRE") {
    parts.push("\n", renderCodeBlock(element), "\n");
    return;
  }
  if (tag === "BR") {
    parts.push("\n");
    return;
  }
  if (element.getAttribute("aria-hidden") === "true" && element.querySelector("pre") === null) {
    return;
  }
  const isBlock = BLOCK_TAGS.has(tag);
  if (isBlock) {
    parts.push("\n");
  }
  for (const child of element.childNodes) {
    appendNode(child, parts);
  }
  if (isBlock) {
    parts.push("\n");
  }
}

export function extractMessageText(root: Element): string {
  const parts: string[] = [];
  appendNode(root, parts);
  return parts
    .join("")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function dispatchInputEvents(element: HTMLElement, text: string): void {
  element.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: text,
    }),
  );
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function isTextField(element: HTMLElement): element is HTMLTextAreaElement | HTMLInputElement {
  const tag = element.tagName.toUpperCase();
  return tag === "TEXTAREA" || tag === "INPUT";
}

function isEditable(element: HTMLElement): boolean {
  const attribute = element.getAttribute("contenteditable");
  return (
    element.isContentEditable === true ||
    attribute === "" ||
    attribute === "true" ||
    attribute === "plaintext-only"
  );
}

function setNativeValue(element: HTMLTextAreaElement | HTMLInputElement, text: string): void {
  const view = element.ownerDocument?.defaultView;
  const prototype =
    element.tagName.toUpperCase() === "TEXTAREA"
      ? view?.HTMLTextAreaElement?.prototype
      : view?.HTMLInputElement?.prototype;
  const descriptor =
    prototype === undefined ? undefined : Object.getOwnPropertyDescriptor(prototype, "value");
  if (descriptor?.set !== undefined) {
    descriptor.set.call(element, text);
    return;
  }
  element.value = text;
}

function selectAll(element: HTMLElement): void {
  const view = element.ownerDocument?.defaultView;
  const selection = view?.getSelection();
  if (!selection) {
    return;
  }
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

function fillContentEditable(element: HTMLElement, text: string): boolean {
  element.focus();
  selectAll(element);
  let inserted = false;
  const doc = element.ownerDocument;
  const execCommand = doc.defaultView?.document.execCommand;
  if (typeof execCommand === "function") {
    try {
      inserted = execCommand.call(doc, "insertText", false, text);
    } catch {
      inserted = false;
    }
  }
  if (!inserted) {
    element.textContent = text;
  }
  dispatchInputEvents(element, text);
  return true;
}

export function fillInput(element: HTMLElement, text: string): boolean {
  if (isTextField(element)) {
    element.focus();
    setNativeValue(element, text);
    dispatchInputEvents(element, text);
    return true;
  }
  if (isEditable(element)) {
    return fillContentEditable(element, text);
  }
  return false;
}

function dispatchEnter(target: HTMLElement): boolean {
  const init: KeyboardEventInit = {
    key: "Enter",
    code: "Enter",
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  for (const type of ["keydown", "keypress", "keyup"] as const) {
    const event = new KeyboardEvent(type, init);
    for (const name of ["keyCode", "which"] as const) {
      try {
        Object.defineProperty(event, name, { get: () => 13 });
      } catch {
        // 旧式字段不可写时忽略
      }
    }
    target.dispatchEvent(event);
  }
  return true;
}

export function submitInput(input: HTMLElement, sendSelectors: string[]): boolean {
  const button = queryFirst(input.ownerDocument, sendSelectors);
  if (button !== null && !button.hasAttribute("disabled") && button.getAttribute("aria-disabled") !== "true") {
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    button.click();
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    return true;
  }
  return dispatchEnter(input);
}

const STOP_LABEL = /^(停止|停止生成|stop|stop generating|stop response|stop responding)$/i;

export function detectGenerating(root: ParentNode, selectors: string[]): boolean {
  for (const selector of selectors) {
    let nodes: NodeListOf<Element>;
    try {
      nodes = root.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const node of nodes) {
      if (isVisible(node)) {
        return true;
      }
    }
  }
  let buttons: NodeListOf<Element>;
  try {
    buttons = root.querySelectorAll("button");
  } catch {
    return false;
  }
  for (const button of buttons) {
    const label = (button.getAttribute("aria-label") ?? button.textContent ?? "").trim();
    if (STOP_LABEL.test(label) && isVisible(button)) {
      return true;
    }
  }
  return false;
}

export function readConversationId(location: Location, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = pattern.exec(location.href);
    if (match?.[1] !== undefined && match[1] !== "") {
      return match[1];
    }
  }
  return `${location.host}${location.pathname}${location.search}`;
}
