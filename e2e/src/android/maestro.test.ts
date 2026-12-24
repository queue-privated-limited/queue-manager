import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { scanDirectories } from "../scanArtifacts";
import { APP_ID, PASSWORD_VARIABLE, RESULTS_IN_USE_MS, androidRunId, deleteEarlierResults, lineRedactor, maestroArgs, maestroEnv, pickDevice, redactDirectory } from "./maestro";

const SECRET = "Demo-Secret-123";
const secrets = [{ label: "the demo password", value: SECRET }];

describe("Android runs (QM-145)", () => {
  it("names a run android-<CI run id>, or android-<random> locally, safe for a location name", () => {
    expect(androidRunId("123-1")).toBe("android-123-1");
    expect(androidRunId("Weird id/../x")).toBe("android-weirdidx");
    expect(androidRunId(undefined, () => "ab12cd34")).toBe("android-ab12cd34");
    expect(androidRunId("", () => "ab12cd34")).toBe("android-ab12cd34");
  });

  it("picks the only ready device, or the one asked for, and refuses anything unclear", () => {
    const one = "List of devices attached\nRZCW30R0ZCY\tdevice usb:1-1 product:r9q\n\n";
    expect(pickDevice(one)).toBe("RZCW30R0ZCY");
    expect(pickDevice(one, "RZCW30R0ZCY")).toBe("RZCW30R0ZCY");
    expect(() => pickDevice(one, "emulator-5554")).toThrow(/emulator-5554 \(ANDROID_SERIAL\) isn't connected/);
    expect(() => pickDevice("List of devices attached\n\n")).toThrow(/No Android phone or emulator/);
    // An unauthorised or offline device doesn't count.
    expect(() => pickDevice("List of devices attached\nRZCW30R0ZCY\tunauthorized\n")).toThrow(/No Android phone/);
    const two = "List of devices attached\nRZCW30R0ZCY\tdevice\nemulator-5554\tdevice\n";
    expect(() => pickDevice(two)).toThrow(/2 Android devices .* ANDROID_SERIAL/);
    expect(pickDevice(two, "emulator-5554")).toBe("emulator-5554");
  });

  it("passes the flows' (non-secret) values with -e and keeps every output in the run's folder", () => {
    const args = maestroArgs({
      device: "RZCW30R0ZCY",
      flowsDir: "/repo/.maestro",
      outputDir: "/repo/e2e/maestro-results/android-x",
      env: { VISITOR_EMAIL: "v@x", DESK_EMAIL: "d@x", VISIT_LOCATION: "E2E android-x visit", DESK_LOCATION: "E2E android-x desk" },
    });
    expect(args.slice(0, 4)).toEqual(["test", "--no-ansi", "--device", "RZCW30R0ZCY"]);
    expect(args[args.indexOf("VISIT_LOCATION=E2E android-x visit") - 1]).toBe("-e");
    for (const flag of ["--test-output-dir", "--debug-output", "--output"]) {
      expect(args[args.indexOf(flag) + 1]).toMatch(/^\/repo\/e2e\/maestro-results\/android-x/);
    }
    expect(args.at(-1)).toBe("/repo/.maestro");
  });

  it("turns telemetry and the update check off, and gives Maestro the password only as MAESTRO_PASSWORD", () => {
    const env = maestroEnv({ PATH: "/bin", E2E_DEMO_PASSWORD: SECRET, MAESTRO_CLI_NO_ANALYTICS: "0", MAESTRO_PASSWORD: "stale" }, SECRET);
    expect(PASSWORD_VARIABLE).toBe("MAESTRO_PASSWORD");
    expect(env.MAESTRO_PASSWORD).toBe(SECRET);
    expect(env.MAESTRO_CLI_NO_ANALYTICS).toBe("1");
    expect(env.MAESTRO_DISABLE_UPDATE_CHECK).toBe("true");
    expect(env.PATH).toBe("/bin");
    expect(env).not.toHaveProperty("E2E_DEMO_PASSWORD");
  });

  it("passes Maestro only the variables it needs, never another secret such as a CI token", () => {
    const env = maestroEnv(
      { PATH: "/bin", HOME: "/h", JAVA_HOME: "/j", ANDROID_SERIAL: "X", EXPO_DEV_TOKEN: "tok-123456", GITHUB_TOKEN: "gh-123456", DEV_DATABASE_URL: "postgres://u:p@h/d" },
      SECRET,
    );
    expect(Object.keys(env).sort()).toEqual(
      ["ANDROID_SERIAL", "HOME", "JAVA_HOME", "MAESTRO_CLI_NO_ANALYTICS", "MAESTRO_DISABLE_UPDATE_CHECK", "MAESTRO_PASSWORD", "PATH"].sort(),
    );
  });

  it("deletes earlier runs' folders an hour old, which a killed run may have left unredacted, and keeps this run's and a younger one", () => {
    const results = mkdtempSync(join(tmpdir(), "qm145-results-"));
    try {
      for (const name of ["android-old1", "android-old2", "android-other-device", "android-now"]) mkdirSync(join(results, name));
      writeFileSync(join(results, "android-old1", "maestro.log"), `MAESTRO_PASSWORD=${SECRET}`);
      const hourAgo = new Date(Date.now() - RESULTS_IN_USE_MS - 1000);
      for (const name of ["android-old1", "android-old2", "android-now"]) utimesSync(join(results, name), hourAgo, hourAgo);
      expect(deleteEarlierResults(results, "android-now").sort()).toEqual(["android-old1", "android-old2"]);
      // Another Android run (another device) may still be writing a younger folder.
      expect(readdirSync(results).sort()).toEqual(["android-now", "android-other-device"]);
      expect(deleteEarlierResults(join(results, "missing"), "android-now")).toEqual([]);
    } finally {
      rmSync(results, { recursive: true, force: true });
    }
  });

  it("redacts the password from Maestro's output, even when it arrives split across chunks", () => {
    const written: string[] = [];
    const out = lineRedactor(secrets, (text) => written.push(text));
    out.push("Input text Demo-Se");
    out.push(`cret-123... COMPLETED\nJSON "${SECRET}"\nlast`);
    out.flush();
    const all = written.join("");
    expect(all).not.toContain(SECRET);
    expect(all).toBe('Input text [redacted]... COMPLETED\nJSON "[redacted]"\nlast');
  });
});

describe("Maestro's files are cleaned before anyone reads them (QM-143, QM-145)", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("removes the password from every text file, leaves binaries alone, and the scan then passes", () => {
    dir = mkdtempSync(join(tmpdir(), "qm145-"));
    mkdirSync(join(dir, "flow", "logs"), { recursive: true });
    // What Maestro 2.13 wrote in a probe: the evaluated command, and the -e values in its log.
    writeFileSync(join(dir, "flow", "commands.json"), JSON.stringify([{ command: { inputTextCommand: { text: SECRET } } }]));
    writeFileSync(join(dir, "flow", "logs", "maestro.log"), `DefineVariablesCommand(env={MAESTRO_PASSWORD=${SECRET}, VISITOR_EMAIL=v@x})\n`);
    writeFileSync(join(dir, "report.xml"), "<testsuite/>");
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), Buffer.from("not text")]);
    writeFileSync(join(dir, "flow", "shot.png"), png);

    expect(scanDirectories([dir], secrets).length).toBeGreaterThan(0);
    expect(redactDirectory(dir, secrets).sort()).toEqual([join("flow", "commands.json"), join("flow", "logs", "maestro.log")]);
    expect(scanDirectories([dir], secrets)).toEqual([]);
    expect(readFileSync(join(dir, "flow", "logs", "maestro.log"), "utf8")).toContain("MAESTRO_PASSWORD=[redacted], VISITOR_EMAIL=v@x");
    expect(readFileSync(join(dir, "flow", "shot.png")).equals(png)).toBe(true);
  });

  it("does nothing when Maestro wrote nothing", () => {
    dir = join(tmpdir(), "qm145-missing-folder");
    expect(redactDirectory(dir, secrets)).toEqual([]);
  });
});

