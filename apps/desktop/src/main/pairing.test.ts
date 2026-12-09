import { afterEach, describe, expect, it } from "vitest";
import { closePairingWindow, openPairingWindow, PAIRING_PORT } from "./pairing.js";

const info = { port: 12345, token: "token-value" };

afterEach(() => {
  closePairingWindow();
});

describe("一键配对服务 Origin 策略", () => {
  it("不带 Origin 的请求可拿到配对信息（扩展实际行为）", async () => {
    const opened = await openPairingWindow(() => info);
    expect(opened.ok).toBe(true);
    const response = await fetch(`http://127.0.0.1:${PAIRING_PORT}/pair`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(info);
  });

  it("扩展 Origin 的请求可拿到配对信息并回显 CORS", async () => {
    const opened = await openPairingWindow(() => info);
    expect(opened.ok).toBe(true);
    const response = await fetch(`http://127.0.0.1:${PAIRING_PORT}/pair`, {
      headers: { Origin: "chrome-extension://abcdefghijklmnop" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "chrome-extension://abcdefghijklmnop",
    );
  });

  it("网页 Origin 的请求被拒绝", async () => {
    const opened = await openPairingWindow(() => info);
    expect(opened.ok).toBe(true);
    const response = await fetch(`http://127.0.0.1:${PAIRING_PORT}/pair`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
  });

  it("网关未就绪时返回 503", async () => {
    const opened = await openPairingWindow(() => null);
    expect(opened.ok).toBe(true);
    const response = await fetch(`http://127.0.0.1:${PAIRING_PORT}/pair`);
    expect(response.status).toBe(503);
  });
});
