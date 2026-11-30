/**
 * fcm: send one notification to one device through Firebase Cloud Messaging.
 *
 * Deterministic broker, no inference. The title, text and reference are the caller's and are sent as given.
 * Nothing here writes a device token (there is none), a title, a text or a reference to a log, a table or an error.
 */

import { createHash } from "node:crypto";
import {
  parseFrame,
  type DeviceInvalidReport,
  type FailureCode,
  type PushFrame,
  type Reporter,
  type SendResult,
  type SettingsReader,
} from "./frame.ts";
import { FCM_ROLE, PROJECT_ID, fcmUrl, sentState, type AuthenticatedSender, type LeasedRequest, type SenderResponse } from "./outbound.ts";

export const MAX_ATTEMPTS = 3;
/** Google's ceiling for a notification or data message. */
export const MAX_PAYLOAD_BYTES = 4096;
/** The lease lives 120 s; never wait longer than this between attempts. */
export const MAX_RETRY_WAIT_MS = 10_000;

export type SendDeps = {
  sender: AuthenticatedSender;
  settings: SettingsReader;
  reporter: Reporter;
  sleep?: (ms: number) => Promise<void>;
};

const failed = (code: FailureCode, reason: string): SendResult => ({ result: "failed", code, reason });
const unavailable = (reason: string) => failed("K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason);

/** A tracing id derived from the send and device ids: Google does not dedupe, and this is not sent to Google. */
export function traceId(sendId: string, deviceId: string): string {
  return createHash("sha256").update(`${sendId}\n${deviceId}`).digest("hex").slice(0, 32);
}

/**
 * The v1 message without `token`: core inserts `message.token` under the lease. Android gets a TTL and HIGH priority;
 * iOS gets the `apns` block (expiration is an epoch second, so it is computed by the caller of this function).
 */
export function buildBody(frame: PushFrame, nowMs: number): string {
  const notification: Record<string, string> = {};
  if (frame.title !== undefined) notification["title"] = frame.title;
  if (frame.text !== undefined) notification["body"] = frame.text;
  const message: Record<string, unknown> = { notification };
  if (frame.reference !== undefined) message["data"] = { reference: frame.reference };
  if (frame.platform === "android") {
    message["android"] = { ttl: `${frame.ttlSeconds}s`, priority: "HIGH" };
  } else {
    message["apns"] = {
      headers: { "apns-expiration": String(Math.floor(nowMs / 1000) + frame.ttlSeconds), "apns-priority": "10" },
      payload: { aps: { sound: "default" } },
    };
  }
  return JSON.stringify({ message });
}

type GoogleError = { status: string; message: string; details: string };

/** A vendor code is relayed only when it is a plain code word; anything else becomes `http_<status>` at the call site. */
const VENDOR_CODE = /^[A-Z_a-z]{1,64}$/;
const bounded = (v: string): string => (VENDOR_CODE.test(v) ? v : "");

function errorOf(res: SenderResponse): GoogleError {
  try {
    const e = (JSON.parse(res.body) as { error?: { status?: unknown; message?: unknown; details?: unknown } }).error ?? {};
    const status = typeof e.status === "string" ? e.status : "";
    const message = typeof e.message === "string" ? e.message : "";
    // FCM puts the specific code (UNREGISTERED, SENDER_ID_MISMATCH) in details[].errorCode.
    let details = "";
    if (Array.isArray(e.details)) {
      for (const d of e.details as Array<Record<string, unknown>>) {
        if (typeof d?.["errorCode"] === "string") details = d["errorCode"] as string;
      }
    }
    return { status: bounded(status), message, details: bounded(details) };
  } catch {
    return { status: "", message: "", details: "" };
  }
}

function retryAfterMs(res: SenderResponse): number {
  const v = Number(res.headers["retry-after"]);
  return Number.isFinite(v) && v > 0 ? Math.min(v * 1000, MAX_RETRY_WAIT_MS) : 1000;
}

/** INVALID_ARGUMENT is a device fault only when Google names the token; any other field is a defect here. */
const namesToken = (e: GoogleError) => /registration token|\btoken\b/i.test(e.message) && !/\bmessage\.(?!token)/i.test(e.message);

export async function handleSend(raw: unknown, deps: SendDeps, now: () => number = Date.now): Promise<SendResult> {
  const frame = parseFrame(raw);
  if (frame === undefined) return unavailable("frame_malformed");

  const settings = await deps.settings.read();
  if (settings === undefined) return unavailable("settings_unavailable");
  if (!PROJECT_ID.test(settings.firebaseProjectId)) return unavailable("project_not_configured");

  const body = buildBody(frame, now());
  if (Buffer.byteLength(body, "utf8") > MAX_PAYLOAD_BYTES) {
    return failed("K9O_MESSAGING_PUSH_PAYLOAD_INVALID", "payload_too_large");
  }

  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const request: LeasedRequest = {
    method: "POST",
    url: fcmUrl(settings.firebaseProjectId),
    headers: { "content-type": "application/json" },
    body,
    deviceLease: frame.deviceLease,
  };

  let last = "no_attempt";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: SenderResponse;
    try {
      res = await deps.sender.send(FCM_ROLE, request);
    } catch (e) {
      // Retry a transport error only when core wrote no request bytes; anything else may have reached Google,
      // and Google does not dedupe, so a repeat could deliver twice.
      if (sentState(e) === false && attempt < MAX_ATTEMPTS) {
        last = "transport_unsent";
        await sleep(1000);
        continue;
      }
      return unavailable(sentState(e) === false ? "transport_unsent" : "send_unknown");
    }
    const s = res.status;
    if (s >= 200 && s < 300) {
      let name = "";
      try {
        const n = (JSON.parse(res.body) as { name?: unknown }).name;
        if (typeof n === "string") name = n;
      } catch {
        /* an unreadable 2xx body is still an accept */
      }
      return { result: "accepted", providerMessageId: name !== "" ? name : traceId(frame.sendId, frame.deviceId) };
    }
    // A 5xx leaves the outcome unknown: answer unavailable and never repeat. Only a 429 is retried.
    if (s >= 500) return unavailable(`http_${s}`);
    if (s === 429) {
      last = `http_${s}`;
      if (attempt < MAX_ATTEMPTS) {
        await sleep(retryAfterMs(res));
        continue;
      }
      return unavailable(last);
    }
    const err = errorOf(res);
    const code = err.details !== "" ? err.details : err.status;
    // SENDER_ID_MISMATCH is NOT a token fault: a service account from another Firebase project draws it for every device,
    // so it must never delete one.
    const tokenInvalid =
      s === 404 && code === "UNREGISTERED"
        ? true
        : s === 400 && code === "INVALID_ARGUMENT" && namesToken(err)
          ? true
          : false;
    if (tokenInvalid) {
      const report: DeviceInvalidReport = {
        kind: "device_invalid",
        sendId: frame.sendId,
        recipientIndex: frame.recipientIndex,
        deviceId: frame.deviceId,
      };
      // Best effort: core already removes the device on a vendor invalid-token receipt, so a failed or unwired report
      // must not change the result the platform gets.
      await deps.reporter.report(report).catch(() => undefined);
      return failed("token_invalid", code);
    }
    // 401 THIRD_PARTY_AUTH_ERROR, service-account 401/403, THIRD_PARTY_PERMISSION_DENIED and any other 4xx:
    // a defect here or in the install, never a device fault.
    return unavailable(code !== "" ? code : `http_${s}`);
  }
  return unavailable(last);
}
