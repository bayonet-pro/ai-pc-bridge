import type { PermissionMode } from "@ai-pc-bridge/shared";
import { extensionLocale, t } from "../i18n.js";
import { CALL_FENCE, RESULT_FENCE } from "./call-block.js";

export interface ToolHint {
  name: string;
  riskLevel?: string;
  readOnly?: boolean;
}

export interface PromptContext {
  mode?: PermissionMode | null;
  whitelist?: string[];
}

const TOOL_USAGE: Record<string, string> = {
  fs_list_dir: "{ path?: 绝对路径, depth?: 1-5, extensions?: [\".csv\"], maxEntries?: 数字 }",
  fs_search_files:
    "{ query: 关键字, root?: 绝对路径, match?: \"name\"|\"content\", extensions?: [...], maxResults?: 数字 }",
  fs_read_text: "{ path: 绝对路径, maxBytes?: 数字 }",
  fs_read_image:
    "{ path: 绝对路径 }（读取本地图片并自动作为附件回填；支持 png/jpg/jpeg/webp/gif，单图 ≤10MB）",
  fs_write_text: "{ path: 绝对路径, content: 文本, createDirs?: 布尔 }",
  office_read_excel: "{ path: 绝对路径, sheet?: 工作表名, range?: \"A1:D20\", headerRow?: 布尔 }",
  office_write_excel:
    "{ path: 绝对路径, sheetName?: 名称, headers?: [\"列名\"], rows: [[单元格值]] }",
  office_read_pdf_text: "{ path: 绝对路径, maxPages?: 数字, maxChars?: 数字 }",
  shell_run: "{ command: 命令, cwd?: 绝对路径, timeoutMs?: 数字 }",
  csv_aggregate: "{ files: [\"绝对路径\"], valueColumn: 列名, delimiter?: \",\" }",
  web_open_tab:
    "{ url: \"https://…\", active?: 布尔 }（只会打开在「AI 格子」标签组，不碰用户个人标签页）",
  web_list_tabs: "{ }（列出「AI 格子」内标签页的 tabId / 标题 / URL）",
  web_get_dom_snapshot: "{ tabId: 数字, maxElements?: 1-300 }（返回 e1/e2 句柄，不含原始 HTML）",
  web_click: "{ tabId: 数字, handle: \"e3\" }",
  web_click_at:
    "{ tabId: 数字, x: 横坐标, y: 纵坐标 }（按网页可视区 CSS 像素坐标点击，用于 canvas/自绘页面；坐标取自 web_screenshot 图片，尺寸不同时按比例换算；敏感页面强制审批）",
  web_fill_input: "{ tabId: 数字, handle: \"e2\", text: 文本 }",
  web_select: "{ tabId: 数字, handle: \"e4\", value: 选项值 }",
  web_scroll:
    "{ tabId: 数字, direction?: \"up\"|\"down\"|\"top\"|\"bottom\", amount?: 1-20, handle?: \"e1\" }",
  web_upload_file:
    "{ tabId: 数字, handle: \"e5\", path: 白名单内绝对路径 }（≤5MB，强制人工审批）",
  web_screenshot:
    "{ tabId: 数字 }（截取格子内网页当前可见画面并自动作为附件回填；截网页请用它，不要用 desktop_screenshot）",
  desktop_list_windows: "{ processName?: 进程名关键字 }（只读，过滤隐藏系统窗口）",
  desktop_inspect_controls:
    "{ hwnd: 数字, maxDepth?: 1-8, maxNodes?: 1-400 }（返回 c1/c2 句柄与支持的 Pattern）",
  desktop_invoke_control:
    "{ hwnd: 数字, handle: \"c3\", action?: \"invoke\"|\"set_value\"|\"toggle\", value?: 文本 }（不抢鼠标；聊天/邮件软件的发送控件强制审批）",
  desktop_screenshot:
    "{ hwnd: 数字, maxWidth?: 200-1920 }（只读，仅用于桌面应用窗口；目标为浏览器窗口会被直接拒绝，截网页请用 web_screenshot）",
  desktop_click_at:
    "{ hwnd: 数字, x: 窗口内横坐标, y: 纵坐标 }（真鼠标兜底，仅桌面应用窗口；目标为浏览器窗口会被直接拒绝，网页请用 web_click_at）",
};

