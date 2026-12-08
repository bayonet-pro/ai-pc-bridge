export type BridgeErrorCode =
  | "INVALID_ARGUMENT"
  | "INVALID_PATH"
  | "PATH_NOT_ALLOWED"
  | "NOT_FOUND"
  | "NOT_A_FILE"
  | "NOT_A_DIRECTORY"
  | "BINARY_FILE"
  | "LIMIT_EXCEEDED"
  | "PARSE_ERROR"
  | "UNKNOWN_TOOL"
  | "IO_ERROR"
  | "ABORTED"
  | "PERMISSION_DENIED"
  | "TAKEN_OVER"
  | "EMERGENCY_STOP";

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}
