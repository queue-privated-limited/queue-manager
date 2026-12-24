import { basename, dirname } from "node:path";
import type { ApiConfig } from "../env";
import { runLocationName } from "../globalSetup";
import { scanDirectories, type Finding, type Secret } from "../scanArtifacts";
import { APP_CHANNEL, APP_ID, buildChannel, deleteEarlierResults, maestroArgs, maestroEnv, pickDevice, redactDirectory } from "./maestro";

/**
 * QM-145: one Android run, with the outside world passed in (src/android/runAndroid.ts wires the
 * real adb, API and Maestro), so its order is tested: the data is always torn down, and Maestro's
 * files are always redacted and scanned, whatever failed before.
 */
export type AndroidRunDeps = {
  cfg: ApiConfig;
  /** ANDROID_SERIAL, if set. */
  wantedDevice?: string;
  flowsDir: string;
  /** This run's folder, `e2e/maestro-results/<run id>`; its parent holds only run folders. */
  outputDir: string;
  adb: (args: string[]) => string;
  makeOutputDir: (dir: string) => void;
  setUp: (cfg: ApiConfig) => Promise<unknown>;
  tearDown: (cfg: ApiConfig) => Promise<void>;
  /** The caller's environment; maestroEnv keeps only what Maestro needs and adds the password. */
  baseEnv: NodeJS.ProcessEnv;
  /** Runs `maestro` with these arguments and environment, printing its output redacted; resolves with its exit code. */
  maestro: (args: string[], env: NodeJS.ProcessEnv, secrets: Secret[]) => Promise<number>;
  /** True once the run was interrupted (Ctrl-C, SIGTERM, SIGHUP): Maestro doesn't start after that. */
  interrupted: () => boolean;
  log: (line: string) => void;
  error: (line: string) => void;
};

/** Runs the flows; resolves with the exit status: 0 only if every flow passed and nothing is left behind. */
export async function runAndroidSuite(deps: AndroidRunDeps): Promise<number> {
  const { cfg, outputDir } = deps;
  const device = pickDevice(deps.adb(["devices"]), deps.wantedDevice);
  // `pm path` prints nothing and, on Android 7 and later, exits 1 (adb throws) for a missing app.
  let installed = "";
  try {
    installed = deps.adb(["-s", device, "shell", "pm", "path", APP_ID]).trim();
  } catch {
    installed = "";
  }
  if (!installed) {
    throw new Error(`${APP_ID} isn't installed on ${device}: install the dev build (eas.json profile "dev").`);
  }
  // The app calls the API it was built for, whatever this runner's own URL is: never type the password
  // into a build for production.
  const apk = installed.split("\n")[0]!.trim().replace(/^package:/, "");
  let channel: string | null = null;
  try {
    channel = buildChannel(deps.adb(["-s", device, "exec-out", "unzip", "-p", apk, "AndroidManifest.xml"]));
  } catch {
    channel = null;
  }
  if (channel === null) {
    throw new Error(
      `the ${APP_ID} build's channel can't be read on ${device}, so it may call production: check adb and that the device has \`unzip\`, or install the dev build (eas.json profile "dev").`,
    );
  }
  if (channel !== APP_CHANNEL) {
    throw new Error(`the ${APP_ID} build on ${device} is on channel "${channel}", not "${APP_CHANNEL}": install the dev build (eas.json profile "dev").`);
  }
  // A run that was killed before it cleaned up left its folder unredacted: delete it.
  const earlier = deleteEarlierResults(dirname(outputDir), basename(outputDir));
  if (earlier.length > 0) deps.log(`android e2e: deleted ${earlier.length} earlier run folder(s) from ${dirname(outputDir)}`);
  deps.makeOutputDir(outputDir);
  const secrets: Secret[] = [{ label: "the demo password", value: cfg.demoPassword }];

  let status = 1;
  try {
    await deps.setUp(cfg);
    if (deps.interrupted()) throw new Error("interrupted before the flows started");
    deps.log(`android e2e: run ${cfg.runId} on ${device}`);
    status = await deps.maestro(
      maestroArgs({
        device,
        flowsDir: deps.flowsDir,
        outputDir,
        env: {
          VISITOR_EMAIL: cfg.visitorEmail,
          DESK_EMAIL: cfg.deskEmail,
          VISIT_LOCATION: runLocationName(cfg.runId, "visit"),
          DESK_LOCATION: runLocationName(cfg.runId, "desk"),
        },
      }),
      maestroEnv(deps.baseEnv, cfg.demoPassword),
      secrets,
    );
    if (deps.interrupted()) throw new Error("interrupted while the flows ran");
  } catch (error) {
    deps.error(`android e2e: ${(error as Error).message}`);
    status = 1;
  } finally {
    try {
      await deps.tearDown(cfg);
    } catch (error) {
      deps.error(
        `android e2e: deleting the run's E2E locations failed (${(error as Error).message}); a later run's setup deletes them once 45 minutes old.`,
      );
      status = 1;
    }
    try {
      const redacted = redactDirectory(outputDir, secrets);
      if (redacted.length > 0) deps.log(`android e2e: removed the password from ${redacted.length} file(s) Maestro wrote`);
    } catch (error) {
      // The scan below still runs, and fails the run on whatever is left.
      deps.error(`android e2e: redacting ${outputDir} failed (${(error as NodeJS.ErrnoException).code ?? "error"})`);
      status = 1;
    }
    let findings: Finding[];
    try {
      findings = scanDirectories([outputDir], secrets);
    } catch (error) {
      findings = [{ file: outputDir, label: `an unreadable file (${(error as NodeJS.ErrnoException).code ?? "error"})` }];
    }
    for (const { file, label, where } of findings) deps.error(`scan-artifacts: ${file} holds ${label}${where ? ` at ${where}` : ""}`);
    if (findings.length > 0) {
      deps.error(`scan-artifacts: FAILED. Delete ${outputDir} and don't share it.`);
      status = 1;
    } else {
      deps.log(`android e2e: results in ${outputDir} (scanned: no secret found)`);
    }
  }
  return status;
}
