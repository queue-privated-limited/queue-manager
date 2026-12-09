/**
 * "You're being called" in the open app (QM-68): a phone vibrates, a browser tab changes its title
 * and, if the visitor allowed it, shows a notification. One signal per call: a call is keyed on the
 * ticket and the time the desk made it (`calledAt`), and keys already signalled are stored, so a
 * refresh, a reconnect or reopening the app doesn't repeat it, while a call undone and made again
 * (a new `calledAt`) signals again. Plain module with the platform passed in, so it can be tested.
 */

/** The parts of a ticket the signal reads. */
export interface CalledTicket {
  id: string;
  status: string;
  tokenNumber: number;
  locationName?: string;
  calledAt?: string | null;
}

/** Where signalled calls are remembered: localStorage on the web, the keystore on a phone. */
export interface SignalStore {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
}

export interface SignalEffects {
  /** Vibrate the device, where it can. */
  vibrate(): void;
  /** Show a system notification for the call, where allowed. */
  notify(ticket: CalledTicket): void;
}

export const CALLED_SIGNALS_KEY = "qm.calledSignals";
/**
 * Calls remembered; old ones drop off. A visitor holds at most a few tickets a day, and only a
 * ticket still being called needs its key. The list is one stored value, and the phone keeps it in
 * expo-secure-store, which iOS limits to 2048 bytes a value, so it is also capped well under that.
 */
export const MAX_REMEMBERED_CALLS = 15;
export const MAX_STORED_BYTES = 1024;
/** Short, long enough to feel in a pocket: buzz, pause, buzz (Android; iOS gives one buzz). */
export const VIBRATION_PATTERN = [0, 500, 250, 500];

/** One call of one ticket. A ticket called before `calledAt` existed counts as a single call. */
export function callKey(ticket: CalledTicket): string {
  return `${ticket.id}@${ticket.calledAt ?? "-"}`;
}

/** The tickets being called now that haven't been signalled for this call yet. */
export function callsToSignal(tickets: readonly CalledTicket[], signalled: ReadonlySet<string>): CalledTicket[] {
  return tickets.filter((t) => t.status === "IN_PROGRESS" && !signalled.has(callKey(t)));
}

