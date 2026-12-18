import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "vitest";

/**
 * The fence's signal, kept apart from `testFence.ts` so `after-response.ts`, which every test file
 * loads, can check it without loading the Prisma client. Tests import everything from `testFence.ts`.
 */
const testRun = new AsyncLocalStorage<AbortSignal>();

/**
 * Vitest's `it`, with the body run under a signal that aborts when the test ends. It takes only a
 * name, a body and a timeout: no `.each`, `.skip`, `.only` or options object.
 */
export const it = (name: string, fn: (context: TestContext) => unknown, timeout?: number): void =>
  test(
    name,
    (context) => {
      const ended = new AbortController();
      context.onTestFinished(() => ended.abort(new Error("This request outlived its test, which has ended")));
      return testRun.run(ended.signal, () => fn(context));
    },
    timeout,
  );

/** Throws if this call comes from a fenced test that has ended. Does nothing anywhere else. */
export function whileTestRuns(): void {
  testRun.getStore()?.throwIfAborted();
}

/**
 * `fn`, refusing a call from a test that has ended before `fn` runs. For route handlers and test
 * doubles. The refusal is thrown synchronously, so an awaited call rejects as usual.
 */
export const fenced =
  <A extends unknown[], R>(fn: (...args: A) => R) =>
  (...args: A): R => {
    whileTestRuns();
    return fn(...args);
  };
