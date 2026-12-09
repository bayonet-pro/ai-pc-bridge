export type BridgeErrorCode =
  | "INVALID_ARGUMENT"
  | "INVALID_PATH"
  | "PATH_NOT_ALLOWED"
  | "NOT_FOUND"
  | "NOT_A_FILE"
  | "NOT_A_DIRECTORY"
  | "BINARY_FILE"
  | "UNSUPPORTED_IMAGE_TYPE"
  | "IMAGE_TOO_LARGE"
  | "EMPTY_FILE"
  | "LIMIT_EXCEEDED"
  | "PARSE_ERROR"
  | "UNKNOWN_TOOL"
  | "IO_ERROR"
  | "ABORTED"
  | "PERMISSION_DENIED"
  | "TAKEN_OVER"
  | "TAB_NOT_MANAGED"
  | "BROWSER_WINDOW"
  | "SENSITIVE_PAGE"
  | "WEB_PAGE_ERROR"
  | "SIDECAR_UNAVAILABLE"
  | "EMERGENCY_STOP";

const BRIDGE_ERROR_CODES: ReadonlySet<string> = new Set<BridgeErrorCode>([
  "INVALID_ARGUMENT",
  "INVALID_PATH",
  "PATH_NOT_ALLOWED",
  "NOT_FOUND",
  "NOT_A_FILE",
  "NOT_A_DIRECTORY",
  "BINARY_FILE",
  "UNSUPPORTED_IMAGE_TYPE",
  "IMAGE_TOO_LARGE",
  "EMPTY_FILE",
  "LIMIT_EXCEEDED",
  "PARSE_ERROR",
  "UNKNOWN_TOOL",
  "IO_ERROR",
  "ABORTED",
  "PERMISSION_DENIED",
  "TAKEN_OVER",
  "TAB_NOT_MANAGED",
  "BROWSER_WINDOW",
  "SENSITIVE_PAGE",
  "WEB_PAGE_ERROR",
  "SIDECAR_UNAVAILABLE",
  "EMERGENCY_STOP",
]);

export function isBridgeErrorCode(value: unknown): value is BridgeErrorCode {
  return typeof value === "string" && BRIDGE_ERROR_CODES.has(value);
}

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}
