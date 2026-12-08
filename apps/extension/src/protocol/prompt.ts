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
    "可用工具：",
    ...lines,
  ].join("\n");
}
