import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { isZip, unzip } from "./zip";

/**
 * QM-142 / QM-143: the artifacts CI uploads (the HTML report, failure screenshots) are public for 7
 * days, and GitHub masks secrets in logs only. This scan fails if any artifact holds a secret, so
 * they are uploaded only when it passes. It looks inside zip archives, including the base64 zip the
 * HTML report embeds, and reports where a secret was found by its label, never its value.
 */
export type Secret = { label: string; value: string };

/** Secret-shaped text no artifact may hold whatever its value: sign-in tokens and link tokens. */
const PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: "a JWT (sign-in token)", pattern: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./ },
  { label: "a bearer token", pattern: /Bearer\s+[A-Za-z0-9._~+/-]{20,}/ },
  { label: "a confirmation or reset link token", pattern: /(?:verify-email|reset-password)\?token=[A-Za-z0-9_-]{16,}/ },
  { label: "a database URL", pattern: /postgres(?:ql)?:\/\/[^\s"'<>]+@/ },
];

/** Every form a value may take in a report: raw, JSON-escaped, URL-encoded and base64 (any alignment). */
export function encodings(value: string): string[] {
  const forms = new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]);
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

export type Finding = { file: string; label: string };

function scanText(text: string, secrets: { label: string; forms: string[] }[]): string[] {
  const labels: string[] = [];
  for (const secret of secrets) if (secret.forms.some((form) => text.includes(form))) labels.push(secret.label);
  for (const { label, pattern } of PATTERNS) if (pattern.test(text)) labels.push(label);
  return labels;
}

/** Scans one file's bytes, opening zips and embedded base64 zips, to `depth` levels. */
export function scanBuffer(name: string, data: Buffer, secrets: Secret[], depth = 0): Finding[] {
  if (depth > 4) return [{ file: name, label: "archives nested too deep to scan" }];
  const prepared = secrets.filter((s) => s.value).map((s) => ({ label: s.label, forms: encodings(s.value) }));
  if (isZip(data)) {
    return unzip(data).flatMap((entry) => scanBuffer(`${name}!${entry.name}`, entry.data, secrets, depth + 1));
  }
  const text = data.toString("latin1") + "\n" + data.toString("utf8");
  const findings = scanText(text, prepared).map((label) => ({ file: name, label }));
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
