import { afterEach, describe, expect, it } from "vitest";
import {
  createChatGptAdapter,
  createClaudeAdapter,
  createDeepSeekAdapter,
  createDoubaoAdapter,
  createMockAdapter,
  pickAdapter,
} from "./index.js";
import {
  detectGenerating,
  extractMessageText,
  fillInput,
  humanType,
  readConversationId,
  submitInput,
} from "./dom.js";
import { parseCallBlocks } from "../protocol/call-block.js";

function host(name: string): Location {
  return { hostname: name, href: `https://${name}/`, host: name, pathname: "/", search: "" } as unknown as Location;
}

// jsdom 未实现 DataTransfer，用最小可用替身验证注入路径
class FakeDataTransfer {
  private readonly list: File[] = [];
  readonly items = {
    add: (file: File): void => {
      this.list.push(file);
    },
  };
  get files(): FileList {
    const list = this.list.slice();
    Object.defineProperty(list, "item", {
      value: (index: number) => list[index] ?? null,
      configurable: true,
    });
    return list as unknown as FileList;
  }
  get types(): string[] {
    return this.list.length > 0 ? ["Files"] : [];
  }
}

Object.defineProperty(globalThis, "DataTransfer", {
  value: FakeDataTransfer,
  configurable: true,
  writable: true,
});

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-pc-bridge-mock");
});

describe("站点匹配", () => {
  it("四个网页端 AI 各有适配器", () => {
    expect(createDeepSeekAdapter().matches(host("chat.deepseek.com"))).toBe(true);
    expect(createChatGptAdapter().matches(host("chatgpt.com"))).toBe(true);
    expect(createClaudeAdapter().matches(host("claude.ai"))).toBe(true);
    expect(createDoubaoAdapter().matches(host("www.doubao.com"))).toBe(true);
  });

  it("不匹配无关站点", () => {
    expect(pickAdapter(host("example.com"))).toBeNull();
    expect(createDeepSeekAdapter().matches(host("evil-deepseek.com"))).toBe(false);
  });

  it("pickAdapter 选中对应站点", () => {
    expect(pickAdapter(host("chatgpt.com"))?.id).toBe("chatgpt");
    expect(pickAdapter(host("claude.ai"))?.id).toBe("claude");
  });

  it("Mock 适配器只在测试页标记下启用", () => {
    expect(pickAdapter(host("127.0.0.1"))).toBeNull();
    document.documentElement.setAttribute("data-pc-bridge-mock", "true");
    expect(pickAdapter(host("127.0.0.1"))?.id).toBe("mock");
  });
});

describe("readConversationId", () => {
  it("优先取会话 ID", () => {
    const location = { href: "https://chatgpt.com/c/6f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8" } as unknown as Location;
    expect(readConversationId(location, [/\/c\/([0-9a-f-]{8,})/i])).toBe("6f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8");
  });

  it("无会话 ID 时退化为 host + path", () => {
    const location = {
      href: "https://chat.deepseek.com/",
      host: "chat.deepseek.com",
      pathname: "/",
      search: "",
    } as unknown as Location;
    expect(readConversationId(location, [/\/a\/chat\/s\/([0-9a-f-]{8,})/i])).toBe("chat.deepseek.com/");
  });
});

