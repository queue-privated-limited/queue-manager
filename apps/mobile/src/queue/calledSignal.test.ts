import { describe, expect, it, vi } from "vitest";
import {
  browserAlertPrompt,
  browserAlertState,
  callKey,
  calledNotification,
  calledTitle,
  callsToSignal,
  createCalledSignaller,
  MAX_REMEMBERED_CALLS,
  MAX_STORED_BYTES,
  parseSignalled,
  storedSize,
  rememberCalls,
  requestBrowserAlerts,
  showBrowserAlert,
  type CalledTicket,
  type NotificationApi,
  type SignalStore,
} from "./calledSignal";

const ticket = (overrides: Partial<CalledTicket> = {}): CalledTicket => ({
  id: "qe_1",
  status: "IN_PROGRESS",
  tokenNumber: 12,
  locationName: "Andheri West OPD",
  calledAt: "2026-12-09T10:00:00.000Z",
  ...overrides,
});

/** A store like localStorage, shared by every signaller made on it (two tabs, or a reopen). */
function memoryStore(initial: string | null = null) {
  let value = initial;
  const store: SignalStore & { value(): string | null } = {
    get: vi.fn(async () => value),
    set: vi.fn(async (next: string) => {
      value = next;
    }),
    value: () => value,
  };
  return store;
}

const effects = () => ({ vibrate: vi.fn(), notify: vi.fn() });

describe("callKey and callsToSignal", () => {
  it("keys a call on the ticket and the time it was called", () => {
    expect(callKey(ticket())).toBe("qe_1@2026-12-09T10:00:00.000Z");
    expect(callKey(ticket({ calledAt: null }))).toBe("qe_1@-");
    expect(callKey(ticket({ calledAt: undefined }))).toBe("qe_1@-");
  });

  it("picks tickets being called whose call hasn't been signalled", () => {
    const waiting = ticket({ id: "qe_2", status: "NOTIFIED" });
    const signalled = ticket({ id: "qe_3" });
    const fresh = ticket();
    expect(callsToSignal([waiting, signalled, fresh], new Set([callKey(signalled)]))).toEqual([fresh]);
  });
});

