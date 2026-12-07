import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiFetch, RequestTimeoutError, type ApiFetch } from "./apiFetch";

const URL = "https://api.test/api/v1/queue/my";

/** A fetch whose calls stay pending until the test settles them, and that honours abort like the real one. */
function controllableFetch() {
  const calls: Array<{
    init: RequestInit | undefined;
    respond: (res: Response) => void;
    fail: (err: unknown) => void;
  }> = [];
  const fetchImpl = vi.fn(
    (_input: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        calls.push({ init, respond: resolve, fail: reject });
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })));
      }),
  );
  return { fetchImpl, calls };
}

const ok = () => new Response("{}", { status: 200 });
const settled = (p: Promise<unknown>) => p.then(
  () => "resolved",
  (err: unknown) => err,
);

describe("createApiFetch (QM-70)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const build = (extra: Partial<Parameters<typeof createApiFetch>[0]> = {}) => {
    const net = controllableFetch();
    const onSlowChange = vi.fn();
    const apiFetch: ApiFetch = createApiFetch({
      fetchImpl: net.fetchImpl,
      onSlowChange,
      readTimeoutMs: 1_000,
      writeTimeoutMs: 3_000,
      readAttempts: 3,
      retryDelayMs: 100,
      slowAfterMs: 400,
      ...extra,
    });
    return { ...net, onSlowChange, apiFetch };
  };

  it("gives up on a write that gets no response, without sending it twice", async () => {
    const { apiFetch, fetchImpl, calls } = build();
    const result = settled(apiFetch(URL, { method: "POST", body: "{}" }));

    await vi.advanceTimersByTimeAsync(2_999);
    expect(calls[0]!.init?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await result).toBeInstanceOf(RequestTimeoutError);
    expect(calls[0]!.init?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a read that timed out and returns the answer once the server is up", async () => {
    const { apiFetch, fetchImpl, calls } = build();
    const result = apiFetch(URL);

    await vi.advanceTimersByTimeAsync(1_000); // first attempt times out
    await vi.advanceTimersByTimeAsync(100); // back-off
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    calls[1]!.respond(ok());

    expect((await result).status).toBe(200);
  });

  it("retries a read on a network error and on 502/503/504, up to the attempt limit", async () => {
    const { apiFetch, fetchImpl, calls } = build();
    const result = apiFetch(URL);

    calls[0]!.fail(new TypeError("Network request failed"));
    await vi.advanceTimersByTimeAsync(100);
    calls[1]!.respond(new Response("", { status: 503 }));
    await vi.advanceTimersByTimeAsync(200);
    calls[2]!.respond(new Response("", { status: 502 }));

    // The last attempt's answer is returned as is, so the screen can show its own error.
    expect((await result).status).toBe(502);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("throws the last error when every read attempt fails", async () => {
    const { apiFetch, fetchImpl } = build();
    const result = settled(apiFetch(URL));
    await vi.advanceTimersByTimeAsync(1_000 + 100 + 1_000 + 200 + 1_000);
    expect(await result).toBeInstanceOf(RequestTimeoutError);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not retry other statuses or failed writes", async () => {
    const read = build();
    const notFound = read.apiFetch(URL);
    read.calls[0]!.respond(new Response("", { status: 404 }));
    expect((await notFound).status).toBe(404);
    expect(read.fetchImpl).toHaveBeenCalledTimes(1);

    const write = build();
    const failed = settled(write.apiFetch(URL, { method: "PATCH" }));
    write.calls[0]!.fail(new TypeError("Network request failed"));
    expect(await failed).toBeInstanceOf(TypeError);
    const unavailable = write.apiFetch(URL, { method: "POST" });
    write.calls[1]!.respond(new Response("", { status: 503 }));
    expect((await unavailable).status).toBe(503);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(write.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("stops when the caller aborts, and never retries after that", async () => {
    const { apiFetch, fetchImpl, calls } = build();
    const caller = new AbortController();
    const result = settled(apiFetch(URL, { signal: caller.signal }));

    caller.abort();
    expect(calls[0]!.init?.signal?.aborted).toBe(true);
    expect(await result).toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("only times the wait for a response: a stream that is being read is left open", async () => {
    const { apiFetch, calls } = build();
    const caller = new AbortController();
    const result = apiFetch(URL, { signal: caller.signal });
    calls[0]!.respond(ok());
    await result;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls[0]!.init?.signal?.aborted).toBe(false);
    // The caller can still close it.
    caller.abort();
    expect(calls[0]!.init?.signal?.aborted).toBe(true);
  });

  it("honours a per-request timeout, and never gives up when it is null", async () => {
    const { apiFetch, calls } = build();
    const quick = settled(apiFetch(URL, { method: "POST", timeoutMs: 50 }));
    await vi.advanceTimersByTimeAsync(50);
    expect(await quick).toBeInstanceOf(RequestTimeoutError);

    const patient = apiFetch(URL, { method: "POST", timeoutMs: null });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls[1]!.init?.signal?.aborted).toBe(false);
    calls[1]!.respond(ok());
    expect((await patient).status).toBe(200);
    // The option is ours, not fetch's.
    expect(calls[1]!.init).not.toHaveProperty("timeoutMs");
  });

  it("reports a slow request (a cold start) until every slow request has finished", async () => {
    const { apiFetch, calls, onSlowChange } = build();
    const first = apiFetch(URL);
    await vi.advanceTimersByTimeAsync(399);
    expect(onSlowChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onSlowChange).toHaveBeenLastCalledWith(true);

    const second = apiFetch(URL, { method: "POST" });
    await vi.advanceTimersByTimeAsync(400);
    calls[0]!.respond(ok());
    await first;
    expect(onSlowChange).toHaveBeenCalledTimes(1); // still waiting on the second

    calls[1]!.respond(ok());
    await second;
    expect(onSlowChange).toHaveBeenLastCalledWith(false);
    expect(onSlowChange).toHaveBeenCalledTimes(2);
  });

  it("stays quiet for fast requests, and keeps reporting slow across retries", async () => {
    const { apiFetch, calls, onSlowChange } = build();
    const fast = apiFetch(URL);
    calls[0]!.respond(ok());
    await fast;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onSlowChange).not.toHaveBeenCalled();

    const waking = apiFetch(URL);
    await vi.advanceTimersByTimeAsync(1_000 + 100); // first attempt timed out; second is running
    expect(onSlowChange).toHaveBeenCalledTimes(1);
    expect(onSlowChange).toHaveBeenLastCalledWith(true);
    calls[2]!.respond(ok());
    await waking;
    expect(onSlowChange).toHaveBeenLastCalledWith(false);
  });

  it("does not let a request with no timeout hold the slow state", async () => {
    const { apiFetch, onSlowChange } = build();
    void apiFetch(URL, { method: "POST", timeoutMs: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onSlowChange).not.toHaveBeenCalled();
  });
});
