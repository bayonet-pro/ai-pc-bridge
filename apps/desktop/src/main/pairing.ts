import { createServer } from "node:http";
import type { Server } from "node:http";
import type { Locale } from "../shared/locale.js";

export const PAIRING_PORT = 39217;
export const PAIRING_WINDOW_MS = 60_000;

const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-z0-9._-]+$/i;

export interface PairingInfo {
  port: number;
  token: string;
}

export type PairingResult =
  | { ok: true; expiresAt: number }
  | { ok: false; message: string };

let server: Server | null = null;
let timer: NodeJS.Timeout | null = null;

function closeServer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (server !== null) {
    server.close();
    server = null;
  }
}

export function closePairingWindow(): void {
  closeServer();
}

export async function openPairingWindow(
  getInfo: () => PairingInfo | null,
  locale: Locale = "zh",
): Promise<PairingResult> {
  closeServer();
  const instance = createServer((req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    // 实测 Chrome 扩展页面发起 fetch 时不带 Origin（sec-fetch-site: none），而恶意网页的跨域请求必带 Origin；
    // 因此只拒绝带了非扩展 Origin 的请求，既保证一键配对可用，也挡住网页侧偷取 Token
    if (origin !== undefined && !EXTENSION_ORIGIN.test(origin)) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "仅允许浏览器扩展访问" }));
      return;
    }
    if (origin !== undefined) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "content-type",
        "Access-Control-Allow-Private-Network": "true",
      });
      res.end();
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }
    const info = getInfo();
    if (info === null) {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "本地网关尚未启动" }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(info));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        instance.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        instance.off("error", onError);
        resolve();
      };
      instance.once("error", onError);
      instance.once("listening", onListening);
      instance.listen(PAIRING_PORT, "127.0.0.1");
    });
  } catch (error) {
    instance.close();
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message:
        locale === "en"
          ? `Pairing port ${PAIRING_PORT} is unavailable: ${reason}`
          : `配对端口 ${PAIRING_PORT} 不可用：${reason}`,
    };
  }
  server = instance;
  const expiresAt = Date.now() + PAIRING_WINDOW_MS;
  timer = setTimeout(closeServer, PAIRING_WINDOW_MS);
  timer.unref();
  return { ok: true, expiresAt };
}
