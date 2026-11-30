// Shows the v1 message the extension builds for an Android frame and for an iOS frame, and its size against the 4096-byte limit.
import { buildBody, MAX_PAYLOAD_BYTES, type PushFrame } from "../../../src/main.ts";

const android: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "android",
  service: "fcm",
  title: "Order shipped",
  text: "Your order is on its way.",
  reference: "order-1042",
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>",
};
const ios: PushFrame = { ...android, platform: "ios" };

// Android: notification, data.reference, and android { ttl: "3600s", priority: "HIGH" }.
const androidBody = buildBody(android, Date.now());
// iOS: notification, data.reference, and an apns block with apns-expiration, apns-priority 10 and sound default.
const iosBody = buildBody(ios, Date.now());

console.log(androidBody);
console.log(iosBody);
console.log(Buffer.byteLength(androidBody, "utf8"), "of", MAX_PAYLOAD_BYTES, "bytes");

export {};
