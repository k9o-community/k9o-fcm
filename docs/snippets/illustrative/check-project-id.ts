// Shows which Firebase project ids the extension accepts: 6 to 30 characters, lowercase letters, digits and hyphens.
import { PROJECT_ID, fcmUrl } from "../../../src/outbound.ts";

for (const id of ["my-app-12345", "app", "My-App-12345", "1-my-app-12345", "my-app-12345-"]) {
  console.log(id, PROJECT_ID.test(id));
}
// my-app-12345 true; the other four are false: too short, uppercase, starts with a digit, ends with a hyphen

console.log(fcmUrl("my-app-12345"));
// https://fcm.googleapis.com/v1/projects/my-app-12345/messages:send

export {};
