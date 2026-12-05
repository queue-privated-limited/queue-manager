import { describe, expect, it } from "vitest";
import { openTextStream } from "./streamReader";

// QM-47: SSE reading must not rely on Node's types leaking into the app; detect at runtime.
describe("openTextStream", () => {
  it("reads a streamed body as decoded text chunks", async () => {
    // A browser-like body: a reader yielding ASCII bytes in two chunks.
    const chunks = ["data: one\n\n", "data: two\n\n"].map((t) => Uint8Array.from(t, (c) => c.charCodeAt(0)));
    const body = {
      getReader: () => ({
        read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true }),
      }),
    };
    const stream = openTextStream({ body });
    expect(stream).not.toBeNull();
    let text = "";
    for (let chunk = await stream!.read(); chunk !== null; chunk = await stream!.read()) text += chunk;
    expect(text).toBe("data: one\n\ndata: two\n\n");
  });

  it("returns null when the platform gives no readable body (React Native fetch), so callers poll", () => {
    expect(openTextStream({ body: null })).toBeNull();
    expect(openTextStream({})).toBeNull();
    expect(openTextStream({ body: { notAReader: true } })).toBeNull();
  });

  it("returns null when there is no TextDecoder, even with a readable body", () => {
    const g = globalThis as { TextDecoder?: unknown };
    const saved = g.TextDecoder;
    g.TextDecoder = undefined;
    try {
      expect(openTextStream({ body: { getReader: () => ({ read: async () => ({ done: true }) }) } })).toBeNull();
    } finally {
      g.TextDecoder = saved;
    }
  });
});
