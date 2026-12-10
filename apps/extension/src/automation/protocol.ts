export const AUTOMATION_MESSAGE = "pc-bridge:automation";
export const AUTOMATION_EVENT = "pc-bridge:automation-event";

export type AutomationAction =
  | "ping"
  | "inspect"
  | "snapshot"
  | "click"
  | "click_at"
  | "fill"
  | "select"
  | "scroll"
  | "upload"
  | "resume";

export interface AutomationRequest {
  type: typeof AUTOMATION_MESSAGE;
  action: AutomationAction;
  payload?: Record<string, unknown>;
}

export interface AutomationError {
  code: string;
  message: string;
}

export type AutomationResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: AutomationError };

export type AutomationEventName = "takeover" | "abort" | "pause" | "resume";

export interface AutomationEvent {
  type: typeof AUTOMATION_EVENT;
  event: AutomationEventName;
  url?: string;
}

export interface AutomationFilePayload {
  name: string;
  mimeType: string;
  size: number;
  base64: string;
}

export const TAKEOVER_TTL_MS = 60_000;
