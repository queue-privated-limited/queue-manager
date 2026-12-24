/**
 * Test stand-in for Next's `after()` (QM-70). Outside a real request `after()` throws, so the
 * vitest setup swaps it for `queueAfterTask`: work scheduled for "after the response" is held here
 * until a test runs it with `runAfterTasks()`. Anything a test leaves queued is dropped, and a
 * request from a fenced test that has ended can't queue work into the next test (QM-198).
 */
import { whileTestRuns } from "./testFenceCore";

type AfterTask = () => unknown;

const queued: AfterTask[] = [];

export function queueAfterTask(task: AfterTask): void {
  whileTestRuns();
  queued.push(task);
}

export function pendingAfterTasks(): number {
  return queued.length;
}

/** Runs everything queued so far, the way Next does once the response has been sent. */
export async function runAfterTasks(): Promise<void> {
  await Promise.all(queued.splice(0).map((task) => task()));
}

export function dropAfterTasks(): void {
  queued.length = 0;
}
