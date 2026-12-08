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

afterEach(async () => {
  dropAfterTasks();
  // A test that queued a breached answer and failed before using it must not pass it on.
  const { isBreachedPassword } = await import("@/lib/auth/breachedPassword");
  // breachedPassword.test.ts unmocks the module to test the real one; leave that alone.
  if (vi.isMockFunction(isBreachedPassword)) {
    vi.mocked(isBreachedPassword).mockReset().mockResolvedValue(false);
  }
});
