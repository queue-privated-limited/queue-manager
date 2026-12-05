/**
 * Streaming support differs by platform: browsers expose `Response.body` as a readable stream,
 * while React Native's fetch has no readable body. Detect the body and a `TextDecoder` at runtime
 * (QM-47) instead of relying on DOM or Node global types, which TypeScript 6 no longer includes
 * by default.
 */
type ByteReader = { read(): Promise<{ done: boolean; value?: Uint8Array }> };
type StreamBody = { getReader(): ByteReader };
type TextDecoderLike = { decode(input?: Uint8Array, options?: { stream?: boolean }): string };

export type TextStream = {
  /** The next decoded chunk, or null when the stream has ended. */
  read(): Promise<string | null>;
};

export function openTextStream(response: unknown): TextStream | null {
  const body = (response as { body?: unknown } | null)?.body as Partial<StreamBody> | null | undefined;
  if (!body || typeof body.getReader !== "function") return null;
  const Decoder = (globalThis as { TextDecoder?: new () => TextDecoderLike }).TextDecoder;
  if (!Decoder) return null;

  const reader = body.getReader();
  const decoder = new Decoder();
  return {
    async read() {
      const { done, value } = await reader.read();
      if (done) return null;
      return decoder.decode(value, { stream: true });
    },
  };
}
