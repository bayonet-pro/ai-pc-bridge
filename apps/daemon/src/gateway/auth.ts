import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export type ClientRole = "desktop" | "extension";

export interface AuthFailure {
  ok: false;
  status: 401 | 403;
  reason: string;
}

export interface AuthSuccess {
  ok: true;
}

export type AuthResult = AuthSuccess | AuthFailure;

const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-z0-9._-]+$/i;
const LOCAL_HOST_HEADER = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;

export function isOriginAllowed(origin: string | undefined | null): boolean {
  if (origin === undefined || origin === null || origin === "") {
    return true;
  }
  return LOCAL_ORIGIN.test(origin) || EXTENSION_ORIGIN.test(origin);
}

export function isHostAllowed(host: string | undefined | null): boolean {
  if (host === undefined || host === null || host === "") {
    return true;
  }
  return LOCAL_HOST_HEADER.test(host);
}

export function extractToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const custom = req.headers["x-ai-pc-bridge-token"];
  if (typeof custom === "string" && custom.trim() !== "") {
    return custom.trim();
  }
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const queryToken = url.searchParams.get("token");
    return queryToken && queryToken.trim() !== "" ? queryToken.trim() : null;
  } catch {
    return null;
  }
}

export function tokensMatch(provided: string | null | undefined, expected: string): boolean {
  if (typeof provided !== "string" || provided === "") {
    return false;
  }
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function authorizeRequest(
  req: IncomingMessage,
  expectedToken: string,
): AuthResult {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!isOriginAllowed(origin)) {
    return { ok: false, status: 403, reason: `拒绝来源: ${origin}` };
  }
  const host = typeof req.headers.host === "string" ? req.headers.host : undefined;
  if (!isHostAllowed(host)) {
    return { ok: false, status: 403, reason: `拒绝 Host: ${host}` };
  }
  if (!tokensMatch(extractToken(req), expectedToken)) {
    return { ok: false, status: 401, reason: "缺少或无效的访问令牌" };
  }
  return { ok: true };
}
