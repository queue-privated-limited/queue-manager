import type { ApiConfig } from "../env";
import { runLocationName } from "../globalSetup";
import { scanDirectories, type Secret } from "../scanArtifacts";
import { APP_ID, maestroArgs, maestroEnv, pickDevice, redactDirectory } from "./maestro";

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
  outputDir: string;
  adb: (args: string[]) => string;
  makeOutputDir: (dir: string) => void;
  setUp: (cfg: ApiConfig) => Promise<unknown>;
  tearDown: (cfg: ApiConfig) => Promise<void>;
  /** The environment Maestro starts from (process.env); maestroEnv adds the password and drops E2E_DEMO_PASSWORD. */
  baseEnv: NodeJS.ProcessEnv;
  /** Runs `maestro` with these arguments and environment, printing its output redacted; resolves with its exit code. */
  maestro: (args: string[], env: NodeJS.ProcessEnv, secrets: Secret[]) => Promise<number>;
  log: (line: string) => void;
  error: (line: string) => void;
};

/** Runs the flows; resolves with the exit status: 0 only if every flow passed and nothing is left behind. */
export async function runAndroidSuite(deps: AndroidRunDeps): Promise<number> {
  const { cfg, outputDir } = deps;
  const device = pickDevice(deps.adb(["devices"]), deps.wantedDevice);
  if (!deps.adb(["-s", device, "shell", "pm", "path", APP_ID]).trim()) {
    throw new Error(`${APP_ID} isn't installed on ${device}: install the dev build (eas.json profile "dev").`);
  }
  deps.makeOutputDir(outputDir);
  const secrets: Secret[] = [{ label: "the demo password", value: cfg.demoPassword }];

  let status = 1;
  try {
    await deps.setUp(cfg);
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
    const redacted = redactDirectory(outputDir, secrets);
    if (redacted.length > 0) deps.log(`android e2e: removed the password from ${redacted.length} file(s) Maestro wrote`);
    const findings = scanDirectories([outputDir], secrets);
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
