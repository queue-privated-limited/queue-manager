import { expect, test, type Page } from "@playwright/test";
import { Api } from "../src/api";
import { E2E_PREFIX, config, type E2eConfig } from "../src/env";
import { RUN_LOCATIONS, runLocationName } from "../src/globalSetup";
import { openTab, signIn } from "../src/ui";

// QM-142: staff call next, start, complete and mark a no-show, at this run's own desk location,
// with walk-ins the test issues itself (named "E2E ...", no phone numbers).
// QM-155: once as the clinic's owner and once as its front desk, an OPERATOR the global setup
// assigned to that location. Each issues its own walk-ins, so the two journeys can't mix.
async function issueWalkIn(page: Page, name: string): Promise<number> {
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Issue token", exact: true }).click();
  const issued = page.getByText(new RegExp(`^${name}, (next in line|\\d+ ahead)`));
  await expect(issued).toBeVisible();
  const row = page.getByLabel(new RegExp(`^Token \\d+, ${name}, Walk-in`));
  await expect(row).toBeVisible();
  const label = (await row.getAttribute("aria-label")) ?? "";
  return Number(/^Token (\d+),/.exec(label)?.[1]);
}

const STAFF: { who: string; email: (cfg: E2eConfig) => string }[] = [
  { who: "owner", email: (cfg) => cfg.ownerEmail },
  { who: "operator", email: (cfg) => cfg.deskEmail },
];

for (const { who, email } of STAFF) {
  test(`staff call next, start, complete and mark a no-show (${who})`, async ({ page }) => {
    const cfg = config();
    const location = runLocationName(cfg.runId, "desk");

    await signIn(page, email(cfg), cfg.demoPassword);
    await openTab(page, "Queue");
    await page.getByRole("radiogroup", { name: "Location" }).getByRole("radio", { name: location, exact: true }).click();
    await expect(page.getByRole("button", { name: "Call next", exact: true })).toBeVisible();

    const first = await issueWalkIn(page, `${E2E_PREFIX}${who} walk-in one`);
    const second = await issueWalkIn(page, `${E2E_PREFIX}${who} walk-in two`);
    const third = await issueWalkIn(page, `${E2E_PREFIX}${who} walk-in three`);
    expect([second - first, third - second]).toEqual([1, 1]);

    // Call next serves the first in line; Complete finishes the visit.
    await page.getByRole("button", { name: "Call next", exact: true }).click();
    await page.getByRole("button", { name: `Complete token ${first}` }).click();
    await expect(page.getByRole("button", { name: `Complete token ${first}` })).toHaveCount(0);

    // Start serves a chosen ticket; then Complete.
    await page.getByRole("button", { name: `Start token ${second}` }).click();
    await page.getByRole("button", { name: `Complete token ${second}` }).click();
    await expect(page.getByRole("button", { name: `Complete token ${second}` })).toHaveCount(0);

    // No-show.
    await page.getByRole("button", { name: `Mark token ${third} as no-show` }).click();
    await expect(page.getByRole("button", { name: `Mark token ${third} as no-show` })).toHaveCount(0);

    // The API agrees, asked as the same account.
    const staff = await Api.signIn(cfg.apiUrl, email(cfg), cfg.demoPassword);
    try {
      // Nobody is left in line, and the third is one of today's missed (no-show) tickets (the
      // other journey's no-show is there too).
      const live = await staff.api.ok<{ entries: { tokenNumber: number }[]; missed: { tokenNumber: number }[] }>(
        "GET",
        `/queue/live?locationId=${encodeURIComponent(process.env[RUN_LOCATIONS.desk]!)}`,
      );
      expect(live.entries.map((entry) => entry.tokenNumber)).toEqual([]);
      expect(live.missed.map((entry) => entry.tokenNumber)).toContain(third);
    } finally {
      await staff.api.signOut(staff.refreshToken);
    }
  });
}
