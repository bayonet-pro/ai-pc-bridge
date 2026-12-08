export interface SnapshotElement {
  handle: string;
  tag: string;
  kind: string;
  type?: string;
  name?: string;
  label?: string;
  text?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  href?: string;
  options?: Array<{ value: string; text: string }>;
}

export interface SnapshotResult {
  url: string;
  title: string;
  count: number;
  truncated: boolean;
  total: number;
  elements: SnapshotElement[];
}

const SELECTOR = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "[role=button]",
  "[role=link]",
  "[role=checkbox]",
  "[role=switch]",
  "[role=combobox]",
  "[role=textbox]",
  "[role=tab]",
  "[role=menuitem]",
  "[onclick]",
].join(",");

function clip(value: string | null | undefined, limit: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed === "") {
    return undefined;
  }
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
}

function inViewport(rect: DOMRect, view: Window): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  return (
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < (view.innerHeight || 800) &&
    rect.left < (view.innerWidth || 600)
  );
}

function isVisible(element: Element): boolean {
  let current: Element | null = element;
  for (let depth = 0; current !== null && depth < 6; depth += 1) {
    if (current.getAttribute("hidden") !== null || current.getAttribute("aria-hidden") === "true") {
      return false;
    }
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (style !== undefined && (style.display === "none" || style.visibility === "hidden")) {
      return false;
    }
    current = current.parentElement;
  }
  return true;
}

function kindOf(element: Element): string {
  const tag = element.tagName.toLowerCase();
  if (tag === "a") {
    return "link";
  }
  if (tag === "button" || (element as HTMLElement).getAttribute("role") === "button") {
    return "button";
  }
  if (tag === "select") {
    return "select";
  }
  if (tag === "textarea") {
    return "textarea";
  }
  if (tag === "input") {
    return "input";
  }
  return "editable";
}

function describe(element: Element): Omit<SnapshotElement, "handle"> {
  const tag = element.tagName.toLowerCase();
  const kind = kindOf(element);
  const info: Omit<SnapshotElement, "handle"> = { tag, kind };
  const id = element.getAttribute("id");
  const name = element.getAttribute("name");
  if (info.kind === "link") {
    info.href = clip(element.getAttribute("href"), 200);
  }
  info.label =
    clip(element.getAttribute("aria-label"), 80) ??
    clip(element.getAttribute("placeholder"), 80) ??
    clip(id ?? undefined, 80) ??
    clip(name ?? undefined, 80);
  if (info.kind !== "input" && info.kind !== "select" && info.kind !== "textarea") {
    info.text = clip(element.textContent, 80);
  }
  if (info.kind === "input") {
    const input = element as HTMLInputElement;
    info.type = input.type;
    if (input.type !== "password") {
      if (input.type === "file") {
        info.value = input.files?.[0]?.name;
      } else if (input.type !== "checkbox" && input.type !== "radio") {
        info.value = clip(input.value, 80);
      }
    }
    if (input.type === "checkbox" || input.type === "radio") {
      info.checked = input.checked;
    }
    info.disabled = input.disabled;
  }
  if (info.kind === "select") {
    const select = element as HTMLSelectElement;
    info.value = select.value;
    info.disabled = select.disabled;
    info.options = [...select.options]
      .slice(0, 20)
      .map((option) => ({
        value: option.value.slice(0, 60),
        text: (option.textContent ?? "").trim().slice(0, 60),
      }));
  }
  if (info.kind === "textarea") {
    info.value = clip((element as HTMLTextAreaElement).value, 80);
  }
  if (info.kind === "button" && (element as HTMLButtonElement).disabled === true) {
    info.disabled = true;
  }
  return info;
}

export interface SnapshotBuild {
  result: SnapshotResult;
  handles: Map<string, Element>;
}

export function buildSnapshot(doc: Document, maxElements: number): SnapshotBuild {
  const handles = new Map<string, Element>();
  const elements: SnapshotElement[] = [];
  let seen = 0;
  let total = 0;
  const view = doc.defaultView;
  for (const element of doc.querySelectorAll(SELECTOR)) {
    if (element.closest("#pc-bridge-ai-bar") !== null) {
      continue;
    }
    total += 1;
    if (!isVisible(element)) {
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (!inViewport(rect, view ?? window)) {
      continue;
    }
    if (seen >= maxElements) {
      break;
    }
    seen += 1;
    const handle = `e${seen}`;
    handles.set(handle, element);
    elements.push({ handle, ...describe(element) });
  }
  return {
    result: {
      url: doc.location?.href ?? "",
      title: doc.title,
      count: elements.length,
      truncated: total > elements.length,
      total,
      elements,
    },
    handles,
  };
}
