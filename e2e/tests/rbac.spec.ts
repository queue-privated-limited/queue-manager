import { expect, test } from "@playwright/test";
import { Api, idempotencyKey } from "../src/api";
import { config } from "../src/env";
import { RUN_LOCATIONS } from "../src/globalSetup";
import { signIn } from "../src/ui";

// QM-142: a visitor can't reach staff screens or staff APIs.
test("a visitor sees no staff screens in the web app", async ({ page }) => {
  const cfg = config();
  await signIn(page, cfg.visitorEmail, cfg.demoPassword);
  const tabs = page.getByRole("tablist").getByRole("tab");
  await expect(tabs).toHaveText(["Queue", "Profile"]);
  await expect(page.getByRole("button", { name: "Call next", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Add a walk-in" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Clinic", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Insights", exact: true })).toHaveCount(0);
});

test("a visitor's token is refused by every staff API, and no token is refused too", async () => {
  const cfg = config();
  const locationId = process.env[RUN_LOCATIONS.desk]!;
  const calls: [string, string, unknown?][] = [
    ["POST", "/queue/call-next", { locationId }],
    ["POST", "/queue/walk-in", { locationId, patientName: "E2E rbac", smsConsent: false, idempotencyKey: idempotencyKey() }],
    ["GET", `/queue/live?locationId=${encodeURIComponent(locationId)}`],
    ["GET", "/queue/locations"],
    ["POST", "/queue/close-day", { locationId }],
    ["POST", "/locations", { name: "E2E rbac location" }],
    ["PATCH", `/locations/${locationId}`, { isQueueOpen: false }],
    ["DELETE", `/locations/${locationId}`],
    ["GET", "/insights"],
  ];
  const visitor = await Api.signIn(cfg.apiUrl, cfg.visitorEmail, cfg.demoPassword);
  try {
    const answers = [];
    for (const [method, path, body] of calls) {
      const asVisitor = await visitor.api.call(method, path, body);
      const anonymous = await new Api(cfg.apiUrl).call(method, path, body);
      answers.push(`${method} ${path.split("?")[0]}: ${asVisitor.status} ${asVisitor.code}, ${anonymous.status} ${anonymous.code}`);
    }
    expect(answers).toEqual(calls.map(([method, path]) => `${method} ${path.split("?")[0]}: 403 FORBIDDEN, 401 UNAUTHORIZED`));
  } finally {
    await visitor.api.signOut(visitor.refreshToken);
  }
});
