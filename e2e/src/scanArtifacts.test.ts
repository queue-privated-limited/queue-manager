import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { databaseUrlSecrets, encodings, scanBuffer, scanDirectories } from "./scanArtifacts";
import { unzip } from "./zip";

/** A minimal zip writer for the tests: deflated entries, like Playwright's. */
function zip(entries: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, end]);
}

const PASSWORD = 'Dev"Pass/w0rd+é!';
const SECRETS = [{ label: "the demo password", value: PASSWORD }];
const labels = (name: string, data: string | Buffer) => scanBuffer(name, Buffer.from(data), SECRETS).map((f) => f.label);

describe("artifact scan (QM-142, QM-143)", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("finds a password raw, JSON-escaped, URL-encoded and base64-encoded at any alignment", () => {
    expect(labels("a.txt", `fill(${PASSWORD})`)).toEqual(["the demo password"]);
    expect(labels("a.json", JSON.stringify({ value: PASSWORD }))).toEqual(["the demo password"]);
    expect(labels("a.txt", `?p=${encodeURIComponent(PASSWORD)}`)).toEqual(["the demo password"]);
    for (const prefix of ["", "x", "xy", "xyz"]) {
      expect(labels("a.b64", Buffer.from(`${prefix}${PASSWORD}tail`).toString("base64")), prefix).toEqual(["the demo password"]);
      expect(labels("a.b64", Buffer.from(`${prefix}${PASSWORD}tail`).toString("base64url")), prefix).toEqual(["the demo password"]);
    }
    expect(labels("a.txt", "nothing to see here")).toEqual([]);
  });

  it("opens zip archives (a trace) and the base64 zip an HTML report embeds", () => {
    const trace = zip({ "trace.trace": `{"type":"action","params":{"value":${JSON.stringify(PASSWORD)}}}` });
    expect(unzip(trace).map((e) => e.name)).toEqual(["trace.trace"]);
    expect(labels("trace.zip", trace)).toEqual(["the demo password"]);
    const report = zip({ "report.json": JSON.stringify({ steps: [{ title: `fill ${PASSWORD}` }] }) });
    const html = `<html><script>window.playwrightReportBase64 = "data:application/zip;base64,${report.toString("base64")}";</script></html>`;
    expect(scanBuffer("index.html", Buffer.from(html), SECRETS)).toEqual([
      { file: "index.html!embedded-zip!report.json", label: "the demo password", where: "steps[0].title, byte 25" },
    ]);
    // A zip inside a zip, as an attachment in the report.
    expect(labels("outer.zip", zip({ "data/inner.zip": zip({ "x.txt": PASSWORD }) }))).toEqual(["the demo password"]);
  });

  it("finds sign-in tokens, link tokens and database URLs whatever their value", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJlLXZhbHVl";
    expect(labels("a.txt", `token ${jwt}`)).toEqual(["a JWT (sign-in token)"]);
    expect(labels("a.txt", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345")).toEqual(["a bearer token"]);
    expect(labels("a.txt", "https://app.dev.example/verify-email?token=Zm9vYmFyYmF6cXV4cXV1eA")).toEqual(["a confirmation or reset link token"]);
    expect(labels("a.txt", "postgresql://user:pw@ep-x.neon.tech/db")).toEqual(["a database URL"]);
    // The source text of the helpers doesn't trip it.
    expect(labels("a.ts", "headers: { Authorization: `Bearer ${token}` }")).toEqual([]);
  });

  it("finds the database host, user and password on their own", () => {
    const secrets = databaseUrlSecrets("postgresql://neondb_owner:s3cr3t%2Fpass@ep-dev-123.aws.neon.tech/qm_dev?sslmode=require");
    expect(secrets.map((s) => s.label)).toEqual(["the dev database URL", "the dev database host", "the dev database user", "the dev database password"]);
    const found = (text: string) => scanBuffer("e.txt", Buffer.from(text), secrets).map((f) => f.label);
    expect(found("Can't reach database server at ep-dev-123.aws.neon.tech:5432")).toEqual(["the dev database host"]);
    expect(found("role neondb_owner")).toEqual(["the dev database user"]);
    expect(found("pw s3cr3t/pass")).toEqual(["the dev database password"]);
  });

  it("walks the report and results folders, skipping missing ones", () => {
    dir = mkdtempSync(join(tmpdir(), "qm-e2e-scan-"));
    mkdirSync(join(dir, "report", "data"), { recursive: true });
    writeFileSync(join(dir, "report", "data", "clean.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(dir, "report", "data", "leak.md"), `error: ${PASSWORD}`);
    const findings = scanDirectories([join(dir, "report"), join(dir, "missing")], SECRETS);
    expect(findings.map((f) => f.label)).toEqual(["the demo password"]);
    expect(findings[0]!.file).toMatch(/leak\.md$/);
  });

  it("never reports a secret's value, only its label", () => {
    const findings = scanBuffer("a.txt", Buffer.from(PASSWORD), SECRETS);
    expect(JSON.stringify(findings)).not.toContain("Pass");
  });

  it("finds a password with XML entities or JVM JSON escapes in it (QM-145: Maestro's JUnit report and logs)", () => {
    const tricky = [{ label: "the demo password", value: "a&b<c'=d/é-123" }];
    for (const written of [
      "<failure message=\"text=a&amp;b&lt;c&apos;=d/é-123\"/>",
      "<failure message=\"a&#38;b&#60;c&#39;=d/é-123\"/>",
      '{"text":"a\\u0026b\\u003cc\\u0027\\u003dd\\/\\u00e9-123"}',
      '{"text":"a&b<c\'=d\\/é-123"}',
    ]) {
      expect(scanBuffer("report.xml", Buffer.from(written), tricky).map((f) => f.label), written).toContain("the demo password");
    }
  });

  it("checks no encoding so short that it would match by chance", () => {
    expect(encodings("abc")).toEqual([]);
    expect(encodings("abcdefgh").every((form) => form.length >= 6)).toBe(true);
  });

  it("says where a rule matched: the JSON path and byte offset, never the value (QM-181)", () => {
    const body = { metadata: { gitCommit: { body: "Example: postgresql://someone:hunter22@localhost/qm" } }, files: [{ title: "ok" }] };
    const report = zip({ "report.json": JSON.stringify(body) });
    const html = `<html><script>window.playwrightReportBase64 = "data:application/zip;base64,${report.toString("base64")}";</script></html>`;
    const findings = scanBuffer("index.html", Buffer.from(html), SECRETS);
    expect(findings).toEqual([
      { file: "index.html!embedded-zip!report.json", label: "a database URL", where: "metadata.gitCommit.body, byte 43" },
    ]);
    expect(JSON.stringify(findings)).not.toContain("hunter22");
    // A secret's value is located too, in an array; a file that isn't JSON gets the offset only.
    expect(scanBuffer("r.json", Buffer.from(JSON.stringify({ steps: [{ title: `fill ${PASSWORD}` }] })), SECRETS)[0]?.where).toBe("steps[0].title, byte 25");
    expect(scanBuffer("a.txt", Buffer.from(`ab ${PASSWORD}`), SECRETS)[0]?.where).toBe("byte 3");
  });

  it("never names a key in a path when the key is any secret (QM-181 review)", () => {
    const secrets = [...SECRETS, { label: "the dev database user", value: "qm_owner_key" }];
    const findings = scanBuffer("r.json", Buffer.from(JSON.stringify({ qm_owner_key: { title: `fill ${PASSWORD}` } })), secrets);
    expect(JSON.stringify(findings)).not.toContain("qm_owner_key");
  });

  it("finds a URL-encoded credentialed database URL (QM-181)", () => {
    expect(labels("a.txt", `?next=${encodeURIComponent("postgresql://user:pw@ep-x.neon.tech/db")}`)).toEqual(["a URL-encoded database URL"]);
  });
});
