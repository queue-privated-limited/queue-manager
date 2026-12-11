import { expect, type Page } from "@playwright/test";

/**
 * QM-142 / QM-143: types a password into an empty, focused password input with fill(), and never
 * reads it back: no inputValue(), no snapshot or screenshot taken here. (Checking it is empty
 * before typing is the QA rule, not a read-back.) The artifact scan proves the value stays out of
 * the report.
 */
export async function fillPassword(page: Page, label: string, password: string, scope = page.locator("body")): Promise<void> {
  const field = scope.getByLabel(label, { exact: true });
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toBeEmpty();
  await field.focus();
  await field.fill(password);
}

/** Signs in through the web app's form and waits for the signed-in home screen. */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign in" }).last()).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await fillPassword(page, "Password", password);
  const signOut = page.getByRole("button", { name: "Sign out" });
  // The free dev API may be waking up or briefly unreachable: the app then says "No connection",
  // and pressing Sign in again (the fields keep their text) is what a person would do. Each try
  // waits for its own sign-in request to end, so an alert left from the last try can't end it early.
  const isLogin = (url: string) => new URL(url).pathname.endsWith("/auth/login");
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const settled = Promise.race([
      page.waitForResponse((response) => isLogin(response.url()) && response.request().method() === "POST", { timeout: 120_000 }),
      page.waitForEvent("requestfailed", { predicate: (request) => isLogin(request.url()), timeout: 120_000 }),
    ]).catch(() => null);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await settled;
    if (await signOut.isVisible({ timeout: 0 }).catch(() => false)) return;
    try {
      await expect(signOut).toBeVisible({ timeout: 15_000 });
      return;
    } catch {
      if (attempt === 3) throw new Error("Signing in failed three times (the dev API may be down).");
      await page.waitForTimeout(5_000);
    }
  }
}

/** Opens a home tab (Queue, Clinic, Insights, Profile). */
export async function openTab(page: Page, name: string): Promise<void> {
  await page.getByRole("tab", { name, exact: true }).click();
  await expect(page.getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
}
