import type { AutomationFilePayload } from "./protocol.js";

export interface ActionResult {
  detail: string;
}

function fail(message: string): never {
  throw new Error(message);
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const view = element.ownerDocument.defaultView;
  const prototype =
    element.tagName.toUpperCase() === "TEXTAREA"
      ? view?.HTMLTextAreaElement?.prototype
      : element.tagName.toUpperCase() === "SELECT"
        ? view?.HTMLSelectElement?.prototype
        : view?.HTMLInputElement?.prototype;
  const descriptor =
    prototype === undefined ? undefined : Object.getOwnPropertyDescriptor(prototype, "value");
  if (descriptor?.set !== undefined) {
    descriptor.set.call(element, value);
    return;
  }
  element.value = value;
}

function dispatchInputEvents(element: HTMLElement, data?: string): void {
  if (data !== undefined) {
    element.dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data,
      }),
    );
  }
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function isTextField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

function isEditable(element: Element): boolean {
  const attribute = element.getAttribute("contenteditable");
  return (
    (element as HTMLElement).isContentEditable === true ||
    attribute === "" ||
    attribute === "true" ||
    attribute === "plaintext-only"
  );
}

export function clickElement(element: Element): ActionResult {
  element.scrollIntoView({ block: "center", inline: "center" });
  const view = element.ownerDocument.defaultView;
  const init: MouseEventInit = { bubbles: true, cancelable: true, composed: true, button: 0 };
  for (const [type, ctor] of [
    ["pointerdown", view?.PointerEvent ?? MouseEvent],
    ["mousedown", MouseEvent],
    ["pointerup", view?.PointerEvent ?? MouseEvent],
    ["mouseup", MouseEvent],
  ] as const) {
    element.dispatchEvent(new ctor(type, init));
  }
  if (element instanceof HTMLElement) {
    element.click();
  } else {
    element.dispatchEvent(new MouseEvent("click", init));
  }
  const label = (element.getAttribute("aria-label") ?? element.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return { detail: label === "" ? "已点击元素" : `已点击「${label}」` };
}

export function clickAt(x: number, y: number): ActionResult {
  const doc = document;
  const view = doc.defaultView;
  const width = view?.innerWidth ?? doc.documentElement.clientWidth;
  const height = view?.innerHeight ?? doc.documentElement.clientHeight;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > width || y > height) {
    fail(`坐标 (${x}, ${y}) 超出网页可视区域 ${width}x${height}`);
  }
  const target = doc.elementFromPoint(x, y) ?? doc.documentElement;
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    clientX: x,
    clientY: y,
    screenX: (view?.screenX ?? 0) + x,
    screenY: (view?.screenY ?? 0) + y,
  };
  const pointerInit: PointerEventInit = {
    ...init,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  };
  const PointerCtor = typeof view?.PointerEvent === "function" ? view.PointerEvent : MouseEvent;
  const fire = (type: string, input: MouseEventInit, buttons: number, pointer: boolean): void => {
    const ctor = pointer ? PointerCtor : MouseEvent;
    target.dispatchEvent(new ctor(type, { ...input, buttons } as MouseEventInit));
  };
  fire("pointerover", pointerInit, 0, true);
  fire("pointerenter", { ...pointerInit, bubbles: false }, 0, true);
  fire("pointerdown", pointerInit, 1, true);
  fire("mousedown", init, 1, false);
  if (target instanceof HTMLElement) {
    target.focus({ preventScroll: true });
  }
  fire("pointerup", pointerInit, 0, true);
  fire("mouseup", init, 0, false);
  fire("click", init, 0, false);
  const label = (
    target.getAttribute("aria-label") ??
    target.getAttribute("title") ??
    target.textContent ??
    ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  const tag = target.tagName.toLowerCase();
  return {
    detail: `已在 (${x}, ${y}) 点击 <${tag}>${label === "" ? "" : `「${label}」`}`,
  };
}

export function fillElement(element: Element, text: string): ActionResult {
  if (isTextField(element)) {
    if (element instanceof HTMLInputElement) {
      const type = element.type;
      if (type === "checkbox" || type === "radio" || type === "file") {
        fail(`句柄对应 ${type} 输入框，不支持填文本`);
      }
    }
    element.focus();
    setNativeValue(element, text);
    dispatchInputEvents(element, text);
    return { detail: `已填入 ${text.length} 个字符` };
  }
  if (isEditable(element)) {
    const html = element as HTMLElement;
    html.focus();
    const view = element.ownerDocument.defaultView;
    const selection = view?.getSelection();
    if (selection) {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    let inserted = false;
    const execCommand = view?.document.execCommand;
    if (typeof execCommand === "function") {
      try {
        inserted = execCommand.call(view?.document, "insertText", false, text);
      } catch {
        inserted = false;
      }
    }
    if (!inserted) {
      html.textContent = text;
    }
    dispatchInputEvents(html, text);
    return { detail: `已填入 ${text.length} 个字符` };
  }
  fail("句柄对应元素不可填入文本");
}

export function selectElement(element: Element, value: string): ActionResult {
  if (!(element instanceof HTMLSelectElement)) {
    fail("句柄对应元素不是下拉框");
  }
  const option = [...element.options].find((item) => item.value === value);
  if (option === undefined) {
    fail(`下拉框不存在选项值 ${value}`);
  }
  element.focus();
  setNativeValue(element, value);
  element.selectedIndex = option.index;
  dispatchInputEvents(element);
  return { detail: `已选择「${(option.textContent ?? value).trim().slice(0, 60)}」` };
}

export function scrollPage(
  direction: "up" | "down" | "top" | "bottom",
  amount: number,
  element?: Element,
): ActionResult {
  const view = element?.ownerDocument.defaultView ?? window;
  if (element !== undefined) {
    element.scrollIntoView({ block: "center", inline: "center" });
    return { detail: "已滚动到目标元素" };
  }
  const step = Math.max(1, view.innerHeight || 800) * 0.8 * amount;
  if (direction === "top") {
    view.scrollTo({ top: 0 });
  } else if (direction === "bottom") {
    view.scrollTo({ top: view.document.documentElement.scrollHeight });
  } else {
    view.scrollBy({ top: direction === "up" ? -step : step });
  }
  return { detail: `已滚动（${direction}）` };
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function uploadElement(element: Element, file: AutomationFilePayload): ActionResult {
  if (!(element instanceof HTMLInputElement) || element.type !== "file") {
    fail("句柄对应元素不是 <input type=file>");
  }
  if (typeof file?.name !== "string" || typeof file.base64 !== "string") {
    fail("上传文件参数缺失");
  }
  if (file.base64.length > 12 * 1024 * 1024) {
    fail("文件内容过大");
  }
  const bytes = base64ToBytes(file.base64);
  const blob = new File([bytes.buffer as ArrayBuffer], file.name, { type: file.mimeType });
  const transfer = new DataTransfer();
  transfer.items.add(blob);
  element.files = transfer.files;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return { detail: `已注入文件 ${file.name}（${bytes.length} 字节）` };
}