/** Stored keys; anything unreadable counts as nothing signalled yet. */
export function parseSignalled(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/** Bytes of the stored value (UTF-8). */
export function storedSize(keys: readonly string[]): number {
  let bytes = 0;
  for (const ch of JSON.stringify(keys)) {
    const code = ch.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * Adds keys to the list, newest last, keeping the most recent ones: at most `max`, and few enough
 * that the stored value stays within MAX_STORED_BYTES.
 */
export function rememberCalls(previous: readonly string[], keys: readonly string[], max = MAX_REMEMBERED_CALLS): string[] {
  const next = previous.filter((k) => !keys.includes(k)).concat(keys);
  let kept = next.slice(Math.max(0, next.length - max));
  while (kept.length > 1 && storedSize(kept) > MAX_STORED_BYTES) kept = kept.slice(1);
  return kept;
}

/** The browser tab's title while a ticket is being called; null when none is. */
export function calledTitle(tickets: readonly CalledTicket[]): string | null {
  const called = tickets.find((t) => t.status === "IN_PROGRESS");
  return called ? `Your turn: token ${called.tokenNumber}` : null;
}

/** What the notification says. Its tag is the call, so two open tabs show one notification. */
export function calledNotification(ticket: CalledTicket): { title: string; body: string; tag: string } {
  return {
    title: "It's your turn",
    body: `Token ${ticket.tokenNumber}${ticket.locationName ? ` at ${ticket.locationName}` : ""}. Go to the counter now.`,
    tag: `qm-called-${callKey(ticket)}`,
  };
}

export interface CalledSignaller {
  /** Signals each new call among `tickets` once; returns the tickets signalled. */
  check(tickets: readonly CalledTicket[]): Promise<CalledTicket[]>;
}

/**
 * Checks run one after another, and a call is remembered before its signal fires, so two quick
 * refreshes can't both signal it. The store is read on every check: another tab may have
 * signalled the call already.
 */
export function createCalledSignaller(
  store: SignalStore,
  effects: SignalEffects,
  /** Told when the store can't be read or written; repeats are then stopped for this session only. */
  onStoreError: (error: unknown) => void = () => undefined,
): CalledSignaller {
  /**
   * Calls signalled in this session. Updated before the store is written and never cleared, so a
   * call is signalled once while the app is open even if the store fails.
   */
  const local = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  async function run(tickets: readonly CalledTicket[]): Promise<CalledTicket[]> {
    if (!tickets.some((t) => t.status === "IN_PROGRESS")) return [];
    let stored: string[] = [];
    try {
      stored = parseSignalled(await store.get());
    } catch (error) {
      // unreadable store: this session's memory still stops repeats while the app is open
      onStoreError(error);
    }
    const due = callsToSignal(tickets, new Set([...stored, ...local]));
    if (due.length === 0) return [];
    const keys = due.map(callKey);
    keys.forEach((k) => local.add(k));
    try {
      await store.set(JSON.stringify(rememberCalls(stored, keys)));
    } catch (error) {
      // storage blocked: repeats are stopped for this session only
      onStoreError(error);
    }
    effects.vibrate();
    for (const ticket of due) {
      try {
        effects.notify(ticket);
      } catch {
        // the browser refused the notification: the screen and title still say it
      }
    }
    return due;
  }

  return {
    check(tickets) {
      const result = queue.then(() => run(tickets));
      queue = result.catch(() => undefined);
      return result;
    },
  };
}

/** Browser notifications for this page: what the visitor can be offered. */
export type BrowserAlertState = "unsupported" | "default" | "granted" | "denied";

/** The parts of the browser's Notification API used here. */
export interface NotificationApi {
  readonly permission: string;
  requestPermission(callback?: (permission: string) => void): Promise<string> | void;
  new (title: string, options?: { body?: string; tag?: string }): unknown;
}

/**
 * Whether this browser can show the page's notifications. Phone browsers are left out: Android
 * Chrome only shows them through a service worker, which the app doesn't have, and iOS Safari only
 * for an app added to the home screen. There the vibration (Android), the title and the screen
 * carry the signal.
 */
export function browserAlertState(api: NotificationApi | undefined, userAgent = ""): BrowserAlertState {
  if (!api || /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return "unsupported";
  const p = api.permission;
  return p === "granted" || p === "denied" ? p : "default";
}

/** Asks for permission; only ever called from the visitor's tap. Old browsers use a callback. */
export async function requestBrowserAlerts(api: NotificationApi): Promise<BrowserAlertState> {
  try {
    const answer = await new Promise<string>((resolve) => {
      const maybe = api.requestPermission(resolve);
      if (maybe && typeof maybe.then === "function") void maybe.then(resolve, () => resolve(api.permission));
    });
    return answer === "granted" || answer === "denied" ? answer : "default";
  } catch {
    return browserAlertState(api);
  }
}

/** Shows the call's notification if the visitor allowed them; throws if the browser refuses. */
export function showBrowserAlert(api: NotificationApi | undefined, ticket: CalledTicket): boolean {
  if (!api || api.permission !== "granted") return false;
  const { title, body, tag } = calledNotification(ticket);
  new api(title, { body, tag });
  return true;
}

/** The line under a waiting ticket about browser notifications, and whether to offer the button. */
export function browserAlertPrompt(state: BrowserAlertState): { text: string; offer: boolean } {
  switch (state) {
    case "default":
      return { text: "Get a notification from this browser when you're called, even in another tab.", offer: true };
    case "granted":
      return { text: "This browser will notify you when you're called.", offer: false };
    case "denied":
      return {
        text: "Notifications are blocked for this site in your browser's settings. Keep this tab open: its title changes when you're called.",
        offer: false,
      };
    default:
      return { text: "Keep this tab open: its title changes when you're called.", offer: false };
  }
}
