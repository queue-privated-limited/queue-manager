import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { redact } from "../redactingReporter";
import { encodings, type Secret } from "../scanArtifacts";

/**
 * QM-145: the Android suite's helpers. Maestro runs the flows in `.maestro/` on a phone or an
 * emulator; src/android/runAndroid.ts sets up the run's data through the API (as the web suite's
 * global setup does), runs Maestro, tears the data down, then cleans and scans what Maestro wrote.
 *
 * Maestro prints a typed value only as the flow wrote it (`${MAESTRO_PASSWORD}`), but its own files
 * hold it evaluated: `commands.json` and `maestro.log` record every command after `${...}` is filled
 * in, and the log also records the flows' variables, MAESTRO_PASSWORD included. So every text file Maestro writes is redacted when the
 * run ends, and the artifact scan then proves no secret is left.
 */
export const APP_ID = "com.queuemanager.app";

/** An Android run's id: `android-` and CI's run id, or a random one locally. */
export function androidRunId(fromEnv: string | undefined, random = () => randomBytes(4).toString("hex")): string {
  const clean = (fromEnv ?? "").replace(/[^a-z0-9-]/gi, "").toLowerCase();
  return `android-${clean || random()}`;
}

/** The device to run on, from `adb devices`: the one asked for (ANDROID_SERIAL), or the only one. */
export function pickDevice(adbDevices: string, wanted?: string): string {
  const ready = adbDevices
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === "device")
    .map(([serial]) => serial!);
  if (wanted) {
    if (!ready.includes(wanted)) throw new Error(`Android device ${wanted} (ANDROID_SERIAL) isn't connected and authorised; see adb devices.`);
    return wanted;
  }
  if (ready.length === 1) return ready[0]!;
  if (ready.length === 0) {
    throw new Error("No Android phone or emulator is connected and authorised (adb devices). Connect the phone with USB debugging on, or start an emulator.");
  }
  throw new Error(`${ready.length} Android devices are connected: set ANDROID_SERIAL to the one to use.`);
}

/**
 * The values the flows read as `${NAME}`, passed as `-e NAME=value`. None is secret: the password
 * never goes on the command line, which other processes can read (`ps`, `/proc/<pid>/cmdline`); it
 * goes only in Maestro's environment (maestroEnv).
 */
export type FlowEnv = {
  VISITOR_EMAIL: string;
  DESK_EMAIL: string;
  VISIT_LOCATION: string;
  DESK_LOCATION: string;
};

/** `maestro test`'s arguments: the flows' values as `-e NAME=value`, and every output in `outputDir`. */
export function maestroArgs({ device, flowsDir, outputDir, env }: { device: string; flowsDir: string; outputDir: string; env: FlowEnv }): string[] {
  return [
    "test",
    "--no-ansi",
    "--device",
    device,
    "--test-output-dir",
    outputDir,
    "--debug-output",
    join(outputDir, "debug"),
    "--format",
    "JUNIT",
    "--output",
    join(outputDir, "report.xml"),
    ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
    flowsDir,
  ];
}

/** The flows type the password as `${MAESTRO_PASSWORD}`: Maestro reads `MAESTRO_*` variables from its environment. */
export const PASSWORD_VARIABLE = "MAESTRO_PASSWORD";

/**
 * Maestro's environment: telemetry and the update check off, and the password only as
 * MAESTRO_PASSWORD. The demo password's own variable is dropped; an environment, unlike the command
 * line, is readable only by the same user (and root).
 */
export function maestroEnv(base: NodeJS.ProcessEnv, password: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, MAESTRO_CLI_NO_ANALYTICS: "1", MAESTRO_DISABLE_UPDATE_CHECK: "true", [PASSWORD_VARIABLE]: password };
  delete env.E2E_DEMO_PASSWORD;
  return env;
}

/** Every form of the secrets a file may hold (raw, JSON-escaped, URL-encoded, base64). */
const secretForms = (secrets: Secret[]) => secrets.filter((s) => s.value).flatMap((s) => encodings(s.value));

/**
 * Replaces the secrets in what Maestro prints, a line at a time, so a value split across two chunks
 * is still found. `flush` writes what is left when the stream ends.
 */
export function lineRedactor(secrets: Secret[], write: (text: string) => void): { push: (chunk: string) => void; flush: () => void } {
  const forms = secretForms(secrets);
  let pending = "";
  return {
    push(chunk) {
      pending += chunk;
      const end = pending.lastIndexOf("\n");
      if (end < 0) return;
      write(redact(pending.slice(0, end + 1), forms));
      pending = pending.slice(end + 1);
    },
    flush() {
      if (pending) write(redact(pending, forms));
      pending = "";
    },
  };
}

/** True for a file that looks binary (a NUL byte near its start): screenshots and recordings. */
const isBinary = (data: Buffer) => data.subarray(0, 8192).includes(0);

/**
 * Replaces the secrets in every text file under `dir`, in place, and returns the files changed
 * (relative to `dir`). Screenshots are left: a password field shows dots.
 */
export function redactDirectory(dir: string, secrets: Secret[]): string[] {
  const forms = secretForms(secrets);
  const changed: string[] = [];
  const walk = (current: string) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return; // Nothing written (Maestro never started).
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      if (!entry.isFile()) continue;
      const data = readFileSync(path);
      if (isBinary(data)) continue;
      const text = data.toString("utf8");
      const clean = redact(text, forms);
      if (clean === text) continue;
      writeFileSync(path, clean);
      changed.push(relative(dir, path));
    }
  };
  walk(dir);
  return changed;
}