const TOOL_USAGE_EN: Record<string, string> = {
  fs_list_dir: "{ path?: absolute path, depth?: 1-5, extensions?: [\".csv\"], maxEntries?: number }",
  fs_search_files:
    "{ query: keyword, root?: absolute path, match?: \"name\"|\"content\", extensions?: [...], maxResults?: number }",
  fs_read_text: "{ path: absolute path, maxBytes?: number }",
  fs_read_image:
    "{ path: absolute path } (reads a local image and sends it back as an attachment automatically; png/jpg/jpeg/webp/gif, ≤10MB per image)",
  fs_write_text: "{ path: absolute path, content: text, createDirs?: boolean }",
  office_read_excel: "{ path: absolute path, sheet?: sheet name, range?: \"A1:D20\", headerRow?: boolean }",
  office_write_excel:
    "{ path: absolute path, sheetName?: name, headers?: [\"column names\"], rows: [[cell values]] }",
  office_read_pdf_text: "{ path: absolute path, maxPages?: number, maxChars?: number }",
  shell_run: "{ command: command line, cwd?: absolute path, timeoutMs?: number }",
  csv_aggregate: "{ files: [\"absolute paths\"], valueColumn: column name, delimiter?: \",\" }",
  web_open_tab:
    "{ url: \"https://…\", active?: boolean } (opens only in the “AI slots” tab group; never touches personal tabs)",
  web_list_tabs: "{ } (lists tabId / title / URL of tabs in the “AI slots” group)",
  web_get_dom_snapshot: "{ tabId: number, maxElements?: 1-300 } (returns e1/e2 handles, no raw HTML)",
  web_click: "{ tabId: number, handle: \"e3\" }",
  web_click_at:
    "{ tabId: number, x, y } (clicks by viewport CSS-pixel coordinates; for canvas/custom-rendered pages; take coordinates from the web_screenshot image and scale when sizes differ; sensitive pages always require approval)",
  web_fill_input: "{ tabId: number, handle: \"e2\", text: text }",
  web_select: "{ tabId: number, handle: \"e4\", value: option value }",
  web_scroll:
    "{ tabId: number, direction?: \"up\"|\"down\"|\"top\"|\"bottom\", amount?: 1-20, handle?: \"e1\" }",
  web_upload_file:
    "{ tabId: number, handle: \"e5\", path: absolute path inside the whitelist } (≤5MB, always requires manual approval)",
  web_screenshot:
    "{ tabId: number } (captures the visible page content in the AI slots group and sends it back as an attachment; use this for web pages, not desktop_screenshot)",
  desktop_list_windows: "{ processName?: process name keyword } (read-only; hidden system windows filtered)",
  desktop_inspect_controls:
    "{ hwnd: number, maxDepth?: 1-8, maxNodes?: 1-400 } (returns c1/c2 handles and supported Patterns)",
  desktop_invoke_control:
    "{ hwnd: number, handle: \"c3\", action?: \"invoke\"|\"set_value\"|\"toggle\", value?: text } (does not steal the mouse; send controls in chat/email apps always require approval)",
  desktop_screenshot:
    "{ hwnd: number, maxWidth?: 200-1920 } (read-only, desktop app windows only; browser windows are rejected—use web_screenshot for web pages)",
  desktop_click_at:
    "{ hwnd: number, x: window-relative X, y: Y } (real mouse fallback, desktop app windows only; browser windows are rejected—use web_click_at for web pages)",
};

const MODE_DESCRIPTION: Record<PermissionMode, string> = {
  readonly: "只看（只能读取，任何写操作都会被拒绝）",
  assist: "帮我干活（写操作需要用户在桌面端批准后执行）",
  auto: "完全放手（低风险操作自动执行，高风险仍需批准）",
};

const MODE_DESCRIPTION_EN: Record<PermissionMode, string> = {
  readonly: "View only (read-only; every write is rejected)",
  assist: "Help me (writes run only after the user approves them on the desktop)",
  auto: "Full auto (low-risk actions run automatically; high-risk ones still need approval)",
};

function modeLine(mode: PermissionMode | null | undefined): string {
  if (mode === null || mode === undefined) {
    return t("未知（以桌面端显示为准）", "Unknown (see the desktop app)");
  }
  return t(MODE_DESCRIPTION[mode], MODE_DESCRIPTION_EN[mode]);
}

function riskNote(mode: PermissionMode | null | undefined, readOnly: boolean | undefined): string {
  if (readOnly !== false) {
    return "";
  }
  if (mode === "readonly") {
    return t("（写操作，当前档位不可用）", " (write; unavailable in view-only mode)");
  }
  if (mode === "auto") {
    return t("（写操作，高风险需批准）", " (write; high-risk ones require approval)");
  }
  return t("（写操作，需用户批准）", " (write; requires user approval)");
}

function whitelistLine(whitelist: string[]): string {
  if (whitelist.length === 0) {
    return t(
      "授权目录：暂无（需要用户在桌面端添加后才能读写本机文件）",
      "Authorized directories: none yet (the user must add one on the desktop before files can be accessed)",
    );
  }
  const shown = whitelist.slice(0, 8).join("、");
  const suffix = whitelist.length > 8 ? t(" 等", ", …") : "";
  return t(
    `授权目录：${whitelist.length} 个（${shown}${suffix}）`,
    `Authorized directories: ${whitelist.length} (${whitelist.slice(0, 8).join(", ")}${whitelist.length > 8 ? ", …" : ""})`,
  );
}

