import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiConfig } from "../env";
import { runAndroidSuite, type AndroidRunDeps } from "./run";

const SECRET = "Demo-Secret-123";
const cfg: ApiConfig = {
  apiUrl: "https://api.dev.shubham-yadav.in/api/v1",
  demoPassword: SECRET,
  runId: "android-ab12cd34",
  visitorEmail: "e2e-visitor@queue-manager-dev.example",
  ownerEmail: "owner@aarey-hospital.example",
  deskEmail: "desk@aarey-hospital.example",
};

let dir = "";
let calls: string[];
let logs: string[];

/** What adb returns for an APK's binary manifest: its strings are UTF-16. */
const manifest = (channel: string) =>
  Buffer.from(`\u0003headers\u0000{"expo-channel-name":"${channel}"}\u0000more`, "utf16le").toString("utf8");

function deps(overrides: Partial<AndroidRunDeps> = {}): AndroidRunDeps {
  return {
    cfg,
    flowsDir: "/repo/.maestro",
    outputDir: dir,
    adb: (args) => {
      calls.push(`adb ${args.join(" ")}`);
      if (args[0] === "devices") return "List of devices attached\nRZCW30R0ZCY\tdevice\n";
      return args.includes("unzip") ? manifest("dev") : "package:/data/app/base.apk\n";
    },
    makeOutputDir: (path) => {
      calls.push("mkdir");
      mkdirSync(path, { recursive: true });
    },
    setUp: async () => void calls.push("setUp"),
    tearDown: async () => void calls.push("tearDown"),
    baseEnv: { PATH: "/bin", E2E_DEMO_PASSWORD: SECRET },
    maestro: async (_args, env) => {
      calls.push("maestro");
      // What Maestro writes: the evaluated password in its log.
      writeFileSync(join(dir, "maestro.log"), `env={MAESTRO_PASSWORD=${env.MAESTRO_PASSWORD}}`);
      return 0;
    },
    interrupted: () => false,
    log: (line) => logs.push(line),
    error: (line) => logs.push(`ERROR ${line}`),
    ...overrides,
  };
}

