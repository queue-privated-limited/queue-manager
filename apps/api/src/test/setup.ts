import { afterEach, vi } from "vitest";
import { dropAfterTasks } from "./after-response";

vi.mock("next/server", async (importOriginal) => {
  const { queueAfterTask } = await import("./after-response");
  return { ...(await importOriginal<typeof import("next/server")>()), after: queueAfterTask };
});

afterEach(() => dropAfterTasks());
