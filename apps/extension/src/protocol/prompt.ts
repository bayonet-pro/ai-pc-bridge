import { CALL_FENCE, RESULT_FENCE } from "./call-block.js";

export interface ToolHint {
  name: string;
  riskLevel?: string;
  readOnly?: boolean;
}

const TOOL_USAGE: Record<string, string> = {
  fs_list_dir: "{ path?: 绝对路径, depth?: 1-5, extensions?: [\".csv\"], maxEntries?: 数字 }",
  fs_search_files:
    "{ query: 关键字, root?: 绝对路径, match?: \"name\"|\"content\", extensions?: [...], maxResults?: 数字 }",
  fs_read_text: "{ path: 绝对路径, maxBytes?: 数字 }",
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
  web_fill_input: "{ tabId: 数字, handle: \"e2\", text: 文本 }",
  web_select: "{ tabId: 数字, handle: \"e4\", value: 选项值 }",
  web_scroll:
    "{ tabId: 数字, direction?: \"up\"|\"down\"|\"top\"|\"bottom\", amount?: 1-20, handle?: \"e1\" }",
  web_upload_file:
    "{ tabId: 数字, handle: \"e5\", path: 白名单内绝对路径 }（≤5MB，强制人工审批）",
  desktop_list_windows: "{ processName?: 进程名关键字 }（只读，过滤隐藏系统窗口）",
  desktop_inspect_controls:
    "{ hwnd: 数字, maxDepth?: 1-8, maxNodes?: 1-400 }（返回 c1/c2 句柄与支持的 Pattern）",
  desktop_invoke_control:
    "{ hwnd: 数字, handle: \"c3\", action?: \"invoke\"|\"set_value\"|\"toggle\", value?: 文本 }（不抢鼠标；聊天/邮件软件的发送控件强制审批）",
  desktop_screenshot: "{ hwnd: 数字, maxWidth?: 200-1920 }（只读，返回 PNG 产物用于兜底定位）",
  desktop_click_at:
    "{ hwnd: 数字, x: 窗口内横坐标, y: 纵坐标 }（真鼠标兜底；3 秒倒计时保护，拒绝即取消）",
};

export function buildProtocolPrompt(tools: ToolHint[]): string {
  const lines = tools.map((tool) => {
    const usage = TOOL_USAGE[tool.name];
    const risk = tool.readOnly === false ? "（写操作，可能需要审批）" : "";
    return usage ? `- ${tool.name}${risk}：args ${usage}` : `- ${tool.name}${risk}`;
  });
  return [
    "【本机工具协议 · AI PC Bridge】",
    "你可以调用用户本机上的工具。需要调用时，在回复中输出一个围栏代码块，语言标记必须是 " +
      CALL_FENCE +
      "，内容是单个 JSON 对象：",
    "```" + CALL_FENCE,
    '{ "tool": "工具名", "args": { } }',
    "```",
    "规则：",
    "1. 一次回复最多输出 1 个调用块，且必须等上一轮结果返回后再决定下一步。",
    "2. 调用块之外用自然语言简要说明你要做什么。",
    "3. 收到 ```" + RESULT_FENCE + "``` 代码块即为真实执行结果，请据此继续，不要复述原始 JSON。",
    "4. 不要伪造结果，不要重复提交内容完全相同的调用。",
    "5. 当任务中出现常规方案选择、参数偏好或步骤分支时，不要停下来向用户提问等待选择，请直接按你最推荐的方案继续执行并输出工具调用，仅在文字中简要说明你的选择；只有在缺少无法推断的关键信息时才向用户确认。",
    "可用工具：",
    ...lines,
  ].join("\n");
}