describe("an Android run (QM-145)", () => {
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), "qm145-run-")), "android-ab12cd34");
    calls = [];
    logs = [];
  });
  afterEach(() => rmSync(join(dir, ".."), { recursive: true, force: true }));

  it("sets up, runs the flows with the run's values, tears down, and leaves no password in what Maestro wrote", async () => {
    let args: string[] = [];
    let env: NodeJS.ProcessEnv = {};
    const status = await runAndroidSuite(
      deps({
        maestro: async (givenArgs, givenEnv) => {
          args = givenArgs;
          env = givenEnv;
          calls.push("maestro");
          writeFileSync(join(dir, "maestro.log"), `env={MAESTRO_PASSWORD=${givenEnv.MAESTRO_PASSWORD}}`);
          return 0;
        },
      }),
    );
    expect(status).toBe(0);
    expect(calls).toEqual(["adb devices", "adb -s RZCW30R0ZCY shell pm path com.queuemanager.app", "adb -s RZCW30R0ZCY exec-out unzip -p /data/app/base.apk AndroidManifest.xml", "mkdir", "setUp", "maestro", "tearDown"]);
    expect(args).toEqual(expect.arrayContaining(["VISIT_LOCATION=E2E android-ab12cd34 visit", "DESK_LOCATION=E2E android-ab12cd34 desk"]));
    expect(args).toEqual(expect.arrayContaining([`VISITOR_EMAIL=${cfg.visitorEmail}`, `DESK_EMAIL=${cfg.deskEmail}`]));
    // The password reaches Maestro only through its environment: argv is readable by other processes.
    expect(args.some((arg) => arg.includes(SECRET))).toBe(false);
    expect(env.MAESTRO_PASSWORD).toBe(SECRET);
    expect(env).not.toHaveProperty("E2E_DEMO_PASSWORD");
    expect(env.MAESTRO_CLI_NO_ANALYTICS).toBe("1");
    expect(readFileSync(join(dir, "maestro.log"), "utf8")).toBe("env={MAESTRO_PASSWORD=[redacted]}");
    expect(logs.join("\n")).not.toContain(SECRET);
    expect(logs.at(-1)).toMatch(/no secret found/);
  });

  it("fails when a flow fails, and still tears down and cleans up", async () => {
    const status = await runAndroidSuite(deps({ maestro: async () => (calls.push("maestro"), 1) }));
    expect(status).toBe(1);
    expect(calls.slice(-2)).toEqual(["maestro", "tearDown"]);
  });

  it("tears down even when setup fails half-way, and reports it without the password", async () => {
    const status = await runAndroidSuite(
      deps({
        setUp: async () => {
          calls.push("setUp");
          throw new Error("POST /locations answered 500");
        },
      }),
    );
    expect(status).toBe(1);
    expect(calls).not.toContain("maestro");
    expect(calls.at(-1)).toBe("tearDown");
    expect(logs).toContain("ERROR android e2e: POST /locations answered 500");
  });

  it("fails when the teardown fails, even after the flows passed", async () => {
    const status = await runAndroidSuite(
      deps({
        tearDown: async () => {
          throw new Error("DELETE /locations/x answered 503");
        },
      }),
    );
    expect(status).toBe(1);
    expect(logs.some((line) => line.startsWith("ERROR android e2e: deleting the run's E2E locations failed (DELETE"))).toBe(true);
  });

  it("fails when the scan still finds a secret the redaction can't remove (a token pattern)", async () => {
    const status = await runAndroidSuite(
      deps({
        maestro: async () => {
          writeFileSync(join(dir, "commands.json"), '{"header":"Bearer abcdefghijklmnopqrstuvwxyz0123"}');
          return 0;
        },
      }),
    );
    expect(status).toBe(1);
    expect(logs).toContain("ERROR scan-artifacts: FAILED. Delete " + dir + " and don't share it.");
  });

  it("stops before touching dev when the app isn't installed or no device is ready", async () => {
    await expect(runAndroidSuite(deps({ adb: (args) => (args[0] === "devices" ? "List of devices attached\nX\tdevice\n" : "") }))).rejects.toThrow(
      /com.queuemanager.app isn't installed on X/,
    );
    // Android 7 and later: `pm path` exits 1 for a missing app, so adb throws.
    const failing = (args: string[]) => {
      if (args[0] === "devices") return "List of devices attached\nX\tdevice\n";
      throw new Error("Command failed: adb -s X shell pm path com.queuemanager.app");
    };
    await expect(runAndroidSuite(deps({ adb: failing }))).rejects.toThrow(/com.queuemanager.app isn't installed on X/);
    await expect(runAndroidSuite(deps({ adb: () => "List of devices attached\n\n" }))).rejects.toThrow(/No Android phone or emulator/);
    expect(calls).not.toContain("setUp");
  });

  it.each([
    ["a production build", () => manifest("production"), /channel "production"/],
    ["a preview build", () => manifest("preview"), /channel "preview"/],
    ["a build with no channel", () => "no channel here", /channel can't be read/],
    ["a manifest adb can't read", () => { throw new Error("Command failed: unzip"); }, /channel can't be read/],
  ])("refuses %s before touching dev or typing the password", async (_name, read, message) => {
    const adb = (args: string[]) => {
      if (args[0] === "devices") return "List of devices attached\nX\tdevice\n";
      return args.includes("unzip") ? read() : "package:/data/app/base.apk\n";
    };
    await expect(runAndroidSuite(deps({ adb }))).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });

  it("fails when interrupted while the flows run, even if Maestro exits 0", async () => {
    let interrupted = false;
    const status = await runAndroidSuite(
      deps({
        interrupted: () => interrupted,
        maestro: async () => {
          interrupted = true;
          return 0;
        },
      }),
    );
    expect(status).toBe(1);
    expect(calls.at(-1)).toBe("tearDown");
  });

  it("doesn't start Maestro once interrupted during setup, and still tears down and scans", async () => {
    const status = await runAndroidSuite(deps({ interrupted: () => true }));
    expect(status).toBe(1);
    expect(calls).not.toContain("maestro");
    expect(calls.at(-1)).toBe("tearDown");
    expect(logs).toContain("ERROR android e2e: interrupted before the flows started");
    expect(logs.at(-1)).toMatch(/no secret found/);
  });

  it("deletes earlier runs' folders, which a killed run may have left unredacted, before it starts", async () => {
    const parent = join(dir, "..");
    mkdirSync(join(parent, "android-killed"), { recursive: true });
    writeFileSync(join(parent, "android-killed", "maestro.log"), `MAESTRO_PASSWORD=${SECRET}`);
    const hourAgo = new Date(Date.now() - 61 * 60_000);
    utimesSync(join(parent, "android-killed"), hourAgo, hourAgo);
    expect(await runAndroidSuite(deps())).toBe(0);
    expect(existsSync(join(parent, "android-killed"))).toBe(false);
    expect(existsSync(dir)).toBe(true);
    expect(logs).toContain(`android e2e: deleted 1 earlier run folder(s) from ${parent}`);
  });

  it("still scans, and fails, when redacting fails", async () => {
    const status = await runAndroidSuite(
      deps({
        maestro: async () => {
          // A file Maestro left unreadable: neither the redaction nor the scan can read it.
          writeFileSync(join(dir, "commands.json"), `{"text":"${SECRET}"}`);
          chmodSync(join(dir, "commands.json"), 0o200);
          return 0;
        },
      }),
    );
    chmodSync(join(dir, "commands.json"), 0o600);
    expect(status).toBe(1);
    expect(logs.some((line) => line.startsWith("ERROR android e2e: redacting"))).toBe(true);
    expect(logs.some((line) => line.includes("holds an unreadable file (EACCES)"))).toBe(true);
  });
});
