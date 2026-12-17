import { expect, test } from "@playwright/test";
import { Api, idempotencyKey } from "../src/api";
import { E2E_PREFIX, config } from "../src/env";
import { RUN_LOCATIONS, runLocationName } from "../src/globalSetup";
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

// QM-155: the front desk (an OPERATOR the global setup assigned to this run's desk location) works
// that queue, but can't reach the owner's screens (Clinic: locations and operators; Insights) or
// their APIs.
test("an operator sees the queue but no owner screens in the web app", async ({ page }) => {
  const cfg = config();
  await signIn(page, cfg.deskEmail, cfg.demoPassword);
  await expect(page.getByRole("tablist").getByRole("tab")).toHaveText(["Queue", "Profile"]);
  await expect(page.getByRole("tab", { name: "Clinic", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Insights", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add another location", exact: true })).toHaveCount(0);
  await page.getByRole("radiogroup", { name: "Location" }).getByRole("radio", { name: runLocationName(cfg.runId, "desk"), exact: true }).click();
  await expect(page.getByRole("button", { name: "Call next", exact: true })).toBeVisible();
});

test("an operator's token is refused by every owner-only API, which the owner can use", async () => {
  const cfg = config();
  const locationId = process.env[RUN_LOCATIONS.desk]!;
  const desk = await Api.signIn(cfg.apiUrl, cfg.deskEmail, cfg.demoPassword);
  const owner = await Api.signIn(cfg.apiUrl, cfg.ownerEmail, cfg.demoPassword);
  try {
    // The operator does work this location's queue: the refusals below are about the role.
    expect((await desk.api.call("GET", `/queue/live?locationId=${encodeURIComponent(locationId)}`)).status).toBe(200);
    // Reads the owner can make, so a refusal can't come from a wrong path.
    for (const path of [`/locations/${locationId}/operators`, "/insights"]) {
      expect(`${path}: ${(await owner.api.call("GET", path)).status}`).toBe(`${path}: 200`);
    }

    // Chosen so that even a broken role check changes as little as it can: inviting the desk again
    // answers ALREADY_OPERATOR (no email); removing the owner finds no assignment, so nobody is
    // signed out; a location added would be closed (never listed) and named for this run, so the
    // teardown deletes it.
    const calls: [string, string, unknown?][] = [
      ["GET", "/insights"],
      ["GET", `/locations/${locationId}/operators`],
      ["POST", "/auth/invite-operator", { locationId, name: "E2E rbac", email: cfg.deskEmail }],
      ["DELETE", `/locations/${locationId}/operators/${owner.user.id}`],
      ["POST", "/locations", { name: `${E2E_PREFIX}${cfg.runId} rbac`, isQueueOpen: false }],
      ["PATCH", `/locations/${locationId}`, { notifyThreshold: 3 }],
      ["DELETE", `/locations/${locationId}`],
    ];
    const answers = [];
    for (const [method, path, body] of calls) {
      const asOperator = await desk.api.call(method, path, body);
      answers.push(`${method} ${path.split("?")[0]}: ${asOperator.status} ${asOperator.code}`);
    }
    expect(answers).toEqual(calls.map(([method, path]) => `${method} ${path.split("?")[0]}: 403 FORBIDDEN`));
  } finally {
    await desk.api.signOut(desk.refreshToken);
    await owner.api.signOut(owner.refreshToken);
  }
});
