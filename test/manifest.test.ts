import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";
import { FCM_ROLES } from "../src/outbound.ts";

const m = manifest as unknown as Record<string, any>;
const text = JSON.stringify(m).toLowerCase();

describe("fcm manifest", () => {
  test("a push provider for ios and android, serving the send function it declares", () => {
    expect(m["messaging_provider"]).toEqual({ channels: ["push"], platforms: ["ios", "android"], push_service: "fcm", send_function: "send" });
    expect(m["surfaces"].background_logic.functions.map((f: { name: string }) => f.name)).toContain("send");
  });
  test("requires one service-account role on Google's FCM host and grants authenticated_send for exactly it", () => {
    expect(m["requires"].map((r: { role: string }) => r.role)).toEqual([...FCM_ROLES]);
    for (const r of m["requires"]) {
      expect(r.shape).toBe("gcp_sa_jwt_bearer");
      expect(r.issuer).toBe("fcm");
      expect(r.destination_hosts).toEqual(["fcm.googleapis.com"]);
      expect(r.role).toMatch(/^[a-z0-9-]+$/);
    }
    expect(m["permissions"]).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: [...FCM_ROLES] }]);
  });
  test("no runtime prefix, no pricing, no tables, no secrets grant, no personal data", () => {
    expect(m["surfaces"].runtime_api).toBeNull();
    expect(m["pricing"]).toBeUndefined();
    expect(m["schema"]).toBeUndefined();
    expect(m["personal_data"]).toBeUndefined();
    expect(m["permissions"].some((p: { domain: string }) => p.domain === "secrets" || p.domain === "tables")).toBe(false);
  });
  test("listing copy: within limits and none of the banned words", () => {
    expect((m["description"] as string).length).toBeLessThanOrEqual(280);
    expect((m["listing"].tagline as string).length).toBeLessThanOrEqual(64);
    expect(text).not.toMatch(/\bproduct\b/);
    for (const banned of ["honest", "sovereign", "private perimeter", "delivered to your users"]) expect(text).not.toContain(banned);
  });
});

describe("version", () => {
  test("0.1.5: a 5xx is not retried; a display name; bounded vendor codes; absolute destination url, the device lease forwarded", () => {
    expect(m["version"]).toBe("0.1.8");
  });
});

describe("install settings", () => {
  test("firebase_project_id: a string bounded to a Firebase project id", () => {
    const [d] = m["install_config"];
    expect(m["install_config"]).toHaveLength(1);
    expect(d).toMatchObject({ key: "firebase_project_id", type: "string", max_length: 30, default: "" });
    const re = new RegExp(d.pattern);
    expect(re.test("my-app-12345")).toBe(true);
    expect(re.test(d.default)).toBe(true);
    for (const bad of ["localhost", "xn--abcdef", "Upper-case-1", "ab-1", "../evil/x", "lettersonly"]) expect(re.test(bad)).toBe(false);
  });
});
