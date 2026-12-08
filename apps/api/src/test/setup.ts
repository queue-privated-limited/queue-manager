import { afterEach, vi } from "vitest";
import { dropAfterTasks } from "./after-response";

vi.mock("next/server", async (importOriginal) => {
  const { queueAfterTask } = await import("./after-response");
  return { ...(await importOriginal<typeof import("next/server")>()), after: queueAfterTask };
});

// QM-100: tests never call Pwned Passwords. A test that needs a breached answer overrides this
// with vi.mocked(isBreachedPassword).mockResolvedValueOnce(true).
vi.mock("@/lib/auth/breachedPassword", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/breachedPassword")>()),
  isBreachedPassword: vi.fn(async () => false),
}));

afterEach(() => dropAfterTasks());
