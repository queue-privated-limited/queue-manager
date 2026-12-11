import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Api, idempotencyKey, ownLocations } from "../src/api";
import { devDatabaseAvailable, reviewClinic, signupLinkToken } from "../src/devHelpers";
import { E2E_PREFIX, config, runPassword } from "../src/env";
import { recordRunSecret } from "../src/runSecrets";
import { fillPassword, openTab, signIn } from "../src/ui";

/**
 * QM-142: a new clinic's sign-up stays hidden from visitors until it is approved (QM-81).
 *
 * CI only (e2e-dev.yml): confirming the sign-up and approving the clinic need the dev database,
 * which only that job holds; people and agents never use it (QA skill). The address is Resend's
 * test inbox with the run id and a random nonce, so it is never a person's and can't be guessed in
 * advance. The clinic approved is exactly the one this run's owner account belongs to, checked to
 * be PENDING first, and it is suspended again at the end, whatever happened, so no `E2E` clinic
 * stays listed. The owner account stays (owners can't delete their own account), hidden.
 */
test.skip(!devDatabaseAvailable(), "Needs the dev database: runs only in the e2e-dev.yml workflow on main.");

test("a new clinic stays hidden from visitors until it is approved", async ({ page }) => {
  test.setTimeout(300_000);
  const cfg = config();
  const email = `delivered+qm-e2e-${cfg.runId}-${randomBytes(8).toString("hex")}@resend.dev`;
  const password = runPassword(cfg.demoPassword, cfg.runId);
  recordRunSecret("the run's sign-up password", password);
  const clinicName = `${E2E_PREFIX}${cfg.runId} clinic`;
  const locationName = `${E2E_PREFIX}${cfg.runId} new clinic`;
  const publicList = async () => {
    const { locations } = await new Api(cfg.apiUrl).ok<{ locations: { name: string }[] }>(
      "GET",
      `/locations?q=${encodeURIComponent(locationName)}`,
    );
    return locations.map((location) => location.name);
  };

  // Sign up as a clinic in the web form.
  await page.goto("/register");
  await page.getByRole("radiogroup", { name: "Account type" }).getByRole("radio", { name: "I run a clinic or counter" }).click();
  await page.getByLabel("Full name", { exact: true }).fill(`${E2E_PREFIX}${cfg.runId} owner`);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await fillPassword(page, "Password", password);
  await page.getByLabel("Clinic or organization name", { exact: true }).fill(clinicName);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  // Confirm the address with a fresh link for this sign-up, and its password.
  const token = await signupLinkToken(email, password);
  recordRunSecret("a confirmation link token", token);
  await page.goto(`/verify-email?token=${token}`);
  await fillPassword(page, "Password", password);
  await page.getByRole("button", { name: "Confirm my email", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();

  // The owner lands on the Queue tab, with no location yet (Web-UX-Spec), and the Clinic tab says
  // the clinic is under review and lets them add a location meanwhile.
  await signIn(page, email, password);
  await expect(page.getByText("You have no locations yet. Add your first one to start a queue.")).toBeVisible();
  await openTab(page, "Clinic");
  await expect(page.getByText("Your clinic is under review; visitors can't see it yet.").first()).toBeVisible();
  await page.getByLabel("Location name", { exact: true }).fill(locationName);
  await page.getByRole("button", { name: "Add location", exact: true }).click();
  await expect(page.getByText(`${locationName} added. Visitors can join its queue once your clinic is approved.`).last()).toBeVisible();

  const owner = await Api.signIn(cfg.apiUrl, email, password);
  const { user } = await owner.api.ok<{ user: { organizationId: string; organizationName: string; organizationReviewStatus: string } }>("GET", "/auth/me");
  expect(user.organizationName).toBe(clinicName);
  expect(user.organizationReviewStatus).toBe("PENDING");
  const [location] = (await ownLocations(owner.api)).filter((l) => l.name === locationName);
  expect(location).toBeDefined();

  const cleanupErrors: unknown[] = [];
  try {
    // Hidden: not listed, and a join answers like an unknown location.
    expect(await publicList()).toEqual([]);
    const visitor = await Api.signIn(cfg.apiUrl, cfg.visitorEmail, cfg.demoPassword);
    try {
      const join = await visitor.api.call("POST", "/queue/join", { locationId: location!.id, smsConsent: false, idempotencyKey: idempotencyKey() });
      expect(`${join.status} ${join.code}`).toBe("404 LOCATION_NOT_FOUND");
    } finally {
      await visitor.api.signOut(visitor.refreshToken);
    }

    // Approved: listed, and a visitor finds it in the web app.
    await reviewClinic("approve", user.organizationId);
    await expect.poll(publicList, { timeout: 60_000 }).toEqual([locationName]);
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, cfg.visitorEmail, cfg.demoPassword);
    await page.getByRole("searchbox", { name: "Search clinics by name or address" }).fill(locationName);
    await expect(page.getByRole("button", { name: `Join queue at ${locationName}` })).toBeVisible({ timeout: 30_000 });
  } finally {
    // Hidden again, so no E2E clinic stays listed on dev, even if approve failed after its change;
    // and its location goes. Each step runs whatever the others did, and a cleanup error doesn't
    // hide the test's own failure.
    const step = (run: () => Promise<unknown>) => run().then(() => undefined, (error: unknown) => cleanupErrors.push(error));
    let status: string | undefined;
    await step(async () => {
      status = (await owner.api.ok<{ user: { organizationReviewStatus: string } }>("GET", "/auth/me")).user.organizationReviewStatus;
    });
    // Suspend unless the clinic is known not to be listed (still PENDING, or already hidden).
    if (status !== "PENDING" && status !== "SUSPENDED" && status !== "REJECTED") await step(() => reviewClinic("suspend", user.organizationId));
    await step(() => owner.api.ok("DELETE", `/locations/${location!.id}`));
    await step(() => owner.api.signOut(owner.refreshToken));
  }
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
  expect(await publicList()).toEqual([]);
});
