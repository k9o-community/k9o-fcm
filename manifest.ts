/**
 * k9o-fcm: fcm, Firebase Cloud Messaging.
 *
 * A messaging provider behind `k9o.messaging.send` for the `push` channel, serving Android devices, and iOS
 * devices that register an FCM token, through Firebase Cloud Messaging with the installer's own service account. The platform hands this function one frame per
 * device; the function makes one `authenticated_send` to Google and reports `accepted` or `failed`.
 *
 * Credential custody: this package holds no vendor credential and no device token. `requires` names the service
 * account role; core holds the account, signs the assertion, exchanges it for an access token and attaches it, and
 * inserts the device token as `message.token` under the frame's one-send lease. The request carries no Authorization header.
 *
 * LOCAL TYPE EXTENSIONS (drop when the SDK carries them): `messaging_provider` and the `gcp_sa_jwt_bearer`
 * shape with `fcm` issuer. The gateway validator refuses
 * these fields until they exist; everything else in the manifest passes.
 *
 * Not implemented: the report call for `device_invalid` (`k9o.messaging.report`, no SDK helper exists),
 * the status page, and core's push routes. The install settings are read from the install's own config route per dispatch.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const FCM_FUNCTION = "send";
// The `firebase_project_id` install setting is declared in `install_config` below. Each dispatch reads it
// (src/send-wiring.ts `configSettingsReader`), an unreadable or unreviewed setting refuses the send `settings_unavailable`.
const FCM_HOSTS = ["fcm.googleapis.com"] as const;

type PushRequires = {
  readonly role: string;
  readonly shape: "gcp_sa_jwt_bearer";
  readonly issuer: "fcm";
  readonly destination_hosts: readonly string[];
};
type MessagingProvider = {
  readonly channels: readonly ["push"];
  readonly platforms: readonly ["ios", "android"];
  readonly push_service: "fcm";
  readonly send_function: string;
};
type FcmManifest = Omit<Manifest, "requires"> & {
  readonly requires: readonly PushRequires[];
  readonly messaging_provider: MessagingProvider;
};

const role = (name: string): PushRequires => ({ role: name, shape: "gcp_sa_jwt_bearer", issuer: "fcm", destination_hosts: FCM_HOSTS });

export const manifest: FcmManifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "fcm",
  name: "Firebase Cloud Messaging",
  version: "0.1.9",

  publisher: { name: "Kilimanjaro", url: "https://kilimanjaro.dev" },

  description:
    "Send push notifications to Android and iOS devices through Firebase Cloud Messaging with your own Firebase service account. The notification says what your project says.",

  messaging_provider: {
    channels: ["push"],
    platforms: ["ios", "android"],
    push_service: "fcm",
    send_function: FCM_FUNCTION,
  },

  permissions: [
    // The one outbound call per device: core attaches the access token and inserts the device token.
    { domain: "egress", action: "authenticated_send", qualifier: ["fcm-service-account"] },
  ],

  requires: [role("fcm-service-account")],

  install_config: [
    {
      key: "firebase_project_id",
      label: "Firebase project id",
      description: "The id of the Firebase project your service account belongs to, for example my-app-12345. All your apps send through this project.",
      type: "string",
      default: "",
      max_length: 30,
      pattern: "^((?!xn--)(?=[a-z0-9]*[-0-9])[a-z][a-z0-9-]{4,28}[a-z0-9])?$",
    },
  ],

  surfaces: {
    console: null,
    runtime_api: null,
    background_logic: {
      functions: [
        {
          name: FCM_FUNCTION,
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "fcm send function: one authenticated send to Google per device frame.",
        },
      ],
    },
  },

  attribution: { built_by: "Kilimanjaro", function_category: "notification-messaging" },

  listing: {
    documentation_url: "https://github.com/k9o-community/k9o-fcm/docs/",
    tagline: "Push to Android and iOS through Firebase",
    description: `Sends push notifications from your project to the Android and iOS devices of your end users through Firebase Cloud Messaging. You add your own Firebase service account and the id of your Firebase project. The platform holds the service account and signs for Google, so this extension never sees it.

You decide what a notification says. The title and text you write are sent to Google as given, and Google delivers them to the device. The send result tells you whether Google accepted the notification. Google does not report delivery to this extension, so there is no delivered or read status. For iOS devices, add your Apple key to your Firebase project.

A device is removed when Google says its token is no longer valid, so a user who turns notifications off or removes the app drops out on its own.`,
    categories_secondary: ["messaging", "push", "android", "notifications"],
    keywords: ["fcm", "firebase", "push", "android", "ios", "notifications", "messaging"],
  },
} as unknown as FcmManifest;
