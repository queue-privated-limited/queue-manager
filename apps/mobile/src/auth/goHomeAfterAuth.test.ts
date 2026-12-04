import { describe, expect, it, vi } from "vitest";
import { goHomeAfterAuth } from "./goHomeAfterAuth";

const fakeRouter = (canDismiss: boolean) => ({
  canDismiss: vi.fn(() => canDismiss),
  dismissAll: vi.fn(),
  replace: vi.fn(),
});

// QM-48: after sign-in/registration the stack must hold a single Home, not [Home, Home].
describe("goHomeAfterAuth", () => {
  it("pops back to the existing Home when the auth screen was pushed on top of it", () => {
    const router = fakeRouter(true);
    goHomeAfterAuth(router);
    expect(router.dismissAll).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("replaces the auth screen with Home when it was opened directly (deep link)", () => {
    const router = fakeRouter(false);
    goHomeAfterAuth(router);
    expect(router.replace).toHaveBeenCalledWith("/");
    expect(router.dismissAll).not.toHaveBeenCalled();
  });
});