describe("extractMessageText", () => {
  it("还原被 Markdown 渲染成 pre/code 的调用块", () => {
    document.body.innerHTML = `
      <div id="msg">
        <p>我先看看目录。</p>
        <pre><div class="header">pc-bridge-call</div><code class="language-pc-bridge-call">{ "tool": "fs_list_dir", "args": { "path": "D:/data" } }</code></pre>
      </div>`;
    const element = document.getElementById("msg");
    expect(element).not.toBeNull();
    const text = extractMessageText(element as Element);
    const { calls } = parseCallBlocks(text);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("fs_list_dir");
    expect(calls[0]?.args).toEqual({ path: "D:/data" });
  });

  it("无语言标记时按 JSON 结构推断", () => {
    document.body.innerHTML = `<div id="msg"><pre><code>{ "tool": "fs_read_text", "args": { "path": "a.txt" } }</code></pre></div>`;
    const text = extractMessageText(document.getElementById("msg") as Element);
    expect(parseCallBlocks(text).calls[0]?.tool).toBe("fs_read_text");
  });

  it("保留未渲染的原始围栏文本", () => {
    document.body.innerHTML = `<div id="msg">说明\n\`\`\`pc-bridge-call\n{ "tool": "shell_run", "args": { "command": "dir" } }\n\`\`\`</div>`;
    const text = extractMessageText(document.getElementById("msg") as Element);
    expect(parseCallBlocks(text).calls[0]?.tool).toBe("shell_run");
  });

  it("忽略复制按钮与隐藏文本域，避免污染指令内容", () => {
    document.body.innerHTML = `
      <div id="msg">
        <pre><button>Copy</button><code class="language-pc-bridge-call">{ "tool": "fs_list_dir", "args": {} }</code><textarea>干扰内容</textarea></pre>
      </div>`;
    const text = extractMessageText(document.getElementById("msg") as Element);
    expect(text).not.toContain("干扰内容");
    expect(text).not.toContain("Copy");
    expect(parseCallBlocks(text).calls).toHaveLength(1);
  });

  it("普通代码块不会被误判为调用块", () => {
    document.body.innerHTML = `<div id="msg"><pre><code class="language-json">{ "tool": "fs_list_dir" }</code></pre></div>`;
    const text = extractMessageText(document.getElementById("msg") as Element);
    expect(parseCallBlocks(text).calls).toHaveLength(0);
  });
});

