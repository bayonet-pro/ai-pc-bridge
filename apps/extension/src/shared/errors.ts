export class WebFault extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WebFault";
    this.code = code;
  }
}

export function isWebFault(value: unknown): value is WebFault {
  return value instanceof WebFault;
}
