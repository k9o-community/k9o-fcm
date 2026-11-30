/** fcm: package entry point (exports only). The function the platform runs is `src/background.ts`. */
export { handleSend, buildBody, traceId, MAX_ATTEMPTS, MAX_PAYLOAD_BYTES, type SendDeps } from "./send.ts";
export { FCM_ROLE, FCM_ROLES, fcmUrl, credentialsSender, refusingSender, type AuthenticatedSender } from "./outbound.ts";
export { parseFrame, type PushFrame, type SendResult, type SettingsReader, type Reporter } from "./frame.ts";
