import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const mockDir = path.resolve(scriptsDir, "../mock");

export async function startMockServer({ dir, port = 0 }) {
  const htmlTemplate = await readFile(path.join(mockDir, "index.html"), "utf8");
  const script = await readFile(path.join(mockDir, "mock-ai.js"), "utf8");
  const businessHtml = await readFile(path.join(mockDir, "business.html"), "utf8");
  const sensitiveHtml = await readFile(path.join(mockDir, "sensitive.html"), "utf8");
  const html = htmlTemplate.replace("__MOCK_WORKDIR_JSON__", JSON.stringify(dir));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/mock-ai.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(script);
      return;
    }
    if (url.pathname === "/business.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(businessHtml);
      return;
    }
    if (url.pathname === "/sensitive.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(sensitiveHtml);
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
      return;
    }
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, dir }));
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : 0;
  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}/`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function parseArgs(argv) {
  const options = { dir: process.cwd(), port: 7788 };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === "--dir" && argv[index + 1] !== undefined) {
      options.dir = path.resolve(argv[index + 1]);
      index += 1;
    } else if (item === "--port" && argv[index + 1] !== undefined) {
      options.port = Number(argv[index + 1]);
      index += 1;
    }
  }
  return options;
}

const cliEntry = process.argv[1];
if (cliEntry !== undefined && pathToFileURL(path.resolve(cliEntry)).href === import.meta.url) {
  const options = parseArgs(process.argv.slice(2));
  const instance = await startMockServer(options);
  process.stdout.write(`[mock-ai] ${instance.url}（授权目录 ${options.dir}）\n`);
  process.stdout.write("[mock-ai] 在扩展弹窗中填入 daemon 端口与 Token，然后打开上述地址即可验收\n");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      void instance.close().finally(() => process.exit(0));
    });
  }
}
