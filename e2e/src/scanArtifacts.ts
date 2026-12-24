import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { isZip, unzip } from "./zip";

/**
 * QM-142 / QM-143: the artifacts CI uploads (the HTML report, failure screenshots) are public for 7
 * days, and GitHub masks secrets in logs only. This scan fails if any artifact holds a secret, so
 * they are uploaded only when it passes. It looks inside zip archives, including the base64 zip the
 * HTML report embeds, and reports a secret by its label and where it was found (QM-181), never its
 * value.
 */
export type Secret = { label: string; value: string };

/**
 * A postgres URL with credentials (anything before an `@`), raw or URL-encoded, whatever its value.
 * The redacting reporter removes the text these match (QM-181), so the scan and it share them;
 * `stop` is the set of characters (a regex class body) that end a URL.
 */
export function databaseUrlPatterns(stop = `\\s"'<>`): { label: string; pattern: RegExp }[] {
  return [
    { label: "a database URL", pattern: new RegExp(`postgres(?:ql)?:\\/\\/[^${stop}]+@`) },
    { label: "a URL-encoded database URL", pattern: new RegExp(`postgres(?:ql)?%3A%2F%2F[^${stop}]+%40`, "i") },
  ];
}

/** Secret-shaped text no artifact may hold whatever its value: sign-in tokens, link tokens, database URLs. */
const PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: "a JWT (sign-in token)", pattern: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./ },
  { label: "a bearer token", pattern: /Bearer\s+[A-Za-z0-9._~+/-]{20,}/ },
  { label: "a confirmation or reset link token", pattern: /(?:verify-email|reset-password)\?token=[A-Za-z0-9_-]{16,}/ },
  ...databaseUrlPatterns(),
];

