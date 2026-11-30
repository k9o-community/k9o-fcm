/**
 * fcm host: the sandbox function `send`, which the platform dispatches a `messaging.send` frame to
 * (manifest `messaging_provider.send_function`).
 *
 * The plugin token rides each dispatch, so the client behind the sender and the settings read is built per dispatch.
 * A send runs only for a dispatch context core minted as `messaging.send` (src/send-wiring.ts).
 * Not implemented: the report call (`k9o.messaging.report`, no SDK helper exists). The `device_invalid` report is best effort,
 * so the send result does not depend on it.
 */

import { createExtensionClient, dispatchContextFromFrame, startInvokeServer } from "@k9o/extension-runtime";
import { credentialsSender } from "./outbound.ts";
import { configSettingsReader, serveSend } from "./send-wiring.ts";
import type { Reporter } from "./frame.ts";

export const FUNCTION_NAME = "send";
export const EXTENSION_SLUG = "fcm";

const BOOT_CONTEXT = {
  pluginToken: "boot-registry-only",
  baseUrl: "https://boot-registry-only.invalid",
  projectId: "boot-registry-only",
  projectSlug: "boot-registry-only",
  extensionSlug: EXTENSION_SLUG,
} as const;

export const refusingReporter: Reporter = {
  async report() {
    throw new Error("no messaging report call is wired");
  },
};

const clientFor = (context: unknown) => {
  const d = dispatchContextFromFrame(context);
  return { d, k9o: createExtensionClient({ context: { ...d.client, extensionSlug: d.client.extensionSlug ?? EXTENSION_SLUG } }) };
};

const registry = createExtensionClient({ context: BOOT_CONTEXT });
registry.functions.handle(FUNCTION_NAME, async (req) =>
  serveSend(req, {
    senderFor: (context) => credentialsSender(clientFor(context).k9o.credentials),
    settingsFor: (context) => {
      const { d } = clientFor(context);
      return configSettingsReader({
        baseUrl: d.client.baseUrl ?? "",
        projectSlug: d.client.projectSlug ?? "",
        extensionSlug: d.client.extensionSlug ?? EXTENSION_SLUG,
        pluginToken: d.client.pluginToken ?? "",
      });
    },
    reporter: refusingReporter,
  }),
);

startInvokeServer(registry.functions);
