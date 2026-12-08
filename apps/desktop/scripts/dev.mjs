import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);

const server = await createServer({
  root: path.join(root, "src", "renderer"),
  configFile: path.join(root, "vite.config.ts"),
  server: { port: 5173, strictPort: false },
});
await server.listen();
const devServerUrl = server.resolvedUrls?.local[0] ?? "http://localhost:5173/";
console.log(`[desktop] Vite 开发服务器：${devServerUrl}`);

const electronPath = require("electron");
const child = spawn(electronPath, [root], {
  stdio: "inherit",
  env: { ...process.env, VITE_DEV_SERVER_URL: devServerUrl },
});

child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
