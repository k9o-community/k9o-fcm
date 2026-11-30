# Firebase Cloud Messaging

The Firebase Cloud Messaging extension (slug `fcm`) is a messaging provider for the `push` channel. When your project sends a push notification to an Android device, or to an iOS device that registered an FCM token, the platform hands this extension one frame per device. The extension makes one authenticated request to Firebase Cloud Messaging (`fcm.googleapis.com`) and reports `accepted` or `failed`. The extension holds no service account and no device token: the platform signs for Google and inserts the device token itself.

## Contents

1. [What it does and does not do](#1-what-it-does-and-does-not-do)
2. [Requirements](#2-requirements)
3. [Install and configure](#3-install-and-configure)
4. [What a send looks like](#4-what-a-send-looks-like)
5. [Results and failures](#5-results-and-failures)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Troubleshooting](#8-troubleshooting)
9. [Run the tests](#9-run-the-tests)

## 1. What it does and does not do

**It does**

- Send one notification to one device per frame, with the title, text and reference your project supplies, as given.
- Send through one Firebase project, set in the install settings. All your apps send through it.
- Retry a rate-limited send (HTTP 429) and a send the platform reports it never wrote, up to 3 attempts in all.
- Answer `token_invalid` when Google says the device token is no longer valid, so the platform can drop the device.
- Refuse to act on anything that is not a platform dispatch of a `messaging.send` frame.

**It does not**

- Hold, show or log the service account, an access token or a device token. The request carries no `Authorization` header.
- Report delivery. Google answers whether it accepted the message; there is no delivered or read status.
- Serve a Console page, a route or a webhook. It exposes one background function, `send`.
- Store anything: no table, no log line with a title, text, reference or token.
- Configure Apple delivery. For iOS devices, add your Apple key to your Firebase project.

## 2. Requirements

| Need | Detail |
|---|---|
| Firebase project | A Firebase project with Cloud Messaging enabled, and a service account that may send messages for it. |
| Credential role | `fcm-service-account`, shape `gcp_sa_jwt_bearer`, issuer `fcm`. A project admin enters the service account; it is held by the platform's credential custody and never shown again. |
| Network | The platform sends to `fcm.googleapis.com` on behalf of the extension. Allow it if your deployment restricts outbound traffic. |
| Grants | `egress` authenticated send on role `fcm-service-account`. |

## 3. Install and configure

Install the extension in the project from the catalogue, enter the service account for role `fcm-service-account`, then set the install setting.

| Setting (label) | Key | Type | Default | Range | Effect |
|---|---|---|---|---|---|
| Firebase project id | `firebase_project_id` | string | empty | 6 to 30 characters: lowercase letters, digits and hyphens, starting with a letter and ending with a letter or digit | The id of the Firebase project your service account belongs to, for example `my-app-12345`. |

The setting is read on every send from the install's own config route with the dispatch's plugin token, never from a request body. If the read fails, returns a non-200 answer, takes longer than 5 seconds, returns an id that does not match the pattern, or the install needs review, the send is refused with `settings_unavailable` and nothing is sent to Google. An empty id leaves a send refused the same way.

## 4. What a send looks like

The platform calls the `send` function with a frame for one device. The frame carries the send id, the device id, the platform (`android` or `ios`), a title and/or text (at least one), an optional reference, a time to live in seconds and a one-send lease. It carries no device token. The frame's app id is ignored: one Firebase project serves every app.

The extension posts one v1 message to `https://fcm.googleapis.com/v1/projects/<project id>/messages:send` with `content-type: application/json`. The message holds a `notification` with `title` and `body`, and `data.reference` when a reference is given. For Android it adds a time to live (`<seconds>s`) and priority `HIGH`. For iOS it adds an `apns` block with `apns-expiration` (the current time plus the time to live), `apns-priority: 10` and sound `default`. The platform inserts the device token as `message.token`. On acceptance the result carries the message name Google returns, or a derived trace id when the answer has none.

A frame is accepted only when it is a `messaging.send` push frame for platform `android` or `ios` and service `fcm`, with a non-empty send id (up to 128 characters from `A-Z a-z 0-9 . _ : ~ / -`), device id and lease, an integer recipient index, an integer time to live of at least 1, and a title or text. Anything else is answered `frame_malformed`.

Here is a frame for one Android device, and the results the extension returns for it. The frame has no device token.

```ts
import type { PushFrame, SendResult } from "@k9o-ext/fcm";

const frame: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "android", // or "ios" for a device that registered an FCM token
  service: "fcm",
  title: "Order shipped",
  text: "Your order is on its way.",
  reference: "order-1042",
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>",
};

// Google answered 2xx: providerMessageId is the message name Google returned.
const accepted: SendResult = { result: "accepted", providerMessageId: "projects/<firebase-project-id>/messages/<message-id>" };

// Google answered 404 UNREGISTERED: the platform can drop the device.
const rejected: SendResult = { result: "failed", code: "token_invalid", reason: "UNREGISTERED" };
```

The [usage guide](usage-guide.md) and the [snippets](snippets/) show the set-up, a local run of a send, and how to read each result.

## 5. Results and failures

The extension adds no error code of its own. A send ends in one of:

| Result | When |
|---|---|
| `accepted` | Google answered 2xx. |
| `failed` with `token_invalid` | Google answered 404 with `UNREGISTERED`, or 400 `INVALID_ARGUMENT` whose message names the token. The extension also makes a best-effort report so the platform can remove the device. `SENDER_ID_MISMATCH` is never treated as an invalid token, because a service account from another Firebase project draws it for every device. |
| `failed` with `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` | The body is over 4096 bytes (checked before anything is sent). |
| `failed` with `K9O_MESSAGING_PROVIDER_UNAVAILABLE` | Everything else. The reason is one of: `not_a_platform_dispatch`, `frame_malformed`, `settings_unavailable`, `project_not_configured`, `transport_unsent`, `send_unknown`, `http_<status>` for a 5xx, a repeated 429 or an unnamed error, or Google's own code word (for example `THIRD_PARTY_AUTH_ERROR` or `SENDER_ID_MISMATCH`). |

A 5xx answer, or a transport failure that may have reached Google, is never repeated, because Google does not deduplicate and a repeat could deliver twice.

## 6. What it stores and where it sends data

The extension stores nothing and writes no table. Titles, text, references and device tokens are in transit only and appear in no log and no error message. A vendor code is relayed only when it is a plain code word of letters and underscores up to 64 characters.

What leaves the platform: one HTTPS request per attempt to `fcm.googleapis.com`, sent through the platform's authenticated send. It carries the message described in [section 4](#4-what-a-send-looks-like). The extension sends to no other host; it also reads its own install config from the platform.

## 7. Limits

| Limit | Value |
|---|---|
| Message body | 4096 bytes |
| Attempts per device | 3 |
| Wait between attempts | 1 second, or `retry-after` up to 10 seconds for a 429 |
| Retried outcomes | 429, and a transport failure the platform reports as not sent |
| Settings read timeout | 5 seconds, redirects refused |
| Firebase projects per install | 1 |

## 8. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `settings_unavailable` | The install setting could not be read, is empty or malformed, or the install needs review. | Open the install settings, set the Firebase project id, review and save. |
| `SENDER_ID_MISMATCH` | The service account belongs to a different Firebase project than the device's app. | Use the service account of the project the app is registered in. |
| `THIRD_PARTY_AUTH_ERROR` on iOS | Firebase has no valid Apple key. | Add your Apple key to the Firebase project. |
| `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` with reason `payload_too_large` | The title, text and reference together exceed 4096 bytes. | Shorten them. |
| `http_401` or `http_403` | The service account is rejected or may not send for the project. | Check the service account's permissions. |

## 9. Run the tests

From the repository root run `bun test`. The tests in `test/` cover the manifest, the send logic and its retries, the platform wiring and the function boot.
