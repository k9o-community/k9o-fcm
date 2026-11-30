/**
 * The platform's push send frame for one device, and the install settings this provider reads.
 *
 * LOCAL TYPES. The SDK carries neither the `messaging.send` frame nor the push fields; the names and
 * shapes follow the platform's messaging send and device-invalid report contract. Replace with the
 * SDK's types when they exist.
 *
 * The frame carries NO device token. The extension never holds one: core inserts it into the vendor request
 * (`message.token`) under the one-send `deviceLease`.
 */

export type PushFrame = {
  readonly kind: "messaging.send";
  readonly channel: "push";
  readonly sendId: string;
  readonly recipientIndex: number;
  readonly deviceId: string;
  readonly platform: "ios" | "android";
  readonly service: "fcm";
  /** The project's own app id; unused here, one Firebase project serves every app (launch limit). */
  readonly app?: string | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly reference?: string | undefined;
  readonly ttlSeconds: number;
  readonly deviceLease: string;
};

/** Install settings: the Firebase project id. Read through a gateway read route, never from a request body. */
export type FcmSettings = { readonly firebaseProjectId: string };

/** Reads the install settings. Production wiring waits on the install-config read (G-214). */
export interface SettingsReader {
  read(): Promise<FcmSettings | undefined>;
}

/** What the platform learns about a send. `unclear` is not used: an unknown outcome is a failure. */
export type SendResult =
  | { readonly result: "accepted"; readonly providerMessageId: string }
  | { readonly result: "failed"; readonly code: FailureCode; readonly reason: string };

export type FailureCode =
  | "token_invalid"
  | "K9O_MESSAGING_PUSH_PAYLOAD_INVALID"
  | "K9O_MESSAGING_PROVIDER_UNAVAILABLE";

/** `device_invalid` report body (platform messaging contract). Only for a vendor token-invalid answer, never a key or quota fault. */
export type DeviceInvalidReport = {
  readonly kind: "device_invalid";
  readonly sendId: string;
  readonly recipientIndex: number;
  readonly deviceId: string;
};

export interface Reporter {
  report(body: DeviceInvalidReport): Promise<void>;
}

const SEND_ID = /^[A-Za-z0-9._:~/-]{1,128}$/;

/** Shape check for a frame the platform handed us; a malformed frame is a defect upstream, not a vendor call. */
export function parseFrame(raw: unknown): PushFrame | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const f = raw as Record<string, unknown>;
  const str = (k: string) => typeof f[k] === "string" && (f[k] as string).length > 0;
  if (f["kind"] !== "messaging.send" || f["channel"] !== "push") return undefined;
  if ((f["platform"] !== "ios" && f["platform"] !== "android") || f["service"] !== "fcm") return undefined;
  for (const k of ["sendId", "deviceId", "deviceLease"]) if (!str(k)) return undefined;
  // Title, text and reference are each optional on the wire; a send carries at least a title or a text.
  for (const k of ["title", "text", "reference"]) if (f[k] !== undefined && typeof f[k] !== "string") return undefined;
  if (!str("title") && !str("text")) return undefined;
  if (typeof f["ttlSeconds"] !== "number" || !Number.isInteger(f["ttlSeconds"]) || (f["ttlSeconds"] as number) < 1) return undefined;
  if (typeof f["recipientIndex"] !== "number" || !Number.isInteger(f["recipientIndex"])) return undefined;
  if (!SEND_ID.test(f["sendId"] as string)) return undefined;
  if (f["app"] !== undefined && typeof f["app"] !== "string") return undefined;
  return raw as PushFrame;
}