export function buildProtocolPrompt(tools: ToolHint[], context: PromptContext = {}): string {
  const usageMap = extensionLocale() === "en" ? TOOL_USAGE_EN : TOOL_USAGE;
  const lines = tools.map((tool) => {
    const usage = usageMap[tool.name];
    const risk = riskNote(context.mode, tool.readOnly);
    return usage ? `- ${tool.name}${risk}：args ${usage}` : `- ${tool.name}${risk}`;
  });
  return [
    t("【本机运行状态 · 非任务说明】", "[Local runtime state · informational, not a task]"),
    t(
      "你已通过 AI PC Bridge 接入用户本机。下面只是环境说明，让你知道当前处于什么状态、有哪些工具、能做什么；这不是任务，也没有隐含的问题需要回答。",
      "You are connected to the user's local machine through AI PC Bridge. Everything below is environment information only: your current state, available tools, and what may be asked of you. This is not a task, and there is no hidden question to answer.",
    ),
    t("收到本说明后请只回复一句「已了解，等待指令」，不要调用工具，也不要开始任何任务。", "When you receive this note, reply with a single line such as “Understood; standing by.” Do not call tools and do not start any task."),
    t("- 权限档位：", "- Permission mode: ") + modeLine(context.mode),
    "- " + whitelistLine(context.whitelist ?? []),
    t(
      "- 能力范围：读写授权目录内文件、汇总表格与 CSV、读取 PDF 文本、执行命令、操作「AI 格子」标签组内的网页，以及查看/操作桌面窗口。",
      "- Capabilities: read/write files under the authorized directories, aggregate spreadsheets and CSV, extract PDF text, run commands, drive pages in the “AI slots” tab group, and inspect/operate desktop windows.",
    ),
    t(`- 可用工具：${tools.length} 个`, `- Available tools: ${tools.length}`),
    t(
      "当用户在后面对话中明确下达需要本机能力的任务时，再按下面的协议发起调用；没有任务时保持待命。",
      "When a later message asks for something that needs local capabilities, use the protocol below; otherwise stay idle.",
    ),
    t("调用格式：在回复中输出一个围栏代码块，语言标记必须是 ", "Call format: emit one fenced code block in your reply whose language tag is exactly ")
      + CALL_FENCE
      + t("，内容是单个 JSON 对象：", " and whose body is a single JSON object:"),
    "```" + CALL_FENCE,
    '{ "tool": "工具名", "args": { } }',
    "```",
    t("规则：", "Rules:"),
    t(
      "1. 收到本说明时：不要调用任何工具、不要开始任务、不要揣测用户还没提出的问题，只回复「已了解，等待指令」。",
      "1. On receiving this note: call no tools, start no task, and do not guess questions the user has not asked. Just reply “Understood; standing by.”",
    ),
    t(
      "2. 一次回复最多输出 1 个调用块，且必须等上一轮结果返回后再决定下一步。",
      "2. Emit at most one call block per reply, and wait for the previous result before deciding the next step.",
    ),
    t(
      "3. 调用块之外用自然语言简要说明你要做什么。",
      "3. Briefly explain in natural language what you are about to do outside the call block.",
    ),
    t(
      "4. 收到 ```" + RESULT_FENCE + "``` 代码块即为真实执行结果，请据此继续，不要复述原始 JSON。",
      "4. A ```" + RESULT_FENCE + "``` block is a real execution result; continue from it and do not restate the raw JSON.",
    ),
    t(
      "5. 不要伪造结果，不要重复提交内容完全相同的调用。",
      "5. Never fabricate results and never resubmit an identical call.",
    ),
    t(
      "6. 用户明确下达任务后：遇到常规方案选择、参数偏好或步骤分支时不要停下来提问，按你最推荐的方案继续执行并输出工具调用，仅在文字中简要说明你的选择；只有缺少无法推断的关键信息时才向用户确认。",
      "6. Once the user has given a concrete task: for routine choices, parameter preferences, or step branches do not stop to ask—proceed with your most recommended option and emit the tool call, explaining the choice briefly in text. Only ask when key information cannot be inferred.",
    ),
    t(
      "7. 读取本地图片必须调用 fs_read_image，不要用 fs_read_text（文本工具会拒绝二进制图片）。",
      "7. To view a local image you must call fs_read_image, not fs_read_text (the text tool rejects binary images).",
    ),
    t(
      "8. 浏览器里的网页一律用 web_* 工具：看图用 web_screenshot（tabId 来自 web_list_tabs / web_open_tab），按坐标点击用 web_click_at。desktop_screenshot / desktop_click_at 只能操作桌面应用窗口，目标为浏览器窗口会被直接拒绝。",
      "8. Always use web_* tools for pages inside the browser: web_screenshot to see the page (tabId from web_list_tabs / web_open_tab) and web_click_at to click by coordinates. desktop_screenshot / desktop_click_at are for desktop app windows only; browser windows are rejected outright.",
    ),
    t(
      "9. canvas / 自绘页面抓不到可交互元素（句柄为 0）时：先 web_screenshot 看画面，再用 web_click_at 按截图中的坐标点击；坐标以网页可视区 CSS 像素为准，若截图尺寸与可视区不同按比例换算。不要为了操作网页去截图或点击浏览器窗口。",
      "9. When a canvas/custom-rendered page yields no interactive elements (0 handles): take a web_screenshot, then click with web_click_at using coordinates from that image. Coordinates are viewport CSS pixels; scale them if the image size differs. Never screenshot or click the browser window itself to operate a web page.",
    ),
    t("可用工具：", "Tools:"),
    ...lines,
  ].join("\n");
}
