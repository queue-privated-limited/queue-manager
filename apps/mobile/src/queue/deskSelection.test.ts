import { describe, expect, it } from "vitest";
import { createDeskSelection } from "./deskSelection";

// QM-153: a desk action's result, or the access check's banner, belongs to the location it was
// started at. Once the operator has picked another location it must not show there.
describe("createDeskSelection", () => {
  it("applies a result while the operator is still at its location", () => {
    const selection = createDeskSelection();
    selection.pick("a");
    const call = selection.start("a");
    expect(selection.isCurrent(call)).toBe(true);
    expect(selection.notPickedSince(call)).toBe(true);
  });

  it("drops a result that lands after the operator picked another location", () => {
    const selection = createDeskSelection();
    selection.pick("a");
    const call = selection.start("a");
    selection.pick("b");
    expect(selection.isCurrent(call)).toBe(false);
    expect(selection.notPickedSince(call)).toBe(false);
  });

  it("drops it even when the operator went to another location and came back", () => {
    const selection = createDeskSelection();
    selection.pick("a");
    const call = selection.start("a");
    selection.pick("b");
    selection.pick("a");
    expect(selection.isCurrent(call)).toBe(false);
    expect(selection.notPickedSince(call)).toBe(false);
  });

  it("keeps a result when the operator taps the location already selected", () => {
    const selection = createDeskSelection();
    selection.pick("a");
    const call = selection.start("a");
    selection.pick("a");
    expect(selection.isCurrent(call)).toBe(true);
  });

  it("drops an action's result, but keeps the access check's banner, when the reload moved the selection", () => {
    // The access check reloads the operator's locations; a lost location's replacement is followed,
    // not picked, so the check may still say why the desk moved.
    const selection = createDeskSelection();
    selection.pick("a");
    const check = selection.start("a");
    selection.follow("b");
    expect(selection.isCurrent(check)).toBe(false);
    expect(selection.notPickedSince(check)).toBe(true);
  });

  it("follows the first selection without dropping anything started for it", () => {
    const selection = createDeskSelection();
    selection.follow("a");
    const call = selection.start("a");
    selection.follow("a");
    expect(selection.isCurrent(call)).toBe(true);
  });

  it("runs an action's access check only while the action's result may still show", async () => {
    const selection = createDeskSelection();
    selection.pick("a");
    const call = selection.start("a");
    let runs = 0;
    const check = selection.checkWhileCurrent(call, () => {
      runs += 1;
      return "stop";
    });
    expect(await check?.()).toBe("stop");
    // Picked during the action: the check would start after the pick, so its own ticket can't tell.
    selection.pick("b");
    expect(await check?.()).toBe("retry");
    expect(runs).toBe(1);
  });

  it("keeps a missing access check missing (the Clinic tab has none)", () => {
    const selection = createDeskSelection();
    selection.pick("a");
    expect(selection.checkWhileCurrent(selection.start("a"), undefined)).toBeUndefined();
  });

  it("says which location is selected now", () => {
    const selection = createDeskSelection();
    selection.pick("a");
    selection.pick("b");
    expect(selection.isSelected("a")).toBe(false);
    expect(selection.isSelected("b")).toBe(true);
  });

  // QM-156: the note for a walk-in answered just after a pick belongs to the picked location.
  it("gives the selected location at once after a pick or a follow, and none before", () => {
    const selection = createDeskSelection();
    expect(selection.selectedId()).toBeNull();
    selection.pick("a");
    expect(selection.selectedId()).toBe("a");
    selection.follow("c");
    expect(selection.selectedId()).toBe("c");
  });

  it("treats a result started for another location than the selected one as stale", () => {
    const selection = createDeskSelection();
    selection.pick("b");
    expect(selection.isCurrent(selection.start("a"))).toBe(false);
  });
});
