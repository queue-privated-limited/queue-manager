import { describe, expect, it } from "vitest";
import { phoneSaveResult } from "./phoneSave";

describe("phoneSaveResult (QM-115)", () => {
  it("shows the saved number and says it was saved when the field wasn't edited during the save", () => {
    expect(phoneSaveResult({ sent: " 9876543210 ", current: " 9876543210 ", saved: "+919876543210" })).toEqual({
      phone: "+919876543210",
      message: "Phone number saved.",
    });
  });

  it("keeps an edit made while saving and names the number that was saved", () => {
    expect(phoneSaveResult({ sent: "9876543210", current: "9123456780", saved: "+919876543210" })).toEqual({
      phone: "9123456780",
      message: "Saved +919876543210. Press Save phone to save 9123456780.",
    });
  });

  it("keeps an edit that clears the field while saving", () => {
    expect(phoneSaveResult({ sent: "9876543210", current: "  ", saved: "+919876543210" })).toEqual({
      phone: "  ",
      message: "Saved +919876543210. The number you entered since then isn't saved.",
    });
  });

  it("says saved when the edit already matches the saved number", () => {
    expect(phoneSaveResult({ sent: "9876543210", current: "+919876543210 ", saved: "+919876543210" })).toEqual({
      phone: "+919876543210",
      message: "Phone number saved.",
    });
  });

  it("says saved when the edit is the saved number written another way", () => {
    expect(phoneSaveResult({ sent: "9876500001", current: "98765 00001", saved: "+919876500001" })).toEqual({
      phone: "+919876500001",
      message: "Phone number saved.",
    });
  });
});