describe("the flows in .maestro/ (QM-143, QM-145)", () => {
  const root = fileURLToPath(new URL("../../../.maestro/", import.meta.url));
  const files = [
    ...readdirSync(root).filter((name) => name.endsWith(".yaml")),
    ...readdirSync(join(root, "subflows")).map((name) => join("subflows", name)),
  ];
  const flows = files.filter((name) => name !== "config.yaml").map((name) => ({ name, text: readFileSync(join(root, name), "utf8") }));

  it("include the visitor and desk journeys", () => {
    expect(files).toEqual(expect.arrayContaining(["visitor-join-leave.yaml", "desk-walk-in-no-show-undo.yaml", join("subflows", "sign-in.yaml")]));
  });

  it("drive the dev build by labels, never coordinates, and never take a screenshot, recording or screen dump", () => {
    for (const { name, text } of flows) {
      expect(text, name).toContain(`appId: ${APP_ID}`);
      const steps = text.replace(/^\s*#.*$/gm, "");
      expect(steps, name).not.toMatch(/\bpoint:|takeScreenshot|startRecording|clearState/);
    }
  });

  it("type a password only as ${MAESTRO_PASSWORD}, in the sign-in subflow, after checking its field has focus", () => {
    const typed = flows.filter(({ text }) => text.replace(/^\s*#.*$/gm, "").includes("${MAESTRO_PASSWORD}"));
    expect(typed.map(({ name }) => name)).toEqual([join("subflows", "sign-in.yaml")]);
    const signIn = typed[0]!.text;
    expect(signIn.indexOf("focused: true")).toBeGreaterThan(0);
    expect(signIn.indexOf("focused: true")).toBeLessThan(signIn.indexOf("text: ${MAESTRO_PASSWORD}"));
    // No other value is typed where a password could go, and no flow names a password, and none
    // reads the old command-line variable ${PASSWORD}.
    for (const { name, text } of flows) {
      const steps = text.replace(/^\s*#.*$/gm, "");
      expect(steps, name).not.toMatch(/password\s*[:=]\s*(?!\$\{MAESTRO_PASSWORD\})\S/i);
      expect(steps, name).not.toContain("${PASSWORD}");
    }
  });
});