describe("输入框填值与发送", () => {
  it("textarea 通过原生 setter 写入并派发 input 事件", () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea>`;
    const input = document.getElementById("mock-input") as HTMLTextAreaElement;
    let inputEvents = 0;
    input.addEventListener("input", () => {
      inputEvents += 1;
    });
    expect(fillInput(input, "你好")).toBe(true);
    expect(input.value).toBe("你好");
    expect(inputEvents).toBe(1);
  });

  it("contenteditable（ProseMirror 风格）写入文本并派发事件", () => {
    document.body.innerHTML = `<div id="editor" contenteditable="true"><p>旧内容</p></div>`;
    const editor = document.getElementById("editor") as HTMLElement;
    let inputEvents = 0;
    editor.addEventListener("input", () => {
      inputEvents += 1;
    });
    expect(fillInput(editor, "新内容")).toBe(true);
    expect(editor.textContent).toBe("新内容");
    expect(inputEvents).toBe(1);
  });

  it("humanType 模拟逐段输入并派发 input 事件", async () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea>`;
    const input = document.getElementById("mock-input") as HTMLTextAreaElement;
    let inputEvents = 0;
    input.addEventListener("input", () => {
      inputEvents += 1;
    });
    expect(await humanType(input, "你好，世界")).toBe(true);
    expect(input.value).toBe("你好，世界");
    expect(inputEvents).toBeGreaterThan(1);
  });

  it("优先点击发送按钮", () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea><button id="mock-send">发送</button>`;
    const input = document.getElementById("mock-input") as HTMLTextAreaElement;
    const button = document.getElementById("mock-send") as HTMLButtonElement;
    let clicks = 0;
    button.addEventListener("click", () => {
      clicks += 1;
    });
    expect(submitInput(input, ["#mock-send"])).toBe(true);
    expect(clicks).toBe(1);
  });

  it("找不到按钮时回退为 Enter 键事件", () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea>`;
    const input = document.getElementById("mock-input") as HTMLTextAreaElement;
    const keys: string[] = [];
    input.addEventListener("keydown", (event) => {
      keys.push(`${event.key}:${String(event.keyCode)}`);
    });
    expect(submitInput(input, ["#missing"])).toBe(true);
    expect(keys).toEqual(["Enter:13"]);
  });

  it("禁用的发送按钮不点击", () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea><button id="mock-send" disabled>发送</button>`;
    const input = document.getElementById("mock-input") as HTMLTextAreaElement;
    const button = document.getElementById("mock-send") as HTMLButtonElement;
    let clicks = 0;
    button.addEventListener("click", () => {
      clicks += 1;
    });
    submitInput(input, ["#mock-send"]);
    expect(clicks).toBe(0);
  });
});

describe("attachImages 图片注入", () => {
  function pngFile(): File {
    return new File([new Uint8Array([1, 2, 3, 4])], "pixel.png", { type: "image/png" });
  }

  it("优先通过 DataTransfer 注入接受图片的文件框", () => {
    document.body.innerHTML = `
      <textarea id="mock-input"></textarea>
      <input id="generic-file" type="file" />
      <input id="image-file" type="file" accept="image/*" />`;
    const target = document.getElementById("image-file") as HTMLInputElement;
    const generic = document.getElementById("generic-file") as HTMLInputElement;
    let changes = 0;
    target.addEventListener("change", () => {
      changes += 1;
    });
    const adapter = createMockAdapter();
    expect(adapter.attachImages([pngFile()])).toBe(true);
    expect(changes).toBe(1);
    const files = (target as unknown as { files: FileList }).files;
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe("pixel.png");
    expect(files[0]?.type).toBe("image/png");
    expect((generic as unknown as { files: FileList }).files).toHaveLength(0);
  });

  it("站点无文件框时降级为带 clipboardData.files 的 paste 事件", () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea>`;
    const input = document.getElementById("mock-input") as HTMLTextAreaElement;
    let pasted: Event | null = null;
    input.addEventListener("paste", (event) => {
      pasted = event;
    });
    const adapter = createMockAdapter();
    expect(adapter.attachImages([pngFile()])).toBe(true);
    expect(pasted).not.toBeNull();
    const clipboard = (pasted as unknown as ClipboardEvent).clipboardData;
    expect(clipboard?.files).toHaveLength(1);
    expect(clipboard?.files?.[0]?.name).toBe("pixel.png");
  });

  it("空文件列表直接失败，不派发事件", () => {
    document.body.innerHTML = `<textarea id="mock-input"></textarea>`;
    const adapter = createMockAdapter();
    let events = 0;
    document.getElementById("mock-input")?.addEventListener("paste", () => {
      events += 1;
    });
    expect(adapter.attachImages([])).toBe(false);
    expect(events).toBe(0);
  });
});

describe("生成状态与消息定位", () => {
  it("检测到停止按钮视为生成中", () => {
    document.body.innerHTML = `<button data-testid="stop-button">停止</button>`;
    expect(detectGenerating(document, ['[data-testid="stop-button"]'])).toBe(true);
  });

  it("按钮隐藏时视为生成结束", () => {
    document.body.innerHTML = `<button data-testid="stop-button" style="display:none">停止</button>`;
    expect(detectGenerating(document, ['[data-testid="stop-button"]'])).toBe(false);
  });

  it("取最后一条助手消息", () => {
    document.body.innerHTML = `
      <div data-role="assistant" id="a1">第一条</div>
      <div data-role="assistant" id="a2">第二条</div>`;
    const adapter = createMockAdapter();
    expect(adapter.assistantMessages()).toHaveLength(2);
    expect(adapter.latestAssistantMessage()?.id).toBe("a2");
    expect(adapter.messageText(adapter.latestAssistantMessage() as Element)).toBe("第二条");
  });

  it("嵌套匹配时只保留最外层节点", () => {
    document.body.innerHTML = `
      <div data-role="assistant" id="outer"><div class="inner" data-role="assistant">内容</div></div>`;
    const adapter = createMockAdapter();
    const messages = adapter.assistantMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.id).toBe("outer");
  });
});
