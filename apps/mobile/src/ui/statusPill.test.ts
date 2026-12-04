import { describe, expect, it } from "vitest";
import { QueueStatusSchema } from "@qm/shared";
import { contrastRatio } from "./theme";
import { statusPill } from "./statusPill";

// QM-52: queue statuses render as sentence-case pills (no "ONLINE • NOTIFIED" strings).
describe("statusPill", () => {
  it.each(QueueStatusSchema.options)("maps %s to a readable, accessible pill", (status) => {
    const pill = statusPill(status);
    expect(pill.label).toMatch(/^[A-Z][a-z-]*( [a-z-]+)*$/); // sentence case
    expect(contrastRatio(pill.fg, pill.bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("uses teal only for the live 'notified' state", () => {
    expect(statusPill("NOTIFIED").tone).toBe("live");
    expect(statusPill("WAITING").tone).not.toBe("live");
    expect(statusPill("NO_SHOW").tone).toBe("danger");
  });
});
