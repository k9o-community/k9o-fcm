// Runs handleSend against an in-memory sender, so you can see accepted and token_invalid without calling Google.
import { handleSend, type AuthenticatedSender, type PushFrame, type SendDeps } from "../../../src/main.ts";

const frame: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "android",
  service: "fcm",
  title: "Order shipped",
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>",
};

// A stand-in for the platform's authenticated send. It answers with the status and body you give it.
const senderAnswering = (status: number, body: string): AuthenticatedSender => ({
  async send(role, request) {
    console.log("role:", role, "| url:", request.url);
    return { status, headers: {}, body };
  },
});

const depsFor = (sender: AuthenticatedSender): SendDeps => ({
  sender,
  settings: { read: async () => ({ firebaseProjectId: "my-app-12345" }) },
  reporter: { report: async (r) => console.log("report:", r.kind, r.deviceId) },
});

console.log(await handleSend(frame, depsFor(senderAnswering(200, JSON.stringify({ name: "projects/my-app-12345/messages/<message-id>" })))));
// { result: "accepted", providerMessageId: "projects/my-app-12345/messages/<message-id>" }

const unregistered = { error: { status: "NOT_FOUND", message: "Requested entity was not found.", details: [{ errorCode: "UNREGISTERED" }] } };
console.log(await handleSend(frame, depsFor(senderAnswering(404, JSON.stringify(unregistered)))));
// { result: "failed", code: "token_invalid", reason: "UNREGISTERED" }

export {};
