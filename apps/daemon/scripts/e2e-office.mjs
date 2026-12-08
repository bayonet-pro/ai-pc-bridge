import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { startGateway } from "../dist/index.js";

const failures = [];
let checks = 0;

function check(label, ok, detail = "") {
  checks += 1;
  if (ok) {
    console.log(`  ✓ ${label}`);
    return;
  }
  failures.push(label);
  console.log(`  ✗ ${label}${detail === "" ? "" : ` —— ${detail}`}`);
}

class GatewayPeer {
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message.type !== "response") {
        return;
      }
      const entry = this.pending.get(message.id);
      if (entry === undefined) {
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.ok === true) {
        entry.resolve(message.result);
      } else {
        const error = new Error(message.error?.message ?? "RPC 失败");
        error.code = message.error?.code;
        entry.reject(error);
      }
    });
  }

  request(method, params, timeoutMs = 120_000) {
    this.seq += 1;
    const id = `e2e-office-${this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, type: "request", method, params }));
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // 忽略
    }
  }
}

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-office-e2e-"));
const workDir = path.join(base, "invoices");
await mkdir(workDir, { recursive: true });

const FILE_COUNT = 12;
const ROWS_PER_FILE = 3;
let expectedTotal = 0;
for (let fileIndex = 0; fileIndex < FILE_COUNT; fileIndex += 1) {
  const rows = [];
  for (let rowIndex = 0; rowIndex < ROWS_PER_FILE; rowIndex += 1) {
    const amount = fileIndex * 100 + (rowIndex + 1) * 10;
    expectedTotal += amount;
    rows.push(`INV-${fileIndex + 1}-${rowIndex + 1},客户${fileIndex + 1},${amount.toFixed(2)}`);
  }
  await writeFile(
    path.join(workDir, `sales-${String(fileIndex + 1).padStart(2, "0")}.csv`),
    `发票号,客户,金额\n${rows.join("\n")}\n`,
    "utf8",
  );
}
expectedTotal = Math.round(expectedTotal * 100) / 100;
const expectedRows = FILE_COUNT * ROWS_PER_FILE;

const runtimeFile = path.join(base, "runtime.json");
const gateway = await startGateway({
  whitelist: [workDir],
  port: 0,
  mode: "assist",
  snapshotDir: path.join(base, "snapshots"),
  auditDir: path.join(base, "audit"),
  runtimeFile,
  deniedPaths: [],
});

const compactXlsx = path.join(workDir, "report-compact.xlsx");
const fullXlsx = path.join(workDir, "report-full.xlsx");
const steps = (outputPath) => [
  {
    id: "scan",
    tool: "fs_list_dir",
    args: { path: workDir, depth: 1, extensions: [".csv"], maxEntries: 100 },
    saveAs: "scan",
  },
  {
    id: "report",
    tool: "csv_aggregate",
    args: { files: "{{scan.data.entries}}", valueColumn: "金额", delimiter: "," },
    saveAs: "report",
  },
  {
    id: "excel",
    tool: "office_write_excel",
    args: {
      path: outputPath,
      sheetName: "汇总",
      headers: "{{report.data.headers}}",
      rows: "{{report.data.rows}}",
    },
  },
];

let peer = null;

try {
  const socket = new WebSocket(`ws://127.0.0.1:${gateway.port}/?token=${gateway.token}`);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  peer = new GatewayPeer(socket);
  socket.send(JSON.stringify({ type: "hello", role: "desktop", name: "e2e-office" }));
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3_000);
    socket.on("message", (raw) => {
      try {
        if (JSON.parse(String(raw)).type === "welcome") {
          clearTimeout(timer);
          resolve();
        }
      } catch {
        // 忽略
      }
    });
  });

  console.log("[1] 网页 AI 触发串联：读取 12 份销售表 → 汇总 → 生成 Excel（compact 默认省流）");
  const compact = await peer.request("chain.run", { steps: steps(compactXlsx), compact: true });
  check("compact 串联执行成功", compact.ok === true, compact.summary);
  check("compact 标记生效", compact.compact === true);
  const compactSteps = Array.isArray(compact.steps) ? compact.steps : [];
  check(
    "compact 步骤不携带完整 data",
    compactSteps.every((step) => step.data === undefined),
  );
  const compactSize = JSON.stringify(compact).length;
  check("compact 响应足够省流（< 6KB）", compactSize < 6_000, `${compactSize} 字节`);
  check(
    "compact 摘要包含准确合计",
    compactSteps.some(
      (step) => step.tool === "csv_aggregate" && step.summary.includes(String(expectedTotal)),
    ),
    compactSteps.map((step) => step.summary).join(" | "),
  );
  const compactStats = await stat(compactXlsx).catch(() => null);
  check("compact 运行仍产出 Excel 文件", (compactStats?.size ?? 0) > 0);

  console.log("[2] 校验数据准确性（compact=false 返回 data + 读取 Excel）");
  const full = await peer.request("chain.run", { steps: steps(fullXlsx), compact: false });
  check("完整串联执行成功", full.ok === true, full.summary);
  const reportStep = (full.steps ?? []).find((step) => step.tool === "csv_aggregate");
  check("汇总覆盖 12 个文件 / 36 行", reportStep?.data?.files?.length === 12 && reportStep?.data?.totalRows === expectedRows, JSON.stringify({ files: reportStep?.data?.files?.length, rows: reportStep?.data?.totalRows }));
  check(
    "合计金额精确匹配",
    reportStep?.data?.grandTotal === expectedTotal,
    `期望 ${expectedTotal}，实际 ${reportStep?.data?.grandTotal}`,
  );

  const readBack = await peer.request("tool.call", {
    tool: "office_read_excel",
    args: { path: fullXlsx, sheet: "汇总", headerRow: true },
  });
  const excel = readBack.result;
  const rows = excel?.data?.rows ?? [];
  check("Excel 回读 13 行（12 明细 + 合计）", rows.length === 13, `${rows.length} 行`);
  const totalRow = rows[rows.length - 1] ?? {};
  check(
    "Excel 合计行数值正确",
    Number(totalRow["数据行"]) === expectedRows && Number(totalRow["合计"]) === expectedTotal,
    JSON.stringify(totalRow),
  );
  const bytes = (await readFile(fullXlsx)).byteLength;
  check("Excel 文件字节数有效", bytes > 2_000, `${bytes} 字节`);
} catch (error) {
  failures.push(`E2E 异常：${error instanceof Error ? error.message : String(error)}`);
  console.error(error);
} finally {
  peer?.close();
  await gateway.stop().catch(() => {});
  await rm(base, { recursive: true, force: true }).catch(() => {});
  console.log("");
  console.log(`=== e2e-office 结果：${Math.max(0, checks - failures.length)}/${checks} 通过 ===`);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.log(` - ${failure}`);
    }
    process.exit(1);
  }
  process.exit(0);
}
