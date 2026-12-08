/**
 * The desk's new-arrival chime (QM-73), web only: two short sine notes made with the Web Audio
 * API, so there is no sound file and no new dependency. Plain module with the browser passed in,
 * so it can be tested.
 *
 * Browsers start audio suspended until the page gets a click or key press, so `unlock` is called
 * from the first one; until then, and whenever the browser suspends audio again, `play` stays
 * silent rather than queueing sounds that would all play at once later.
 */

/** The parts of an AudioContext the chime uses. */
export interface ChimeAudioContext {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): {
    type: string;
    frequency: { setValueAtTime(value: number, time: number): unknown };
    connect(node: unknown): unknown;
    start(when: number): void;
    stop(when: number): void;
  };
  createGain(): {
    gain: {
      setValueAtTime(value: number, time: number): unknown;
      linearRampToValueAtTime(value: number, time: number): unknown;
      exponentialRampToValueAtTime(value: number, time: number): unknown;
    };
    connect(node: unknown): unknown;
  };
}

/** localStorage, as far as the desk's settings use it. */
export interface FlagStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const CHIME_MUTED_KEY = "qm.desk.chimeMuted";
export const SHORTCUTS_OFF_KEY = "qm.desk.shortcutsOff";

/** A stored on/off setting; false when unset or when storage is blocked (private mode, policy). */
export function readFlag(storage: FlagStorage | undefined, key: string): boolean {
  try {
    return storage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeFlag(storage: FlagStorage | undefined, key: string, on: boolean): void {
  try {
    storage?.setItem(key, on ? "1" : "0");
  } catch {
    // storage blocked: the setting holds for this page view only
  }
}

/** The notes: A5 then E6, each this long, the second starting as the first ends. */
const NOTES_HZ = [880, 1320] as const;
const NOTE_S = 0.12;
const PEAK_GAIN = 0.2;

export interface Chime {
  /** Creates or resumes audio; call from a click or key press. */
  unlock(): void;
  /** Plays the chime; false when muted, not unlocked yet or the browser has audio suspended. */
  play(): boolean;
  readonly muted: boolean;
  setMuted(muted: boolean): void;
  /** Releases the audio context; a later `unlock` makes a new one. */
  close(): void;
}

export function createChime(env: {
  /** The browser's AudioContext constructor; none where Web Audio is missing. */
  AudioContext?: new () => ChimeAudioContext;
  storage?: FlagStorage;
}): Chime {
  let ctx: ChimeAudioContext | null = null;
  let muted = readFlag(env.storage, CHIME_MUTED_KEY);

  return {
    unlock() {
      if (!env.AudioContext) return;
      try {
        ctx ??= new env.AudioContext();
        if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      } catch {
        // Web Audio refused (e.g. too many contexts): the desk works without the chime
      }
    },
    play() {
      if (muted || !ctx || ctx.state !== "running") return false;
      const start = ctx.currentTime;
      NOTES_HZ.forEach((hz, i) => {
        const at = start + i * NOTE_S;
        const osc = ctx!.createOscillator();
        const gain = ctx!.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(hz, at);
        // A quick rise and an exponential fall, so the note doesn't click on or off.
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.linearRampToValueAtTime(PEAK_GAIN, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_S);
        osc.connect(gain);
        gain.connect(ctx!.destination);
        osc.start(at);
        osc.stop(at + NOTE_S);
      });
      return true;
    },
    get muted() {
      return muted;
    },
    setMuted(next) {
      muted = next;
      writeFlag(env.storage, CHIME_MUTED_KEY, next);
    },
    close() {
      const closing = ctx;
      ctx = null;
      void closing?.close().catch(() => undefined);
    },
  };
}

/** The browser's chime; the mobile tsconfig has no DOM lib, so the APIs are reached via globalThis. */
export function browserChime(): Chime {
  const g = globalThis as {
    AudioContext?: new () => ChimeAudioContext;
    webkitAudioContext?: new () => ChimeAudioContext;
  };
  return createChime({ AudioContext: g.AudioContext ?? g.webkitAudioContext, storage: browserStorage() });
}

/** localStorage, or undefined where reading it throws (some browsers block it outright). */
export function browserStorage(): FlagStorage | undefined {
  try {
    return (globalThis as { localStorage?: FlagStorage }).localStorage;
  } catch {
    return undefined;
  }
}
