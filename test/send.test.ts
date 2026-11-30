import { describe, expect, test } from "bun:test";
import { handleSend, MAX_ATTEMPTS, type SendDeps } from "../src/send.ts";
import { FCM_ROLE, type AuthenticatedSender, type LeasedRequest, type SenderResponse } from "../src/outbound.ts";
import type { DeviceInvalidReport, PushFrame } from "../src/frame.ts";

const NOW = 1_700_000_000_000;
const frame = (over: Partial<PushFrame> = {}): PushFrame => ({
  kind: "messaging.send", channel: "push", sendId: "snd_1", recipientIndex: 0, deviceId: "dvc_1", platform: "android",
  service: "fcm", title: "Hello", text: "World", reference: "ref-1", ttlSeconds: 14400, deviceLease: "lease-opaque", ...over,
});
const err = (status: string, errorCode?: string, message = "m") =>
  JSON.stringify({ error: { status, message, ...(errorCode ? { details: [{ "@type": "t", errorCode }] } : {}) } });
const res = (status: number, body = "", headers: Record<string, string> = {}): SenderResponse => ({ status, headers, body });

function harness(script: (SenderResponse | Error)[], projectId = "my-project-1") {
  const calls: { role: string; req: LeasedRequest }[] = [];
  const reports: DeviceInvalidReport[] = [];
  const sleeps: number[] = [];
  let i = 0;
  const sender: AuthenticatedSender = {
    async send(role, req) {
      calls.push({ role, req });
      const next = script[Math.min(i++, script.length - 1)]!;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const deps: SendDeps = {
    sender,
    settings: { async read() { return { firebaseProjectId: projectId }; } },
    reporter: { async report(b) { reports.push(b); } },
    sleep: async (ms) => { sleeps.push(ms); },
  };
  return { deps, calls, reports, sleeps };
}
const send = (f: PushFrame, d: SendDeps) => handleSend(f, d, () => NOW);
const upstream = (sent: false | "unknown" | undefined) => {
  const e = new Error("upstream") as Error & { code: string; context?: Record<string, unknown> };
  e.code = "K9O_UPSTREAM_UNAVAILABLE";
  if (sent !== undefined) e.context = { sent, reason: "connection_failed" };
  return e;
};

describe("the request", () => {
  test("project path, lease, no Authorization, no token, android body", async () => {
    const h = harness([res(200, JSON.stringify({ name: "projects/p/messages/1" }))]);
    const out = await send(frame(), h.deps);
    expect(out).toEqual({ result: "accepted", providerMessageId: "projects/p/messages/1" });
    const { role, req } = h.calls[0]!;
    expect(role).toBe(FCM_ROLE);
    expect(req.url).toBe("https://fcm.googleapis.com/v1/projects/my-project-1/messages:send");
    expect(req.deviceLease).toBe("lease-opaque");
    expect(Object.keys(req.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    expect(JSON.parse(req.body)).toEqual({
      message: {
        notification: { title: "Hello", body: "World" },
        data: { reference: "ref-1" },
        android: { ttl: "14400s", priority: "HIGH" },
      },
    });
    expect(JSON.stringify(req)).not.toMatch(/token/i);
  });
  test("an ios device gets the apns block with expiration and priority 10", async () => {
    const h = harness([res(200, "{}")]);
    await send(frame({ platform: "ios" }), h.deps);
    const msg = JSON.parse(h.calls[0]!.req.body).message;
    expect(msg.android).toBeUndefined();
    expect(msg.apns.headers).toEqual({ "apns-expiration": String(1_700_000_000 + 14400), "apns-priority": "10" });
    expect(msg.apns.payload.aps.sound).toBe("default");
  });
  test("the caller's text is sent as given", async () => {
    const h = harness([res(200, "{}")]);
    await send(frame({ title: "<b>Hi</b>", text: "a \"quoted\" line\nand more" }), h.deps);
    expect(JSON.parse(h.calls[0]!.req.body).message.notification).toEqual({ title: "<b>Hi</b>", body: "a \"quoted\" line\nand more" });
  });
  test("an over-size payload is refused with no request", async () => {
    const h = harness([res(200)]);
    expect(await send(frame({ text: "x".repeat(5000) }), h.deps)).toEqual({ result: "failed", code: "K9O_MESSAGING_PUSH_PAYLOAD_INVALID", reason: "payload_too_large" });
    expect(h.calls.length).toBe(0);
  });
  test("a malformed frame, unreadable settings or a bad project id makes no request", async () => {
    const h = harness([res(200)]);
    expect((await handleSend({ kind: "x" }, h.deps)).result).toBe("failed");
    const noSettings = { ...h.deps, settings: { async read() { return undefined; } } };
    expect(await send(frame(), noSettings)).toMatchObject({ result: "failed", reason: "settings_unavailable" });
    const bad = harness([res(200)], "../evil/x");
    expect(await send(frame(), bad.deps)).toMatchObject({ result: "failed", reason: "project_not_configured" });
    expect(h.calls.length + bad.calls.length).toBe(0);
  });
});

describe("answers", () => {
  test("404 UNREGISTERED: token_invalid and a device_invalid report", async () => {
    const h = harness([res(404, err("NOT_FOUND", "UNREGISTERED"))]);
    expect(await send(frame(), h.deps)).toEqual({ result: "failed", code: "token_invalid", reason: "UNREGISTERED" });
    expect(h.reports).toEqual([{ kind: "device_invalid", sendId: "snd_1", recipientIndex: 0, deviceId: "dvc_1" }]);
  });
  test("400 INVALID_ARGUMENT naming the token is a device fault; on another field it is a provider fault", async () => {
    const a = harness([res(400, err("INVALID_ARGUMENT", "INVALID_ARGUMENT", "The registration token is not a valid FCM registration token"))]);
    expect(await send(frame(), a.deps)).toMatchObject({ code: "token_invalid" });
    expect(a.reports.length).toBe(1);
    const b = harness([res(400, err("INVALID_ARGUMENT", "INVALID_ARGUMENT", "Invalid value at 'message.android.ttl'"))]);
    expect(await send(frame(), b.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE" });
    expect(b.reports.length).toBe(0);
  });
  test.each(["X".repeat(65), "BAD\nCODE", "bad code"])("an unbounded vendor code %j is not relayed", async (code) => {
    const h = harness([res(403, err("PERMISSION_DENIED", code))]);
    expect(await send(frame(), h.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "PERMISSION_DENIED" });
    const h2 = harness([res(403, err(code))]);
    expect(await send(frame(), h2.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "http_403" });
    expect(h.reports.length + h2.reports.length).toBe(0);
  });
  test("403 SENDER_ID_MISMATCH is a setup fault: provider unavailable, no report", async () => {
    const h = harness([res(403, err("PERMISSION_DENIED", "SENDER_ID_MISMATCH"))]);
    expect(await send(frame(), h.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "SENDER_ID_MISMATCH" });
    expect(h.reports.length).toBe(0);
  });
  test("key, account and permission faults are provider faults and delete nothing", async () => {
    for (const r of [res(401, err("UNAUTHENTICATED", "THIRD_PARTY_AUTH_ERROR")), res(401, err("UNAUTHENTICATED")), res(403, err("PERMISSION_DENIED")), res(403, err("PERMISSION_DENIED", "THIRD_PARTY_PERMISSION_DENIED"))]) {
      const h = harness([r]);
      expect(await send(frame(), h.deps)).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE" });
      expect(h.reports.length).toBe(0);
      expect(h.calls.length).toBe(1);
    }
  });
  test("429 then 200: retried once, retry-after honoured", async () => {
    const h = harness([res(429, err("RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED"), { "retry-after": "3" }), res(200, "{}")]);
    expect((await send(frame(), h.deps)).result).toBe("accepted");
    expect(h.calls.length).toBe(2);
    expect(h.sleeps).toEqual([3000]);
  });
  test("a 5xx is not retried: one call, answered unavailable", async () => {
    const h = harness([res(503, err("UNAVAILABLE", "UNAVAILABLE")), res(200, "{}")]);
    expect(await send(frame(), h.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "http_503" });
    expect(h.calls.length).toBe(1);
  });
  test("a 429 that never clears stops at three attempts", async () => {
    const h = harness([res(429, err("RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED"))]);
    expect(await send(frame(), h.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "http_429" });
    expect(h.calls.length).toBe(MAX_ATTEMPTS);
  });
  test("a 4xx other than 429 is not retried", async () => {
    const h = harness([res(400, err("INVALID_ARGUMENT"))]);
    await send(frame(), h.deps);
    expect(h.calls.length).toBe(1);
  });
});

describe("transport errors", () => {
  test("sent:false is retried", async () => {
    const h = harness([upstream(false), res(200, "{}")]);
    expect((await send(frame(), h.deps)).result).toBe("accepted");
    expect(h.calls.length).toBe(2);
  });
  test("sent:unknown, or no context, is a failed send with no retry", async () => {
    for (const e of [upstream("unknown"), upstream(undefined), new Error("boom")]) {
      const h = harness([e]);
      expect(await send(frame(), h.deps)).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "send_unknown" });
      expect(h.calls.length).toBe(1);
    }
  });
  test("sent:false on every attempt stops at three", async () => {
    const h = harness([upstream(false)]);
    expect(await send(frame(), h.deps)).toMatchObject({ reason: "transport_unsent" });
    expect(h.calls.length).toBe(MAX_ATTEMPTS);
  });
});

describe("what leaves", () => {
  test("no result or report carries the lease or any title or text", async () => {
    const h = harness([res(404, err("NOT_FOUND", "UNREGISTERED"))]);
    const out = await send(frame({ title: "SECRET-TITLE", text: "SECRET-TEXT", reference: "SECRET-REF" }), h.deps);
    const blob = JSON.stringify([out, h.reports]);
    for (const s of ["lease-opaque", "SECRET-TITLE", "SECRET-TEXT", "SECRET-REF"]) expect(blob).not.toContain(s);
  });
});

describe("the report is best effort", () => {
  test("a throwing reporter still returns token_invalid", async () => {
    const h = harness([res(404, err("NOT_FOUND", "UNREGISTERED"))]);
    const deps = { ...h.deps, reporter: { async report() { throw new Error("no report call wired"); } } };
    expect(await send(frame(), deps)).toMatchObject({ result: "failed", code: "token_invalid" });
  });
});

describe("the wire shapes the platform reads", () => {
  test("the answer carries `result`, which providers.ts parseProviderAnswer reads; `status` would be read as unclear", async () => {
    const h = harness([res(200, JSON.stringify({ name: "projects/p/messages/1" }))]);
    const ok = JSON.parse(JSON.stringify(await send(frame(), h.deps)));
    expect(ok).toEqual({ result: "accepted", providerMessageId: "projects/p/messages/1" });
    expect(ok.status).toBeUndefined();
    const h2 = harness([res(404, err("NOT_FOUND", "UNREGISTERED"))]);
    const bad = JSON.parse(JSON.stringify(await send(frame(), h2.deps)));
    expect(bad.result).toBe("failed");
    expect(bad.code).toMatch(/^[A-Za-z0-9_.:-]{1,64}$/);
  });
  test("a frame with a title only, a text only, or no reference is valid", async () => {
    for (const over of [{ text: undefined }, { title: undefined }, { reference: undefined }] as Partial<PushFrame>[]) {
      const h = harness([res(200, "{}")]);
      expect((await send({ ...frame(), ...over } as PushFrame, h.deps)).result).toBe("accepted");
      const msg = JSON.parse(h.calls[0]!.req.body).message;
      if ("reference" in over) expect(msg.data).toBeUndefined();
      if ("text" in over) expect(msg.notification.body).toBeUndefined();
      if ("title" in over) expect(msg.notification.title).toBeUndefined();
    }
    const h = harness([res(200)]);
    expect((await send({ ...frame(), title: undefined, text: undefined } as PushFrame, h.deps)).result).toBe("failed");
    expect(h.calls).toHaveLength(0);
  });
});
