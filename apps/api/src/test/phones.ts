import { randomInt } from "node:crypto";

/**
 * An Indian mobile number no other test run uses (QM-213). Text alerts are capped per phone over
 * 24 hours across the whole database, so database tests that share a fixed number would count
 * against each other, across files running in parallel and across runs that left rows behind.
 */
export function uniqueIndianMobile(): string {
  return `+917${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`;
}
