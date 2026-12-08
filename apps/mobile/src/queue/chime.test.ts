import { describe, expect, it } from "vitest";
import { CHIME_MUTED_KEY, createChime, readFlag, writeFlag, type ChimeAudioContext, type FlagStorage } from "./chime";

// QM-73: the new-arrival chime plays only when allowed, and its mute survives a reload.
function fakeAudio(initialState = "suspended") {
  const played: number[] = [];
  let created = 0;
  let closed = 0;
  class FakeContext implements ChimeAudioContext {
    state = initialState;
    currentTime = 5;
    destination = {};
    constructor() {
      created += 1;
    }
    async resume() {
      this.state = "running";
    }
    async close() {
      closed += 1;
      this.state = "closed";
    }
    createOscillator() {
      return {
        type: "",
        frequency: { setValueAtTime: (hz: number) => played.push(hz) },
        connect: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      };
    }
    createGain() {
      const param = { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined };
      return { gain: param, connect: () => undefined };
    }
  }
  return { AudioContext: FakeContext, played, created: () => created, closed: () => closed };
}

function memoryStorage(initial: Record<string, string> = {}): FlagStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}

const blockedStorage: FlagStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
};

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

describe("createChime", () => {
  it("is silent before the page gets a click or key press", () => {
    const audio = fakeAudio();
    const chime = createChime({ AudioContext: audio.AudioContext, storage: memoryStorage() });
    expect(chime.play()).toBe(false);
    expect(audio.created()).toBe(0);
  });

  it("plays two notes once unlocked", async () => {
    const audio = fakeAudio();
    const chime = createChime({ AudioContext: audio.AudioContext, storage: memoryStorage() });
    chime.unlock();
    await settle();
    expect(chime.play()).toBe(true);
    expect(audio.played).toEqual([880, 1320]);
  });

  it("creates one audio context however often it is unlocked", async () => {
    const audio = fakeAudio();
    const chime = createChime({ AudioContext: audio.AudioContext });
    chime.unlock();
    chime.unlock();
    await settle();
    expect(audio.created()).toBe(1);
  });

  it("stays silent while the browser keeps audio suspended", () => {
    const audio = fakeAudio("suspended");
    // resume() never settles: the browser has not allowed audio yet.
    audio.AudioContext.prototype.resume = () => new Promise(() => undefined);
    const chime = createChime({ AudioContext: audio.AudioContext });
    chime.unlock();
    expect(chime.play()).toBe(false);
  });

  it("is silent when muted, and remembers it", async () => {
    const storage = memoryStorage();
    const audio = fakeAudio("running");
    const chime = createChime({ AudioContext: audio.AudioContext, storage });
    chime.unlock();
    chime.setMuted(true);
    expect(chime.play()).toBe(false);
    expect(storage.data[CHIME_MUTED_KEY]).toBe("1");
    expect(createChime({ AudioContext: audio.AudioContext, storage }).muted).toBe(true);
  });

  it("starts unmuted, and still mutes for this page, when storage is blocked", () => {
    const audio = fakeAudio("running");
    const chime = createChime({ AudioContext: audio.AudioContext, storage: blockedStorage });
    expect(chime.muted).toBe(false);
    chime.unlock();
    chime.setMuted(true);
    expect(chime.muted).toBe(true);
    expect(chime.play()).toBe(false);
  });

  it("releases its audio context on close, and makes a new one when unlocked again", async () => {
    const audio = fakeAudio();
    const chime = createChime({ AudioContext: audio.AudioContext });
    chime.unlock();
    await settle();
    chime.close();
    await settle();
    expect(audio.closed()).toBe(1);
    expect(chime.play()).toBe(false);
    chime.unlock();
    await settle();
    expect(audio.created()).toBe(2);
    expect(chime.play()).toBe(true);
    chime.close();
    chime.close();
    await settle();
    expect(audio.closed()).toBe(2);
  });

  it("does nothing where Web Audio is missing", () => {
    createChime({}).close();
    const chime = createChime({});
    chime.unlock();
    expect(chime.play()).toBe(false);
  });
});

describe("readFlag / writeFlag", () => {
  it("reads false when unset or blocked", () => {
    expect(readFlag(memoryStorage(), "k")).toBe(false);
    expect(readFlag(blockedStorage, "k")).toBe(false);
    expect(readFlag(undefined, "k")).toBe(false);
  });

  it("round-trips a setting", () => {
    const storage = memoryStorage();
    writeFlag(storage, "k", true);
    expect(readFlag(storage, "k")).toBe(true);
    writeFlag(storage, "k", false);
    expect(readFlag(storage, "k")).toBe(false);
    expect(() => writeFlag(blockedStorage, "k", true)).not.toThrow();
  });
});
