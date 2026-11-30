# Firebase Cloud Messaging usage guide

For integrators and operators. Each task starts from a project and ends in a result you can check. The extension has no route and no Console page: the platform calls its `send` function, one frame per device. The [README](README.md) has the reference for settings, limits and results. The code files are in [snippets](snippets/), under `snippets/illustrative/`; they import from the extension's own source.

## Contents

1. [Set it up](#1-set-it-up)
2. [What the platform sends to the extension](#2-what-the-platform-sends-to-the-extension)
3. [What goes to Google](#3-what-goes-to-google)
4. [What comes back](#4-what-comes-back)
5. [Try a send without calling Google](#5-try-a-send-without-calling-google)
6. [Limits](#6-limits)
7. [Troubleshooting](#7-troubleshooting)

## 1. Set it up

**Goal:** Let your project send push notifications to Android devices, and to iOS devices that registered an FCM token, with your own Firebase project.

**Before you start**

- A Firebase project with Cloud Messaging enabled.
- A service account that may send messages for that project.
- For iOS devices, your Apple key added to the Firebase project. The extension does not configure Apple delivery.
- A project admin, and permission to install an extension in the project.

**Steps**

1. Install Firebase Cloud Messaging (`fcm`) from the catalogue.
2. Enter your service account for the role `fcm-service-account` (shape `gcp_sa_jwt_bearer`, issuer `fcm`). It is held by the platform's credential custody and never shown again; the extension never receives it.
3. In the install settings, set `firebase_project_id` to the id of your Firebase project, for example `my-app-12345`. It is 6 to 30 characters: lowercase letters, digits and hyphens, starting with a letter and ending with a letter or digit. The install form also requires at least one digit or hyphen and refuses an id that starts with `xn--`. All your apps send through this one project.
4. If your deployment restricts outbound traffic, allow `fcm.googleapis.com`.

**Check**

- A send to a device of the project is answered `accepted` (task 4). Until the id is set, every send is answered `failed` with reason `settings_unavailable`.

**When it goes wrong**

- `settings_unavailable`: the setting could not be read, is empty or does not match the pattern, or the install needs review. Open the install settings, set the id, review and save. [`check-project-id.ts`](snippets/illustrative/check-project-id.ts) shows which ids match.

## 2. What the platform sends to the extension

**Goal:** Know what a frame holds, so you can tell why a send was refused.

The platform hands the `send` function one frame per device. A call that is not a platform dispatch of `messaging.send` is answered `failed` with reason `not_a_platform_dispatch`; nothing is read or sent.

| Field | Type | Meaning |
|---|---|---|
| `kind` | `"messaging.send"` | Fixed. |
| `channel` | `"push"` | Fixed. |
| `platform` | `"android"` or `"ios"` | Picks the Android or the iOS part of the message. |
| `service` | `"fcm"` | Fixed. |
| `sendId` | string | 1 to 128 characters from `A-Z a-z 0-9 . _ : ~ / -`. |
| `recipientIndex` | integer | The recipient's index within the send. |
| `deviceId` | string | The platform's id for the device. Not the device token. |
| `app` | string, optional | Accepted and ignored: one Firebase project serves every app. |
| `title`, `text` | string, optional | At least one of the two must be non-empty. |
| `reference` | string, optional | Sent as `data.reference`. |
| `ttlSeconds` | integer, 1 or more | How long Google holds the message for an offline device. |
| `deviceLease` | string | The one-send lease. The platform uses it to insert the device token. |

There is no device token in the frame. A frame that does not match this table is answered `failed` with reason `frame_malformed`.

[`push-frame.ts`](snippets/illustrative/push-frame.ts) holds a typed frame and the two result shapes.

**Check**

- A frame of this shape reaches Google (task 3).

**When it goes wrong**

- `frame_malformed`: a field is missing or has the wrong type, or the send id has a character outside the list. This is a defect in whatever built the frame, not in the device.

## 3. What goes to Google

**Goal:** Know what Google receives for one frame.

**Steps**

1. The extension reads the Firebase project id from the install settings.
2. It builds one v1 message. `notification` holds `title` and `body` (each only when given); `data.reference` holds the reference when given. For Android it adds `android` with `ttl` (`<ttlSeconds>s`) and `priority` `HIGH`. For iOS it adds `apns` with the headers `apns-expiration` (the current time in seconds plus `ttlSeconds`) and `apns-priority: 10`, and a payload with sound `default`. [`build-the-body.ts`](snippets/illustrative/build-the-body.ts) prints both.
3. It posts the message to `https://fcm.googleapis.com/v1/projects/<project id>/messages:send` with `content-type: application/json`. It sets no `Authorization` header.
4. The platform signs for Google with your service account and inserts the device token as `message.token`.

The title, text and reference are sent as given. The extension does not inspect them and does not keep them.

**Check**

- Google answers 2xx for a valid device.

**When it goes wrong**

- Google's answer is mapped in task 4.

## 4. What comes back

**Goal:** Read the result of one send.

A send ends in `accepted` or `failed`. The extension adds no error code of its own.

**Accepted.** `{ result: "accepted", providerMessageId }`. Google answered 2xx. `providerMessageId` is the message `name` Google returned, or an id derived from the send id and device id when the answer has none. Accepted means Google took the message. Google does not report delivery.

**Failed.** `{ result: "failed", code, reason }`. `code` is one of three values; `reason` says more.

| `code` | `reason` | Meaning |
|---|---|---|
| `token_invalid` | `UNREGISTERED`, or `INVALID_ARGUMENT` | Google answered 404 with `UNREGISTERED`, or 400 `INVALID_ARGUMENT` whose message names the token. The extension also makes a best-effort report so the platform can remove the device; a failed report does not change the result. `SENDER_ID_MISMATCH` is never treated this way, because a service account from another Firebase project draws it for every device. |
| `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` | `payload_too_large` | The body is over 4096 bytes, checked before anything is sent. `payload_too_large` is a reason carried with this code, not a result of its own. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` | `not_a_platform_dispatch` | The call was not a platform dispatch of `messaging.send`. |
| | `frame_malformed` | The frame does not match task 2. |
| | `settings_unavailable` | The install setting could not be read, is empty or malformed, or the install needs review. Nothing was sent. |
| | `project_not_configured` | The project id read from the settings does not match the id pattern. Nothing was sent. |
| | `transport_unsent` | The platform reported it never wrote the request, on all 3 attempts. |
| | `send_unknown` | The request may have reached Google. It is not repeated. |
| | `http_<status>` | A 5xx answer, a 429 on the third attempt, or any other answer that carries no usable code word. |
| | a Google code word, for example `SENDER_ID_MISMATCH`, `THIRD_PARTY_AUTH_ERROR`, `PERMISSION_DENIED` or `INVALID_ARGUMENT` | Google rejected the service account, the project or the request. The code word comes from `error.details[].errorCode`, or else from `error.status`; it is relayed only when it is letters and underscores, up to 64 characters. |

[`read-a-result.ts`](snippets/illustrative/read-a-result.ts) turns each code into a next step.

**Check**

- An accepted send carries a `providerMessageId`. A failed one carries a code from the table and a reason.

**When it goes wrong**

- A reason you do not find above is Google's own word. Read it against Google's Firebase Cloud Messaging documentation.

## 5. Try a send without calling Google

**Goal:** See the results of task 4 on your machine, with no service account and no device.

**Before you start**

- A checkout of the repository and Bun.

**Steps**

1. Open [`try-a-send-locally.ts`](snippets/illustrative/try-a-send-locally.ts). It calls `handleSend` with an in-memory sender that answers with a status and body you choose, in-memory settings and a reporter that prints.
2. Run it from the repository root: `bun docs/snippets/illustrative/try-a-send-locally.ts`.
3. Change the status and body the sender answers with to see other results, for example `403` with `{"error":{"status":"PERMISSION_DENIED"}}`.

**Check**

- The first send prints `accepted`; the second prints `failed` with `token_invalid`.

**When it goes wrong**

- If the imports do not resolve, run the file from the repository root.

## 6. Limits

| Limit | Value |
|---|---|
| Message body | 4096 bytes |
| Attempts per device | 3 |
| Wait between attempts | 1 second, or `retry-after` up to 10 seconds for a 429 |
| Retried outcomes | 429, and a transport failure the platform reports as not sent |
| Not retried | 5xx, and a transport failure that may have reached Google, because a repeat could deliver twice |
| Settings read timeout | 5 seconds, redirects refused |
| Firebase projects per install | 1 |
| Android | `ttl` from `ttlSeconds`, priority `HIGH` |
| iOS | `apns-priority` 10, sound `default` |

## 7. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `settings_unavailable` | The install setting could not be read, is empty or malformed, or the install needs review. | Open the install settings, set the Firebase project id, review and save. |
| `frame_malformed` | The frame does not match the table in task 2. | Fix whatever built the frame. |
| `not_a_platform_dispatch` | The function was called directly, not by the platform's send. | Send through the platform. |
| `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` with reason `payload_too_large` | The title, text and reference together exceed 4096 bytes. | Shorten them. |
| `token_invalid` for one device | The user removed the app or the token expired. | None; the platform can drop the device. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `SENDER_ID_MISMATCH` | The service account belongs to a different Firebase project than the device's app. | Use the service account of the project the app is registered in. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `THIRD_PARTY_AUTH_ERROR` on iOS | Firebase has no valid Apple key. | Add your Apple key to the Firebase project. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `PERMISSION_DENIED`, `http_401` or `http_403` | The service account is rejected or may not send for the project. | Check the service account's permissions. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `http_429` | Google rate-limited the send on all 3 attempts. | Send again later. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `http_500`, `http_503` or `send_unknown` | The outcome at Google is unknown. The extension does not repeat it. | Send again only if a duplicate is acceptable. |
