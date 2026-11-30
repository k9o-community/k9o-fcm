/**
 * The one outbound call: `authenticated_send` to Firebase Cloud Messaging through core.
 *
 * Core holds the service account, signs the assertion, exchanges it for an access token with the
 * `firebase.messaging` scope and attaches it, and inserts the device token as `message.token` under the lease.
 * This file sets NO `authorization` header and never sees a key, an access token or a device token.
 */

/** Credential role the install binds (manifest `requires[].role`). */
export const FCM_ROLE = "fcm-service-account";
export const FCM_ROLES = [FCM_ROLE] as const;

/** Firebase project ids: 6 to 30 characters, lowercase letters, digits and hyphens. Checked before it enters a path. */
export const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export const fcmUrl = (projectId: string): string => `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

export type LeasedRequest = {
  method: "POST";
  url: string;
  headers: Record<string, string>;
  body: string;
  /** Local field: the SDK's send request has no lease yet. */
  deviceLease: string;
};

export type SenderResponse = { status: number; headers: Record<string, string>; body: string };

/** Mirrors `authenticated_send(role, request)`. A transport failure throws a platform error carrying `context.sent`. */
export interface AuthenticatedSender {
  send(role: string, request: LeasedRequest): Promise<SenderResponse>;
}

export interface CredentialsClient {
  send(role: string, request: LeasedRequest): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>;
}

export function credentialsSender(credentials: CredentialsClient): AuthenticatedSender {
  return {
    async send(role, request) {
      const res = await credentials.send(role, request);
      return { status: res.status, headers: res.headers, body: new TextDecoder().decode(res.body) };
    },
  };
}

export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new Error("no authenticated sender is wired; no request was made");
  },
};

/** What a thrown transport failure says about whether core wrote any request bytes. */
export function sentState(e: unknown): false | "unknown" {
  if (e instanceof Error && (e as { code?: unknown }).code === "K9O_UPSTREAM_UNAVAILABLE") {
    const ctx = (e as { context?: Record<string, unknown> }).context;
    if (ctx !== undefined && ctx["sent"] === false) return false;
  }
  return "unknown";
}
