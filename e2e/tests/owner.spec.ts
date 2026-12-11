import { expect, test } from "@playwright/test";
import { Api } from "../src/api";
import { E2E_PREFIX, config } from "../src/env";
import { openTab, signIn } from "../src/ui";

// QM-142: the owner adds a location, edits it and stops and restarts taking patients, in the
// Clinic tab. The web app has no delete, so the global teardown deletes it through the API.
test("the owner manages a location", async ({ page }) => {
  const cfg = config();
  const name = `${E2E_PREFIX}${cfg.runId} owner`;
  const publicList = async () => {
    const { locations } = await new Api(cfg.apiUrl).ok<{ locations: { name: string }[] }>(
      "GET",
      `/locations?openOnly=true&q=${encodeURIComponent(name)}`,
    );
    return locations.map((location) => location.name);
  };

  await signIn(page, cfg.ownerEmail, cfg.demoPassword);
  await openTab(page, "Clinic");

  await page.getByRole("button", { name: "Add another location", exact: true }).click();
  await page.getByLabel("Location name", { exact: true }).fill(name);
  await page.getByLabel("Address (optional)", { exact: true }).fill("Test location created by the automated e2e suite (QM-142)");
  await page.getByRole("button", { name: "Add location", exact: true }).click();
  await expect(page.getByText(`${name} added. It is open, so visitors can join its queue.`).last()).toBeVisible();
  await expect.poll(publicList, { timeout: 60_000 }).toEqual([name]);

  // Edit: the turn-alert threshold.
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const threshold = page.getByLabel("Send the turn alert when this many are ahead", { exact: true });
  await threshold.fill("5");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Turn alert when 5 are ahead").first()).toBeVisible();

  // Stop taking patients: the location leaves the open list; then take them again.
  const accepting = page.getByRole("switch", { name: `Accepting patients at ${name}` });
  await expect(accepting).toBeChecked();
  await accepting.click();
  await expect(accepting).not.toBeChecked();
  await expect.poll(publicList, { timeout: 60_000 }).toEqual([]);
  await accepting.click();
  await expect(accepting).toBeChecked();
  await expect.poll(publicList, { timeout: 60_000 }).toEqual([name]);
});