/** XML/HTML escaping: named entities, or every special character as a decimal or hex entity. */
const XML_NAMED: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const xmlForms = (value: string): string[] => {
  const special = /[&<>"']/g;
  return [
    value.replace(special, (c) => XML_NAMED[c]!),
    value.replace(special, (c) => (c === "'" ? "&#39;" : XML_NAMED[c]!)),
    value.replace(special, (c) => `&#${c.charCodeAt(0)};`),
    value.replace(special, (c) => `&#x${c.charCodeAt(0).toString(16)};`),
  ];
};

/**
 * QM-145: JSON as JVM writers escape it, beyond JSON.stringify: `/` as `\/`, non-ASCII as `\uXXXX`,
 * and (Gson's HTML-safe default) `< > & = '` as `\u003c`-style escapes, in lower or upper case.
 */
const jvmJsonForms = (value: string): string[] => {
  const plain = JSON.stringify(value).slice(1, -1);
  const u = (c: string, upper: boolean) => {
    const hex = c.charCodeAt(0).toString(16).padStart(4, "0");
    return `\\u${upper ? hex.toUpperCase() : hex}`;
  };
  return [false, true].flatMap((upper) => [
    plain.replace(/\//g, "\\/"),
    plain.replace(/[^\x20-\x7e]/g, (c) => u(c, upper)),
    plain.replace(/[<>&=']/g, (c) => u(c, upper)),
    plain.replace(/[<>&=']|[^\x20-\x7e]/g, (c) => u(c, upper)).replace(/\//g, "\\/"),
  ]);
};

/**
 * Every form a value may take in a report: raw, JSON-escaped (as JavaScript and JVM writers do it),
 * XML/HTML-escaped (QM-145: Maestro's JUnit report), URL-encoded and base64 (any alignment).
 */
export function encodings(value: string): string[] {
  const forms = new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), ...xmlForms(value), ...jvmJsonForms(value)]);
  for (let pad = 0; pad < 3; pad += 1) {
    const prefixed = Buffer.concat([Buffer.alloc(pad, 0x20), Buffer.from(value, "utf8")]);
    for (const encoding of ["base64", "base64url"] as const) {
      // Drop the characters that depend on neighbouring bytes: the first (when padded) and the last two.
      const encoded = prefixed.toString(encoding).replace(/=+$/, "");
      const stable = encoded.slice(pad === 0 ? 0 : Math.ceil((pad * 4) / 3), encoded.length - 2);
      if (stable.length >= 8) forms.add(stable);
    }
  }
  return [...forms].filter((form) => form.length >= 6);
}

/**
 * A finding names the file, the secret's or rule's label and (QM-181) `where`: the JSON path of the
 * first string holding the match when the file is JSON, and the match's byte offset. Never the text.
 */
export type Finding = { file: string; label: string; where?: string };

/** A secret or a rule, with the index of its first match in a text (-1 if none). */
type Rule = { label: string; find: (text: string) => number };

function rules(secrets: { label: string; forms: string[] }[]): Rule[] {
  const first = (indexes: number[]) => indexes.filter((i) => i >= 0).reduce((a, b) => Math.min(a, b), Infinity);
  const orNone = (index: number) => (index === Infinity ? -1 : index);
  return [
    ...secrets.map(({ label, forms }) => ({ label, find: (text: string) => orNone(first(forms.map((form) => text.indexOf(form)))) })),
    ...PATTERNS.map(({ label, pattern }) => ({ label, find: (text: string) => pattern.exec(text)?.index ?? -1 })),
  ];
}

/**
 * The path (`a.b[0].c`) of the first string in `value` that `matches`. Keys that aren't plain names,
 * or that match any rule (`secret`), show as `[?]`, so no part of the path can be a secret.
 */
function jsonPath(value: unknown, matches: (text: string) => boolean, secret: (text: string) => boolean, path = ""): string | undefined {
  if (typeof value === "string") return matches(value) ? path || "(the root)" : undefined;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = jsonPath(item, matches, secret, `${path}[${i}]`);
      if (found) return found;
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (matches(key)) return `${path}[?] (a key)`;
      const step = /^[A-Za-z_$][\w$]*$/.test(key) && !secret(key) ? `${path}${path ? "." : ""}${key}` : `${path}[?]`;
      const found = jsonPath(item, matches, secret, step);
      if (found) return found;
    }
  }
  return undefined;
}

function scanText(data: Buffer, secrets: { label: string; forms: string[] }[]): { label: string; where: string }[] {
  // latin1 keeps one character per byte, so its indexes are byte offsets; UTF-8 finds non-ASCII forms.
  const latin1 = data.toString("latin1");
  const utf8 = data.toString("utf8");
  let parsed: unknown;
  let isJson = false;
  if (/^\s*[[{]/.test(utf8)) {
    try {
      parsed = JSON.parse(utf8);
      isJson = true;
    } catch {
      // Not JSON: the offset alone says where.
    }
  }
  const found: { label: string; where: string }[] = [];
  const all = rules(secrets);
  const anySecret = (text: string) => all.some((rule) => rule.find(text) >= 0);
  for (const rule of all) {
    let offset = rule.find(latin1);
    if (offset < 0) {
      const index = rule.find(utf8);
      if (index < 0) continue;
      offset = Buffer.byteLength(utf8.slice(0, index), "utf8");
    }
    const path = isJson ? jsonPath(parsed, (text) => rule.find(text) >= 0, anySecret) : undefined;
    found.push({ label: rule.label, where: path ? `${path}, byte ${offset}` : `byte ${offset}` });
  }
  return found;
}

/** Scans one file's bytes, opening zips and embedded base64 zips, to `depth` levels. */
export function scanBuffer(name: string, data: Buffer, secrets: Secret[], depth = 0): Finding[] {
  if (depth > 4) return [{ file: name, label: "archives nested too deep to scan" }];
  const prepared = secrets.filter((s) => s.value).map((s) => ({ label: s.label, forms: encodings(s.value) }));
  if (isZip(data)) {
    return unzip(data).flatMap((entry) => scanBuffer(`${name}!${entry.name}`, entry.data, secrets, depth + 1));
  }
  const findings: Finding[] = scanText(data, prepared).map((found) => ({ file: name, ...found }));
  for (const match of data.toString("latin1").matchAll(/data:application\/zip;base64,([A-Za-z0-9+/=]+)/g)) {
    findings.push(...scanBuffer(`${name}!embedded-zip`, Buffer.from(match[1]!, "base64"), secrets, depth + 1));
  }
  return findings;
}

/** Every file under the given directories (missing ones are skipped: a run may produce none). */
export function scanDirectories(roots: string[], secrets: Secret[]): Finding[] {
  const findings: Finding[] = [];
  const walk = (root: string, dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(root, path);
      else if (entry.isFile()) findings.push(...scanBuffer(relative(process.cwd(), path), readFileSync(path), secrets));
      else findings.push({ file: relative(process.cwd(), path), label: "not a regular file" });
    }
  };
  for (const root of roots) {
    let isDir = false;
    try {
      isDir = statSync(root).isDirectory();
    } catch {
      continue;
    }
    if (isDir) walk(root, root);
  }
  return findings;
}

/** The secrets of a database URL: the whole URL, and its host, user and password on their own. */
export function databaseUrlSecrets(url: string | undefined): Secret[] {
  if (!url) return [];
  const secrets: Secret[] = [{ label: "the dev database URL", value: url }];
  try {
    const parsed = new URL(url);
    if (parsed.hostname) secrets.push({ label: "the dev database host", value: parsed.hostname });
    if (parsed.username) secrets.push({ label: "the dev database user", value: decodeURIComponent(parsed.username) });
    if (parsed.password) secrets.push({ label: "the dev database password", value: decodeURIComponent(parsed.password) });
  } catch {
    // The whole value is still scanned.
  }
  return secrets;
}
