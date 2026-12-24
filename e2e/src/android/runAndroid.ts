import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { apiConfig } from "../env";
import { setUpRun } from "../globalSetup";
import { tearDownRun } from "../globalTeardown";
import type { Secret } from "../scanArtifacts";
import { androidRunId, lineRedactor } from "./maestro";
import { runAndroidSuite } from "./run";

/**
 * QM-145: `npm run e2e:android`. Runs the Maestro flows in `.maestro/` on the connected Android phone
 * or emulator against dev, with the run's own data (e2e/README.md, "Android suite"):
 *   1. picks the device (ANDROID_SERIAL, or the only one adb lists) and checks the dev build is installed;
 *   2. sets up as the web suite does: this run's `E2E android-<id> visit` and `... desk` locations at
 *      the demo clinic, the demo front desk assigned to the desk one, and the suite visitor's other
 *      tickets cancelled;
 *   3. runs `maestro test .maestro/` with the password only in its environment (MAESTRO_PASSWORD, never
 *      on the command line), telemetry off, printing its output redacted;
 *   4. always deletes the run's locations, then redacts what Maestro wrote and scans it (src/android/run.ts).
 * Exits 1 if a flow failed, the teardown failed or a secret is left in the results.
 */
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

let maestro: ChildProcess | null = null;
let interrupted = false;

// Maestro runs in the run's own folder, so anything the JVM writes to its working directory (a crash
// log holds its environment) is redacted and scanned with the rest.
function runMaestro(cwd: string, args: string[], env: NodeJS.ProcessEnv, secrets: Secret[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("maestro", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    maestro = child;
    const out = lineRedactor(secrets, (text) => process.stdout.write(text));
    const err = lineRedactor(secrets, (text) => process.stderr.write(text));
    child.stdout.setEncoding("utf8").on("data", out.push);
    child.stderr.setEncoding("utf8").on("data", err.push);
    child.on("error", (error: NodeJS.ErrnoException) => {
      console.error(error.code === "ENOENT" ? "maestro isn't installed: brew install mobile-dev-inc/tap/maestro (needs Java 17+)." : `maestro didn't start: ${error.code ?? "error"}`);
      resolve(1);
    });
    child.on("close", (code) => {
      maestro = null;
      out.flush();
      err.flush();
      resolve(code ?? 1);
    });
  });
}

// Each signal is passed on to Maestro. (Ctrl-C and a closed terminal's SIGHUP reach it anyway, as it
// shares the process group, but not when they are sent to this process alone.) This process stays to
// tear down, redact and scan; Maestro doesn't start after one.
// After a closed terminal, writing to it fails (EIO, EPIPE): ignore that, so cleanup still runs.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    interrupted = true;
    console.error(`android e2e: ${signal}; cleaning up...`);
    maestro?.kill("SIGTERM");
  });
}

// adb may start its server, which outlives the run: keep the password out of that environment.
const adbEnv = { ...process.env };
delete adbEnv.E2E_DEMO_PASSWORD;

async function main(): Promise<number> {
  const cfg = { ...apiConfig(), runId: androidRunId(process.env.E2E_RUN_ID) };
  const outputDir = `${ROOT}e2e/maestro-results/${cfg.runId}`;
  return runAndroidSuite({
    cfg,
    wantedDevice: process.env.ANDROID_SERIAL || undefined,
    flowsDir: `${ROOT}.maestro`,
    outputDir,
    adb: (args) => execFileSync("adb", args, { encoding: "utf8", env: adbEnv, stdio: ["ignore", "pipe", "pipe"] }),
    makeOutputDir: (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 }),
    setUp: setUpRun,
    tearDown: tearDownRun,
    baseEnv: process.env,
    maestro: (args, env, secrets) => runMaestro(outputDir, args, env, secrets),
    interrupted: () => interrupted,
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  });
}

main().then(
  (status) => process.exit(status),
  (error: Error) => {
    console.error(`android e2e: ${error.message}`);
    process.exit(1);
  },
);
