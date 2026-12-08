import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import {
  authorizeRequest,
  extractToken,
  isHostAllowed,
  isOriginAllowed,
  tokensMatch,
} from "./auth.js";

function fakeRequest(headers: Record<string, string>, url = "/state"): IncomingMessage {
  return { headers, url } as unknown as IncomingMessage;
}

describe("Origin / Host 白名单", () => {
  it("允许无 Origin 的本地客户端", () => {
    expect(isOriginAllowed(undefined)).toBe(true);
    expect(isOriginAllowed(null)).toBe(true);
    expect(isOriginAllowed("")).toBe(true);
  });

  it("允许本地回环与浏览器扩展来源", () => {
    expect(isOriginAllowed("http://127.0.0.1:5173")).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1")).toBe(true);
    expect(isOriginAllowed("http://localhost:3000")).toBe(true);
    expect(isOriginAllowed("chrome-extension://abcdefghijklmnopabcdefghijklmnop")).toBe(true);
  });

  it("拒绝任何外部网页来源", () => {
    expect(isOriginAllowed("https://evil.example")).toBe(false);
    expect(isOriginAllowed("http://evil.example")).toBe(false);
    expect(isOriginAllowed("https://127.0.0.1:8080")).toBe(false);
    expect(isOriginAllowed("null")).toBe(false);
    expect(isOriginAllowed("chrome-extension://")).toBe(false);
    expect(isOriginAllowed("https://localhost.evil.example")).toBe(false);
  });

  it("Host 仅允许回环地址（防 DNS 重绑定）", () => {
    expect(isHostAllowed("127.0.0.1:8787")).toBe(true);
    expect(isHostAllowed("localhost:8787")).toBe(true);
    expect(isHostAllowed(undefined)).toBe(true);
    expect(isHostAllowed("evil.example")).toBe(false);
    expect(isHostAllowed("192.168.1.10:8787")).toBe(false);
  });
});

describe("Token 提取与校验", () => {
  it("支持 Bearer 头、自定义头与查询参数", () => {
    expect(extractToken(fakeRequest({ authorization: "Bearer abc123" }))).toBe("abc123");
    expect(extractToken(fakeRequest({ "x-ai-pc-bridge-token": "abc123" }))).toBe("abc123");
    expect(extractToken(fakeRequest({}, "/state?token=abc123"))).toBe("abc123");
    expect(extractToken(fakeRequest({}))).toBeNull();
    expect(extractToken(fakeRequest({ authorization: "Basic abc" }))).toBeNull();
  });

  it("常量时间比较，错误 token 一律不通过", () => {
    const expected = "a".repeat(64);
    expect(tokensMatch(expected, expected)).toBe(true);
    expect(tokensMatch("b".repeat(64), expected)).toBe(false);
    expect(tokensMatch("short", expected)).toBe(false);
    expect(tokensMatch(undefined, expected)).toBe(false);
    expect(tokensMatch("", expected)).toBe(false);
  });
});

describe("authorizeRequest 双重校验", () => {
  const token = "f".repeat(64);

  it("外部来源即使带对 token 也返回 403", () => {
    const result = authorizeRequest(
      fakeRequest({ authorization: `Bearer ${token}`, origin: "https://evil.example" }),
      token,
    );
    expect(result).toEqual({ ok: false, status: 403, reason: "拒绝来源: https://evil.example" });
  });

  it("非法 Host 返回 403", () => {
    const result = authorizeRequest(
      fakeRequest({ authorization: `Bearer ${token}`, host: "evil.example" }),
      token,
    );
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it("缺少或错误 token 返回 401", () => {
    expect(authorizeRequest(fakeRequest({}), token)).toMatchObject({ ok: false, status: 401 });
    expect(
      authorizeRequest(fakeRequest({ authorization: "Bearer wrong" }), token),
    ).toMatchObject({ ok: false, status: 401 });
  });

  it("本地来源 + 正确 token 通过", () => {
    expect(
      authorizeRequest(
        fakeRequest({ authorization: `Bearer ${token}`, origin: "http://127.0.0.1:5173" }),
        token,
      ),
    ).toEqual({ ok: true });
    expect(
      authorizeRequest(
        fakeRequest({ authorization: `Bearer ${token}`, origin: "chrome-extension://abc" }),
        token,
      ),
    ).toEqual({ ok: true });
  });
});