describe("parseSignalled and rememberCalls", () => {
  it("reads stored keys and treats anything unreadable as none", () => {
    expect(parseSignalled('["a","b"]')).toEqual(["a", "b"]);
    expect(parseSignalled('["a",3]')).toEqual(["a"]);
    expect(parseSignalled("{")).toEqual([]);
    expect(parseSignalled('{"a":1}')).toEqual([]);
    expect(parseSignalled(null)).toEqual([]);
  });

  it("keeps the newest keys, without duplicates", () => {
    expect(rememberCalls(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
    const many = Array.from({ length: MAX_REMEMBERED_CALLS }, (_, i) => `k${i}`);
    const next = rememberCalls(many, ["new"]);
    expect(next).toHaveLength(MAX_REMEMBERED_CALLS);
    expect(next[0]).toBe("k1");
    expect(next.at(-1)).toBe("new");
  });

  // The phone stores the list in expo-secure-store, which iOS limits to 2048 bytes a value.
  it("keeps the stored value well under the keystore's 2048-byte limit after many calls", () => {
    // A real key: a cuid and an ISO time, about 50 characters.
    const realKey = (i: number) => callKey(ticket({ id: `cmxftwd900007cuxgy7z5f${String(i).padStart(4, "0")}`, calledAt: new Date(Date.UTC(2026, 11, 9, 10, 0, i)).toISOString() }));
    let list: string[] = [];
    for (let i = 0; i < 500; i++) {
      list = rememberCalls(list, [realKey(i)]);
      expect(storedSize(list)).toBeLessThanOrEqual(MAX_STORED_BYTES);
    }
    expect(MAX_STORED_BYTES).toBeLessThanOrEqual(1024);
    expect(list.at(-1)).toBe(realKey(499));
    expect(list).toHaveLength(MAX_REMEMBERED_CALLS);

    // Oversized keys (a server that changed its ids) are trimmed by size, newest kept.
    const huge = Array.from({ length: 5 }, (_, i) => `${"x".repeat(400)}${i}`);
    const trimmed = rememberCalls(huge.slice(0, 4), [huge[4]!]);
    expect(storedSize(trimmed)).toBeLessThanOrEqual(MAX_STORED_BYTES);
    expect(trimmed.at(-1)).toBe(huge[4]);
  });
});

describe("createCalledSignaller: one signal per call", () => {
  it("vibrates and notifies once when the ticket is called", async () => {
    const fx = effects();
    const signaller = createCalledSignaller(memoryStore(), fx);
    expect(await signaller.check([ticket({ status: "NOTIFIED" })])).toEqual([]);
    expect(fx.vibrate).not.toHaveBeenCalled();

    expect(await signaller.check([ticket()])).toEqual([ticket()]);
    expect(fx.vibrate).toHaveBeenCalledTimes(1);
    expect(fx.notify).toHaveBeenCalledWith(ticket());
  });

  it("does not repeat on refresh, on reconnect, or when the app is reopened", async () => {
    const store = memoryStore();
    const fx = effects();
    const signaller = createCalledSignaller(store, fx);
    await signaller.check([ticket()]);
    await signaller.check([ticket()]); // a refresh
    await signaller.check([ticket()]); // a reconnect's catch-up

    // Reopened: a new signaller reading the same store.
    const reopened = effects();
    await createCalledSignaller(store, reopened).check([ticket()]);

    expect(fx.vibrate).toHaveBeenCalledTimes(1);
    expect(reopened.vibrate).not.toHaveBeenCalled();
    expect(reopened.notify).not.toHaveBeenCalled();
  });

  it("signals again when the desk undoes the call and calls again", async () => {
    const fx = effects();
    const signaller = createCalledSignaller(memoryStore(), fx);
    await signaller.check([ticket()]);
    await signaller.check([ticket({ status: "NOTIFIED" })]); // undone
    await signaller.check([ticket({ calledAt: "2026-12-09T10:04:00.000Z" })]); // called again
    expect(fx.vibrate).toHaveBeenCalledTimes(2);
  });

  it("signals a recall even when the app missed the undo in between", async () => {
    const fx = effects();
    const signaller = createCalledSignaller(memoryStore(), fx);
    await signaller.check([ticket()]);
    await signaller.check([ticket({ calledAt: "2026-12-09T10:04:00.000Z" })]);
    expect(fx.vibrate).toHaveBeenCalledTimes(2);
  });

  it("signals once when two refreshes land together", async () => {
    const fx = effects();
    const signaller = createCalledSignaller(memoryStore(), fx);
    await Promise.all([signaller.check([ticket()]), signaller.check([ticket()])]);
    expect(fx.vibrate).toHaveBeenCalledTimes(1);
  });

  it("still signals once per session when storage is blocked", async () => {
    const fx = effects();
    const blocked: SignalStore = {
      get: async () => {
        throw new Error("blocked");
      },
      set: async () => {
        throw new Error("blocked");
      },
    };
    const onStoreError = vi.fn();
    const signaller = createCalledSignaller(blocked, fx, onStoreError);
    await signaller.check([ticket()]);
    await signaller.check([ticket()]);
    expect(fx.vibrate).toHaveBeenCalledTimes(1);
    // The failure is reported, not silently dropped.
    expect(onStoreError).toHaveBeenCalledWith(new Error("blocked"));
  });

  it("keeps stopping repeats in this session when only the write fails (a value the keystore refuses)", async () => {
    const fx = effects();
    const onStoreError = vi.fn();
    const store: SignalStore = {
      get: async () => null,
      set: async () => {
        throw new Error("value too large");
      },
    };
    const signaller = createCalledSignaller(store, fx, onStoreError);
    await signaller.check([ticket()]);
    await signaller.check([ticket()]);
    expect(fx.vibrate).toHaveBeenCalledTimes(1);
    // Reported once: the second check had nothing new to save.
    expect(onStoreError).toHaveBeenCalledTimes(1);
  });

  it("counts stored bytes as UTF-8", () => {
    expect(storedSize(["a"])).toBe(5); // ["a"]
    expect(storedSize(["é"])).toBe(6);
  });

  it("remembers the call before it signals, and keeps going if the notification is refused", async () => {
    const store = memoryStore();
    const fx = { vibrate: vi.fn(), notify: vi.fn(() => {
      throw new TypeError("Illegal constructor");
    }) };
    await expect(createCalledSignaller(store, fx).check([ticket()])).resolves.toHaveLength(1);
    expect(parseSignalled(store.value())).toEqual([callKey(ticket())]);
    expect(fx.vibrate).toHaveBeenCalledTimes(1);
  });

  it("doesn't touch the store while nothing is being called", async () => {
    const store = memoryStore();
    await createCalledSignaller(store, effects()).check([ticket({ status: "WAITING" })]);
    expect(store.get).not.toHaveBeenCalled();
  });
});

describe("calledTitle and calledNotification", () => {
  it("titles the tab while a ticket is being called", () => {
    expect(calledTitle([ticket({ status: "NOTIFIED" })])).toBeNull();
    expect(calledTitle([ticket({ status: "COMPLETED" }), ticket()])).toBe("Your turn: token 12");
  });

  it("words the notification and tags it with the call", () => {
    expect(calledNotification(ticket())).toEqual({
      title: "It's your turn",
      body: "Token 12 at Andheri West OPD. Go to the counter now.",
      tag: "qm-called-qe_1@2026-12-09T10:00:00.000Z",
    });
    expect(calledNotification(ticket({ locationName: undefined })).body).toBe("Token 12. Go to the counter now.");
  });
});

describe("browser notifications", () => {
  const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";

  function fakeApi(permission: string, answer = permission) {
    const shown: Array<{ title: string; options?: { body?: string; tag?: string } }> = [];
    const Api = function (this: unknown, title: string, options?: { body?: string; tag?: string }) {
      shown.push({ title, options });
    } as unknown as NotificationApi & { permission: string };
    Object.assign(Api, { permission, requestPermission: vi.fn(async () => answer) });
    return { Api, shown };
  }

  it("offers notifications on a desktop browser that hasn't been asked, and never on a phone browser", () => {
    expect(browserAlertState(fakeApi("default").Api, DESKTOP)).toBe("default");
    expect(browserAlertState(fakeApi("granted").Api, DESKTOP)).toBe("granted");
    expect(browserAlertState(fakeApi("denied").Api, DESKTOP)).toBe("denied");
    expect(browserAlertState(fakeApi("default").Api, ANDROID)).toBe("unsupported");
    expect(browserAlertState(undefined, DESKTOP)).toBe("unsupported");
  });

  it("asks for permission and reports the answer, from a promise or a callback", async () => {
    expect(await requestBrowserAlerts(fakeApi("default", "granted").Api)).toBe("granted");
    expect(await requestBrowserAlerts(fakeApi("default", "denied").Api)).toBe("denied");
    const legacy = {
      permission: "default",
      requestPermission: (cb?: (p: string) => void) => cb?.("granted"),
    } as unknown as NotificationApi;
    expect(await requestBrowserAlerts(legacy)).toBe("granted");
  });

  it("shows the call's notification only when allowed", () => {
    const allowed = fakeApi("granted");
    expect(showBrowserAlert(allowed.Api, ticket())).toBe(true);
    expect(allowed.shown).toEqual([
      {
        title: "It's your turn",
        options: { body: "Token 12 at Andheri West OPD. Go to the counter now.", tag: "qm-called-qe_1@2026-12-09T10:00:00.000Z" },
      },
    ]);

    const notAsked = fakeApi("default");
    expect(showBrowserAlert(notAsked.Api, ticket())).toBe(false);
    expect(notAsked.shown).toEqual([]);
    expect(showBrowserAlert(undefined, ticket())).toBe(false);
  });

  it("offers the button only before the visitor has answered", () => {
    expect(browserAlertPrompt("default").offer).toBe(true);
    expect(browserAlertPrompt("granted")).toEqual({ text: "This browser will notify you when you're called.", offer: false });
    expect(browserAlertPrompt("denied").text).toMatch(/blocked/);
    expect(browserAlertPrompt("unsupported")).toEqual({
      text: "Keep this tab open: its title changes when you're called.",
      offer: false,
    });
  });
});
