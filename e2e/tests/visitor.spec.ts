import { expect, test } from "@playwright/test";
import { config } from "../src/env";
import { runLocationName } from "../src/globalSetup";
import { openTab, signIn } from "../src/ui";

// QM-142: a visitor searches, joins, sees their ticket and leaves, at this run's own location.
test("a visitor searches, joins, sees their ticket and leaves", async ({ page }) => {
  const cfg = config();
  const location = runLocationName(cfg.runId, "visit");

  await signIn(page, cfg.visitorEmail, cfg.demoPassword);
  await openTab(page, "Queue");

  await page.getByRole("searchbox", { name: "Search clinics by name or address" }).fill(location);
  const join = page.getByRole("button", { name: `Join queue at ${location}` });
  await expect(join).toBeVisible({ timeout: 30_000 });
  await join.click();

  // The ticket: the location's name, a token number and nobody ahead (a fresh queue).
  await expect(page.getByText(/^Token$/).first()).toBeVisible();
  const leave = page.getByRole("button", { name: new RegExp(`^Leave queue at ${location}, token \\d+$`) });
  await expect(leave).toBeVisible();
  await expect(page.getByLabel("0 people ahead of you")).toBeVisible();

  await leave.click();
  await expect(page.getByText(/^Leave the queue\?/)).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^Leave queue at ${location}, token \\d+$`) }).last().click();
  await expect(page.getByRole("button", { name: new RegExp(`^Leave queue at ${location}`) })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Join a queue" })).toBeVisible();
});
